"""
Fotos do drop — a "pasta" de cada drop e o CARROSSEL de cada peça.

Fluxo (Vinicius, 09/12): ele sobe TODAS as fotos do drop de uma vez (o álbum do drop no app Fotos,
já tratadas, em ordem bagunçada) → elas caem na pasta do drop sem dono (peca_id NULL) → no app ele
escolhe a peça e toca nas fotos na ordem do carrossel do Instagram → cada foto vai pra peça com a
posição (ordem). O Muse lê pela API a "subpasta" de cada peça já na ordem e monta o post.

Arquivos em data/uploads/df<drop>-<aleatório>.jpg (servidos em /uploads como o resto). A 1ª foto do
carrossel vira a capa da peça quando a peça não tem foto própria (ou a capa já era do carrossel, ou era
o print do garimpo) — assim a miniatura aparece no app sem mexer em tela nenhuma.
"""
import io
import json
import threading
import uuid
from collections import OrderedDict

import settings
from db import conn, row, rows

SCHEMA = """
CREATE TABLE IF NOT EXISTS drop_fotos (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    drop_id       INTEGER NOT NULL REFERENCES drops(id) ON DELETE CASCADE,
    peca_id       INTEGER REFERENCES pecas(id) ON DELETE SET NULL,   -- NULL = na pasta, sem peça
    ordem         INTEGER NOT NULL DEFAULT 0,                         -- posição no carrossel
    arquivo       TEXT    NOT NULL,
    nome_original TEXT,
    criado_em     TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_drop_fotos_drop ON drop_fotos(drop_id);
CREATE INDEX IF NOT EXISTS idx_drop_fotos_peca ON drop_fotos(peca_id);
"""
PREFIXO = "df"          # arquivo de foto de drop: df<drop>-xxxx.jpg (a capa "do carrossel" começa assim)
PREFIXO_GARIMPO = "gp"  # print do garimpo (garimpos.py): capa provisória, dá lugar à 1ª foto do carrossel
MINI_LADO = 420         # lado maior da miniatura das listas
AJUSTES = ("exposicao", "contraste", "saturacao", "temperatura")   # cada um de -100 a +100


def init():
    with conn() as c:
        c.executescript(SCHEMA)
        cols = {r[1] for r in c.execute("PRAGMA table_info(drop_fotos)")}
        # edição NÃO destrutiva: `original` = arquivo como subiu; `arquivo` = a versão editada (ou o
        # próprio original); `ajustes` = JSON dos controles (exposição, contraste, saturação, temperatura)
        if "original" not in cols:
            c.execute("ALTER TABLE drop_fotos ADD COLUMN original TEXT")
        if "ajustes" not in cols:
            c.execute("ALTER TABLE drop_fotos ADD COLUMN ajustes TEXT")


def _ajustes(r):
    try:
        a = json.loads(r["ajustes"] or "{}") if "ajustes" in r.keys() else {}
        return {k: int(a.get(k) or 0) for k in AJUSTES}
    except Exception:
        return {k: 0 for k in AJUSTES}


def _foto_dict(r):
    return {"id": r["id"], "drop_id": r["drop_id"], "peca_id": r["peca_id"], "ordem": r["ordem"],
            "url": f"/uploads/{r['arquivo']}", "arquivo": r["arquivo"], "criado_em": r["criado_em"],
            "ajustes": _ajustes(r), "editada": any(_ajustes(r).values())}


def listar(drop_id):
    """Todas as fotos do drop: as da pasta (sem peça, na ordem em que subiram) e as de cada peça
    (na ordem do carrossel)."""
    with conn() as c:
        rs = rows(c.execute("SELECT * FROM drop_fotos WHERE drop_id = ? "
                            "ORDER BY peca_id IS NOT NULL, peca_id, ordem, id", (drop_id,)))
    return {"drop_id": drop_id, "fotos": [_foto_dict(r) for r in rs]}


def miniatura(arquivo):
    """Caminho da versão pequena (~10 KB) de uma foto de /uploads, pras listas do app. Feita na 1ª vez e
    guardada; foto trocada com o mesmo nome refaz. None = a foto não existe ou não abre."""
    from PIL import Image, ImageOps
    cam = settings.UPLOADS_DIR / arquivo
    if not cam.is_file():
        return None
    pasta = settings.DATA_DIR / "minis"
    mini = pasta / f"{arquivo}.jpg"
    try:
        if mini.stat().st_mtime >= cam.stat().st_mtime:
            return mini
    except OSError:
        pass
    pasta.mkdir(exist_ok=True)
    tmp = pasta / f"{uuid.uuid4().hex}.tmp"
    try:
        with Image.open(cam) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            im.thumbnail((MINI_LADO, MINI_LADO))
            im.save(tmp, "JPEG", quality=78)
        tmp.replace(mini)
        return mini
    except Exception:
        tmp.unlink(missing_ok=True)
        return None


def contagem(drop_id):
    with conn() as c:
        r = c.execute("SELECT COUNT(*), SUM(peca_id IS NULL) FROM drop_fotos WHERE drop_id = ?",
                      (drop_id,)).fetchone()
    return {"total": r[0] or 0, "sem_peca": r[1] or 0}


def _proxima_ordem(c, drop_id, peca_id):
    if peca_id is None:
        q = c.execute("SELECT COALESCE(MAX(ordem), 0) + 1 FROM drop_fotos WHERE drop_id = ? AND peca_id IS NULL",
                      (drop_id,))
    else:
        q = c.execute("SELECT COALESCE(MAX(ordem), 0) + 1 FROM drop_fotos WHERE peca_id = ?", (peca_id,))
    return q.fetchone()[0]


def adicionar(drop_id, arquivo_origem, nome_original=None):
    """Grava o upload na pasta do drop (sem peça). `arquivo_origem` = file-like do UploadFile."""
    import shutil
    nome = f"{PREFIXO}{int(drop_id)}-{uuid.uuid4().hex[:10]}.jpg"
    with (settings.UPLOADS_DIR / nome).open("wb") as f:
        shutil.copyfileobj(arquivo_origem, f)
    with conn() as c:
        ordem = _proxima_ordem(c, drop_id, None)
        cur = c.execute("INSERT INTO drop_fotos (drop_id, peca_id, ordem, arquivo, nome_original) "
                        "VALUES (?, NULL, ?, ?, ?)", (drop_id, ordem, nome, (nome_original or "")[:200]))
        r = row(c.execute("SELECT * FROM drop_fotos WHERE id = ?", (cur.lastrowid,)))
    return _foto_dict(r)


def _renumerar(c, drop_id, peca_id):
    """Ordem 1..n sem buracos (na pasta ou no carrossel da peça)."""
    if peca_id is None:
        ids = [x[0] for x in c.execute("SELECT id FROM drop_fotos WHERE drop_id = ? AND peca_id IS NULL "
                                       "ORDER BY ordem, id", (drop_id,))]
    else:
        ids = [x[0] for x in c.execute("SELECT id FROM drop_fotos WHERE peca_id = ? ORDER BY ordem, id",
                                       (peca_id,))]
    for i, fid in enumerate(ids, 1):
        c.execute("UPDATE drop_fotos SET ordem = ? WHERE id = ?", (i, fid))


def _sync_capa(c, peca_id):
    """Capa da peça = 1ª foto do carrossel (sem carrossel, o print do garimpo), se a peça não tem foto
    própria. Foto própria/print do Insta nunca é trocada."""
    if peca_id is None:
        return
    p = c.execute("SELECT imagem FROM pecas WHERE id = ?", (peca_id,)).fetchone()
    if not p:
        return
    atual = p[0]
    if atual and not str(atual).startswith((PREFIXO, PREFIXO_GARIMPO)):
        return
    primeira = c.execute("SELECT arquivo FROM drop_fotos WHERE peca_id = ? ORDER BY ordem, id LIMIT 1",
                         (peca_id,)).fetchone() or c.execute(
        "SELECT arquivo FROM garimpo_fotos WHERE peca_id = ? ORDER BY ordem, id LIMIT 1", (peca_id,)).fetchone()
    nova = primeira[0] if primeira else None
    if nova != atual:
        c.execute("UPDATE pecas SET imagem = ? WHERE id = ?", (nova, peca_id))


def atribuir(foto_id, peca_id):
    """Põe a foto no FIM do carrossel da peça (peca_id=None devolve pra pasta do drop)."""
    with conn() as c:
        f = row(c.execute("SELECT * FROM drop_fotos WHERE id = ?", (foto_id,)))
        if not f:
            return None
        if peca_id is not None and not c.execute("SELECT 1 FROM pecas WHERE id = ?", (peca_id,)).fetchone():
            raise ValueError("peça não encontrada")
        antiga = f["peca_id"]
        if antiga == peca_id:
            return _foto_dict(f)
        ordem = _proxima_ordem(c, f["drop_id"], peca_id)
        c.execute("UPDATE drop_fotos SET peca_id = ?, ordem = ? WHERE id = ?", (peca_id, ordem, foto_id))
        _renumerar(c, f["drop_id"], antiga)
        _sync_capa(c, antiga)
        _sync_capa(c, peca_id)
        r = row(c.execute("SELECT * FROM drop_fotos WHERE id = ?", (foto_id,)))
    return _foto_dict(r)


def mover(foto_id, direcao):
    """Troca a foto de lugar com a vizinha no carrossel (direcao -1 = pra esquerda, +1 = direita)."""
    with conn() as c:
        f = row(c.execute("SELECT * FROM drop_fotos WHERE id = ?", (foto_id,)))
        if not f:
            return None
        _renumerar(c, f["drop_id"], f["peca_id"])
        f = row(c.execute("SELECT * FROM drop_fotos WHERE id = ?", (foto_id,)))
        alvo = f["ordem"] + (1 if direcao > 0 else -1)
        if f["peca_id"] is None:
            viz = c.execute("SELECT id FROM drop_fotos WHERE drop_id = ? AND peca_id IS NULL AND ordem = ?",
                            (f["drop_id"], alvo)).fetchone()
        else:
            viz = c.execute("SELECT id FROM drop_fotos WHERE peca_id = ? AND ordem = ?",
                            (f["peca_id"], alvo)).fetchone()
        if viz:
            c.execute("UPDATE drop_fotos SET ordem = ? WHERE id = ?", (f["ordem"], viz[0]))
            c.execute("UPDATE drop_fotos SET ordem = ? WHERE id = ?", (alvo, foto_id))
            _sync_capa(c, f["peca_id"])
    return listar(f["drop_id"])


def _apagar_arquivos(f):
    for nome in {f["arquivo"], f.get("original")} - {None, ""}:
        try:
            (settings.UPLOADS_DIR / nome).unlink(missing_ok=True)
        except Exception:
            pass


def remover(foto_id):
    with conn() as c:
        f = row(c.execute("SELECT * FROM drop_fotos WHERE id = ?", (foto_id,)))
        if not f:
            return False
        c.execute("DELETE FROM drop_fotos WHERE id = ?", (foto_id,))
        _renumerar(c, f["drop_id"], f["peca_id"])
        _sync_capa(c, f["peca_id"])
    _apagar_arquivos(f)
    return True


def ordenar(peca_id, ids):
    """Carrossel da peça na ordem `ids` (arrastar pra reordenar no app). Só aceita a lista COMPLETA
    das fotos da peça — senão ignora (evita bagunçar se o app estiver desatualizado)."""
    with conn() as c:
        atuais = [x[0] for x in c.execute("SELECT id FROM drop_fotos WHERE peca_id = ?", (peca_id,))]
        ids = [int(i) for i in (ids or [])]
        if sorted(ids) != sorted(atuais):
            raise ValueError("a lista não bate com as fotos da peça")
        for i, fid in enumerate(ids, 1):
            c.execute("UPDATE drop_fotos SET ordem = ? WHERE id = ?", (i, fid))
        _sync_capa(c, peca_id)
        drop_id = c.execute("SELECT drop_id FROM drop_fotos WHERE peca_id = ? LIMIT 1", (peca_id,)).fetchone()
    return listar(drop_id[0]) if drop_id else {"fotos": []}


# ───────────────────────────── edição (exposição, contraste, saturação, temperatura) ─────────────
_base_previa = OrderedDict()        # arquivo → imagem reduzida (cache das últimas, pra prévia ser rápida)
_lock_previa = threading.Lock()
PREVIA_LADO = 900


def _normalizar(aj):
    out = {}
    for k in AJUSTES:
        try:
            out[k] = max(-100, min(100, int(round(float((aj or {}).get(k) or 0)))))
        except Exception:
            out[k] = 0
    return out


def _aplicar(img, aj):
    """Ajustes "de leve" com o Pillow. Exposição ±60% de brilho, contraste ±50%, saturação 0–200%,
    temperatura = puxa o vermelho e solta o azul (ou o contrário) até ±12%."""
    from PIL import Image, ImageEnhance
    img = img.convert("RGB")
    if aj["exposicao"]:
        img = ImageEnhance.Brightness(img).enhance(1 + aj["exposicao"] / 100 * 0.6)
    if aj["contraste"]:
        img = ImageEnhance.Contrast(img).enhance(1 + aj["contraste"] / 100 * 0.5)
    if aj["saturacao"]:
        img = ImageEnhance.Color(img).enhance(1 + aj["saturacao"] / 100)
    if aj["temperatura"]:
        k = aj["temperatura"] / 100 * 0.12
        r, g, b = img.split()
        r = r.point(lambda v: min(255, int(v * (1 + k))))
        b = b.point(lambda v: min(255, int(v * (1 - k))))
        img = Image.merge("RGB", (r, g, b))
    return img


def _abrir_original(f):
    from PIL import Image, ImageOps
    nome = f.get("original") or f["arquivo"]
    img = Image.open(settings.UPLOADS_DIR / nome)
    return ImageOps.exif_transpose(img).convert("RGB"), nome


def previa(foto_id, aj):
    """JPEG reduzido (900px) com os ajustes, pra mostrar ao vivo enquanto mexe nos controles."""
    with conn() as c:
        f = row(c.execute("SELECT * FROM drop_fotos WHERE id = ?", (foto_id,)))
    if not f:
        return None
    nome = f.get("original") or f["arquivo"]
    with _lock_previa:
        base = _base_previa.get(nome)
        if base is not None:
            _base_previa.move_to_end(nome)
    if base is None:
        img, _ = _abrir_original(f)
        img.thumbnail((PREVIA_LADO, PREVIA_LADO))
        base = img
        with _lock_previa:
            _base_previa[nome] = base
            while len(_base_previa) > 6:
                _base_previa.popitem(last=False)
    buf = io.BytesIO()
    _aplicar(base.copy(), _normalizar(aj)).save(buf, "JPEG", quality=80)
    return buf.getvalue()


def editar(foto_id, aj):
    """Aplica os ajustes na foto INTEIRA a partir do ORIGINAL (editar de novo não degrada) e grava como
    arquivo novo (URL nova → o app e o Muse já pegam a editada). Tudo zero = volta pro original."""
    aj = _normalizar(aj)
    with conn() as c:
        f = row(c.execute("SELECT * FROM drop_fotos WHERE id = ?", (foto_id,)))
    if not f:
        return None
    original = f.get("original") or f["arquivo"]
    antigo = f["arquivo"]
    if not any(aj.values()):
        novo = original
    else:
        img, _ = _abrir_original(f)
        novo = f"{original.rsplit('.', 1)[0]}-e{uuid.uuid4().hex[:6]}.jpg"
        _aplicar(img, aj).save(settings.UPLOADS_DIR / novo, "JPEG", quality=90)
    with conn() as c:
        c.execute("UPDATE drop_fotos SET arquivo = ?, original = ?, ajustes = ? WHERE id = ?",
                  (novo, original, json.dumps(aj), foto_id))
        _sync_capa(c, f["peca_id"])
        r = row(c.execute("SELECT * FROM drop_fotos WHERE id = ?", (foto_id,)))
    if antigo != original and antigo != novo:          # a versão editada anterior não serve mais
        try:
            (settings.UPLOADS_DIR / antigo).unlink(missing_ok=True)
        except Exception:
            pass
    return _foto_dict(r)


def lote(drop_id, acao, ids, peca_id=None):
    """Várias de uma vez (modo seleção do app): acao='atribuir' põe as fotos `ids` NESSA ORDEM no
    fim do carrossel de `peca_id` (None = devolve pra pasta); acao='excluir' apaga todas. Só mexe em
    foto deste drop."""
    with conn() as c:
        donas = {x[0] for x in c.execute("SELECT id FROM drop_fotos WHERE drop_id = ?", (drop_id,))}
    ids = [int(i) for i in (ids or []) if int(i) in donas]
    if acao == "atribuir":
        for fid in ids:
            atribuir(fid, peca_id)
    elif acao == "excluir":
        for fid in ids:
            remover(fid)
    else:
        raise ValueError("ação inválida")
    return listar(drop_id)


def remover_do_drop(drop_id):
    """Drop apagado: apaga os arquivos das fotos dele (as linhas saem pelo ON DELETE CASCADE).
    A capa de peça que era foto do drop é limpa antes."""
    with conn() as c:
        fs = rows(c.execute("SELECT * FROM drop_fotos WHERE drop_id = ?", (drop_id,)))
        pecas_afetadas = {f["peca_id"] for f in fs if f["peca_id"] is not None}
        c.execute("DELETE FROM drop_fotos WHERE drop_id = ?", (drop_id,))
        for pid in pecas_afetadas:
            _sync_capa(c, pid)
    for f in fs:
        _apagar_arquivos(f)          # a editada e o original


def carrossel(peca_id):
    """Arquivos do carrossel da peça, na ordem (pra API do Muse)."""
    with conn() as c:
        return [x[0] for x in c.execute("SELECT arquivo FROM drop_fotos WHERE peca_id = ? ORDER BY ordem, id",
                                        (peca_id,))]


def carrosseis():
    """{peca_id: [arquivos na ordem]} de todas as peças que têm carrossel (uma consulta só)."""
    out = {}
    with conn() as c:
        for pid, arq in c.execute("SELECT peca_id, arquivo FROM drop_fotos WHERE peca_id IS NOT NULL "
                                  "ORDER BY peca_id, ordem, id"):
            out.setdefault(pid, []).append(arq)
    return out


def sem_peca(drop_id):
    with conn() as c:
        return [x[0] for x in c.execute("SELECT arquivo FROM drop_fotos WHERE drop_id = ? AND peca_id IS NULL "
                                        "ORDER BY ordem, id", (drop_id,))]
