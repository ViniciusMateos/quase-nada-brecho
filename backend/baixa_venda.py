"""
Baixa de venda no Instagram (24/12/2026): marcou a peça como vendida no app → o robô faz no Instagram o que o
Vinicius fazia na mão:
  1. legenda do post → "| ❌VENDIDO❌", o nome desce uma linha e sai a linha do preço
  2. story de vendido → repost do post (o card mostra a legenda nova) + fundo laranja + fileira de ❌
  3. destaque "disponíveis" → tira o story da peça

A API oficial não edita legenda nem mexe em destaque, então quem faz é o app de verdade, no emulador só da loja
(bot "baixa-venda" do backend dos Bots → agente do PC → quase-nada-bots-device/bots/baixa_venda). Aqui:
  - a legenda nova sai da legenda ATUAL do post (lida pela API), do jeito que ele escreve: VENDIDA pra peça no
    feminino (jaqueta, calça), VENDIDO no masculino; o resto da legenda fica igual
  - espera ESPERA segundos antes de mandar (desmarcou a venda nesse meio-tempo = cancela)
  - o PC devolve o resultado de cada etapa (POST /brecho/baixas/{id}/resultado); a legenda é conferida pela API
  - 1 push no fim com o que deu e o que faltou; o histórico da peça ganha um evento BAIXA

Não entra: peça travada (conjunto: ele decide na mão), peça sem post, venda que não veio do app (se ele editou o
post na mão, a checagem automática já marca e ele já fez o resto).
"""
import json
import re
import threading
import time
import traceback
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

import settings
from db import conn, row, rows

ESPERA = 60                         # s entre marcar vendida e mandar pro robô (dá pra desfazer)
BOT = "baixa-venda"
PASSOS = ("legenda", "story", "destaque")
DESTAQUE = "disponíveis"
TERMINAIS = {"finalizado", "erro", "parado", "sem_sessao"}
SEM_RESULTADO = 120                 # run dos Bots terminou e o resultado não veio em 2 min → falhou
AVISAR_FILA = 20 * 60               # parada esperando o PC: avisa 1x
DESISTIR = 24 * 3600
OK = ("ok", "ja_estava", "nao_estava", "simulado")

SCHEMA = """
CREATE TABLE IF NOT EXISTS baixas (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    peca_id       INTEGER NOT NULL,
    code          TEXT,
    status        TEXT NOT NULL,          -- agendada | enviada | feita | parcial | falhou | cancelada
    passos        TEXT NOT NULL,          -- JSON: as etapas pedidas
    etapas        TEXT,                   -- JSON: resultado de cada etapa
    criado_em     REAL NOT NULL,
    sair_em       REAL NOT NULL,          -- quando vai pro robô
    enviada_em    REAL,
    atualizado_em REAL,
    legenda_nova  TEXT,
    bots_id       TEXT,
    erro          TEXT,
    avisou_fila   INTEGER NOT NULL DEFAULT 0,
    terminou_em   REAL                    -- quando a run dos Bots apareceu terminada (sem resultado ainda)
);
CREATE INDEX IF NOT EXISTS idx_baixas_peca ON baixas(peca_id);
"""

# palavras do nome que levam VENDIDA mesmo sem terminar em "a" (tirado das legendas dele)
_FEM = {"polo", "cropped", "mule", "bag", "legging", "leggings"}
_MASC_A = {"pijama", "puma"}


class Recusado(Exception):
    """Pedido que não dá pra atender (o app mostra o texto)."""


def _log(msg):
    print(f"[baixa] {msg}", flush=True)


def init():
    with conn() as c:
        c.executescript(SCHEMA)


# ───────────────────────────── legenda ─────────────────────────────
def _norm(s):
    s = unicodedata.normalize("NFKD", str(s or ""))
    return " ".join("".join(ch for ch in s if not unicodedata.combining(ch)).lower().split())


def genero(nome):
    """'A' (VENDIDA) ou 'O' (VENDIDO), pela 1ª palavra do nome da peça."""
    p = (_norm(nome).split() or [""])[0]
    if p in _FEM or (p.endswith("a") and p not in _MASC_A):
        return "A"
    return "O"


def ja_vendida(legenda):
    return bool(re.search(r"❌\s*vendid", legenda or "", re.I))


def legenda_vendida(legenda):
    """Legenda do post → a de vendido, como ele faz: "| nome" vira "| ❌VENDIDO❌", linha em branco, "nome";
    sai a linha do preço; o resto fica igual. None = já estava vendida (ou legenda vazia)."""
    if not (legenda or "").strip() or ja_vendida(legenda):
        return None
    linhas = [ln for ln in legenda.split("\n") if not re.match(r"\s*R\$", ln)]
    i = next(k for k, ln in enumerate(linhas) if ln.strip())
    nome = re.sub(r"^\s*\|\s*", "", linhas[i]).rstrip()
    novo = linhas[:i] + [f"| ❌VENDID{genero(nome)}❌", "", nome] + linhas[i + 1:]
    return re.sub(r"\n[ \t]*\n(?:[ \t]*\n)+", "\n\n", "\n".join(novo))


# ───────────────────────────── banco / config ─────────────────────────────
def _cfg(chave, padrao=None):
    with conn() as c:
        r = c.execute("SELECT valor FROM insta_config WHERE chave = ?", (chave,)).fetchone()
    return r[0] if r and r[0] is not None else padrao


def ligada():
    return _cfg("baixa_ligada", "0") == "1"


def configurar(ligar):
    with conn() as c:
        c.execute("INSERT INTO insta_config (chave, valor) VALUES ('baixa_ligada', ?) "
                  "ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor", ("1" if ligar else "0",))
    return config()


def config():
    return {"ligada": ligada(), "espera_s": ESPERA, "destaque": DESTAQUE}


def _dict(b):
    if not b:
        return None
    d = dict(b)
    d["passos"] = json.loads(d.get("passos") or "[]")
    d["etapas"] = json.loads(d["etapas"]) if d.get("etapas") else {}
    return d


def _ultima(c, peca_id):
    return _dict(row(c.execute("SELECT * FROM baixas WHERE peca_id = ? ORDER BY id DESC LIMIT 1", (peca_id,))))


def _atualizar(c, bid, **campos):
    campos["atualizado_em"] = time.time()
    for k in ("etapas", "passos"):
        if k in campos and not isinstance(campos[k], str):
            campos[k] = json.dumps(campos[k], ensure_ascii=False)
    sets = ", ".join(f"{k} = :{k}" for k in campos)
    c.execute(f"UPDATE baixas SET {sets} WHERE id = :id", {**campos, "id": bid})


def _motivo_sem_baixa(p):
    if not p:
        return "peça não encontrada"
    if not p.get("code"):
        return "a peça não tem post no Instagram"
    if p.get("so_manual"):
        return "peça travada (conjunto): a baixa fica com você"
    return None


# ───────────────────────────── do app ─────────────────────────────
def agendar(peca_id, passos=PASSOS, espera=ESPERA):
    """Marcou vendida no app. Agenda a baixa (se ligada e se a peça pode). Devolve o estado ou None."""
    import pecas
    if not ligada():
        return None
    p = pecas.obter(peca_id)
    if _motivo_sem_baixa(p):
        return None
    agora = time.time()
    with conn() as c:
        ult = _ultima(c, peca_id)
        if ult and ult["status"] in ("agendada", "enviada", "feita"):
            return estado(peca_id)          # já tem (vendeu, desmarcou e marcou de novo depois de feita)
        c.execute("INSERT INTO baixas (peca_id, code, status, passos, criado_em, sair_em) VALUES (?, ?, 'agendada', ?, ?, ?)",
                  (peca_id, p["code"], json.dumps(list(passos)), agora, agora + espera))
    _acordar.set()
    return estado(peca_id)


def cancelar(peca_id):
    """Desmarcou a venda (ou tocou em cancelar). Só dá antes do robô começar."""
    with conn() as c:
        ult = _ultima(c, peca_id)
        if not ult or ult["status"] not in ("agendada", "enviada"):
            return estado(peca_id)
        if ult["status"] == "enviada":
            st = _status_run(ult["bots_id"])
            if st not in (None, "iniciando"):           # "iniciando" = na fila do agente, ainda não pegou
                raise Recusado("O robô já começou a baixa no Instagram. Se precisar, desfaça lá na mão.")
            try:
                _parar_run(ult["bots_id"])
            except Exception:
                pass
        _atualizar(c, ult["id"], status="cancelada")
    return estado(peca_id)


def agora_ja(peca_id):
    """Pula a espera."""
    with conn() as c:
        ult = _ultima(c, peca_id)
        if not ult or ult["status"] != "agendada":
            raise Recusado("Não tem baixa esperando pra essa peça.")
        _atualizar(c, ult["id"], sair_em=time.time())
    _acordar.set()
    return estado(peca_id)


def refazer(peca_id):
    """Tenta de novo só o que falhou (ou tudo, se nada tinha dado certo)."""
    import pecas
    p = pecas.obter(peca_id)
    motivo = _motivo_sem_baixa(p)
    if motivo:
        raise Recusado(motivo[0].upper() + motivo[1:] + ".")
    if not p.get("vendida"):
        raise Recusado("A peça não está marcada como vendida.")
    with conn() as c:
        ult = _ultima(c, peca_id)
        if ult and ult["status"] in ("agendada", "enviada"):
            raise Recusado("A baixa dessa peça já está em andamento.")
        falhas = [k for k, v in ((ult or {}).get("etapas") or {}).items() if not str(v).startswith(OK)]
        passos = [k for k in PASSOS if k in falhas] or list(PASSOS)
        agora = time.time()
        c.execute("INSERT INTO baixas (peca_id, code, status, passos, criado_em, sair_em) VALUES (?, ?, 'agendada', ?, ?, ?)",
                  (peca_id, p["code"], json.dumps(passos), agora, agora))
    _acordar.set()
    return estado(peca_id)


def estado(peca_id):
    """Pro editor da peça: a última baixa e se dá pra fazer."""
    import pecas
    p = pecas.obter(peca_id)
    with conn() as c:
        ult = _ultima(c, peca_id)
    base = {"ligada": ligada(), "motivo": _motivo_sem_baixa(p), "agora": time.time(), "espera_s": ESPERA}
    if not ult:
        return {**base, "baixa": None}
    return {**base, "baixa": {k: ult[k] for k in ("id", "status", "passos", "etapas", "criado_em", "sair_em",
                                                   "enviada_em", "atualizado_em", "erro")}}


# ───────────────────────────── backend dos Bots ─────────────────────────────
def _bots(metodo, caminho, corpo=None, timeout=20):
    if not settings.BOTS_BACKEND_URL:
        raise RuntimeError("BOTS_BACKEND_URL não configurado")
    req = urllib.request.Request(settings.BOTS_BACKEND_URL + caminho, method=metodo,
                                 data=json.dumps(corpo).encode() if corpo is not None else (b"" if metodo == "POST" else None),
                                 headers={"Content-Type": "application/json",
                                          "Authorization": f"Bearer {settings.BOTS_BACKEND_TOKEN}"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode() or "{}")


def _criar_run(params):
    return _bots("POST", "/runs", {"bot": BOT, "params": params})


def _status_run(bots_id):
    """Status da run nos Bots; None = não existe mais (404) ou sem id."""
    if not bots_id:
        return None
    try:
        return (_bots("GET", f"/runs/{bots_id}", timeout=15) or {}).get("status")
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def _parar_run(bots_id):
    return _bots("POST", f"/runs/{bots_id}/stop")


# ───────────────────────────── relógio ─────────────────────────────
def _datas_do_post(publicado_em):
    """Dia (horário de SP) em que o story do drop deve ter saído: o do post e o seguinte."""
    if not publicado_em:
        return []
    try:
        from zoneinfo import ZoneInfo
        tz = ZoneInfo("America/Sao_Paulo")
    except Exception:
        tz = timezone(timedelta(hours=-3))
    dia = datetime.fromtimestamp(float(publicado_em), tz).date()
    return [dia.isoformat(), (dia + timedelta(days=1)).isoformat()]


def _capa(p):
    if p.get("imagem"):
        return f"{settings.BRECHO_PUBLIC_BASE}/uploads/{p['imagem']}"
    url = p.get("imagem_url") or ""
    if url.startswith("/"):
        return settings.BRECHO_PUBLIC_BASE + url
    return url or None


def _enviar(b):
    """Agendada venceu: monta a legenda nova e cria o job no backend dos Bots."""
    import instagram_api as ig
    import pecas
    p = pecas.obter(b["peca_id"])
    if not p or not p.get("vendida"):
        with conn() as c:
            _atualizar(c, b["id"], status="cancelada", erro="a peça não está mais vendida")
        return
    with conn() as c:
        post = row(c.execute("SELECT media_id, publicado_em FROM insta_posts WHERE code = ?", (b["code"],)))
    legenda = ""
    if "legenda" in b["passos"]:
        if not ig.conectado():
            return _terminar(b, {k: "falhou: Instagram desconectado no servidor" for k in b["passos"]})
        if not post or not post.get("media_id"):
            return _terminar(b, {k: "falhou: o post da peça não está na leitura do Instagram" for k in b["passos"]})
        atual = (ig.midia(post["media_id"]) or {}).get("caption") or ""
        legenda = legenda_vendida(atual) or ""
    params = {"baixa_id": b["id"], "code": b["code"], "nome": p.get("nome") or p.get("item") or "",
              "num": p.get("num"), "passos": b["passos"], "legenda": legenda, "capa_url": _capa(p),
              "datas": _datas_do_post((post or {}).get("publicado_em")), "destaque": DESTAQUE}
    try:
        r = _criar_run(params)
    except urllib.error.HTTPError as e:
        if e.code == 409 and time.time() - b["criado_em"] < DESISTIR:
            # outra baixa rodando no emulador do brechó (os Bots não deixam o mesmo bot 2x): espera a vez
            with conn() as c:
                _atualizar(c, b["id"], sair_em=time.time() + 60, erro="esperando outra baixa terminar")
            return
        corpo = ""
        try:
            corpo = e.read().decode()[:200]
        except Exception:
            pass
        _log(f"Bots recusou a baixa {b['id']}: {e.code} {corpo}")
        motivo = ("o robô da baixa ainda não foi ligado nos Bots" if e.code in (400, 404, 422)
                  else f"o backend dos Bots recusou ({e.code})")
        return _terminar(b, {k: f"falhou: {motivo}" for k in b["passos"]})
    except Exception as e:
        # rede: tenta de novo daqui a 1 min (até desistir)
        if time.time() - b["criado_em"] > DESISTIR:
            return _terminar(b, {k: "falhou: o backend dos Bots não respondeu" for k in b["passos"]})
        _log(f"Bots fora do ar ({e}) — a baixa {b['id']} tenta de novo")
        with conn() as c:
            _atualizar(c, b["id"], sair_em=time.time() + 60, erro=f"backend dos Bots fora do ar: {e}")
        return
    with conn() as c:
        _atualizar(c, b["id"], status="enviada", enviada_em=time.time(), bots_id=str(r.get("id") or ""),
                   legenda_nova=legenda or None, erro=None)
    _log(f"baixa {b['id']} (#p{p.get('num')}) mandada pro robô: run {r.get('id')}")


def _vigiar(b):
    """Enviada: se a run dos Bots acabou e o resultado não chegou, falhou; parada muito tempo, avisa."""
    import pecas
    agora = time.time()
    try:
        st = _status_run(b["bots_id"])
    except Exception:
        return
    if st is None or st in TERMINAIS:
        if not b.get("terminou_em"):                # dá um tempo pro resultado do PC chegar
            with conn() as c:
                _atualizar(c, b["id"], terminou_em=agora)
        elif agora - b["terminou_em"] > SEM_RESULTADO:
            motivo = "o robô parou sem mandar o resultado" if st else "a run sumiu do backend dos Bots"
            _terminar(b, {k: f"falhou: {motivo}" for k in b["passos"]})
        return
    if st == "iniciando" and agora - (b.get("enviada_em") or agora) > AVISAR_FILA \
            and not b.get("avisou_fila"):
        p = pecas.obter(b["peca_id"]) or {}
        with conn() as c:
            _atualizar(c, b["id"], avisou_fila=1)
        _push(f"Baixa esperando o PC: {_nome(p)}", "O robô do emulador ainda não pegou a baixa. O PC está ligado? "
              "Ela sai assim que ele voltar.", {"tipo": "baixa", "peca_id": b["peca_id"]})
    if agora - (b.get("enviada_em") or agora) > DESISTIR:
        try:
            _parar_run(b["bots_id"])
        except Exception:
            pass
        _terminar(b, {k: "falhou: o robô não pegou a baixa em 24 h" for k in b["passos"]})


def passada(agora=None):
    """Uma volta do relógio (o teste chama direto)."""
    agora = agora or time.time()
    with conn() as c:
        vencidas = [_dict(r) for r in c.execute(
            "SELECT * FROM baixas WHERE status = 'agendada' AND sair_em <= ? ORDER BY id", (agora,)).fetchall()]
        enviadas = [_dict(r) for r in c.execute("SELECT * FROM baixas WHERE status = 'enviada' ORDER BY id").fetchall()]
    for b in vencidas:
        try:
            _enviar(b)
        except Exception:
            _log(traceback.format_exc())
    for b in enviadas:
        try:
            _vigiar(b)
        except Exception:
            _log(traceback.format_exc())


_acordar = threading.Event()
_ligado = threading.Lock()


def _loop():
    time.sleep(15)
    while True:
        _acordar.clear()
        try:
            passada()
        except Exception:
            _log(traceback.format_exc())
        _acordar.wait(15)


def ligar():
    if _ligado.acquire(blocking=False):
        threading.Thread(target=_loop, name="baixa-venda", daemon=True).start()


# ───────────────────────────── resultado do PC ─────────────────────────────
_ROTULO = {"legenda": "legenda", "story": "story", "destaque": "destaque"}


def _nome(p):
    return f"{p.get('nome') or p.get('item') or 'peça'} #p{p.get('num')}" if p.get("num") else (p.get("nome") or "peça")


def _push(titulo, corpo, dados):
    try:
        import notify
        notify.enviar(titulo, corpo[:900], dados)
    except Exception:
        pass


def _curto(v):
    v = str(v or "")
    return {"ok": "ok", "ja_estava": "já estava", "nao_estava": "não estava lá", "simulado": "simulado"}.get(v) or \
        re.sub(r"^(falhou|pulada):\s*", "", v)


def _terminar(b, etapas):
    import pecas
    feitas = [k for k in b["passos"] if str(etapas.get(k, "")).startswith(OK)]
    status = "feita" if len(feitas) == len(b["passos"]) else ("parcial" if feitas else "falhou")
    p = pecas.obter(b["peca_id"]) or {}
    with conn() as c:
        _atualizar(c, b["id"], status=status, etapas=etapas)
        resumo = "  ·  ".join(f"{_ROTULO[k]} {_curto(etapas.get(k))}" for k in b["passos"])
        pecas._reg_evento(c, b["peca_id"], "BAIXA", [resumo], origem="instagram")
    nome = _nome(p)
    if status == "feita":
        partes = [_ROTULO[k] for k in b["passos"] if etapas.get(k) == "ok"]
        corpo = (("Feito no Instagram: " + ", ".join(partes) + ".") if partes else "Nada pra mudar no Instagram.")
        extra = [f"{_ROTULO[k]}: {_curto(etapas[k])}" for k in b["passos"] if etapas.get(k) in ("ja_estava", "nao_estava")]
        if extra:
            corpo += " " + "; ".join(extra).capitalize() + "."
        _push(f"Baixa feita: {nome}", corpo, {"tipo": "baixa", "peca_id": b["peca_id"]})
    else:
        falhou = [f"{_ROTULO[k]} ({_curto(etapas.get(k))})" for k in b["passos"] if k not in feitas]
        deu = [_ROTULO[k] for k in feitas]
        corpo = "Não saiu: " + "; ".join(falhou) + "." + (f" Deu certo: {', '.join(deu)}." if deu else "") + \
            " Faz o que faltou na mão ou toca em tentar de novo na peça."
        _push(f"Baixa {'pela metade' if deu else 'não saiu'}: {nome}", corpo, {"tipo": "baixa", "peca_id": b["peca_id"]})
    _log(f"baixa {b['id']} {status}: {etapas}")
    return status


def resultado(baixa_id, etapas):
    """O PC terminou. Confere a legenda pela API e fecha a baixa."""
    import instagram_api as ig
    with conn() as c:
        b = _dict(row(c.execute("SELECT * FROM baixas WHERE id = ?", (baixa_id,))))
    if not b:
        raise Recusado("Baixa não encontrada.")
    if b["status"] not in ("enviada", "agendada"):
        return {"status": b["status"], "repetido": True}
    etapas = {k: str((etapas or {}).get(k) or "falhou: o robô não respondeu essa etapa") for k in b["passos"]}
    if etapas.get("legenda") == "ok" and b.get("legenda_nova"):
        try:
            with conn() as c:
                post = row(c.execute("SELECT media_id FROM insta_posts WHERE code = ?", (b["code"],)))
            atual = (ig.midia(post["media_id"]) or {}).get("caption") or ""
            if ja_vendida(atual):
                # a checagem de 10 em 10 min não precisa reaplicar essa legenda na peça (já está vendida)
                import hashlib
                with conn() as c:
                    c.execute("UPDATE insta_posts SET legenda_hash = ? WHERE code = ?",
                              (hashlib.sha256(atual.encode()).hexdigest()[:24], b["code"]))
            else:
                etapas["legenda"] = "falhou: o Instagram ainda mostra a legenda antiga"
        except Exception as e:
            _log(f"não conferi a legenda da baixa {baixa_id} pela API: {e}")
    return {"status": _terminar(b, etapas)}


def lista(dias=30):
    """As baixas recentes (pra tela de reserva / diagnóstico)."""
    with conn() as c:
        return [_dict(r) for r in c.execute(
            "SELECT * FROM baixas WHERE criado_em > ? ORDER BY id DESC LIMIT 100", (time.time() - dias * 86400,)).fetchall()]
