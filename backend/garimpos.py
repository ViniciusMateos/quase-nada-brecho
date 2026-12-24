"""
Garimpo de bazar — o Muse manda as peças compradas (POST /v1/garimpos) e elas entram no app como
RASCUNHO, com custo, origem e data da compra já registrados. O Vinicius só revisa e completa depois.

  - Uma transação só: 1 garimpo + N peças. Deu erro no meio, não fica nada.
  - Rascunho (pecas.rascunho = 1) não entra em drop, não aparece como disponível, não conta no
    dashboard e não sai na API de leitura. Vira peça de verdade em pecas.completar().
  - Idempotência: a Idempotency-Key é única no banco. Reenviar devolve a MESMA resposta da 1ª vez.
  - Print de cada peça (POST /v1/pieces/{id}/photos): fica em garimpo_fotos, FORA do carrossel (drop_fotos),
    porque é só referência tirada do vídeo e não pode ir pro Instagram. Vira a capa enquanto a peça não
    tem foto de verdade. Só em rascunho criado pela mesma chave; a mesma foto na mesma peça não duplica.
  - A nota da compra vai em `garimpo_nota` e a que o Muse deixa depois (PATCH /v1/pieces/{id}/note) em
    `nota_muse`, nunca em `observacao` (que sai na legenda do post). As duas ficam de registro na peça
    depois de completada, e cada nota trocada continua no histórico.
"""
import base64
import binascii
import hashlib
import io
import json
import re
import threading
import uuid
from datetime import date

import pecas
import settings
from db import conn, row, rows

MAX_PECAS = 100
MAX_FOTO = 8 * 1024 * 1024        # bytes da foto já decodificada
LADO_FOTO = 1600                  # a foto do garimpo é só referência: reduz pra não encher o disco
MAX_FOTOS_PECA = 10
MAX_NOTA = 1000                   # caracteres da nota do Muse
PREFIXO = "gp"                    # gp<peça>-xxxx.jpg (o fotos_drop sabe que pode trocar essa capa)
MAX_CENTS = 100_000_000           # R$ 1 milhão: acima disso é erro de unidade

SCHEMA = """
CREATE TABLE IF NOT EXISTS garimpos (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    chave         TEXT    NOT NULL UNIQUE,     -- Idempotency-Key
    corpo_hash    TEXT    NOT NULL,            -- SHA-256 do payload (avisa se reenviarem outro corpo)
    fonte         TEXT    NOT NULL,
    adquirido_em  TEXT    NOT NULL,
    preco_nota    TEXT,
    total_cents   INTEGER NOT NULL,
    notas         TEXT,
    resposta      TEXT,                        -- a resposta 201, devolvida igual no reenvio
    criado_em     TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS api_escritas (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    criado_em     TEXT    NOT NULL DEFAULT (datetime('now')),
    cliente       TEXT,                        -- só os 4 últimos da chave
    ip            TEXT,
    garimpo_id    INTEGER,
    pecas         INTEGER,
    total_cents   INTEGER,
    resultado     TEXT                         -- criado | repetido
);
CREATE TABLE IF NOT EXISTS garimpo_fotos (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    peca_id       INTEGER NOT NULL REFERENCES pecas(id) ON DELETE CASCADE,
    ordem         INTEGER NOT NULL,            -- posição na peça (1, 2, 3…)
    arquivo       TEXT    NOT NULL,
    hash          TEXT    NOT NULL,            -- SHA-256 do arquivo como chegou (reenvio não duplica)
    cliente       TEXT,                        -- auditoria: 4 últimos da chave
    ip            TEXT,
    criado_em     TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE (peca_id, hash)
);
"""


class Invalido(Exception):
    """Payload fora do formato — a mensagem diz o campo."""


class NaoAchada(Exception):
    """Peça que não existe ou não é dessa chave (de fora é a mesma resposta)."""


class NaoPode(Exception):
    """Peça é dessa chave, mas não aceita mais essa mudança."""


def init():
    with conn() as c:
        c.executescript(SCHEMA)
        # qual chave criou o garimpo (a linhagem: ver api_externa.criar_credencial)
        if "cliente_id" not in {r[1] for r in c.execute("PRAGMA table_info(garimpos)")}:
            c.execute("ALTER TABLE garimpos ADD COLUMN cliente_id INTEGER")


# ───────────────────────────── validação ─────────────────────────────
def _texto(v, campo, maximo, obrigatorio=False):
    if v is None or (isinstance(v, str) and not v.strip()):
        if obrigatorio:
            raise Invalido(f"{campo} é obrigatório.")
        return None
    if not isinstance(v, str):
        raise Invalido(f"{campo} precisa ser texto.")
    v = v.encode("utf-8", "ignore").decode().replace("\r\n", "\n").strip()
    if len(v) > maximo:
        raise Invalido(f"{campo} passou de {maximo} caracteres.")
    return v


def _cents(v, campo):
    if isinstance(v, bool) or not isinstance(v, int):
        raise Invalido(f"{campo} é obrigatório e precisa ser um inteiro em centavos.")
    if not 0 <= v <= MAX_CENTS:
        raise Invalido(f"{campo} fora do limite.")
    return v


_lock_foto = threading.Lock()       # uma imagem aberta por vez: o servidor tem pouca RAM


def _jpeg(raw, campo):
    """Reabre e regrava como JPEG: descarta metadados (localização do celular) e qualquer arquivo que
    não seja imagem de verdade."""
    from PIL import Image, ImageOps
    if len(raw) > MAX_FOTO:
        raise Invalido(f"{campo} passou de {MAX_FOTO // (1024 * 1024)} MB.")
    try:
        with _lock_foto:
            img = Image.open(io.BytesIO(raw))
            if img.format not in ("JPEG", "PNG", "WEBP") or img.width * img.height > 50_000_000:
                raise ValueError
            img = ImageOps.exif_transpose(img).convert("RGB")
            img.thumbnail((LADO_FOTO, LADO_FOTO))
            buf = io.BytesIO()
            img.save(buf, "JPEG", quality=85)
        return buf.getvalue()
    except (ValueError, OSError, SyntaxError, Image.DecompressionBombError):
        raise Invalido(f"{campo} não é uma imagem JPEG, PNG ou WebP válida.")


def _foto(v, campo):
    """Foto opcional em base64 (aceita data URL). Devolve (jpeg, hash do que chegou)."""
    if v in (None, ""):
        return None
    if not isinstance(v, str):
        raise Invalido(f"{campo} precisa ser a imagem em base64.")
    if len(v) > MAX_FOTO * 4 // 3 + 200:
        raise Invalido(f"{campo} passou de {MAX_FOTO // (1024 * 1024)} MB.")
    try:
        raw = base64.b64decode(re.sub(r"^data:image/[\w.+-]+;base64,", "", v.strip()), validate=True)
    except (binascii.Error, ValueError):
        raise Invalido(f"{campo} não é uma imagem JPEG, PNG ou WebP válida.")
    return _jpeg(raw, campo), hashlib.sha256(raw).hexdigest()


def validar(payload):
    if not isinstance(payload, dict):
        raise Invalido("O corpo precisa ser um objeto JSON.")
    adq = _texto(payload.get("acquired_at"), "acquired_at", 10, True)
    try:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", adq):
            raise ValueError
        date.fromisoformat(adq)
    except ValueError:
        raise Invalido("acquired_at precisa ser uma data AAAA-MM-DD.")
    lista = payload.get("pieces")
    if not isinstance(lista, list) or not lista:
        raise Invalido("pieces precisa ter pelo menos 1 peça.")
    if len(lista) > MAX_PECAS:
        raise Invalido(f"Máximo de {MAX_PECAS} peças por requisição (vieram {len(lista)}).")
    g = {"fonte": _texto(payload.get("source"), "source", 120, True), "adquirido_em": adq,
         "preco_nota": _texto(payload.get("pricing_note"), "pricing_note", 500),
         "total_cents": _cents(payload.get("total_cents"), "total_cents"),
         "notas": _texto(payload.get("notes"), "notes", 2000), "pecas": []}
    for i, p in enumerate(lista):
        c = f"pieces[{i}]"
        if not isinstance(p, dict):
            raise Invalido(f"{c} precisa ser um objeto.")
        g["pecas"].append({
            "nome": _texto(p.get("name_guess"), f"{c}.name_guess", 120, True),
            "item": _texto(p.get("category_guess"), f"{c}.category_guess", 60),
            "cents": _cents(p.get("cost_cents"), f"{c}.cost_cents"),
            "nota": _texto(p.get("notes"), f"{c}.notes", 500),
            "foto": _foto(p.get("photo_base64"), f"{c}.photo_base64"),
        })
    return g


# ───────────────────────────── gravação ─────────────────────────────
def _brl(cents):
    return f"R$ {cents / 100:.2f}".replace(".", ",")


def _auditar(c, cliente, ip, garimpo_id, n, total, resultado):
    c.execute("INSERT INTO api_escritas (cliente, ip, garimpo_id, pecas, total_cents, resultado) "
              "VALUES (?, ?, ?, ?, ?, ?)", (cliente, ip, garimpo_id, n, total, resultado))


def _repetido(c, chave, corpo_hash, cliente, ip):
    r = row(c.execute("SELECT * FROM garimpos WHERE chave = ?", (chave,)))
    if not r:
        return None
    resp = json.loads(r["resposta"])
    if r["corpo_hash"] != corpo_hash:
        resp["warnings"] = resp["warnings"] + [
            "Essa Idempotency-Key já foi usada com OUTRO conteúdo: devolvi o garimpo antigo e nada foi "
            "criado. Pra registrar um garimpo diferente, mande uma chave nova."]
    _auditar(c, cliente, ip, r["id"], resp["pieces_created"], r["total_cents"], "repetido")
    return resp


def _guardar_foto(c, peca_id, jpeg, h, cliente, ip):
    """Grava o arquivo e a linha (no fim da lista da peça). Vira a capa se a peça não tem nenhuma.
    Devolve (id, posição, caminho); quem chama apaga o arquivo se a transação não fechar."""
    nome = f"{PREFIXO}{peca_id}-{uuid.uuid4().hex[:10]}.jpg"
    caminho = settings.UPLOADS_DIR / nome
    caminho.write_bytes(jpeg)
    ordem = c.execute("SELECT COALESCE(MAX(ordem), 0) + 1 FROM garimpo_fotos WHERE peca_id = ?", (peca_id,)).fetchone()[0]
    fid = c.execute("INSERT INTO garimpo_fotos (peca_id, ordem, arquivo, hash, cliente, ip) VALUES (?, ?, ?, ?, ?, ?)",
                    (peca_id, ordem, nome, h, cliente, ip)).lastrowid
    c.execute("UPDATE pecas SET imagem = ? WHERE id = ? AND imagem IS NULL AND imagem_url IS NULL", (nome, peca_id))
    return fid, ordem, caminho


def _minha_peca(c, num, cliente_id):
    """Peça #p<num> criada por essa chave (rascunho ou já completada)."""
    p = row(c.execute("SELECT p.id, p.num, p.rascunho, p.nota_muse FROM pecas p JOIN garimpos g ON g.id = p.garimpo_id "
                      "WHERE p.num = ? AND g.cliente_id = ?", (num, cliente_id)))
    if not p:
        raise NaoAchada()
    return p


def anotar(num, payload, cliente_id):
    """Deixa (ou troca) a nota do Muse num rascunho criado por essa chave; "" ou null apaga. Só aparece
    no app: não vai pra legenda. Cada nota nova fica também no histórico da peça."""
    if not isinstance(payload, dict) or "note" not in payload:
        raise Invalido('Mande {"note": "texto"}.')
    nota = _texto(payload["note"], "note", MAX_NOTA)
    with conn() as c:
        c.execute("BEGIN IMMEDIATE")
        p = _minha_peca(c, num, cliente_id)
        if not p["rascunho"]:
            raise NaoPode("Essa peça já foi completada no app e não recebe mais nota por aqui.")
        if nota != p["nota_muse"]:
            c.execute("UPDATE pecas SET nota_muse = ? WHERE id = ?", (nota, p["id"]))
            pecas._reg_evento(c, p["id"], "NOTA", [nota or "apagada"], origem="garimpo")
    return {"piece_id": f"p{p['num']}", "note": nota}


def anexar_foto(num, raw, cliente_id, cliente=None, ip=None):
    """Print do garimpo num rascunho criado por essa chave. Devolve (resposta, criada); criada=False = essa
    mesma foto já estava nessa peça."""
    h = hashlib.sha256(raw).hexdigest()

    def achar(c):
        p = _minha_peca(c, num, cliente_id)
        f = row(c.execute("SELECT id, ordem FROM garimpo_fotos WHERE peca_id = ? AND hash = ?", (p["id"], h)))
        if f:
            return p, {"photo_id": f"photo-{f['id']}", "piece_id": f"p{p['num']}", "position": f["ordem"], "duplicate": True}
        if not p["rascunho"]:
            raise NaoPode("Essa peça já foi completada no app e não recebe mais foto por aqui.")
        if c.execute("SELECT COUNT(*) FROM garimpo_fotos WHERE peca_id = ?", (p["id"],)).fetchone()[0] >= MAX_FOTOS_PECA:
            raise NaoPode(f"Essa peça já tem {MAX_FOTOS_PECA} fotos, que é o máximo.")
        return p, None

    with conn() as c:
        _p, ja = achar(c)
    if ja:
        return ja, False
    jpeg = _jpeg(raw, "photo")
    caminho = None
    try:
        with conn() as c:
            c.execute("BEGIN IMMEDIATE")           # confere de novo já com a trava: dois envios juntos = 1 foto
            p, ja = achar(c)
            if ja:
                return ja, False
            fid, ordem, caminho = _guardar_foto(c, p["id"], jpeg, h, cliente, ip)
            resp = {"photo_id": f"photo-{fid}", "piece_id": f"p{p['num']}", "position": ordem, "duplicate": False}
    except Exception:
        if caminho:
            caminho.unlink(missing_ok=True)
        raise
    return resp, True


def fotos(peca_id):
    """Prints do garimpo dessa peça, na ordem (pro app)."""
    with conn() as c:
        return [f"/uploads/{x[0]}" for x in c.execute(
            "SELECT arquivo FROM garimpo_fotos WHERE peca_id = ? ORDER BY ordem, id", (peca_id,))]


def criar(payload, chave, cliente=None, ip=None, cliente_id=None):
    """Devolve (resposta, criado). criado=False = a chave já existia e nada foi gravado."""
    corpo_hash = hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    with conn() as c:
        ja = _repetido(c, chave, corpo_hash, cliente, ip)
    if ja:
        return ja, False
    g = validar(payload)
    avisos = []
    soma = sum(p["cents"] for p in g["pecas"])
    if soma != g["total_cents"]:
        avisos.append(f"A soma dos cost_cents ({soma}, {_brl(soma)}) não bate com o total_cents "
                      f"({g['total_cents']}, {_brl(g['total_cents'])}).")
    arquivos = []
    try:
        with conn() as c:
            c.execute("BEGIN IMMEDIATE")           # dois envios ao mesmo tempo: o 2º espera e cai no "repetido"
            ja = _repetido(c, chave, corpo_hash, cliente, ip)
            if ja:
                return ja, False
            gid = c.execute(
                "INSERT INTO garimpos (chave, corpo_hash, fonte, adquirido_em, preco_nota, total_cents, notas, cliente_id) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (chave, corpo_hash, g["fonte"], g["adquirido_em"], g["preco_nota"], g["total_cents"],
                 g["notas"], cliente_id)).lastrowid
            num = pecas._proximo_num(c)
            criadas = []
            for i, p in enumerate(g["pecas"]):
                pid = c.execute(
                    "INSERT INTO pecas (nome, item, compra, venda, origem, num, rascunho, garimpo_id, fonte, "
                    "adquirida_em, garimpo_nota) VALUES (?, ?, ?, 0, 'manual', ?, 1, ?, ?, ?, ?)",
                    (p["nome"], p["item"] or p["nome"].split()[0], p["cents"] / 100, num + i, gid, g["fonte"],
                     g["adquirido_em"], p["nota"])).lastrowid
                if p["foto"]:
                    arquivos.append(_guardar_foto(c, pid, *p["foto"], cliente, ip)[2])
                pecas._reg_evento(c, pid, "GARIMPO", [g["fonte"], _brl(p["cents"])], origem="garimpo")
                criadas.append({"id": f"p{num + i}", "code": f"#p{num + i}", "status": "draft"})
            resp = {"garimpo_id": f"garimpo-{gid}", "pieces_created": len(criadas),
                    "total_cents": g["total_cents"], "warnings": avisos, "pieces": criadas}
            c.execute("UPDATE garimpos SET resposta = ? WHERE id = ?", (json.dumps(resp), gid))
            _auditar(c, cliente, ip, gid, len(criadas), g["total_cents"], "criado")
    except Exception:
        for a in arquivos:                         # o banco voltou atrás: as fotos também
            a.unlink(missing_ok=True)
        raise
    return resp, True


def escritas_recentes(limite=15):
    with conn() as c:
        return rows(c.execute("SELECT e.*, g.fonte FROM api_escritas e LEFT JOIN garimpos g ON g.id = e.garimpo_id "
                              "ORDER BY e.id DESC LIMIT ?", (limite,)))
