"""
Leitura do Instagram da loja pela API oficial, sozinha (17/12; hoje de 20 em 20 s, ver abaixo). Tomou o lugar do emulador
na checagem de vendidas; o emulador ficou de reserva (tela Atualizar).

Entre uma volta e outra, a VOLTA RÁPIDA olha de 20 em 20 s a lista de todos os posts (contador de
comentários e legenda, 5 chamadas):
  - contador mudou num post de peça (disponível ou vendida, até a mais velha) → passos 3 e 4 abaixo;
  - legenda mudou (marcou vendida, trocou preço) ou post novo → chama a volta inteira na hora, que aplica.
Com 10 min o direct chegava 6 min depois do "fila", quando a pessoa já tinha puxado conversa (28/12), e a
vendida e o "já vendeu" também demoravam (29/12: "10 minutos é muita coisa"). A volta inteira, que era de
10 em 10 min e virou 5, ficou pro que não tem pressa: reler os comentários dos posts da última semana (o
contador às vezes não muda), fotos originais e números. Webhook de comentário seria na hora, mas a Meta
exige app Live + acesso avançado (revisão) + Página ligada.

Cada volta:
  1. lista os posts; os que MUDARAM de legenda passam pelo mesmo reconciliar da raspagem, e o que isso mudou
     no app (vendida, preço, ligada ao post…) sai num push e fica na tela Histórico
  2. guarda curtidas, comentários e seguidores
  3. lê os comentários novos, monta a FILA de cada peça e avisa por push
  4. com a mensagem automática ligada, manda 1 direct pra quem quis a peça (ou avisa que já vendeu) e
     responde o comentário com "@pessoa mandei dm"
  5. baixa a foto original (1080 px) de peça que ainda está com print

Regras:
  - Só legenda NOVA ou EDITADA mexe na peça. A cada volta, reaplicar tudo desfaria o que foi feito na
    mão no app (marcou vendida antes de editar o post, apagou uma peça…).
  - O Instagram não mostra todo comentário pra API (nem pra quem está deslogado): o contador do post sobe e
    o comentário não vem. A diferença fica em `escondidos`, e quando ela cresce sai um aviso pra abrir o post.
  - Comentário já visto fica guardado mesmo se sumir do post depois.
  - "Fila" aqui é qualquer comentário de quem quer a peça: fila, quero, ainda tem?, minha… (_INTERESSE). O que
    a lista não reconhece vira aviso com o texto, sem direct: ninguém passa batido por usar outra palavra.
  - Direct automático: no máximo 1 por pessoa por peça, só pra comentário feito DEPOIS de ligar e que a loja
    ainda não respondeu. Peça vendida tem texto próprio. Nasce desligado.
  - Sai mesmo se a pessoa já estiver conversando com a loja no direct, e 1 por peça: fica de registro de qual
    peça ela pediu. Ele decidiu isso em 28/12 (uma versão que pulava quem estava conversando durou 1 dia).
  - A Meta só aceita UMA mensagem por comentário até a pessoa responder, então não dá pra mandar o post e o texto
    separados: o link do post vai no fim do texto.
  - "mandei dm" no post só sai depois que o Instagram confirmou o direct, 1x por comentário. Se a resposta falhar,
    o direct continua valendo.
"""
import hashlib
import re
import threading
import time
import traceback
import unicodedata
from datetime import date, datetime

import httpx

import instagram_api as ig
import settings
from db import conn, row, rows

INTERVALO = 5 * 60                 # volta inteira (era 10 min até 29/12)
INTERVALO_DROP = 2 * 60            # nas primeiras horas de um drop a fila anda rápido
JANELA_DROP = 3 * 3600
RELER = 7 * 86400                  # post novo: relê os comentários mesmo com o contador parado
NA_TELA = 45 * 86400               # peça vendida mais velha que isso sai da tela Fila
DM_PRAZO = 6.5 * 86400             # a Meta aceita até 7 dias depois do comentário
RAPIDO = 20                        # volta rápida: comentários + legenda que mudou (ver o topo)
USO_MAX = 50                       # % da cota da Meta: acima disso a rápida para e sobra pra publicar drop
MAX_DM_VOLTA = 20
MAX_DM_FALHAS = 3                  # seguidas: desliga e avisa em vez de insistir
RESP_PRAZO = 86400                 # direct mais velho que isso não ganha mais o "mandei dm"
RESPOSTA_PADRAO = "mandei dm"      # o @ da pessoa entra sozinho na frente
TEXTO_PADRAO = 'Oi! Vi que você entrou na fila da peça "{peca}". Ficou com alguma dúvida sobre ela?'
TEXTO_VENDIDA = 'oii, a peça "{peca}" já foi vendida, mas fica de olho no perfil que sempre tem drop novo!'

SCHEMA = """
CREATE TABLE IF NOT EXISTS insta_posts (
    code          TEXT PRIMARY KEY,
    media_id      TEXT,
    permalink     TEXT,
    publicado_em  REAL,
    legenda_hash  TEXT,                          -- da última legenda aplicada na peça
    curtidas      INTEGER NOT NULL DEFAULT 0,
    comentarios   INTEGER NOT NULL DEFAULT 0,    -- contador do post (inclui resposta da loja)
    lidos_em      REAL,                          -- última leitura dos comentários
    lidos_total   INTEGER,                       -- contador na última leitura
    escondidos    INTEGER NOT NULL DEFAULT 0,    -- contador menos o que a API mostrou
    foto_ok       INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS insta_comentarios (
    id            TEXT PRIMARY KEY,
    code          TEXT NOT NULL,
    usuario       TEXT,
    usuario_id    TEXT,                          -- id da pessoa pro app (o mesmo das conversas do direct)
    texto         TEXT,
    criado_em     REAL,
    fila          INTEGER NOT NULL DEFAULT 0,    -- quer a peça (ver quer_a_peca)
    resposta      TEXT,                          -- o que a loja respondeu no post (NULL = nada ainda)
    sumiu         INTEGER NOT NULL DEFAULT 0,
    dm            TEXT,                          -- enviando | enviada | falhou
    dm_em         REAL,
    dm_erro       TEXT,
    resp          TEXT,                          -- resposta automática no post: enviando | enviada | falhou
    resp_erro     TEXT
);
CREATE INDEX IF NOT EXISTS idx_insta_com_code ON insta_comentarios(code);
CREATE TABLE IF NOT EXISTS insta_dias (dia TEXT PRIMARY KEY, seguidores INTEGER, posts INTEGER);
CREATE TABLE IF NOT EXISTS insta_config (chave TEXT PRIMARY KEY, valor TEXT);
"""


class Recusado(Exception):
    """Pedido que não dá pra atender (o app mostra o texto)."""


def init():
    with conn() as c:
        c.executescript(SCHEMA)
        tem = {r[1] for r in c.execute("PRAGMA table_info(insta_comentarios)")}
        for col in ("resp", "resp_erro", "usuario_id"):
            if col not in tem:
                c.execute(f"ALTER TABLE insta_comentarios ADD COLUMN {col} TEXT")
        # a regra de quem "quer a peça" muda com o tempo: reaplica no que já está guardado
        for i, texto, fila in c.execute("SELECT id, texto, fila FROM insta_comentarios").fetchall():
            if fila != int(quer_a_peca(texto)):
                c.execute("UPDATE insta_comentarios SET fila = ? WHERE id = ?", (1 - fila, i))


def _log(msg):
    print(f"[insta] {msg}", flush=True)


def _cfg(chave, padrao=None):
    with conn() as c:
        r = c.execute("SELECT valor FROM insta_config WHERE chave = ?", (chave,)).fetchone()
    return r[0] if r and r[0] is not None else padrao


def _set_cfg(**kv):
    with conn() as c:
        for k, v in kv.items():
            c.execute("INSERT INTO insta_config (chave, valor) VALUES (?, ?) "
                      "ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor", (k, None if v is None else str(v)))


def _epoch(ts):
    try:
        return datetime.strptime(ts, "%Y-%m-%dT%H:%M:%S%z").timestamp()
    except (TypeError, ValueError):
        return None


def _code(m):
    achou = re.search(r"/(?:p|reel|tv)/([\w-]+)", m.get("permalink") or "")
    return m.get("shortcode") or (achou.group(1) if achou else None)


def _num(m):
    achou = re.search(r"#p(\d+)(?!\d)", m.get("caption") or "", re.I)
    return int(achou.group(1)) if achou else None


def _usuario(x):
    return x.get("username") or (x.get("from") or {}).get("username")


def _da_loja(x):
    return (_usuario(x) or "").lower() == settings.IG_USUARIO


# O que os clientes escrevem quando querem a peça (texto já sem acento, pontuação e emoji).
_FILA = re.compile(r"\bf+i+l+a+s?\b")
_INTERESSE = re.compile("|".join((
    _FILA.pattern,
    r"(?<!nao )(?<!\bn )\b(?:q+u+e+r+o+|k+e+r+o+|qro+|queria+|querendo)\b",
    r"\bvou (?:querer|pegar|levar|comprar|ficar com)\b", r"\beu (?:pego|levo|compro|fico)\b", r"\bfico com (?:ela|ele|essa|esse)\b",
    r"\breserva\b", r"\b(?:separa|guarda|segura)\b.*\bp(?:ra|ro|ara)? (?:mim|eu)\b",
    r"\binteresse\b", r"\binteressad[oa]\b", r"\bme interess\w+", r"\bcomo (?:eu )?(?:faco|compro|compra)\b",
    r"\bdisponive(?:l|is)\b", r"\bainda (?:tem|tens|ta tendo|a venda)\b", r"\btem ainda\b", r"\b(?:ta|esta) a venda\b",
    r"\bme chama\b", r"\b(?:manda|chama)(?: (?:na|no|a|uma|um|ai|la))* (?:dm|direct|msg|mensagem)\b",
    r"^(?:(?:ja|essa|esse|ela|ele|e|eh) )*(?:minha|meu)$", r"^eu+$", r"^(?:quanto|valor|preco)$")))
_PERGUNTA = re.compile(r"\b(?:quanto|valor|preco|vendeu|vendid[ao]|ja foi)\b")      # só com "?" no texto


def _limpo(texto):
    t = unicodedata.normalize("NFD", texto or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", re.sub(r"@[\w.]+", " ", t)).strip()


def quer_a_peca(texto):
    """'Fila', 'FILAAA', 'eu quero', 'ainda tem?', 'minha 😍' → True. 'filadelfia', 'não quero', 'linda' → False."""
    t = _limpo(texto)
    return bool(_INTERESSE.search(t) or "🙋" in (texto or "") or ("?" in (texto or "") and _PERGUNTA.search(t)))


# ───────────────────────────── uma volta ─────────────────────────────
def _sincronizar(posts):
    """Legenda nova ou editada → o mesmo reconciliar da raspagem. Devolve os stats (None = nada mudou)."""
    import scraper
    with conn() as c:
        vistos = {r["code"]: r["legenda_hash"] for r in c.execute("SELECT code, legenda_hash FROM insta_posts")}
        ligados = {r[0] for r in c.execute("SELECT code FROM pecas WHERE code IS NOT NULL")}
        soltas = {r[0] for r in c.execute("SELECT num FROM pecas WHERE code IS NULL AND num IS NOT NULL")}
    mudou, nums = [], set()
    for m in posts:                                     # do mais novo pro mais velho
        m["_hash"] = hashlib.sha256((m.get("caption") or "").encode()).hexdigest()[:24]
        num = _num(m)
        if num is not None:
            if num in nums:
                continue                                # mesma peça postada 2x: só o post mais novo manda
            nums.add(num)
        # peça que já estava no ar sem o link guardado (o #p da legenda é de uma peça sem post)
        religar = m["_code"] not in ligados and num in soltas
        if vistos.get(m["_code"]) != m["_hash"] or religar:
            mudou.append(m)
    if not mudou:
        return None
    with conn() as c:
        antes = c.execute("SELECT COALESCE(MAX(id), 0) FROM peca_eventos").fetchone()[0]
    st = scraper.reconciliar_emulador([{"code": m["_code"], "legenda": m.get("caption") or ""} for m in mudou],
                                      origem="instagram")
    for e in st.get("eventos") or []:
        _log(e)
    with conn() as c:
        st["mudancas"] = rows(c.execute(
            "SELECT e.tipo, e.texto, p.id AS peca_id, p.num, COALESCE(p.nome, p.item) AS nome FROM peca_eventos e "
            "JOIN pecas p ON p.id = e.peca_id WHERE e.id > ? AND e.origem = 'instagram' ORDER BY e.id", (antes,)))
    return st


def _guardar_numeros(posts):
    with conn() as c:
        for m in posts:
            c.execute(
                "INSERT INTO insta_posts (code, media_id, permalink, publicado_em, legenda_hash, curtidas, comentarios) "
                "VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(code) DO UPDATE SET media_id = excluded.media_id, "
                "permalink = excluded.permalink, publicado_em = excluded.publicado_em, "
                "legenda_hash = excluded.legenda_hash, curtidas = excluded.curtidas, comentarios = excluded.comentarios",
                (m["_code"], m["id"], m.get("permalink"), _epoch(m.get("timestamp")), m["_hash"],
                 int(m.get("like_count") or 0), int(m.get("comments_count") or 0)))


def _guardar_dia():
    p = ig.perfil()
    with conn() as c:
        c.execute("INSERT INTO insta_dias (dia, seguidores, posts) VALUES (?, ?, ?) ON CONFLICT(dia) DO UPDATE SET "
                  "seguidores = excluded.seguidores, posts = excluded.posts",
                  (date.today().isoformat(), p.get("followers_count"), p.get("media_count")))


def _fotos(posts):
    """Troca o print pela capa original do post. 1x por post: se depois ele puser outra foto no app, ela
    fica. Não mexe em peça travada nem em capa que já é a foto que ele subiu pro drop (df…)."""
    por_code = {m["_code"]: m for m in posts}
    with conn() as c:
        faltam = rows(c.execute("SELECT p.id, p.code, p.imagem FROM pecas p JOIN insta_posts i ON i.code = p.code "
                                "WHERE i.foto_ok = 0 AND p.so_manual = 0 ORDER BY p.vendida, p.num DESC"))
    n = 0
    for p in faltam:
        m = por_code.get(p["code"])
        if not m:
            continue
        if not (p["imagem"] or "").startswith("df"):
            url = m.get("thumbnail_url") if m.get("media_type") == "VIDEO" else m.get("media_url")
            if not url:
                continue
            try:
                r = httpx.get(url, timeout=40)
            except httpx.HTTPError:
                continue                                # a próxima volta tenta de novo, com link novo
            if r.status_code != 200 or r.content[:2] != b"\xff\xd8":
                continue
            nome = f"ig-{p['code']}.jpg"
            (settings.UPLOADS_DIR / nome).write_bytes(r.content)
            with conn() as c:                           # só se a foto ainda for a mesma de quando comecei
                c.execute("UPDATE pecas SET imagem = ? WHERE id = ? AND imagem IS ?", (nome, p["id"], p["imagem"]))
            n += 1
        with conn() as c:
            c.execute("UPDATE insta_posts SET foto_ok = 1 WHERE code = ?", (p["code"],))
    if n:
        _log(f"{n} fotos originais baixadas")
    return n


def _ler_comentarios(posts, primeira):
    """Lê os comentários dos posts de peça onde algo pode ter mudado. Devolve (comentários novos sem resposta,
    posts com comentário novo que a API não mostrou)."""
    agora, novos, misterio = time.time(), [], []
    with conn() as c:
        estado = {r["code"]: dict(r) for r in c.execute("SELECT * FROM insta_posts")}
        de_peca = {r[0] for r in c.execute("SELECT code FROM pecas WHERE code IS NOT NULL")}
    for m in posts:
        e = estado.get(m["_code"])
        if not e or m["_code"] not in de_peca:
            continue
        total, idade, nunca_li = e["comentarios"], agora - (e["publicado_em"] or 0), e["lidos_em"] is None
        if not total and (nunca_li or not e["lidos_total"]):
            if nunca_li:
                with conn() as c:
                    c.execute("UPDATE insta_posts SET lidos_em = ?, lidos_total = 0 WHERE code = ?", (agora, m["_code"]))
            continue
        if not nunca_li and total == e["lidos_total"] and idade > RELER:
            continue
        lista = sorted(ig.comentarios(e["media_id"]), key=lambda x: (x.get("timestamp") or "", len(x["id"]), x["id"]))
        calado = nunca_li and (primeira or idade > 2 * 86400)       # 1ª leitura de post que já existia não avisa
        visiveis, ids = 0, set()
        with conn() as c:
            for x in lista:
                resp = (x.get("replies") or {}).get("data") or []
                visiveis += 1 + len(resp)
                if _da_loja(x):
                    continue
                ids.add(x["id"])
                da_loja = [r.get("text") or "" for r in resp if _da_loja(r)]
                existe = c.execute("SELECT 1 FROM insta_comentarios WHERE id = ?", (x["id"],)).fetchone()
                fila = quer_a_peca(x.get("text"))
                c.execute("INSERT INTO insta_comentarios (id, code, usuario, usuario_id, texto, criado_em, fila, resposta) "
                          "VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET texto = excluded.texto, "
                          "fila = excluded.fila, resposta = COALESCE(excluded.resposta, resposta), sumiu = 0, "
                          "usuario_id = COALESCE(excluded.usuario_id, usuario_id)",
                          (x["id"], m["_code"], _usuario(x), (x.get("from") or {}).get("id"), x.get("text"),
                           _epoch(x.get("timestamp")), int(fila), da_loja[-1] if da_loja else None))
                if not existe and not calado and not da_loja and (fila or _limpo(x.get("text"))):   # só emoji não avisa
                    novos.append({"id": x["id"], "code": m["_code"], "usuario": _usuario(x),
                                  "texto": (x.get("text") or "").strip(), "fila": fila})
            for (i,) in c.execute("SELECT id FROM insta_comentarios WHERE code = ? AND sumiu = 0",
                                  (m["_code"],)).fetchall():
                if i not in ids:
                    c.execute("UPDATE insta_comentarios SET sumiu = 1 WHERE id = ?", (i,))
            esc, antes = max(0, total - visiveis), e["escondidos"]
            c.execute("UPDATE insta_posts SET lidos_em = ?, lidos_total = ?, escondidos = ? WHERE code = ?",
                      (agora, total, esc, m["_code"]))
        # a resposta da loja a um comentário escondido também não vem: ímpar = alguém ainda sem resposta
        if not calado and esc > antes and (esc % 2 == 1 or esc - antes >= 2):
            misterio.append(m["_code"])
    return novos, misterio


# ───────────────────────────── avisos ─────────────────────────────
def _push(titulo, corpo, dados):
    try:
        import notify
        notify.enviar(titulo, corpo[:900], dados)
    except Exception:
        pass


def _maiuscula(txt):
    return txt[:1].upper() + txt[1:]


def _peca(code):
    with conn() as c:
        p = row(c.execute("SELECT id, nome, item, num, vendida FROM pecas WHERE code = ?", (code,)))
    if p:
        p["rotulo"] = (p["nome"] or p["item"] or "peça").strip() + (f" #p{p['num']}" if p["num"] else "")
    return p


def _avisar(novos, misterio):
    linhas = []
    for n in novos:
        p = _peca(n["code"])
        if p:
            pos = next((x["posicao"] for x in _fila_do_post(n["code"]) if x["id"] == n["id"]), None)
            disse = "" if _FILA.fullmatch(_limpo(n["texto"])) else ': "%s"' % n["texto"][:120]
            linhas.append((p, f"@{n['usuario'] or '?'} " + ("comentou" if not n["fila"] else f"entrou na fila, posição {pos}"
                                                            if pos else "pediu de novo") + disse, n["fila"]))
    if len(linhas) == 1:
        p, txt, fila = linhas[0]
        _push(f"{'Fila' if fila else 'Comentário'}: {p['rotulo']}", txt + (". A peça já está como vendida" if p["vendida"] and fila else ""),
              {"tipo": "fila", "peca_id": p["id"]})
    elif linhas:
        _push(f"{len(linhas)} " + ("entraram na fila" if all(f for _, _, f in linhas) else "comentários novos"),
              " · ".join(f"{p['rotulo']}: {t}" for p, t, _ in linhas), {"tipo": "fila"})
    for code in misterio:
        p = _peca(code)
        if p:
            _push(f"Comentário novo: {p['rotulo']}", "O Instagram não mostrou quem foi. Abra o post pra ver.",
                  {"tipo": "fila", "peca_id": p["id"]})


# O que a checagem mudou no app. (singular, plural); o título do push de 1 peça usa o singular com maiúscula.
_MUDOU = {"VENDIDA": ("vendida", "vendidas"), "CONFERIR": ("venda pra conferir", "pra conferir"),
          "NOVA": ("peça nova", "novas"), "ATUALIZADA": ("atualizada", "atualizadas"),
          "RELACIONADA": ("ligada ao post", "ligadas ao post")}
_CAMPOS = (("nome:", "nome"), ("tam ", "tamanho "), ("larg ", "largura "), ("comp ", "comprimento "),
           ("cond ", "condição "))


def _sem_emoji(s):
    s = "".join(ch for ch in (s or "") if unicodedata.category(ch) not in ("So", "Sk", "Cs", "Co") and ch not in "\ufe0f\u200d")
    return re.sub(r"\s+", " ", s).strip()


def _detalhe(texto, so_principal=False):
    """'preço R$ 30 → R$ 25  ·  tam — → m' → 'preço R$ 30 → R$ 25, tamanho — → m'. Tira o trecho da legenda
    («| ❌VENDIDO❌») e emoji. so_principal: só preço e nome (o resto é medida que a peça ganhou do post)."""
    partes = []
    for p in (texto or "").split("  ·  "):
        p = _sem_emoji(re.sub(r":?\s*«[^»]*»", "", p))
        for curto, longo in _CAMPOS:
            if p.startswith(curto):
                p = longo + p[len(curto):]
        if p and (not so_principal or p.startswith(("preço", "nome"))):
            partes.append(p)
    return ", ".join(partes)


def _avisar_mudancas(ms):
    ms = [m for m in ms if m["tipo"] in _MUDOU]
    if not ms:
        return
    rot = lambda m: (_sem_emoji(m["nome"]) or "peça") + (f" #p{m['num']}" if m["num"] else "")
    det = lambda m: _detalhe(m["texto"], so_principal=m["tipo"] == "RELACIONADA")
    if len(ms) == 1:
        m = ms[0]
        det = det(m)
        corpo = {"VENDIDA": "Marcada como vendida no app" + (f" ({det})" if det else ""),
                 "CONFERIR": f"Peça travada: {det or 'o post diz vendido'}. Confira na mão",
                 "NOVA": "Veio de um post que não estava no app" + (f" ({det})" if det else ""),
                 "ATUALIZADA": f"Mudou no post: {det}" if det else "Atualizada pelo post",
                 "RELACIONADA": "O post ficou ligado à peça do app" + (f" ({det})" if det else "")}[m["tipo"]]
        _push(f"{_maiuscula(_MUDOU[m['tipo']][0])}: {rot(m)}", corpo + ".", {"tipo": "mudancas", "peca_id": m["peca_id"]})
        return
    conta = {}
    for m in ms:
        conta[m["tipo"]] = conta.get(m["tipo"], 0) + 1
    titulo = ", ".join(f"{n} {_MUDOU[k][n > 1] if k != 'NOVA' or n > 1 else 'nova'}"
                       for k, n in sorted(conta.items(), key=lambda kv: list(_MUDOU).index(kv[0])))
    linhas = [f"{rot(m)}: {_MUDOU[m['tipo']][0]}" + (f" ({det(m)})" if det(m) else "")
              for m in sorted(ms, key=lambda m: list(_MUDOU).index(m["tipo"]))]
    _push(f"Instagram: {titulo}", " · ".join(linhas), {"tipo": "mudancas"})


def mudancas(dias=45):
    """A tela Histórico: o que veio do Instagram pras peças (checagem automática e raspagem), mais novo primeiro."""
    with conn() as c:
        evs = rows(c.execute(
            "SELECT e.id, e.criado_em, e.tipo, e.texto, e.origem, p.id AS peca_id, p.num, COALESCE(p.nome, p.item) AS nome, "
            "p.vendida, p.imagem, p.imagem_url FROM peca_eventos e JOIN pecas p ON p.id = e.peca_id "
            "WHERE e.origem IN ('instagram', 'scraper') AND e.criado_em >= datetime('now', ?) "
            "ORDER BY e.id DESC LIMIT 300", (f"-{int(dias)} days",)))
    for e in evs:
        imagem = e.pop("imagem")
        e["imagem_url"] = f"/uploads/{imagem}" if imagem else e["imagem_url"]
        e["vendida"] = bool(e["vendida"])
        e["texto"] = _detalhe(e["texto"])
    return {"mudancas": evs, "situacao": situacao()}


# ───────────────────────────── direct automático ─────────────────────────────
def _marcar_dm(i, estado, erro=None):
    with conn() as c:
        c.execute("UPDATE insta_comentarios SET dm = ?, dm_em = ?, dm_erro = ? WHERE id = ?", (estado, time.time(), erro, i))


def _desligar_dm(motivo):
    _set_cfg(dm_ligada="0", dm_problema=motivo)
    _log(f"mensagem automática desligada: {motivo}")
    _push("Mensagem automática desligada", f"{_maiuscula(motivo)}. Veja na tela da Fila.", {"tipo": "fila"})


def _texto_dm(x, textos):
    txt = textos[bool(x["vendida"])].replace("{peca}", (x["nome"] or x["item"] or "peça").strip())
    return txt if x["vendida"] else f"{txt}\n\n{_link(x)}"


def _mandar_dms():
    """1 direct por pessoa por peça, pra quem quis a peça depois que a chave foi ligada."""
    if _cfg("dm_ligada") != "1":
        return 0
    desde = max(float(_cfg("dm_desde") or 0), time.time() - DM_PRAZO)
    textos = (_cfg("dm_texto") or TEXTO_PADRAO, _cfg("dm_texto_vendida") or TEXTO_VENDIDA)
    with conn() as c:
        alvo = rows(c.execute(
            "SELECT x.id, x.usuario, x.code, p.nome, p.item, p.vendida, i.permalink FROM insta_comentarios x "
            "JOIN pecas p ON p.code = x.code JOIN insta_posts i ON i.code = x.code "
            "WHERE x.fila = 1 AND x.dm IS NULL AND x.resposta IS NULL AND x.sumiu = 0 AND x.criado_em >= ? "
            "AND NOT EXISTS (SELECT 1 FROM insta_comentarios y WHERE y.code = x.code "
            "AND y.usuario = x.usuario AND y.id != x.id AND y.dm IS NOT NULL) ORDER BY x.criado_em LIMIT ?",
            (desde, MAX_DM_VOLTA)))
    n, feitos = 0, set()
    for x in alvo:
        if (x["usuario"], x["code"]) in feitos:
            continue
        feitos.add((x["usuario"], x["code"]))
        _marcar_dm(x["id"], "enviando")                 # ANTES do pedido: caiu no meio, não manda de novo
        try:
            ig.mensagem_privada(x["id"], _texto_dm(x, textos))
        except ig.SemResposta:
            _marcar_dm(x["id"], "falhou", "o Instagram não respondeu: pode ter ido, confira no direct")
        except ig.ErroIG as e:
            _log(f"direct não foi: {e} (code {e.code}, sub {e.sub})")
            if e.tipo in ("limite", "transitorio"):     # resposta clara de que não foi: fica pra próxima volta
                _marcar_dm(x["id"], None)
                if e.tipo == "limite":
                    return n
                continue
            motivo = "o Instagram recusou essa mensagem" if e.code in (10, 200) else str(e)
            _marcar_dm(x["id"], "falhou", motivo)
            falhas = int(_cfg("dm_falhas") or 0) + 1
            _set_cfg(dm_falhas=falhas)
            if e.tipo == "restrita" or e.code in (102, 190) or falhas >= MAX_DM_FALHAS:
                _desligar_dm(str(e) if e.tipo == "restrita" or e.code in (102, 190)
                             else f"o Instagram recusou {falhas} mensagens seguidas")
                return n
        else:
            _marcar_dm(x["id"], "enviada")
            _set_cfg(dm_falhas=0)
            n += 1
    return n


def _marcar_resp(i, estado, erro=None, texto=None):
    with conn() as c:
        c.execute("UPDATE insta_comentarios SET resp = ?, resp_erro = ?, resposta = COALESCE(?, resposta) WHERE id = ?",
                  (estado, erro, texto, i))


def _responder():
    """"@pessoa mandei dm" no post, pra quem o direct já saiu."""
    if _cfg("resp_ligada", "1") != "1":
        return 0
    with conn() as c:
        alvo = rows(c.execute("SELECT id, usuario FROM insta_comentarios WHERE dm = 'enviada' AND dm_em >= ? "
                              "AND resp IS NULL AND resposta IS NULL AND sumiu = 0 ORDER BY dm_em",
                              (time.time() - RESP_PRAZO,)))
    n = 0
    for x in alvo:
        texto = (f"@{x['usuario']} " if x["usuario"] else "") + (_cfg("resp_texto") or RESPOSTA_PADRAO)
        _marcar_resp(x["id"], "enviando")               # ANTES do pedido, igual ao direct: nunca responde 2x
        try:
            ig.responder_comentario(x["id"], texto)
        except ig.SemResposta:
            _marcar_resp(x["id"], "falhou", "o Instagram não respondeu: pode ter ido, confira no post")
        except ig.ErroIG as e:
            _log(f"resposta no post não foi: {e} (code {e.code}, sub {e.sub})")
            if e.tipo in ("limite", "transitorio"):
                _marcar_resp(x["id"], None)
                if e.tipo == "limite":
                    return n
                continue
            _marcar_resp(x["id"], "falhou", str(e))
            falhas = int(_cfg("resp_falhas") or 0) + 1
            _set_cfg(resp_falhas=falhas)
            if e.tipo == "restrita" or falhas >= MAX_DM_FALHAS:
                motivo = str(e) if e.tipo == "restrita" else f"o Instagram recusou {falhas} respostas seguidas"
                _set_cfg(resp_ligada="0", resp_problema=motivo)
                _push("Resposta no comentário desligada", f"{_maiuscula(motivo)}. O direct continua saindo.", {"tipo": "fila"})
                return n
        else:
            _marcar_resp(x["id"], "enviada", texto=texto)
            _set_cfg(resp_falhas=0)
            n += 1
    return n


def configurar_dm(ligada=None, texto=None, texto_vendida=None, responder=None, texto_resposta=None):
    novos = {k: str(v).strip() for k, v in (("dm_texto", texto), ("dm_texto_vendida", texto_vendida)) if v is not None}
    if any(not 5 <= len(v) <= 800 for v in novos.values()):
        raise Recusado("A mensagem precisa ter entre 5 e 800 caracteres.")
    if texto_resposta is not None:
        novos["resp_texto"] = str(texto_resposta).strip()
        if not 2 <= len(novos["resp_texto"]) <= 200:
            raise Recusado("A resposta no comentário precisa ter entre 2 e 200 caracteres.")
    if responder is not None:
        novos.update(resp_ligada=int(bool(responder)), resp_falhas=0, resp_problema=None)
    _set_cfg(**novos)
    if ligada and _cfg("dm_ligada") != "1":
        try:
            liberada = ig.dm_liberada()
        except (ig.ErroIG, ig.SemResposta):
            raise Recusado("Não consegui falar com o Instagram. Tente de novo.")
        if not liberada:
            raise Recusado("Sua conta ainda não deixa outros apps mexerem no direct. Libere no Instagram e tente de novo.")
        _set_cfg(dm_ligada="1", dm_desde=time.time(), dm_falhas=0, dm_problema=None)   # quem já comentou não recebe
    elif ligada is not None and not ligada:
        _set_cfg(dm_ligada="0", dm_problema=None)
    return config_dm()


def config_dm():
    with conn() as c:
        n = c.execute("SELECT COUNT(*) FROM insta_comentarios WHERE dm = 'enviada'").fetchone()[0]
    return {"ligada": _cfg("dm_ligada") == "1", "texto": _cfg("dm_texto") or TEXTO_PADRAO, "padrao": TEXTO_PADRAO,
            "texto_vendida": _cfg("dm_texto_vendida") or TEXTO_VENDIDA, "padrao_vendida": TEXTO_VENDIDA,
            "problema": _cfg("dm_problema"), "enviadas": n,
            "responder": _cfg("resp_ligada", "1") == "1", "texto_resposta": _cfg("resp_texto") or RESPOSTA_PADRAO,
            "padrao_resposta": RESPOSTA_PADRAO, "problema_resposta": _cfg("resp_problema")}


# ───────────────────────────── consulta do app ─────────────────────────────
def _fila_do_post(code, coms=None):
    """Comentários do post em ordem de chegada. Quem pediu fila ganha a posição (1 por pessoa)."""
    if coms is None:
        with conn() as c:
            coms = rows(c.execute("SELECT * FROM insta_comentarios WHERE code = ? ORDER BY criado_em, id", (code,)))
    out, vistos = [], set()
    for x in coms:
        pos = None
        if x["fila"] and (x["usuario"] or x["id"]) not in vistos:
            vistos.add(x["usuario"] or x["id"])
            pos = len(vistos)
        out.append({"id": x["id"], "usuario": x["usuario"], "texto": x["texto"], "criado_em": x["criado_em"],
                    "fila": bool(x["fila"]), "posicao": pos, "resposta": x["resposta"], "sumiu": bool(x["sumiu"]),
                    "dm": x["dm"], "dm_erro": x["dm_erro"], "resp": x["resp"], "resp_erro": x["resp_erro"]})
    return out


def _dias(de, ate):
    try:
        return max(0, (date.fromisoformat(ate[:10]) - date.fromisoformat(de[:10])).days)
    except (TypeError, ValueError):
        return None


def _dias_ate_vender(p):
    """None quando a data da venda é chute: o preenchimento das vendas antigas copiou a data do post."""
    if not p.get("vendida") or (p.get("venda_estimada")
                                and (p.get("vendida_em") or "")[:10] == (p.get("postado_em") or "")[:10]):
        return None
    return _dias(p.get("postado_em"), p.get("vendida_em"))


def _link(p):
    return p["permalink"] or f"https://www.instagram.com/p/{p['code']}/"


def da_peca(peca_id):
    """O que o Instagram diz da peça: números, fila e comentários. {"post": None} = peça sem post."""
    with conn() as c:
        p = row(c.execute("SELECT * FROM pecas WHERE id = ?", (peca_id,)))
        i = row(c.execute("SELECT * FROM insta_posts WHERE code = ?", (p["code"],))) if p and p["code"] else None
    if not i:
        return {"post": None}
    return {"post": {"permalink": _link(i), "curtidas": i["curtidas"], "comentarios": i["comentarios"],
                     "escondidos": i["escondidos"], "publicado_em": i["publicado_em"],
                     "dias_ate_vender": _dias_ate_vender(p), "lista": _fila_do_post(i["code"])}}


def resumo_por_peca():
    """{peca_id: nº de pessoas na fila} — a etiqueta na lista de peças."""
    with conn() as c:
        return {r[0]: r[1] for r in c.execute(
            "SELECT p.id, COUNT(DISTINCT x.usuario) FROM insta_comentarios x JOIN pecas p ON p.code = x.code "
            "WHERE x.fila = 1 GROUP BY p.id")}


def fila():
    """A tela Fila: peças com alguém na fila (ou com comentário escondido sem resposta). Primeiro as que
    esperam resposta; dentro disso, o movimento mais novo primeiro."""
    agora = time.time()
    with conn() as c:
        ps = rows(c.execute("SELECT p.id, p.nome, p.item, p.num, p.vendida, p.venda, p.imagem, p.imagem_url, "
                            "i.code, i.permalink, i.publicado_em, i.escondidos "
                            "FROM pecas p JOIN insta_posts i ON i.code = p.code WHERE i.escondidos > 0 "
                            "OR EXISTS (SELECT 1 FROM insta_comentarios x WHERE x.code = p.code AND x.fila = 1)"))
        coms = {}
        for x in rows(c.execute("SELECT * FROM insta_comentarios ORDER BY criado_em, id")):
            coms.setdefault(x["code"], []).append(x)
    itens = []
    for p in ps:
        lista = [x for x in _fila_do_post(p["code"], coms.get(p["code"], [])) if x["fila"]]
        ultimo = max([x["criado_em"] or 0 for x in lista] or [p["publicado_em"] or 0])
        velho = agora - max(ultimo, p["publicado_em"] or 0) > NA_TELA
        # comentário escondido só interessa em post recente de peça à venda; vendida antiga sai da tela
        if (p["vendida"] and velho) or (not lista and (p["vendida"] or velho)):
            continue
        esperando = 0 if p["vendida"] else sum(
            1 for x in lista if x["posicao"] and not x["resposta"] and not x["sumiu"])
        itens.append({
            "peca_id": p["id"], "nome": p["nome"] or p["item"], "num": p["num"], "vendida": bool(p["vendida"]),
            "venda": p["venda"], "imagem_url": f"/uploads/{p['imagem']}" if p["imagem"] else p["imagem_url"],
            "permalink": _link(p), "escondidos": p["escondidos"], "fila": lista, "esperando": esperando,
            "ultimo": ultimo})
    itens.sort(key=lambda x: (x["vendida"], x["esperando"] == 0, -x["ultimo"]))
    return {"pecas": itens, "esperando": sum(x["esperando"] for x in itens), "dm": config_dm(), "situacao": situacao()}


def _media(v):
    return round(sum(v) / len(v), 1) if v else None


def _mediana(v):
    v, m = sorted(v), len(v) // 2
    return None if not v else v[m] if len(v) % 2 else (v[m - 1] + v[m]) / 2


def numeros():
    """Pro dashboard: seguidores e o que rende mais por categoria (curtidas, preço, tempo até vender)."""
    with conn() as c:
        ps = rows(c.execute("SELECT p.*, i.curtidas, i.comentarios, i.permalink FROM pecas p "
                            "JOIN insta_posts i ON i.code = p.code"))
        dias = rows(c.execute("SELECT * FROM insta_dias WHERE seguidores IS NOT NULL ORDER BY dia"))
        filas = {r[0]: r[1] for r in c.execute("SELECT code, COUNT(DISTINCT usuario) FROM insta_comentarios "
                                               "WHERE fila = 1 GROUP BY code")}
    if not ps:
        return {"numeros": None}
    grupos = {}
    for p in ps:
        p["dias"] = _dias_ate_vender(p)
        grupos.setdefault((p["item"] or "").strip().lower() or "sem categoria", []).append(p)
    cats = []
    for k, g in grupos.items():
        if len(g) < 3:                                  # 1 ou 2 peças não dizem nada sobre a categoria
            continue
        com_data = [x["dias"] for x in g if x["dias"] is not None]
        cats.append({"item": k, "pecas": len(g), "curtidas": _media([x["curtidas"] for x in g]),
                     "fila": sum(filas.get(x["code"], 0) for x in g),
                     "vendidas_pct": round(100 * sum(1 for x in g if x["vendida"]) / len(g)),
                     "preco": _media([x["venda"] for x in g if x["venda"]]),
                     "dias": _mediana(com_data) if len(com_data) >= 3 else None})
    cats.sort(key=lambda x: -(x["curtidas"] or 0))
    atual = dias[-1] if dias else None
    antes = next((d for d in dias[:-1] if _dias(d["dia"], atual["dia"]) <= 30), None)
    return {"numeros": {
        "seguidores": atual["seguidores"] if atual else None,
        "seguidores_dif": atual["seguidores"] - antes["seguidores"] if antes else None,
        "seguidores_desde": antes["dia"] if antes else None,
        "curtidas_media": _media([x["curtidas"] for x in ps]), "categorias": cats,
        "mais_curtidas": [{"peca_id": x["id"], "nome": x["nome"] or x["item"], "num": x["num"],
                           "curtidas": x["curtidas"], "fila": filas.get(x["code"], 0), "vendida": bool(x["vendida"]),
                           "dias": x["dias"], "permalink": _link(x)}
                          for x in sorted(ps, key=lambda x: -x["curtidas"])[:5]]}}


def situacao():
    return {"conectado": ig.conectado(), "rodando": _rodando.locked(), "ultima": float(_cfg("ultima") or 0) or None,
            "erro": _cfg("erro"), "intervalo_min": INTERVALO // 60, "rapido_s": RAPIDO, "ultima_rapida": _rapida_ultima[0] or None,
            "agora": time.time()}


# ───────────────────────────── relógio ─────────────────────────────
_rodando = threading.Lock()
_acordar = threading.Event()
_ligado = threading.Lock()


def _volta():
    primeira = not _cfg("ultima")
    posts = ig.todos_os_posts()
    for m in posts:
        m["_code"] = _code(m)
    posts = sorted((m for m in posts if m["_code"]), key=lambda m: m.get("timestamp") or "", reverse=True)
    with conn() as c:
        antes = c.execute("SELECT COUNT(*) FROM insta_posts").fetchone()[0]
    if len(posts) < antes / 2:                          # veio lista pela metade: não tira conclusão dela
        raise ig.SemResposta("lista incompleta")
    st = _sincronizar(posts)
    _guardar_numeros(posts)
    _guardar_dia()
    _avisar(*_ler_comentarios(posts, primeira))
    _mandar_dms()
    _responder()
    _fotos(posts)
    if st and not primeira:
        _avisar_mudancas(st.get("mudancas") or [])
    _set_cfg(ultima=time.time(), erro=None, erro_avisado=None)


def volta():
    """Uma checagem completa. False = já tinha uma rodando."""
    if not _rodando.acquire(blocking=False):
        return False
    try:
        if ig.conectado():
            _volta()
    except ig.ErroIG as e:
        _set_cfg(erro=str(e))
        _log(f"não deu: {e}")
        # acesso recusado: avisa 1x por dia, mesmo sem drop agendado
        if e.tipo == "token" and time.time() - float(_cfg("erro_avisado") or 0) > 86400:
            _set_cfg(erro_avisado=time.time())
            _push("Instagram desconectado", f"{_maiuscula(str(e))}. Até resolver, a fila e as vendidas não "
                  "atualizam e os drops não saem.", {"tipo": "fila"})
    except ig.SemResposta:
        _set_cfg(erro="o Instagram não respondeu na última tentativa")
    finally:
        _rodando.release()
    return True


def _volta_rapida():
    """Lê os comentários dos posts de peça cujo contador mudou (todas, até a mais velha) e manda o direct.
    Post que a volta inteira ainda não conhece (drop que acabou de sair) ou legenda que mudou (vendida, preço):
    chama ela, que liga o post à peça e aplica a legenda. No máximo 1x por minuto: se a volta inteira der erro,
    não fica chamando ela de 20 em 20 s."""
    posts = ig.contagens()
    with conn() as c:
        estado = {r["code"]: dict(r) for r in c.execute(
            "SELECT code, comentarios, lidos_total, legenda_hash FROM insta_posts")}
        de_peca = {r[0] for r in c.execute("SELECT code FROM pecas WHERE code IS NOT NULL")}
    if len(posts) < len(estado) / 2:                    # lista pela metade: não tira conclusão dela
        return
    mudou, chamar = [], False
    for m in posts:
        m["_code"] = _code(m)
        if not m["_code"]:
            continue
        e = estado.get(m["_code"])
        if not e or hashlib.sha256((m.get("caption") or "").encode()).hexdigest()[:24] != e["legenda_hash"]:
            chamar = True                               # mesmo hash da _sincronizar
            continue
        n = int(m.get("comments_count") or 0)
        if m["_code"] in de_peca and e["lidos_total"] is not None and n != e["lidos_total"]:
            mudou.append(m)
    if chamar and time.time() - _inteira_em[0] >= 60:
        _acordar.set()
        return
    if mudou:
        with conn() as c:                               # só o contador: a legenda (legenda_hash) é da volta inteira
            for m in mudou:
                c.execute("UPDATE insta_posts SET comentarios = ?, curtidas = ? WHERE code = ?",
                          (int(m.get("comments_count") or 0), int(m.get("like_count") or 0), m["_code"]))
        _avisar(*_ler_comentarios(mudou, False))
    _mandar_dms()
    _responder()


_rapida_pausa = [0.0]
_rapida_ultima = [0.0]                                  # só em memória: some no restart, a volta inteira não
_inteira_em = [0.0]                                     # quando a última volta inteira começou (dando certo ou não)


def volta_rapida():
    """False = não rodou (volta inteira em andamento, Instagram desligado ou cota alta)."""
    if time.time() < _rapida_pausa[0] or not _rodando.acquire(blocking=False):
        return False
    try:
        if not ig.conectado():
            return False
        if ig.uso() >= USO_MAX:
            _log(f"volta rápida esperando: {ig.uso():.0f}% da cota da Meta usado")
            _rapida_pausa[0] = time.time() + 15 * 60
            return False
        _volta_rapida()
        _rapida_ultima[0] = time.time()
    except ig.ErroIG as e:                              # quem avisa erro no app é a volta inteira
        _log(f"volta rápida não deu: {e}")
        if e.tipo in ("limite", "token", "restrita"):
            _rapida_pausa[0] = time.time() + 15 * 60
    except ig.SemResposta:
        pass
    finally:
        _rodando.release()
    return True


def conferir_agora():
    if not ig.conectado():
        raise Recusado("O Instagram não está conectado no servidor.")
    _acordar.set()
    return situacao()


def _espera():
    agora = time.time()
    with conn() as c:
        novo = c.execute("SELECT MAX(i.publicado_em) FROM insta_posts i JOIN pecas p ON p.code = i.code").fetchone()[0]
        perto = c.execute("SELECT 1 FROM postagens WHERE status IN ('agendada', 'publicando') AND publicar_em < ?",
                          (agora + INTERVALO,)).fetchone()
    return INTERVALO_DROP if perto or (novo and agora - novo < JANELA_DROP) else INTERVALO


def _loop():
    time.sleep(20)                                      # deixa o servidor subir primeiro
    proxima = 0.0                                       # hora da próxima volta inteira
    while True:
        _acordar.clear()
        try:
            if time.time() >= proxima:
                proxima = time.time() + INTERVALO       # se der erro no meio, tenta de novo no tempo normal
                _inteira_em[0] = time.time()
                volta()
                proxima = time.time() + _espera()
            else:
                volta_rapida()
        except Exception:
            _log(traceback.format_exc())
        if _acordar.wait(max(1.0, min(RAPIDO, proxima - time.time()))):
            proxima = 0.0                               # "conferir agora", post novo ou legenda mudou: volta inteira já


def ligar():
    """Liga o relógio (1x por processo)."""
    if _ligado.acquire(blocking=False):
        threading.Thread(target=_loop, name="insta-leitura", daemon=True).start()
