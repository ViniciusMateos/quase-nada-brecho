"""
Postagem do drop no Instagram, direto do app (15/12).

O app escolhe data e hora e manda o lote inteiro de uma vez. A API do Instagram NÃO agenda: quem
segura a hora é este módulo, uma thread do próprio backend.

  agendada ──(30 min antes: sobe as fotos e monta o carrossel, SEM publicar)──> container pronto
           ──(na hora)──> publicando ──> publicada
           └─ erro só da peça ─> falhou            └─ limite/token/conta restrita ─> o resto vira pendente

Regras:
  - A legenda e as fotos são as do app NO MOMENTO do post. Mexeu na peça depois de agendar, o
    carrossel é remontado antes de publicar. Vendeu ou saiu do drop, ela não é postada.
  - Nunca duplica. Uma linha por peça (peca_id é a chave), a passagem pra "publicando" é atômica, e
    quando o Instagram não responde a peça só é tentada de novo depois de conferir o container e o
    perfil. A nova tentativa usa o MESMO container, que o Instagram só publica uma vez.
  - Bateu no limite diário: para na hora, sem insistir. O que faltou vira "pendente" e chega push.
  - O estado fica no banco: reiniciar o servidor no meio não perde nem repete nada.
"""
import hashlib
import json
import re
import sqlite3
import threading
import time
import traceback
import uuid
from datetime import datetime

import api_externa
import instagram_api as ig
import pecas
import settings
from db import conn, row, rows

PREPARO = 30 * 60                  # sobe as fotos com essa antecedência (na hora é só publicar)
ATRASO_MAX = 2 * 3600              # servidor voltou depois disso: não publica de surpresa
VALIDADE_CONTAINER = 23 * 3600     # o Instagram descarta em 24 h
AGENDA_MAX = 30 * 86400
TENTATIVAS = 4
ESPERAS = (20, 60, 180)            # entre uma tentativa e outra da mesma peça
CONFERIR = (6, 10)                 # sem confirmação: confere 6 vezes, de 10 em 10 s
MAX_FOTOS = 20                     # teto da API; acima de 10 há relato de recusa, o erro aparece na peça

SCHEMA = """
CREATE TABLE IF NOT EXISTS postagens (
    peca_id         INTEGER PRIMARY KEY REFERENCES pecas(id) ON DELETE CASCADE,
    drop_id         INTEGER NOT NULL,
    lote            TEXT,
    status          TEXT    NOT NULL DEFAULT 'pendente',  -- pendente|agendada|publicando|publicada|falhou
    publicar_em     REAL,                                 -- epoch
    container_id    TEXT,                                 -- post montado no Instagram, ainda não publicado
    container_em    REAL,
    assinatura      TEXT,                                 -- hash da legenda + fotos que estão no container
    n_fotos         INTEGER,
    tentativas      INTEGER NOT NULL DEFAULT 0,
    proxima         REAL,
    tentou_publicar REAL,                                 -- mandou publicar e não teve confirmação
    media_id        TEXT,                                 -- id do post no Instagram
    permalink       TEXT,
    publicada_em    REAL,
    erro            TEXT,
    erro_tipo       TEXT,
    aviso           TEXT,
    atualizado_em   TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_postagens_fila ON postagens(status, publicar_em);
CREATE TABLE IF NOT EXISTS postagem_lotes (
    id           TEXT PRIMARY KEY,
    drop_id      INTEGER NOT NULL,
    publicar_em  REAL    NOT NULL,
    criado_em    TEXT    NOT NULL DEFAULT (datetime('now')),
    fechado_em   TEXT,
    resumo       TEXT
);
"""
NA_FILA = ("agendada", "publicando")
JA_NO_INSTA, JA_VENDIDA = "já está no Instagram", "já foi vendida"


class Recusado(Exception):
    """Pedido que não dá pra atender (o app mostra o texto)."""


class _Transitorio(Exception):
    """Vale tentar essa peça de novo daqui a pouco."""


def init():
    with conn() as c:
        c.executescript(SCHEMA)


def _log(msg):
    print(f"[postagem] {msg}", flush=True)


# ───────────────────────────── o que vai ser postado ─────────────────────────────
def _linhas(drop_id=None, peca_id=None):
    """[(peça no formato do app, arquivos do carrossel na ordem, linha de postagem ou None)]"""
    onde, v = ("p.drop_id = ?", drop_id) if peca_id is None else ("p.id = ?", peca_id)
    with conn() as c:
        ps = rows(c.execute("SELECT p.*, d.nome AS drop_nome, d.data AS drop_data FROM pecas p "
                            f"LEFT JOIN drops d ON d.id = p.drop_id WHERE {onde} ORDER BY p.num, p.id", (v,)))
        out = []
        for p in ps:
            fotos = [x[0] for x in c.execute(
                "SELECT arquivo FROM drop_fotos WHERE peca_id = ? ORDER BY ordem, id", (p["id"],))]
            out.append((pecas._peca_dict(p), fotos,
                        row(c.execute("SELECT * FROM postagens WHERE peca_id = ?", (p["id"],)))))
    return out


def _linha(peca_id):
    with conn() as c:
        return row(c.execute("SELECT * FROM postagens WHERE peca_id = ?", (peca_id,)))


_fotos_vistas = {}          # (arquivo, mtime) → (problema, proporção): abrir 69 fotos a cada consulta é caro


def _foto(arq):
    """(problema ou None, proporção) — o que o Instagram recusaria, dito antes de tentar."""
    cam = settings.UPLOADS_DIR / arq
    try:
        st = cam.stat()
    except OSError:
        return "sumiu do servidor", None
    k = (arq, st.st_mtime_ns)
    if k not in _fotos_vistas:
        prob, prop = None, None
        try:
            from PIL import Image
            with Image.open(cam) as im:
                w, h = im.size
                if im.getexif().get(274) in (5, 6, 7, 8):
                    w, h = h, w
                prop = w / h
                if im.format != "JPEG":
                    prob = f"é {im.format}, e o Instagram só aceita JPEG"
                elif st.st_size > 8 * 1024 * 1024:
                    prob = "tem mais de 8 MB"
                elif not 0.795 <= prop <= 1.915:
                    prob = f"está em {w}x{h}, fora do que o Instagram aceita (de 4:5 a 1.91:1)"
        except Exception:
            prob = "não abre como imagem"
        _fotos_vistas[k] = (prob, prop)
    return _fotos_vistas[k]


def _avaliar(p, fotos, legenda, drop_id):
    """(bloqueio ou None, [avisos]) da peça, sem olhar a situação da postagem."""
    if p["drop_id"] != drop_id:
        return "saiu do drop", []
    if p.get("rascunho"):
        return "ainda é rascunho do garimpo", []
    if p.get("code") or p.get("origem") == "scraper":
        return JA_NO_INSTA, []
    if p.get("vendida"):
        return JA_VENDIDA, []
    return _avaliar_conteudo(p, fotos, legenda)


def _avaliar_conteudo(p, fotos, legenda):
    if not fotos:
        return "sem fotos no carrossel", []
    if len(fotos) > MAX_FOTOS:
        return f"tem {len(fotos)} fotos e o Instagram aceita até {MAX_FOTOS}", []
    if not (p.get("nome") or p.get("item") or "").strip():
        return "sem nome", []
    if len(legenda) > 2200 or len(re.findall(r"#\w", legenda)) > 30:
        return "a legenda passou do limite do Instagram (2200 caracteres, 30 hashtags)", []
    props = []
    for i, a in enumerate(fotos, 1):
        prob, prop = _foto(a)
        if prob:
            return f"a foto {i} {prob}", []
        props.append(prop)
    avisos = []
    if len(fotos) == 1:
        avisos.append("só 1 foto: sai como post normal, não carrossel")
    if max(props) - min(props) > 0.01:
        avisos.append("fotos em proporções diferentes: o Instagram corta todas no formato da 1ª")
    if not (p.get("venda") or 0) > 0 and not p.get("so_manual"):
        avisos.append("sem preço na legenda")
    return None, avisos


def _assinatura(legenda, fotos):
    return hashlib.sha256(json.dumps([legenda, fotos], ensure_ascii=False).encode()).hexdigest()


def _rotulo(p):
    nome = (p.get("nome") or p.get("item") or f"peça {p['id']}").strip()
    return f"{nome} #p{p['num']}" if p.get("num") else nome


# ───────────────────────────── consulta e ações do app ─────────────────────────────
_teste = {}                 # drop_id → {peca_id, estado: rodando|ok|erro, msg}


def painel(drop_id):
    with conn() as c:
        if not c.execute("SELECT 1 FROM drops WHERE id = ?", (drop_id,)).fetchone():
            return None
        soltas = c.execute("SELECT COUNT(*) FROM drop_fotos WHERE drop_id = ? AND peca_id IS NULL",
                           (drop_id,)).fetchone()[0]
    itens = []
    for p, fotos, r in _linhas(drop_id):
        legenda = api_externa._legenda(p)
        bloqueio, avisos = _avaliar(p, fotos, legenda, drop_id)
        status = r["status"] if r else "pendente"
        if r and r["aviso"]:
            avisos = avisos + [r["aviso"]]
        itens.append({
            "peca_id": p["id"], "num": p["num"], "nome": p["nome"] or p["item"], "legenda": legenda,
            "fotos": [f"/uploads/{a}" for a in fotos], "n_fotos": len(fotos),
            "status": status, "no_instagram": bool(p.get("code") or p.get("origem") == "scraper"),
            "bloqueio": None if status == "publicada" else bloqueio, "avisos": avisos,
            "pode_agendar": not bloqueio and status in ("pendente", "falhou"),
            "publicar_em": r["publicar_em"] if r else None,
            "preparada": bool(r and r["container_id"] and status == "agendada"),
            "container_id": r["container_id"] if r else None, "media_id": r["media_id"] if r else None,
            "permalink": (r["permalink"] if r else None)
            or (f"https://www.instagram.com/p/{p['code']}/" if p.get("code") else None),
            "publicada_em": r["publicada_em"] if r else None,
            "erro": r["erro"] if r else None, "erro_tipo": r["erro_tipo"] if r else None,
        })
    return {"drop_id": drop_id, "conta": ig.conta(), "fotos_sem_peca": soltas, "pecas": itens,
            "teste": _teste.get(drop_id), "agora": time.time()}


def _exigir_conta():
    if not ig.conectado():
        raise Recusado("O Instagram ainda não foi conectado no servidor.")


def agendar(drop_id, publicar_em, ids=None):
    """Agenda o lote. Sem `ids` = o drop inteiro. Clicar duas vezes não duplica: quem já está
    agendada, publicando ou publicada é pulada (a condição está no próprio UPDATE)."""
    _exigir_conta()
    agora = time.time()
    try:
        publicar_em = float(publicar_em)
    except (TypeError, ValueError):
        raise Recusado("Escolha a data e a hora.")
    if not publicar_em >= agora - 120:
        raise Recusado("Esse horário já passou.")
    if publicar_em > agora + AGENDA_MAX:
        raise Recusado("Dá pra agendar até 30 dias pra frente.")
    linhas = _linhas(drop_id)
    if ids is not None:
        quer = {int(i) for i in ids}
        linhas = [x for x in linhas if x[0]["id"] in quer]
    if not linhas:
        raise Recusado("Nenhuma peça escolhida.")
    lote, agendadas, puladas = uuid.uuid4().hex[:12], [], []
    with conn() as c:
        for p, fotos, _r in linhas:
            rot = {"peca_id": p["id"], "num": p["num"], "nome": p["nome"] or p["item"]}
            bloqueio, _av = _avaliar(p, fotos, api_externa._legenda(p), drop_id)
            if bloqueio:
                puladas.append({**rot, "motivo": bloqueio})
                continue
            n = c.execute(
                "INSERT INTO postagens (peca_id, drop_id, lote, status, publicar_em, n_fotos) "
                "VALUES (?, ?, ?, 'agendada', ?, ?) ON CONFLICT(peca_id) DO UPDATE SET "
                "drop_id = excluded.drop_id, lote = excluded.lote, status = 'agendada', "
                "publicar_em = excluded.publicar_em, n_fotos = excluded.n_fotos, tentativas = 0, "
                "proxima = NULL, erro = NULL, erro_tipo = NULL, aviso = NULL, atualizado_em = datetime('now') "
                "WHERE postagens.status IN ('pendente', 'falhou')",
                (p["id"], drop_id, lote, publicar_em, len(fotos))).rowcount
            if n:
                agendadas.append({**rot, "n_fotos": len(fotos)})
            else:
                puladas.append({**rot, "motivo": "já estava agendada ou publicada"})
        if agendadas:
            c.execute("INSERT INTO postagem_lotes (id, drop_id, publicar_em) VALUES (?, ?, ?)",
                      (lote, drop_id, publicar_em))
            c.execute("UPDATE drops SET status = 'agendado', data = ? WHERE id = ? AND status != 'publicado'",
                      (datetime.fromtimestamp(publicar_em).strftime("%Y-%m-%d"), drop_id))
    if agendadas:
        _log(f"lote {lote}: {len(agendadas)} peças do drop {drop_id} "
             f"pra {datetime.fromtimestamp(publicar_em):%d/%m %H:%M}")
        _acordar.set()
    return {"lote": lote if agendadas else None, "publicar_em": publicar_em,
            "agendadas": agendadas, "puladas": puladas}


def cancelar(drop_id, ids=None):
    """Tira da fila o que ainda não começou a publicar."""
    quer = None if ids is None else {int(x) for x in ids}
    n = 0
    with conn() as c:
        for (i,) in c.execute("SELECT peca_id FROM postagens WHERE drop_id = ? AND status = 'agendada'",
                              (drop_id,)).fetchall():
            if quer is None or i in quer:
                n += c.execute("UPDATE postagens SET status = 'pendente', erro = NULL, erro_tipo = NULL, "
                               "atualizado_em = datetime('now') WHERE peca_id = ? AND status = 'agendada'",
                               (i,)).rowcount
    return {"canceladas": n}


def liberar(drop_id, peca_id):
    """Post publicado por aqui e depois APAGADO no Instagram (ex.: o teste com 1 peça): confere que ele
    sumiu mesmo e devolve a peça pra "pendente", pra poder postar de novo."""
    _exigir_conta()
    achadas = [x for x in _linhas(drop_id) if x[0]["id"] == int(peca_id)]
    if not achadas or not achadas[0][2] or achadas[0][2]["status"] != "publicada":
        raise Recusado("Só dá pra liberar peça publicada por aqui.")
    p, _fotos, r = achadas[0]
    try:
        if _no_perfil(ig.recentes(), p, api_externa._legenda(p)):
            raise Recusado("O post ainda está no perfil. Apague no Instagram primeiro.")
        if r["media_id"]:
            try:
                ig.midia(r["media_id"])
            except ig.ErroIG as e:
                if e.tipo in ig.PARA_O_LOTE or e.tipo == "transitorio":
                    raise
            else:
                raise Recusado("O post ainda existe no Instagram. Apague lá primeiro.")
    except (ig.ErroIG, ig.SemResposta):
        raise Recusado("Não consegui conferir com o Instagram se o post foi apagado. Tente de novo.")
    with conn() as c:
        c.execute("DELETE FROM postagens WHERE peca_id = ?", (p["id"],))
        c.execute("UPDATE pecas SET code = NULL, postado_em = NULL, origem = 'manual' WHERE id = ?", (p["id"],))
        pecas._reg_evento(c, p["id"], "LIBERADA", ["post apagado no Instagram"], origem="app")
    return {"ok": True}


def testar(drop_id, peca_id):
    """Ensaio com 1 peça: o Instagram baixa as fotos e aceita (ou recusa) o carrossel e a legenda, mas
    NADA é publicado. O post montado expira sozinho em 24 h."""
    _exigir_conta()
    if (_teste.get(drop_id) or {}).get("estado") == "rodando":
        raise Recusado("Já tem um teste rodando.")
    achadas = [x for x in _linhas(drop_id) if x[0]["id"] == int(peca_id)]
    if not achadas:
        raise Recusado("Peça não encontrada nesse drop.")
    p, fotos, _r = achadas[0]
    legenda = api_externa._legenda(p)
    # só o conteúdo importa: peça já postada ou vendida também serve de ensaio
    bloqueio, _av = _avaliar_conteudo(p, fotos, legenda)
    if bloqueio:
        raise Recusado(f"{_rotulo(p)}: {bloqueio}.")
    _teste[drop_id] = {"peca_id": p["id"], "estado": "rodando", "msg": ""}

    def rodar():
        try:
            _montar(fotos, legenda)
            res = ("ok", f"{_rotulo(p)}: o Instagram aceitou {len(fotos)} foto(s) e a legenda. Nada foi publicado.")
        except ig.SemResposta:
            res = ("erro", f"{_rotulo(p)}: o Instagram não respondeu.")
        except (ig.ErroIG, _Transitorio) as e:
            res = ("erro", f"{_rotulo(p)}: {e}")
        except Exception:
            _log(traceback.format_exc())
            res = ("erro", "Erro no servidor durante o teste.")
        _teste[drop_id] = {"peca_id": p["id"], "estado": res[0], "msg": res[1]}

    threading.Thread(target=rodar, daemon=True).start()
    return _teste[drop_id]


_cota = {"t": 0.0, "v": None, "erro": None}


def situacao_conta():
    """Conta conectada + cota das últimas 24 h (cache de 1 min)."""
    s = ig.conta()
    s["cota"] = s["erro"] = None
    if s["conectado"]:
        if time.time() - _cota["t"] > 60:
            _cota["erro"] = _cota["v"] = None
            try:
                _cota["v"] = ig.cota()
            except ig.ErroIG as e:
                _cota["erro"] = str(e)
            except ig.SemResposta:
                _cota["erro"] = "o Instagram não respondeu"
            _cota["t"] = time.time()
        s["cota"], s["erro"] = _cota["v"], _cota["erro"]
    return s


# ───────────────────────────── conversa com o Instagram ─────────────────────────────
def _montar(fotos, legenda):
    """Sobe as fotos NA ORDEM e monta o post. Devolve o container pronto. Não publica."""
    urls = [api_externa._foto_assinada(f"/uploads/{a}") for a in fotos]      # URL https que vale 1 h
    if len(urls) == 1:
        cid = ig.criar_foto(urls[0], legenda)
    else:
        cid = ig.criar_carrossel([ig.criar_item(u) for u in urls], legenda)
    fim, espera = time.time() + 300, 2
    while True:
        st, det = ig.situacao(cid)
        if st in ("FINISHED", "PUBLISHED"):
            return cid
        if st in ("ERROR", "EXPIRED"):
            raise ig.ErroIG("outro", f"o Instagram não conseguiu montar o post ({det or st})")
        if time.time() > fim:
            raise _Transitorio("o Instagram ficou mais de 5 min processando as fotos")
        time.sleep(espera)
        espera = min(espera * 2, 30)


def _norm(s):
    return re.sub(r"\s+", " ", s or "").strip()


def _no_perfil(posts, p, legenda):
    """O post dessa peça na lista do perfil (pelo #p da legenda; sem #p, pela legenda igual), ou None."""
    num = p.get("num")
    com_codigo = bool(num and re.search(rf"#p{num}(?!\d)", legenda, re.I))
    for m in posts or []:
        cap = m.get("caption") or ""
        if com_codigo:
            if re.search(rf"#p{num}(?!\d)", cap, re.I):
                return m
        elif _norm(cap) == _norm(legenda):
            return m
    return None


def _conferir(r, p, legenda):
    """A tentativa anterior saiu? dict do post = saiu · False = não saiu · None = não deu pra saber.
    Container que morreu é descartado aqui (a próxima tentativa monta outro)."""
    try:
        st = None
        if r["container_id"]:
            try:
                st = ig.situacao(r["container_id"])[0]
            except ig.ErroIG as e:
                if e.tipo in ig.PARA_O_LOTE:
                    raise
                st = "EXPIRED"                          # o Instagram não conhece mais esse container
        achado = _no_perfil(ig.recentes(), p, legenda)
        if achado or st == "PUBLISHED":
            return achado or {}
        if st in ("ERROR", "EXPIRED"):
            _set(r["peca_id"], container_id=None)
            r["container_id"] = None
        return False
    except (ig.ErroIG, ig.SemResposta):
        return None


# ───────────────────────────── gravação do estado ─────────────────────────────
def _set(peca_id, so_se=(), **campos):
    """Grava campos na linha da peça. `so_se` = só se o status atual for um desses (devolve 0 se não era)."""
    sets = ", ".join(f"{k} = ?" for k in campos)
    onde = f" AND status IN ({', '.join('?' * len(so_se))})" if so_se else ""
    with conn() as c:
        return c.execute(f"UPDATE postagens SET {sets}, atualizado_em = datetime('now') WHERE peca_id = ?{onde}",
                         (*campos.values(), peca_id, *so_se)).rowcount


def _marcar_publicada(r, p, legenda, n_fotos, media=None, media_id=None, aviso=None):
    """Grava o post e liga a peça a ele (o mesmo que a raspagem faz quando acha o post)."""
    media = media or {}
    media_id = media_id or media.get("id")
    _cota["t"] = 0.0                                    # gastou 1 do dia: a tela relê a cota
    _set(r["peca_id"], status="publicada", media_id=media_id, publicada_em=time.time(),
         erro=None, erro_tipo=None, aviso=aviso, tentou_publicar=None)      # o principal primeiro
    if media_id:
        try:
            media = ig.midia(media_id)
        except (ig.ErroIG, ig.SemResposta):
            pass                                        # saiu; só faltou o link (a raspagem acha depois)
    filhos = (media.get("children") or {}).get("data")
    if filhos is not None and n_fotos > 1 and len(filhos) != n_fotos:
        aviso = f"saiu com {len(filhos)} fotos em vez de {n_fotos}: confira o post"
    elif media.get("caption") is not None and _norm(media["caption"]) != _norm(legenda) and not aviso:
        aviso = "a legenda do post está diferente da do app: confira"
    link = media.get("permalink")
    achou = re.search(r"/(?:p|reel)/([\w-]+)", link or "")
    code = media.get("shortcode") or (achou.group(1) if achou else None)
    _set(r["peca_id"], permalink=link, aviso=aviso)
    try:
        with conn() as c:
            # peça travada (Manual) continua manual, só ganha o link; as outras viram "do Insta"
            c.execute("UPDATE pecas SET code = COALESCE(?, code), postado_em = ?, "
                      "origem = CASE WHEN so_manual = 1 THEN origem ELSE 'scraper' END WHERE id = ?",
                      (code, datetime.now().strftime("%Y-%m-%d"), r["peca_id"]))
            pecas._reg_evento(c, r["peca_id"], "PUBLICADA", [f"{n_fotos} foto(s)"], origem="app")
    except sqlite3.IntegrityError:
        _log(f"#p{p.get('num')}: o link do post já é de outra peça")
    _log(f"#p{p.get('num')} publicada ({media_id})")


def _adiar(r, motivo):
    """Tentativa que não deu: marca a próxima, ou desiste quando acabaram. Cancelada não volta pra fila."""
    atual = _linha(r["peca_id"]) or r
    n = atual["tentativas"] + 1
    if n < TENTATIVAS:
        _set(r["peca_id"], so_se=NA_FILA, status="agendada", tentativas=n,
             proxima=time.time() + ESPERAS[n - 1], erro=motivo)
        return
    if atual["tentou_publicar"]:
        motivo += ". Não deu pra confirmar se saiu: olhe o perfil. Se agendar de novo, eu confiro antes"
    _set(r["peca_id"], so_se=NA_FILA, status="falhou", tentativas=n, erro=motivo,
         erro_tipo="incerta" if atual["tentou_publicar"] else "outro")
    _log(f"peça {r['peca_id']} falhou: {motivo}")


def _parar_lote(lote, erro):
    """Limite, token ou conta restrita: nada de insistir. O que falta no lote vira pendente."""
    with conn() as c:
        c.execute("UPDATE postagens SET status = 'pendente', erro = ?, erro_tipo = ?, "
                  "atualizado_em = datetime('now') WHERE lote = ? AND status IN ('agendada', 'publicando')",
                  (str(erro), erro.tipo, lote))
    _log(f"lote {lote} parado ({erro.tipo}): {erro}")


# ───────────────────────────── preparo e publicação ─────────────────────────────
def _preparar(r, fotos, legenda):
    """Garante um container pronto com a versão ATUAL da peça. Devolve o id."""
    ass = _assinatura(legenda, fotos)
    if r["container_id"] and r["assinatura"] == ass and time.time() - (r["container_em"] or 0) < VALIDADE_CONTAINER:
        return r["container_id"]
    cid = _montar(fotos, legenda)
    _set(r["peca_id"], container_id=cid, container_em=time.time(), assinatura=ass, n_fotos=len(fotos), erro=None)
    return cid


def _com_erro(r, fn, *args):
    """Roda fn e transforma o que der errado em estado da peça. Limite/token/restrita sobe pro lote."""
    try:
        fn(r, *args)
    except ig.ErroIG as e:
        if e.tipo in ig.PARA_O_LOTE:
            raise
        if e.tipo in ("transitorio", "nao_pronta"):
            if e.sub == 2207020:                       # container venceu: monta outro na próxima
                _set(r["peca_id"], container_id=None)
            _adiar(r, str(e))
        else:
            _set(r["peca_id"], so_se=NA_FILA, status="falhou", erro=str(e), erro_tipo="outro")
            _log(f"peça {r['peca_id']} falhou: {e}")
    except _Transitorio as e:
        _adiar(r, str(e))
    except ig.SemResposta:
        _adiar(r, "o Instagram não respondeu")


def _preparar_peca(r):
    achadas = _linhas(peca_id=r["peca_id"])
    if not achadas:
        return
    p, fotos, _ = achadas[0]
    legenda = api_externa._legenda(p)
    bloqueio, _av = _avaliar(p, fotos, legenda, r["drop_id"])
    if bloqueio:
        _set(r["peca_id"], so_se=("agendada",), status="pendente", erro=bloqueio, erro_tipo="mudou")
    else:
        _preparar(r, fotos, legenda)


def _publicar_peca(r, perfil):
    achadas = _linhas(peca_id=r["peca_id"])
    if not achadas:
        return
    p, fotos, _ = achadas[0]
    legenda = api_externa._legenda(p)
    if r["tentou_publicar"]:                           # já mandei publicar uma vez e fiquei sem resposta
        v = _conferir(r, p, legenda)
        if v is None:
            raise _Transitorio("não consegui conferir se a tentativa anterior saiu")
        if v is not False:
            return _marcar_publicada(r, p, legenda, r["n_fotos"] or len(fotos), v)
    bloqueio, _av = _avaliar(p, fotos, legenda, r["drop_id"])
    if bloqueio:                                       # vendeu, saiu do drop, ficou sem foto…
        _set(r["peca_id"], so_se=("agendada",), status="pendente", erro=bloqueio, erro_tipo="mudou")
        return
    achado = _no_perfil(perfil, p, legenda)
    if achado:
        return _marcar_publicada(r, p, legenda, len(fotos), achado, aviso="já estava no perfil: não postei de novo")
    cid = _preparar(r, fotos, legenda)
    # a marca vai pro banco ANTES do pedido: se o servidor cair aqui no meio, a volta confere primeiro
    if not _set(r["peca_id"], so_se=("agendada",), status="publicando", tentou_publicar=time.time()):
        return                                         # cancelada nesse meio-tempo
    try:
        media_id = ig.publicar(cid)
    except ig.ErroIG as e:
        if e.tipo != "transitorio" or e.sub == 2207020:      # resposta clara: com certeza não publicou
            _set(r["peca_id"], status="agendada", tentou_publicar=None)
            raise
    except ig.SemResposta:
        pass
    else:
        return _marcar_publicada(r, p, legenda, len(fotos), media_id=media_id)
    # sem resposta clara: pode ter saído. Confere por 1 min antes de pensar em tentar de novo
    r = _linha(r["peca_id"])
    for _ in range(CONFERIR[0]):
        time.sleep(CONFERIR[1])
        v = _conferir(r, p, legenda)
        if v is not None and v is not False:
            return _marcar_publicada(r, p, legenda, len(fotos), v)
    raise _Transitorio("o Instagram não confirmou a publicação")


def _na_fila(lote):
    with conn() as c:
        return rows(c.execute("SELECT t.* FROM postagens t JOIN pecas p ON p.id = t.peca_id "
                              "WHERE t.lote = ? AND t.status = 'agendada' ORDER BY p.num, p.id", (lote,)))


def _publicar_lote(lote):
    faltam = _na_fila(lote)
    if faltam and time.time() - faltam[0]["publicar_em"] > ATRASO_MAX:
        with conn() as c:
            c.execute("UPDATE postagens SET status = 'pendente', erro_tipo = 'atraso', "
                      "erro = 'o servidor estava fora do ar na hora marcada' "
                      "WHERE lote = ? AND status = 'agendada'", (lote,))
        return _fechar(lote)
    try:
        cota = perfil = None
        try:
            cota, perfil = ig.cota(), ig.recentes()
        except ig.ErroIG as e:
            if e.tipo in ig.PARA_O_LOTE:
                raise
        except ig.SemResposta:
            pass                                       # sem conexão: as tentativas de cada peça resolvem
        resta = cota["total"] - cota["usado"] if cota else None
        while faltam:
            for x in faltam:
                if (x["proxima"] or 0) > time.time():
                    continue
                r = _linha(x["peca_id"])
                if not r or r["status"] != "agendada" or r["lote"] != lote:
                    continue                           # cancelada ou apagada enquanto as outras saíam
                if resta is not None and resta <= 0:
                    raise ig.ErroIG("limite", f"limite diário de posts do Instagram ({cota['total']} em 24 h)")
                _com_erro(r, _publicar_peca, perfil)
                depois = _linha(x["peca_id"])
                if resta is not None and depois and depois["status"] == "publicada":
                    resta -= 1
            faltam = _na_fila(lote)
            if faltam:
                espera = min(x["proxima"] or 0 for x in faltam) - time.time()
                time.sleep(max(0.5, min(30, espera)))
    except ig.ErroIG as e:
        _parar_lote(lote, e)
    _fechar(lote)


def _fechar(lote):
    """Fim do lote: resumo, status do drop e push."""
    with conn() as c:
        lt = row(c.execute("SELECT * FROM postagem_lotes WHERE id = ? AND fechado_em IS NULL", (lote,)))
        if not lt:
            return
        rs = rows(c.execute("SELECT t.*, p.nome, p.item, p.num, p.id FROM postagens t "
                            "JOIN pecas p ON p.id = t.peca_id WHERE t.lote = ? ORDER BY p.num", (lote,)))
        ok = [r for r in rs if r["status"] == "publicada"]
        fora = [r for r in rs if r["status"] in ("pendente", "falhou") and r["erro"]]     # sem erro = cancelada
        c.execute("UPDATE postagem_lotes SET fechado_em = datetime('now'), resumo = ? WHERE id = ?",
                  (json.dumps({"publicadas": len(ok), "fora": [[r["peca_id"], r["erro"]] for r in fora]}), lote))
        # o drop vira "publicado" quando a maior parte dele está no ar (o teste com 1 peça não conta)
        no_ar, total = c.execute("SELECT SUM(code IS NOT NULL OR origem = 'scraper' OR id IN "
                                 "(SELECT peca_id FROM postagens WHERE status = 'publicada')), COUNT(*) "
                                 "FROM pecas WHERE drop_id = ?", (lt["drop_id"],)).fetchone()
        if ok and (no_ar or 0) * 2 > (total or 0):
            c.execute("UPDATE drops SET status = 'publicado', data = ? WHERE id = ? AND status != 'publicado'",
                      (datetime.fromtimestamp(lt["publicar_em"]).strftime("%Y-%m-%d"), lt["drop_id"]))
    if not ok and not fora:
        return                                         # foi tudo cancelado
    n = len(ok) + len(fora)
    _log(f"lote {lote} fechado: {len(ok)} de {n}")
    if not fora:
        return _push("Drop no ar", f"{n} de {n} peças publicadas no Instagram.", lt["drop_id"])
    motivos = {}
    for r in fora:
        motivos.setdefault(r["erro"], []).append(_rotulo(r))
    corpo = "Ficou de fora: " + " · ".join(f"{', '.join(v)} ({k})" for k, v in motivos.items())
    if any(r["erro_tipo"] == "limite" for r in fora):
        corpo += ". Reagende no app pra amanhã ou poste na mão."
    _push(f"Drop: {len(ok)} de {n} publicadas", corpo, lt["drop_id"])


def _push(titulo, corpo, drop_id=None):
    try:
        import notify
        notify.enviar(titulo, corpo[:900], {"tipo": "postagem", "drop_id": drop_id})
    except Exception:
        pass


# ───────────────────────────── relógio ─────────────────────────────
_acordar = threading.Event()
_ligado = threading.Lock()
_token_visto = {"t": 0.0}
_avisou_preparo = set()            # lotes que já avisaram falha no preparo (1 push por lote)


def _cuidar_do_token(agora):
    if agora - _token_visto["t"] < 12 * 3600:
        return
    _token_visto["t"] = agora
    if ig.renovar_se_preciso() is False:
        dias = int(((ig.conta()["expira_em"] or agora) - agora) // 86400)
        if dias <= 10:
            _push("Acesso ao Instagram vencendo", f"O token vence em {max(dias, 0)} dias e não dá pra renovar "
                  "sozinho: gere outro no painel da Meta e rode configurar_instagram.py no servidor.")


def passo():
    """Uma volta do relógio. True = fez alguma coisa (vale rodar de novo já)."""
    agora = time.time()
    _cuidar_do_token(agora)
    with conn() as c:
        lote = c.execute("SELECT lote FROM postagens WHERE status = 'agendada' AND publicar_em <= ? "
                         "ORDER BY publicar_em LIMIT 1", (agora,)).fetchone()
        prep = None if lote else row(c.execute(
            "SELECT t.* FROM postagens t JOIN pecas p ON p.id = t.peca_id WHERE t.status = 'agendada' "
            "AND t.publicar_em - ? <= ? AND t.container_id IS NULL AND COALESCE(t.proxima, 0) <= ? "
            "ORDER BY t.publicar_em, p.num LIMIT 1", (PREPARO, agora, agora)))
    if lote:
        _publicar_lote(lote[0])
        return True
    if not prep:
        return False
    try:
        _com_erro(prep, _preparar_peca)
    except ig.ErroIG as e:                             # token vencido, limite: avisa ANTES da hora do drop
        _parar_lote(prep["lote"], e)
        _fechar(prep["lote"])
        return True
    depois = _linha(prep["peca_id"])
    if not _na_fila(prep["lote"]):
        _fechar(prep["lote"])
    elif depois and depois["status"] == "falhou" and prep["lote"] not in _avisou_preparo:
        _avisou_preparo.add(prep["lote"])              # ainda dá tempo de arrumar antes da hora
        _push("Peça com problema no drop", f"{_rotulo(_linhas(peca_id=prep['peca_id'])[0][0])} não vai sair: "
              f"{depois['erro']}. As outras seguem agendadas.", prep["drop_id"])
    return True


def _recuperar():
    """O servidor caiu no meio de um post: volta pra fila COM a marca de "já tentei" (confere antes)."""
    with conn() as c:
        c.execute("UPDATE postagens SET status = 'agendada' WHERE status = 'publicando'")


def _loop():
    _recuperar()
    while True:
        try:
            if passo():
                continue
        except Exception:
            _log(traceback.format_exc())
            time.sleep(30)
        _acordar.wait(5)
        _acordar.clear()


def ligar():
    """Liga o relógio (1x por processo)."""
    if _ligado.acquire(blocking=False):
        threading.Thread(target=_loop, name="postagem", daemon=True).start()
