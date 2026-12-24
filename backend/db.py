"""
Camada de banco (SQLite) do Quase Nada Brechó.

Duas tabelas:
  - drops : cada drop tem nome, data agendada e status (rascunho/agendado/publicado)
  - pecas : cada peça pertence (ou não) a um drop; guarda foto, preços e metadados

Conexão por-request com row_factory = dict, PRAGMA foreign_keys ligado.
"""
import sqlite3
from contextlib import contextmanager

import settings

SCHEMA = """
CREATE TABLE IF NOT EXISTS drops (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    nome        TEXT    NOT NULL,
    data        TEXT,                         -- ISO AAAA-MM-DD (data do drop)
    status      TEXT    NOT NULL DEFAULT 'rascunho',
    ordem       INTEGER NOT NULL DEFAULT 0,
    criado_em   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS pecas (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    nome        TEXT,
    item        TEXT,                         -- categoria (camisa, calça...)
    tamanho     TEXT,
    condicao    TEXT,
    compra      REAL    NOT NULL DEFAULT 0,   -- custo de aquisição
    venda       REAL    NOT NULL DEFAULT 0,   -- preço de venda
    vendida     INTEGER NOT NULL DEFAULT 0,
    imagem      TEXT,                         -- nome do arquivo em /uploads
    imagem_url  TEXT,                         -- URL externa (CDN do IG, quando vem do scraper)
    drop_id     INTEGER REFERENCES drops(id) ON DELETE SET NULL,
    origem      TEXT    NOT NULL DEFAULT 'manual',   -- 'manual' | 'scraper'
    code        TEXT,                         -- código do post IG (chave do scraper, p/ upsert)
    postado_em  TEXT,                         -- data do post (histórico, vindo do scraper)
    criado_em   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_pecas_drop ON pecas(drop_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pecas_code ON pecas(code) WHERE code IS NOT NULL;

CREATE TABLE IF NOT EXISTS peca_eventos (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    peca_id     INTEGER NOT NULL REFERENCES pecas(id) ON DELETE CASCADE,
    criado_em   TEXT    NOT NULL DEFAULT (datetime('now')),
    tipo        TEXT,                         -- VENDIDA | ATUALIZADA | RELACIONADA | NOVA | CRIADA | DESMARCADA
    texto       TEXT,                         -- o que mudou ('preço R$20 → R$25'); pode ser vazio
    origem      TEXT    NOT NULL DEFAULT 'scraper'   -- scraper | manual | histórico
);
CREATE INDEX IF NOT EXISTS idx_peca_eventos_peca ON peca_eventos(peca_id);
"""

# colunas adicionadas depois da v1 — migração leve pra bancos já criados
_MIGRACOES = [
    ("pecas", "imagem_url", "TEXT"),
    ("pecas", "origem", "TEXT NOT NULL DEFAULT 'manual'"),
    ("pecas", "code", "TEXT"),
    ("pecas", "postado_em", "TEXT"),
    ("pecas", "largura", "TEXT"),   # medida padrão: largura (l XXcm na legenda)
    ("pecas", "comprimento", "TEXT"),  # medida padrão: comprimento (c XXcm na legenda)
    ("pecas", "medida", "TEXT"),   # medidas especiais (JSON: circunferência do boné, palmilha do tênis)
    ("pecas", "observacao", "TEXT"),  # observação livre sobre a peça (vai no template do post)
    ("pecas", "consignado", "INTEGER NOT NULL DEFAULT 0"),  # peça de terceiro (só recebo uma parte)
    ("pecas", "consig_pct", "REAL"),  # % do valor da venda que fica pra mim (ex: 40) — modo 'pct'
    ("pecas", "consig_tipo", "TEXT NOT NULL DEFAULT 'pct'"),  # 'pct' (%) ou 'valor' (R$ fixo)
    ("pecas", "consig_valor", "REAL"),  # R$ fixo que fica pra mim por venda — modo 'valor'
    ("pecas", "so_manual", "INTEGER NOT NULL DEFAULT 0"),  # peça travada: o scraper NÃO atualiza
    ("pecas", "template", "TEXT"),  # legenda do post customizada à mão (senão gera automático no app)
    ("pecas", "num", "INTEGER"),   # código sequencial da peça (#p<num> na legenda, chave de match)
    ("pecas", "vendida_em", "TEXT"),   # data da venda (YYYY-MM-DD) — pro calendário/faturamento por mês
    ("pecas", "venda_estimada", "INTEGER NOT NULL DEFAULT 0"),  # 1 = data chutada (backfill/scraper), pede confirmação
    # garimpo (POST /v1/garimpos): a peça nasce RASCUNHO e só vira peça de verdade quando completada no app
    ("pecas", "rascunho", "INTEGER NOT NULL DEFAULT 0"),
    ("pecas", "garimpo_id", "INTEGER"),    # garimpos.id — de qual compra ela veio
    ("pecas", "fonte", "TEXT"),            # bazar/origem da compra
    ("pecas", "adquirida_em", "TEXT"),     # data da compra (AAAA-MM-DD)
    ("pecas", "garimpo_nota", "TEXT"),     # nota da compra. NUNCA na `observacao`, que sai na legenda do post
    ("pecas", "nota_muse", "TEXT"),        # nota que o Muse deixou no rascunho (PATCH /v1/pieces/{id}/note). Também NUNCA na legenda
]


def init_db():
    with conn() as c:
        c.executescript(SCHEMA)
        existentes = {r["name"] for r in c.execute("PRAGMA table_info(pecas)")}
        for _tab, col, tipo in _MIGRACOES:
            if col not in existentes:
                c.execute(f"ALTER TABLE pecas ADD COLUMN {col} {tipo}")
        # backfill: dá número sequencial pras peças que ainda não têm (ordem de criação)
        base = c.execute("SELECT COALESCE(MAX(num), 0) FROM pecas").fetchone()[0]
        for i, r in enumerate(
                c.execute("SELECT id FROM pecas WHERE num IS NULL ORDER BY id").fetchall(),
                start=base + 1):
            c.execute("UPDATE pecas SET num = ? WHERE id = ?", (i, r["id"]))
        c.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_pecas_num ON pecas(num) WHERE num IS NOT NULL")
        # backfill da data de venda: vendas antigas não têm data exata guardada, então
        # estima pela data do post (fallback: criação) e marca como estimada (venda_estimada=1).
        # Daqui pra frente a data vem certinha (manual no editor / scraper carimba na detecção).
        c.execute(
            "UPDATE pecas SET vendida_em = COALESCE(substr(postado_em,1,10), substr(criado_em,1,10)), "
            "venda_estimada = 1 WHERE vendida = 1 AND (vendida_em IS NULL OR vendida_em = '')")
        # backfill do histórico por peça: toda peça JÁ vendida ganha um evento 'VENDIDA' (uma vez só,
        # via NOT IN), datado pela data da venda — pra o histórico não nascer vazio nas vendas antigas.
        c.execute(
            "INSERT INTO peca_eventos (peca_id, criado_em, tipo, texto, origem) "
            "SELECT id, COALESCE(vendida_em, substr(criado_em,1,10)), 'VENDIDA', '', 'histórico' "
            "FROM pecas WHERE vendida = 1 AND id NOT IN (SELECT peca_id FROM peca_eventos)")


@contextmanager
def conn():
    c = sqlite3.connect(settings.DB_PATH)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA foreign_keys = ON")
    try:
        yield c
        c.commit()
    finally:
        c.close()


def rows(cur):
    return [dict(r) for r in cur.fetchall()]


def row(cur):
    r = cur.fetchone()
    return dict(r) if r else None
