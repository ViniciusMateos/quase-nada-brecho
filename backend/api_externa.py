"""
API externa (v1) — o Muse (agente na nuvem) lê os drops e as peças pra montar os posts
do Instagram e mostrar pra aprovação. Especificação: "API — Brechó Quase Nada" (08/12/2026).

CHAVE ÚNICA (15/12): o cofre do Muse guarda um segredo só por conexão, então cada função tem a sua
chave, mandada direto em `Authorization: Bearer <chave>`, sem OAuth:
  - bqn_leitura_…  lê tudo, não escreve nada;
  - bqn_garimpo_…  só escreve garimpo, não lê nada: POST /v1/garimpos registra a compra num bazar e cria
    as peças como RASCUNHO, POST /v1/pieces/{id}/photos anexa o print de cada uma e PATCH
    /v1/pieces/{id}/note deixa uma nota nela (garimpos.py).
O par client_id + client_secret (OAuth) é o modelo antigo da leitura: quem já tem continua usando até
revogar, mas não dá mais pra gerar.

ACESSO COMPLETO DE LEITURA (Vinicius, 09/12): o Muse também analisa e gera relatórios, então vê
TUDO o que o app tem — custo, lucro, consignado, observação, histórico de cada peça, saldo de cada
drop, dashboard, vendas por dia e histórico das raspagens (escopos read:finance e read:history,
que toda credencial de leitura ganha). Ficam de fora só os segredos do servidor (tokens, sessão do Instagram, push tokens) — não são "informação do app".

Segurança (tudo obrigatório na spec):
  - OAuth 2.0 Client Credentials (modelo antigo): POST /v1/oauth/token com client_id + client_secret (HTTP Basic
    ou no corpo) → JWT HS256 de 30 min, escopo `read:drops read:pieces`. Nenhuma escrita.
  - O segredo só existe na hora da criação (o app mostra UMA vez); no banco fica o SHA-256.
  - Revogação imediata, sem redeploy: o token carrega o id da credencial e TODA chamada confere se
    ela continua ativa — revogar no app derruba na hora os tokens já emitidos.
  - Só HTTPS: o nginx manda X-Forwarded-Proto e a porta 8020 é fechada no firewall; HTTP = 403.
  - Chave única: 32 bytes aleatórios, não expira (o painel avisa pra trocar a cada 90 dias), no banco só
    o SHA-256, revogação na hora. Garimpo: 30 req/min, cada uso em api_escritas com os 4 últimos da chave.
  - Sem credencial = 401, escopo insuficiente = 403; erros no formato {"error": {code, message}}.
  - Rate limit de 60/min por credencial (429 + Retry-After). 10 falhas de credencial em 5 min no
    mesmo IP = IP bloqueado 15 min + push de alerta no app.
  - CORS negado em /v1 (preflight recusado e cabeçalhos Access-Control-* removidos).
  - Log de acesso (api_acessos): data, últimos 4 da chave (ou do client_id), método, rota, status, IP.
  - Fotos por URL assinada (HMAC) que expira em 1 h: /v1/photos/<arquivo>?exp=…&sig=….
  - Escopos: read:drops + read:pieces (catálogo) · read:finance (custo, lucro, consignado,
    dashboard, vendas) · read:history (histórico da peça, raspagens). Sem o escopo o campo/rota
    não vem. O app não guarda dado de cliente (nome, telefone, endereço, pagamento).
A chave que assina os tokens e as fotos vem de BRECHO_API_JWT_SECRET (ambiente) ou, sem ela, de
data/.api_jwt_secret (gerada na 1ª vez, 0600, fora do git).
"""
import asyncio
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timezone
from urllib.parse import unquote

import jwt
from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse, JSONResponse

import drops
import fotos_drop
import garimpos
import history
import pecas
import settings
from db import conn, row, rows

TTL_TOKEN = 30 * 60                 # token de acesso: 30 min (spec: 15–60)
TTL_FOTO = 60 * 60                  # URL assinada da foto: 1 h
ESCOPOS = ("read:drops", "read:pieces", "read:finance", "read:history")
ESCOPO_GARIMPO = "write:garimpos"
TIPOS = {"leitura": ESCOPOS, "escrita": (ESCOPO_GARIMPO,)}   # cada credencial é de UM tipo só
PREFIXOS = {"leitura": "bqn_leitura_", "escrita": "bqn_garimpo_"}   # o começo da chave diz o tipo
LIMITE_MIN = 60                     # requisições por minuto por credencial
LIMITE_ESCRITA_MIN = 30             # garimpos por minuto por chave
LIMITE_FOTOS_MIN = 60               # fotos por minuto por chave (contadas à parte: um garimpo tem dezenas)
LIMITE_NOTAS_MIN = 60               # notas por minuto por chave (idem)
CORPO_MAX = 20 * 1024 * 1024        # POST /garimpos com fotos (o nginx corta em 25 MB)
FALHAS_MAX, FALHAS_JANELA, BLOQUEIO = 10, 5 * 60, 15 * 60
MAX_ATIVAS = 2                      # 2 ativas = dá pra trocar sem derrubar o Muse no meio
ROTACAO_DIAS = 90                   # o painel avisa pra trocar depois disso
LOG_DIAS = 90                       # quanto tempo o log de acesso fica guardado
ISS, AUD = "quase-nada-brecho", "brecho-api-v1"
STATUS_DROP = {"rascunho": "draft", "agendado": "scheduled", "publicado": "published"}

SCHEMA = """
CREATE TABLE IF NOT EXISTS api_clientes (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id    TEXT    NOT NULL UNIQUE,
    secret_hash  TEXT    NOT NULL,            -- SHA-256 da chave / client_secret (nunca o segredo)
    secret_ult4  TEXT    NOT NULL,
    nome         TEXT,
    escopos      TEXT    NOT NULL DEFAULT 'read:drops read:pieces read:finance read:history',
    criado_em    TEXT    NOT NULL DEFAULT (datetime('now')),
    ultimo_uso   TEXT,
    revogado_em  TEXT
);
CREATE TABLE IF NOT EXISTS api_acessos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    criado_em  TEXT    NOT NULL DEFAULT (datetime('now')),
    cliente    TEXT,                          -- só os 4 últimos da chave (ou do client_id, no OAuth)
    metodo     TEXT,
    rota       TEXT,
    status     INTEGER,
    ip         TEXT
);
CREATE INDEX IF NOT EXISTS idx_api_acessos_em ON api_acessos(criado_em);
"""


def init():
    with conn() as c:
        c.executescript(SCHEMA)
        if "tipo" not in {r[1] for r in c.execute("PRAGMA table_info(api_clientes)")}:
            c.execute("ALTER TABLE api_clientes ADD COLUMN tipo TEXT NOT NULL DEFAULT 'leitura'")
        # chave_unica = 0 só no par client_id + client_secret antigo da leitura
        if "chave_unica" not in {r[1] for r in c.execute("PRAGMA table_info(api_clientes)")}:
            c.execute("ALTER TABLE api_clientes ADD COLUMN chave_unica INTEGER NOT NULL DEFAULT 0")
            c.execute("UPDATE api_clientes SET chave_unica = 1 WHERE tipo = 'escrita'")
        # linhagem: trocar a chave (1 clique) mantém o acesso aos rascunhos que a anterior criou
        if "raiz_id" not in {r[1] for r in c.execute("PRAGMA table_info(api_clientes)")}:
            c.execute("ALTER TABLE api_clientes ADD COLUMN raiz_id INTEGER")
        # garimpos de antes dessa coluna: a auditoria diz qual chave criou
        c.execute("UPDATE garimpos SET cliente_id = (SELECT COALESCE(a.raiz_id, a.id) FROM api_escritas e "
                  "JOIN api_clientes a ON a.secret_ult4 = e.cliente AND a.tipo = 'escrita' "
                  "AND a.criado_em <= e.criado_em AND (a.revogado_em IS NULL OR a.revogado_em >= e.criado_em) "
                  "WHERE e.garimpo_id = garimpos.id AND e.resultado = 'criado') WHERE cliente_id IS NULL")
        # cada credencial ativa tem exatamente os escopos do TIPO dela: a de leitura nunca ganha
        # write:garimpos e a de escrita nunca ganha leitura
        for tipo, escopos in TIPOS.items():
            c.execute("UPDATE api_clientes SET escopos = ? WHERE revogado_em IS NULL AND tipo = ? AND escopos != ?",
                      (" ".join(escopos), tipo, " ".join(escopos)))


# ───────────────────────────── segredo de assinatura ─────────────────────────────
_CHAVE = None


def _chave() -> bytes:
    global _CHAVE
    if _CHAVE:
        return _CHAVE
    env = os.environ.get("BRECHO_API_JWT_SECRET", "").strip()
    if env:
        _CHAVE = env.encode()
        return _CHAVE
    arq = settings.DATA_DIR / ".api_jwt_secret"
    if not arq.exists():
        arq.write_text(secrets.token_urlsafe(48), encoding="utf-8")
        try:
            os.chmod(arq, 0o600)
        except Exception:
            pass
    _CHAVE = arq.read_text(encoding="utf-8").strip().encode()
    return _CHAVE


def _sha(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


# ───────────────────────────── JSON 100% ASCII ─────────────────────────────
class JSONAscii(JSONResponse):
    """JSON com acento/emoji ESCAPADO (\\u00e9) — o corpo sai 100% ASCII. O Muse lia tudo que era
    ASCII (/drops) mas "caía a conexão" em toda resposta com acento (as peças: chapéu, condição, ❌):
    o lado dele não aguenta UTF-8 cru. Qualquer leitor de JSON volta o \\u00e9 pra "é"."""
    def render(self, content) -> bytes:
        return json.dumps(content, ensure_ascii=True, allow_nan=False, separators=(",", ":")).encode("ascii")


# ───────────────────────────── erros no formato da spec ─────────────────────────────
class ApiErro(Exception):
    def __init__(self, status, code, message, headers=None):
        super().__init__(message)
        self.status, self.code, self.message, self.headers = status, code, message, headers or {}


def _resposta_erro(e: ApiErro) -> JSONResponse:
    return JSONAscii({"error": {"code": e.code, "message": e.message}}, status_code=e.status,
                        headers={**e.headers, "Cache-Control": "no-store"})


async def handler_erro(_request, exc: ApiErro):
    return _resposta_erro(exc)


_SEM_CREDENCIAL = {"WWW-Authenticate": 'Bearer realm="brecho"'}


def _ip(request: Request) -> str:
    return (request.headers.get("x-real-ip") or (request.client.host if request.client else "") or "?")


# ───────────────────────────── limites e bloqueio (memória) ─────────────────────────────
_lock = threading.Lock()
_falhas = defaultdict(deque)        # ip -> horários das falhas de credencial
_bloqueados = {}                    # ip -> bloqueado até (epoch)
_uso = defaultdict(deque)           # client_id -> horários das chamadas (janela de 60 s)
_uso_gravado = {}                   # credencial -> último update de ultimo_uso (evita escrever toda hora)


def _checar_bloqueio(ip):
    agora = time.time()
    with _lock:
        ate = _bloqueados.get(ip)
        if ate and ate <= agora:
            _bloqueados.pop(ip, None)
            ate = None
    if ate:
        raise ApiErro(429, "blocked", "Muitas tentativas inválidas. Tente de novo mais tarde.",
                      {"Retry-After": str(int(ate - agora) + 1)})


def _registrar_falha(ip):
    agora = time.time()
    bloqueou = False
    with _lock:
        dq = _falhas[ip]
        dq.append(agora)
        while dq and dq[0] < agora - FALHAS_JANELA:
            dq.popleft()
        if len(dq) >= FALHAS_MAX:
            _bloqueados[ip] = agora + BLOQUEIO
            dq.clear()
            bloqueou = True
    if bloqueou:
        def _avisar():
            try:
                import notify
                notify.enviar("API do brechó: IP bloqueado",
                              f"{FALHAS_MAX} tentativas com credencial inválida em 5 min vindas de {ip}. "
                              f"Bloqueado por {BLOQUEIO // 60} min.", {"tipo": "api"})
            except Exception:
                pass
        threading.Thread(target=_avisar, daemon=True).start()


def _rate(chave, limite=LIMITE_MIN):
    agora = time.time()
    with _lock:
        dq = _uso[chave]
        while dq and dq[0] <= agora - 60:
            dq.popleft()
        if len(dq) >= limite:
            espera = int(60 - (agora - dq[0])) + 1
            raise ApiErro(429, "rate_limited", f"Limite de {limite} requisições por minuto.",
                          {"Retry-After": str(max(1, espera))})
        dq.append(agora)


def _tocar_uso(cred_id):
    agora = time.time()
    if agora - _uso_gravado.get(cred_id, 0) < 60:
        return
    _uso_gravado[cred_id] = agora
    with conn() as c:
        c.execute("UPDATE api_clientes SET ultimo_uso = datetime('now') WHERE id = ?", (cred_id,))


# ───────────────────────────── credenciais ─────────────────────────────
def _validar_cliente(client_id, secret):
    """Credencial de leitura ANTIGA (OAuth) ativa com esse client_id + secret, ou None. Sempre calcula o
    hash (tempo igual). Chave única não passa por aqui: não tem OAuth."""
    h = _sha(secret or "")
    if not client_id or not secret:
        return None
    with conn() as c:
        r = row(c.execute("SELECT * FROM api_clientes WHERE client_id = ? AND revogado_em IS NULL "
                          "AND tipo = 'leitura' AND chave_unica = 0", (client_id,)))
    if r and hmac.compare_digest(r["secret_hash"], h):
        return r
    return None


def _cliente_ativo(cred_id, client_id):
    with conn() as c:
        return row(c.execute("SELECT * FROM api_clientes WHERE id = ? AND client_id = ? "
                             "AND revogado_em IS NULL AND tipo = 'leitura'", (cred_id, client_id)))


def _por_chave(chave):
    """Credencial ATIVA dona dessa chave única, ou None. Busca pelo hash: a chave não fica no banco. O
    client_secret antigo não serve de chave (chave_unica = 0)."""
    tipo = next((t for t, p in PREFIXOS.items() if chave.startswith(p)), None)
    with conn() as c:
        return row(c.execute("SELECT * FROM api_clientes WHERE secret_hash = ? AND tipo = ? AND chave_unica = 1 "
                             "AND revogado_em IS NULL", (_sha(chave), tipo)))


def _cred_publica(r):
    dias = None
    try:
        dias = int((time.time() - time.mktime(time.strptime(r["criado_em"], "%Y-%m-%d %H:%M:%S"))) // 86400)
    except Exception:
        pass
    return {
        "id": r["id"], "client_id": r["client_id"], "nome": r["nome"],
        "secret_final": r["secret_ult4"], "escopos": r["escopos"].split(), "tipo": r["tipo"],
        "chave_unica": bool(r["chave_unica"]),
        "criado_em": r["criado_em"], "ultimo_uso": r["ultimo_uso"], "revogado_em": r["revogado_em"],
        "ativa": r["revogado_em"] is None, "dias": dias,
        "trocar": r["revogado_em"] is None and dias is not None and dias >= ROTACAO_DIAS,
    }


def criar_credencial(nome=None, substituir=False, tipo="leitura"):
    """Nova chave única do `tipo` (leitura | escrita). `substituir` revoga as ativas DO MESMO TIPO na
    mesma hora (troca em 1 clique). Devolve a chave em texto UMA vez (em `client_secret`) — depois só
    existe o hash. O client_id é só um nome interno."""
    if tipo not in TIPOS:
        raise ValueError("tipo de credencial inválido")
    client_id = "bqn_client_" + secrets.token_hex(8)
    secret = PREFIXOS[tipo] + secrets.token_urlsafe(32)   # 32 bytes aleatórios
    with conn() as c:
        raiz = None
        if substituir:
            raiz = c.execute("SELECT COALESCE(raiz_id, id) FROM api_clientes WHERE revogado_em IS NULL AND tipo = ? "
                             "ORDER BY id DESC LIMIT 1", (tipo,)).fetchone()
            c.execute("UPDATE api_clientes SET revogado_em = datetime('now') "
                      "WHERE revogado_em IS NULL AND tipo = ?", (tipo,))
        ativas = c.execute("SELECT COUNT(*) FROM api_clientes WHERE revogado_em IS NULL AND tipo = ?",
                           (tipo,)).fetchone()[0]
        if ativas >= MAX_ATIVAS:
            raise ValueError(f"Já tem {MAX_ATIVAS} credenciais ativas — revogue uma antes de gerar outra.")
        cur = c.execute("INSERT INTO api_clientes (client_id, secret_hash, secret_ult4, nome, escopos, tipo, raiz_id, chave_unica) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
                        (client_id, _sha(secret), secret[-4:], (nome or "Muse").strip()[:60] or "Muse",
                         " ".join(TIPOS[tipo]), tipo, raiz[0] if raiz else None))
        r = row(c.execute("SELECT * FROM api_clientes WHERE id = ?", (cur.lastrowid,)))
    return {"credencial": _cred_publica(r), "client_secret": secret}


def revogar_credencial(cred_id):
    with conn() as c:
        c.execute("UPDATE api_clientes SET revogado_em = datetime('now') "
                  "WHERE id = ? AND revogado_em IS NULL", (cred_id,))
        r = row(c.execute("SELECT * FROM api_clientes WHERE id = ?", (cred_id,)))
    return _cred_publica(r) if r else None


def painel():
    base = settings.BRECHO_PUBLIC_BASE.rstrip("/") + "/v1"
    agora = time.time()
    with conn() as c:
        creds = rows(c.execute("SELECT * FROM api_clientes ORDER BY revogado_em IS NOT NULL, id DESC LIMIT 10"))
        acessos = rows(c.execute("SELECT criado_em, cliente, metodo, rota, status, ip FROM api_acessos "
                                 "ORDER BY id DESC LIMIT 30"))
    with _lock:
        bloq = [{"ip": ip, "ate": int(ate)} for ip, ate in _bloqueados.items() if ate > agora]
    return {"base_url": base, "token_url": base + "/oauth/token", "escopos": list(ESCOPOS),
            "ttl_token_min": TTL_TOKEN // 60, "credenciais": [_cred_publica(r) for r in creds],
            "acessos": acessos, "bloqueados": bloq,
            "garimpo_url": base + "/garimpos", "escopo_escrita": ESCOPO_GARIMPO,
            "escritas": garimpos.escritas_recentes()}


# ───────────────────────────── middleware (/v1) ─────────────────────────────
_ABERTAS = ("/v1/oauth/token", "/v1/photos/")      # não usam Bearer (token: client creds; foto: assinatura)


async def middleware(request: Request, call_next):
    """Tudo que passa em /v1: só HTTPS, CORS negado, Bearer exigido antes de rotear (sem credencial
    não dá nem pra descobrir que rota existe), 500 no formato da spec, log de acesso."""
    path = request.url.path
    if not path.startswith("/v1"):
        return await call_next(request)
    request.state.cliente = None
    try:
        if request.headers.get("x-forwarded-proto", "").lower() != "https":
            resp = _resposta_erro(ApiErro(403, "https_required", "Só HTTPS."))
        elif request.method == "OPTIONS":
            resp = _resposta_erro(ApiErro(403, "cors_denied", "CORS não é permitido nesta API."))
        elif not path.startswith(_ABERTAS) and \
                not request.headers.get("authorization", "").lower().startswith("bearer "):
            resp = _resposta_erro(ApiErro(401, "unauthorized", "Credencial ausente ou inválida.",
                                          _SEM_CREDENCIAL))
        else:
            resp = await call_next(request)
    except ApiErro as e:
        resp = _resposta_erro(e)
    except Exception:
        resp = _resposta_erro(ApiErro(500, "server_error", "Erro no servidor."))
    for h in [k for k in resp.headers.keys() if k.lower().startswith("access-control-")]:
        del resp.headers[h]
    if "cache-control" not in resp.headers:
        resp.headers["Cache-Control"] = "no-store"
    resp.headers["X-Content-Type-Options"] = "nosniff"
    try:
        with conn() as c:
            c.execute("INSERT INTO api_acessos (cliente, metodo, rota, status, ip) VALUES (?, ?, ?, ?, ?)",
                      (request.state.cliente, request.method, path[:200], resp.status_code, _ip(request)))
    except Exception:
        pass
    return resp


# ───────────────────────────── autenticação das rotas ─────────────────────────────
def exigir(*escopos, limite=LIMITE_MIN, balde=""):
    """`balde` conta o limite por minuto à parte do resto da credencial."""
    def dep(request: Request):
        ip = _ip(request)
        _checar_bloqueio(ip)
        auth = request.headers.get("authorization", "")
        if not auth.lower().startswith("bearer "):
            raise ApiErro(401, "unauthorized", "Credencial ausente ou inválida.", _SEM_CREDENCIAL)
        token = auth[7:].strip()
        if token.startswith("bqn_"):                # chave única (não é JWT)
            cred = _por_chave(token)
            if not cred:
                _registrar_falha(ip)
                raise ApiErro(401, "unauthorized", "Credencial ausente ou inválida.", _SEM_CREDENCIAL)
            request.state.cliente = cred["secret_ult4"]
            if not escopos or not set(escopos) <= set(cred["escopos"].split()):
                raise ApiErro(403, "forbidden", "Sem permissão para isso.")
            _rate(cred["client_id"] + balde, limite)
            _tocar_uso(cred["id"])
            return {"sub": cred["client_id"], "cid": cred["id"], "scope": cred["escopos"],
                    "raiz": cred["raiz_id"] or cred["id"]}
        try:
            claims = jwt.decode(token, _chave(), algorithms=["HS256"], audience=AUD,
                                issuer=ISS, options={"require": ["exp", "iat", "sub", "cid"]})
        except jwt.ExpiredSignatureError:
            raise ApiErro(401, "token_expired", "Token expirado — peça outro em /v1/oauth/token.",
                          {"WWW-Authenticate": 'Bearer realm="brecho", error="invalid_token"'})
        except Exception:
            _registrar_falha(ip)
            raise ApiErro(401, "unauthorized", "Credencial ausente ou inválida.", _SEM_CREDENCIAL)
        cred = _cliente_ativo(claims.get("cid"), claims.get("sub"))
        if not cred:
            raise ApiErro(401, "unauthorized", "Credencial revogada.", _SEM_CREDENCIAL)
        request.state.cliente = str(claims["sub"])[-4:]
        if not set(escopos) <= set(str(claims.get("scope", "")).split()):
            raise ApiErro(403, "forbidden", "Sem permissão para isso.")
        _rate(claims["sub"], limite)
        _tocar_uso(cred["id"])
        return claims
    return dep


# ───────────────────────────── mapeamento pro formato da spec ─────────────────────────────
def _cm(v):
    try:
        n = float(str(v).replace(",", ".").strip())
    except Exception:
        return None
    return int(n) if n == int(n) else round(n, 1)


def _foto_assinada(imagem_url):
    """URL da foto: local → assinada (1 h); externa (CDN antiga do IG) → como está."""
    if not imagem_url:
        return None
    if re.match(r"^https?://", imagem_url):
        return imagem_url
    m = re.match(r"^/uploads/([\w.\-]+)", imagem_url)
    if not m:
        return None
    arq = m.group(1)
    exp = int(time.time()) + TTL_FOTO
    sig = _assinar_foto(arq, exp)
    return f"{settings.BRECHO_PUBLIC_BASE.rstrip('/')}/v1/photos/{arq}?exp={exp}&sig={sig}"


def _assinar_foto(arq, exp):
    d = hmac.new(_chave(), f"foto:{arq}:{exp}".encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(d[:24]).decode().rstrip("=")


def _cents(v):
    try:
        return int(round(float(v or 0) * 100))
    except Exception:
        return 0


def _medidas_extras(p):
    """Medidas especiais (boné/tênis): [{'tipo': 'Circunferência', 'valor': '59'}, …]."""
    try:
        return [m for m in json.loads(p.get("medida") or "[]")
                if isinstance(m, dict) and str(m.get("tipo") or "").strip() and str(m.get("valor") or "").strip()]
    except Exception:
        return []


_ABREV = {"Circunferência": "circunferência", "Palmilha": "palmilha"}


def _legenda(p):
    """A legenda do post IGUAL à que o app gera (gerarTemplate do EditorPeca) — ou a customizada,
    se a peça está travada ("Manual") com template próprio."""
    if p.get("so_manual") and (p.get("template") or "").strip():
        return p["template"]
    nome = (p.get("nome") or "").strip() or (p.get("item") or "").strip()
    L = ["| ❌VENDIDA❌", "", nome] if p.get("vendida") else [f"| {nome}".rstrip()]
    partes = []
    if (p.get("largura") or "").strip():
        partes.append(f"l {p['largura'].strip()}cm")
    if (p.get("comprimento") or "").strip():
        partes.append(f"c {p['comprimento'].strip()}cm")
    for m in _medidas_extras(p):
        t = str(m["tipo"]).strip()
        n = _ABREV.get(t, t.lower()).strip()
        partes.append(f"{n} {str(m['valor']).strip()}cm" if n else f"{str(m['valor']).strip()}cm")
    med = " ".join(partes)
    tam = (p.get("tamanho") or "").strip()
    if tam and med:
        L.append(f"tam.: {tam} ({med})")
    elif tam:
        L.append(f"tam.: {tam}")
    elif med:
        L.append(f"({med})")
    if (p.get("condicao") or "").strip():
        L.append(f"condição: {p['condicao'].strip()}")
    L.append("")
    v = float(p.get("venda") or 0)
    if not p.get("vendida") and v > 0:
        L.append("R$:" + (str(int(v)) if v == int(v) else str(v).replace(".", ",")))
    obs = (p.get("observacao") or "").strip()
    if obs:
        L += ["", obs]
    L += ["", 'comente "fila"', ".", "."]
    tags = ["#brechoonline", "#brecho"] + ([f"#p{p['num']}"] if p.get("num") is not None else [])
    L.append(" ".join(tags))
    return re.sub(r"\n{3,}", "\n\n", "\n".join(L))


def _drop_ref(p):
    """Id da API do drop da peça: manual pelo drop_id; peça do Insta sem drop manual pela data do post."""
    if p.get("drop_id") is not None:
        return f"drop-{p['drop_id']}"
    if p.get("origem") == "scraper" and p.get("postado_em"):
        return f"drop-{p['postado_em']}"
    return None


_carr_cache = {"t": 0.0, "v": {}}


def _carrosseis():
    """{peca_id: [arquivos do carrossel na ordem]} — cache de 2 s pra uma lista de 458 peças não
    fazer 458 consultas (e mudança feita no app aparece quase na hora)."""
    agora = time.time()
    if agora - _carr_cache["t"] > 2:
        _carr_cache["v"] = fotos_drop.carrosseis()
        _carr_cache["t"] = agora
    return _carr_cache["v"]


def _fotos_peca(p):
    """Fotos da peça pra postar: o CARROSSEL montado no app (na ordem, a 1ª é a capa); sem
    carrossel, a capa de sempre. URLs assinadas (1 h)."""
    carr = _carrosseis().get(p.get("id")) or []
    if carr:
        return [u for u in (_foto_assinada(f"/uploads/{a}") for a in carr) if u], "carousel"
    capa = _foto_assinada(p.get("imagem_url"))
    return ([capa] if capa else []), "cover"


def _peca_api(p, fin=False):
    """Peça no formato da spec + o resto do que o app tem. `fin` (escopo read:finance) inclui
    custo, quanto fica pra mim, lucro e consignado."""
    num = p.get("num")
    medidas = {"width_cm": _cm(p.get("largura")), "length_cm": _cm(p.get("comprimento"))}
    extras = [{"name": str(m["tipo"]).strip(), "cm": _cm(m.get("valor"))} for m in _medidas_extras(p)]
    extras = [e for e in extras if e["cm"] is not None]
    if extras:
        medidas["others"] = extras
    venda = p.get("venda") or 0
    fotos, origem_fotos = _fotos_peca(p)
    vendida = bool(p.get("vendida"))
    out = {
        "id": f"p{num}" if num else f"x{p['id']}",
        "code": f"#p{num}" if num else None,
        "name": (p.get("nome") or p.get("item") or "").strip(),
        "size": (p.get("tamanho") or "").strip() or None,
        "measurements": medidas,
        "condition": (p.get("condicao") or "").strip() or None,
        "price_cents": int(round(venda * 100)) if venda and venda > 0 else None,
        "status": "sold" if vendida else "available",
        "photos": fotos,                   # na ORDEM do carrossel do Instagram
        "photos_source": origem_fotos,     # carousel = montado no app · cover = só a capa
        # ── além da spec: o resto do que o app mostra ──
        "category": (p.get("item") or "").strip() or None,
        "notes": (p.get("observacao") or "").strip() or None,
        "caption": _legenda(p),
        "drop_id": _drop_ref(p),
        "origin": "instagram" if p.get("origem") == "scraper" else "manual",
        "instagram_url": f"https://www.instagram.com/p/{p['code']}/" if p.get("code") else None,
        "posted_at": p.get("postado_em"),
        "sold_at": p.get("vendida_em") if vendida else None,
        "sold_at_estimated": bool(p.get("venda_estimada")) if vendida else False,
        "locked": bool(p.get("so_manual")),
        "created_at": p.get("criado_em"),
    }
    if fin:
        receita = pecas._receita(p)                       # consignada: só a parte que fica pra mim
        compra = float(p.get("compra") or 0)
        consig = None
        if p.get("consignado"):
            fixo = (p.get("consig_tipo") or "pct") == "valor"
            consig = {"type": "fixed" if fixo else "percent",
                      "percent": None if fixo else p.get("consig_pct"),
                      "fixed_cents": _cents(p.get("consig_valor")) if fixo else None}
        out["finance"] = {
            "cost_cents": _cents(compra),
            "my_revenue_cents": _cents(receita),
            # vendida = lucro realizado; disponível = lucro se vender pelo preço atual
            "profit_cents": _cents(receita - compra),
            "profit_realized": vendida,
            "consigned": bool(p.get("consignado")),
            "consignment": consig,
        }
    return out


def _todas_pecas():
    """Todas as peças (formato do app) + criado_em, que o _peca_dict não leva."""
    with conn() as c:
        rs = rows(c.execute("SELECT p.*, d.nome AS drop_nome, d.data AS drop_data "
                            "FROM pecas p LEFT JOIN drops d ON d.id = p.drop_id "
                            # rascunho de garimpo não é peça do catálogo ainda: a leitura não vê
                            "WHERE p.rascunho = 0 ORDER BY p.num"))
    out = []
    for r in rs:
        p = pecas._peca_dict(r)
        p["criado_em"] = r.get("criado_em")
        out.append(p)
    return out


def _stats_drop(d):
    return {
        "pieces": d.get("qtd_pecas", 0), "sold": d.get("vendidas", 0), "available": d.get("disponiveis", 0),
        "revenue_cents": _cents(d.get("faturamento")),               # vendido (só a minha parte)
        "profit_cents": _cents(d.get("lucro")),                      # lucro do que vendeu
        "spent_cents": _cents(d.get("gasto")),                       # custo de todas as peças do drop
        "projected_revenue_cents": _cents(d.get("projecao")),        # se vender tudo
        "projected_profit_cents": _cents(d.get("projecao_lucro")),
        "sold_out": bool(d.get("sold_out")),
    }


def _drops_api(fin=False):
    """Drops do app (manuais + histórico do Insta agrupado pela data do post), mais novo primeiro.
    `fin` inclui o saldo de cada drop (faturamento, lucro, gasto, projeção)."""
    out = []
    with conn() as c:     # fotos subidas na pasta de cada drop (total e quantas ainda sem peça)
        cont = {r[0]: (r[1] or 0, r[2] or 0) for r in c.execute(
            "SELECT drop_id, COUNT(*), SUM(peca_id IS NULL) FROM drop_fotos GROUP BY drop_id")}
    for d in drops.listar_todos()["drops"]:
        if d["tipo"] == "manual":
            did = f"drop-{d['id']}"
        elif d.get("data"):
            did = f"drop-{d['data']}"
        else:
            continue                        # peça do Insta sem data de post: não é um drop
        item = {
            "id": did,
            "number": d.get("numero"),
            "title": f"Drop {d.get('numero')}",
            "scheduled_at": d.get("data"),  # o app guarda só a DATA do drop (AAAA-MM-DD), sem hora
            "status": STATUS_DROP.get(d.get("status"), "draft"),
            "pieces_count": d.get("qtd_pecas", 0),
            "type": "manual" if d["tipo"] == "manual" else "instagram",
            "name": d.get("nome"),
            "_tipo": d["tipo"], "_id": d.get("id"), "_data": d.get("data"),
        }
        if d["tipo"] == "manual":
            tot, sem = cont.get(d["id"], (0, 0))
            item["photos"] = {"total": tot, "unassigned": sem}   # unassigned > 0 = ainda montando
        if fin:
            item["stats"] = _stats_drop(d)
        out.append(item)
    out.sort(key=lambda x: -(x["number"] or 0))
    return out


def _tem(claims, escopo):
    return escopo in str((claims or {}).get("scope", "")).split()


def _dashboard_api(desde=None, ate=None):
    """O dashboard do app (mesma conta), com nomes em inglês e dinheiro em centavos."""
    raw = pecas.dashboard(desde=desde, ate=ate)
    k = raw.get("kpis") or {}
    por_num = {d["number"]: d["id"] for d in _drops_api()}
    return {
        "period": {"from": desde, "to": ate,
                   "note": "vendas filtradas pela data da venda; o estoque é sempre o atual"},
        "kpis": {
            "pieces_total": k.get("total", 0), "sold": k.get("vendidas", 0), "available": k.get("disponiveis", 0),
            "sell_through_pct": k.get("taxa_venda", 0),
            "revenue_cents": _cents(k.get("faturamento")), "cogs_cents": _cents(k.get("cmv")),
            "profit_cents": _cents(k.get("lucro")), "margin_pct": k.get("margem_pct", 0), "roi_pct": k.get("roi_pct", 0),
            "avg_ticket_cents": _cents(k.get("ticket_medio")), "avg_cost_cents": _cents(k.get("custo_medio")),
            "invested_total_cents": _cents(k.get("investido_total")),
            "stock_value_cents": _cents(k.get("estoque_valor")), "stock_cost_cents": _cents(k.get("estoque_custo")),
            "stock_potential_profit_cents": _cents(k.get("estoque_lucro_potencial")),
        } if k else None,
        "by_drop": [{"drop_id": por_num.get(x.get("numero")), "number": x.get("numero"), "date": x.get("drop") or None,
                     "pieces": x.get("total", 0), "sold": x.get("vendidas", 0),
                     "revenue_cents": _cents(x.get("faturamento")), "profit_cents": _cents(x.get("lucro"))}
                    for x in raw.get("por_drop", [])],
        "by_category": [{"category": x.get("item"), "pieces": x.get("total", 0), "sold": x.get("vendidas", 0),
                         "revenue_cents": _cents(x.get("faturamento")), "profit_cents": _cents(x.get("lucro"))}
                        for x in raw.get("por_categoria", [])],
    }


def _vendas_api(desde=None, ate=None):
    """Vendas pela data da venda (o calendário do app): total por dia + as peças vendidas."""
    vend = [p for p in _todas_pecas() if p.get("vendida") and (p.get("vendida_em") or "")[:10]
            and (not desde or p["vendida_em"][:10] >= desde) and (not ate or p["vendida_em"][:10] <= ate)]
    vend.sort(key=lambda p: (p["vendida_em"][:10], p.get("num") or 0))
    dias = defaultdict(lambda: {"sold": 0, "revenue_cents": 0, "profit_cents": 0})
    for p in vend:
        d = dias[p["vendida_em"][:10]]
        rec = pecas._receita(p)
        d["sold"] += 1
        d["revenue_cents"] += _cents(rec)
        d["profit_cents"] += _cents(rec - float(p.get("compra") or 0))
    return {"period": {"from": desde, "to": ate},
            "days": [{"date": k, **v} for k, v in sorted(dias.items())],
            "pieces": [_peca_api(p, fin=True) for p in vend]}


_RE_DATA = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _datas(desde, ate):
    for v in (desde, ate):
        if v and not _RE_DATA.match(v):
            raise ApiErro(400, "bad_request", "Datas no formato AAAA-MM-DD.")
    return desde or None, ate or None


def _publico(d):
    return {k: v for k, v in d.items() if not k.startswith("_")}


def _achar_drop(drop_id):
    for d in _drops_api():
        if d["id"] == drop_id:
            return d
    raise ApiErro(404, "not_found", "Drop não encontrado.")


# ───────────────────────────── rotas ─────────────────────────────
router = APIRouter(prefix="/v1", include_in_schema=False, default_response_class=JSONAscii)


def _oauth_erro(status, erro, descricao, headers=None):
    return JSONAscii({"error": erro, "error_description": descricao}, status_code=status,
                        headers={**(headers or {}), "Cache-Control": "no-store", "Pragma": "no-cache"})


@router.post("/oauth/token")
async def token(request: Request):
    """OAuth 2.0 Client Credentials (RFC 6749 §4.4). Corpo form-urlencoded (ou JSON):
    grant_type=client_credentials [&scope=...]; credencial em HTTP Basic ou client_id/client_secret."""
    ip = _ip(request)
    _checar_bloqueio(ip)
    ctype = request.headers.get("content-type", "")
    try:
        corpo = dict(await request.json()) if "json" in ctype else dict(await request.form())
    except Exception:
        corpo = {}
    cid = csec = None
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("basic "):
        try:
            a, _, b = base64.b64decode(auth[6:].strip()).decode().partition(":")
            cid, csec = unquote(a), unquote(b)
        except Exception:
            cid = csec = None
    cid = cid or corpo.get("client_id")
    csec = csec or corpo.get("client_secret")
    if corpo.get("grant_type") != "client_credentials":
        return _oauth_erro(400, "unsupported_grant_type", "Use grant_type=client_credentials.")
    cred = _validar_cliente(cid, csec)
    if not cred:
        _registrar_falha(ip)
        return _oauth_erro(401, "invalid_client", "Credencial inválida.",
                           {"WWW-Authenticate": 'Basic realm="brecho"'})
    permitidos = cred["escopos"].split()
    pedidos = str(corpo.get("scope") or "").split() or permitidos
    if not set(pedidos) <= set(permitidos):
        return _oauth_erro(400, "invalid_scope", f"Escopos permitidos: {' '.join(permitidos)}.")
    request.state.cliente = cid[-4:]
    _rate("token:" + cid)
    agora = int(time.time())
    claims = {"iss": ISS, "aud": AUD, "sub": cid, "cid": cred["id"], "scope": " ".join(pedidos),
              "iat": agora, "exp": agora + TTL_TOKEN, "jti": secrets.token_hex(8)}
    tok = jwt.encode(claims, _chave(), algorithm="HS256")
    _tocar_uso(cred["id"])
    with conn() as c:                       # faxina do log de acesso (fica LOG_DIAS dias)
        c.execute("DELETE FROM api_acessos WHERE criado_em < datetime('now', ?)", (f"-{LOG_DIAS} days",))
    return JSONAscii({"access_token": tok, "token_type": "Bearer", "expires_in": TTL_TOKEN,
                         "scope": " ".join(pedidos)},
                        headers={"Cache-Control": "no-store", "Pragma": "no-cache"})


@router.get("/drops")
async def listar_drops(c=Depends(exigir("read:drops"))):
    return {"drops": [_publico(d) for d in _drops_api(_tem(c, "read:finance"))]}


@router.get("/drops/{drop_id}")
async def obter_drop(drop_id: str, c=Depends(exigir("read:drops"))):
    d = next((x for x in _drops_api(_tem(c, "read:finance")) if x["id"] == drop_id), None)
    if not d:
        raise ApiErro(404, "not_found", "Drop não encontrado.")
    return _publico(d)


@router.get("/drops/{drop_id}/pieces")
async def pecas_do_drop(drop_id: str, c=Depends(exigir("read:drops", "read:pieces"))):
    d = _achar_drop(drop_id)
    fin = _tem(c, "read:finance")
    lista = [p for p in _todas_pecas() if _drop_ref(p) == d["id"]]
    return {"drop_id": d["id"], "pieces": [_peca_api(p, fin) for p in lista]}


@router.get("/drops/{drop_id}/photos")
async def fotos_drop_api(drop_id: str, _c=Depends(exigir("read:drops", "read:pieces"))):
    """A "pasta" do drop: o carrossel de cada peça (fotos na ORDEM do Instagram, a 1ª é a capa) e as
    fotos que ainda não foram pra peça nenhuma. `ready` = toda peça tem carrossel e a pasta esvaziou."""
    d = _achar_drop(drop_id)
    pecas_drop = [p for p in _todas_pecas() if _drop_ref(p) == d["id"]]
    carr = fotos_drop.carrosseis()      # leitura fresca, sem o cache de 2 s
    itens = []
    for p in pecas_drop:
        arqs = carr.get(p["id"]) or []
        itens.append({"piece_id": f"p{p['num']}" if p.get("num") else f"x{p['id']}",
                      "code": f"#p{p['num']}" if p.get("num") else None,
                      "name": (p.get("nome") or p.get("item") or "").strip(),
                      "photos": [_foto_assinada(f"/uploads/{a}") for a in arqs]})
    soltas = fotos_drop.sem_peca(d["_id"]) if d["_tipo"] == "manual" else []
    return {"drop_id": d["id"],
            "ready": bool(itens) and all(i["photos"] for i in itens) and not soltas,
            "pieces": itens,
            "unassigned": [_foto_assinada(f"/uploads/{a}") for a in soltas]}


@router.get("/pieces")
async def listar_pecas(status: str = None, drop_id: str = None, origin: str = None,
                       c=Depends(exigir("read:pieces"))):
    """Catálogo inteiro (todas as peças, vendidas e disponíveis), na ordem do #p.
    Filtros opcionais: status=available|sold · drop_id=drop-… (ou none = sem drop) · origin=manual|instagram."""
    fin = _tem(c, "read:finance")
    out = []
    for p in _todas_pecas():
        a = _peca_api(p, fin)
        if status and a["status"] != status:
            continue
        if drop_id and (a["drop_id"] or "none") != drop_id:
            continue
        if origin and a["origin"] != origin:
            continue
        out.append(a)
    return {"count": len(out), "pieces": out}


def _achar_peca(piece_id):
    m = re.fullmatch(r"#?p?(\d+)", unquote(piece_id).strip().lower())
    p = None
    if m:
        n = int(m.group(1))
        p = next((x for x in _todas_pecas() if x.get("num") == n), None)
    if not p:
        raise ApiErro(404, "not_found", "Peça não encontrada.")
    return p


@router.get("/pieces/{piece_id}")
async def obter_peca(piece_id: str, c=Depends(exigir("read:pieces"))):
    return _peca_api(_achar_peca(piece_id), _tem(c, "read:finance"))


@router.get("/pieces/{piece_id}/history")
async def historico_peca(piece_id: str, _c=Depends(exigir("read:pieces", "read:history"))):
    """O que aconteceu com a peça (criada, nova do Insta, preço mudou, vendida, dividida, conferir)."""
    p = _achar_peca(piece_id)
    evs = pecas.historico(p["id"])["eventos"]
    return {"piece_id": f"p{p['num']}", "events": [
        {"at": e.get("criado_em"), "type": e.get("tipo"), "text": e.get("texto") or None,
         "origin": e.get("origem")} for e in evs]}


@router.get("/dashboard")
async def dashboard(from_: str = Query(None, alias="from"), to: str = None,
                    _c=Depends(exigir("read:finance"))):
    """O dashboard do app: KPIs (faturamento, lucro, margem, ROI, ticket, estoque…), por drop e por
    categoria. from/to (AAAA-MM-DD) filtram as VENDAS pela data da venda; sem eles, tudo."""
    return _dashboard_api(*_datas(from_, to))


@router.get("/sales")
async def vendas(from_: str = Query(None, alias="from"), to: str = None,
                 _c=Depends(exigir("read:finance", "read:pieces"))):
    """Vendas por dia (o calendário do app) + as peças vendidas no período, com custo e lucro."""
    return _vendas_api(*_datas(from_, to))


@router.get("/scraper-runs")
async def raspagens(limit: int = 100, _c=Depends(exigir("read:history"))):
    """Histórico das raspagens do Instagram (as runs do app): quando, quanto durou, status e saldo."""
    regs = history.listar(limite=max(1, min(int(limit or 100), 1000)))
    out = []
    for r in regs:
        out.append({
            "id": r.get("id"), "status": r.get("status"),
            "started_at": _iso(r.get("started_at")), "ended_at": _iso(r.get("ended_at")),
            "duration_s": r.get("duracao_s"), "summary": r.get("saldo") or {},
        })
    return {"count": len(out), "runs": out}


def _iso(ts):
    try:
        return datetime.fromtimestamp(float(ts), tz=timezone.utc).astimezone().isoformat(timespec="seconds")
    except Exception:
        return None


@router.get("/export")
async def exportar(c=Depends(exigir("read:drops", "read:pieces"))):
    """Tudo de uma vez pra análise/relatório: drops, todas as peças e (com read:finance) o
    dashboard e as vendas por dia; (com read:history) o histórico das raspagens."""
    fin, hist = _tem(c, "read:finance"), _tem(c, "read:history")
    out = {
        "generated_at": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
        "currency": "BRL (valores *_cents em centavos)",
        "drops": [_publico(d) for d in _drops_api(fin)],
        "pieces": [_peca_api(p, fin) for p in _todas_pecas()],
    }
    if fin:
        out["dashboard"] = _dashboard_api()
        out["sales_by_day"] = _vendas_api()["days"]
    if hist:
        out["scraper_runs"] = [{"id": r.get("id"), "status": r.get("status"),
                                "started_at": _iso(r.get("started_at")), "summary": r.get("saldo") or {}}
                               for r in history.listar(limite=200)]
    return out


async def _json(request: Request, maximo):
    """Corpo JSON, cortado no limite sem carregar um corpo gigante na memória."""
    corpo = bytearray()
    async for pedaco in request.stream():
        corpo += pedaco
        if len(corpo) > maximo:
            raise ApiErro(413, "payload_too_large", f"Corpo acima de {maximo // 1024} KB.")
    try:
        return json.loads(bytes(corpo))
    except Exception:
        raise ApiErro(400, "bad_request", "O corpo precisa ser um JSON válido.")


async def _no_rascunho(piece_id, funcao, *args):
    """Roda funcao(num, *args) do garimpos.py e traduz os erros: 404 igual pra peça que não existe e
    pra que não é dessa chave, 409 pra que já saiu do rascunho."""
    m = re.fullmatch(r"#?p?(\d{1,9})", unquote(piece_id).strip().lower())
    try:
        if not m:
            raise garimpos.NaoAchada()
        return await asyncio.to_thread(funcao, int(m.group(1)), *args)
    except garimpos.NaoAchada:
        raise ApiErro(404, "not_found", "Rascunho não encontrado entre os criados por essa chave.")
    except garimpos.NaoPode as e:
        raise ApiErro(409, "conflict", str(e))
    except garimpos.Invalido as e:
        raise ApiErro(400, "bad_request", str(e))


@router.post("/garimpos")
async def criar_garimpo(request: Request, cred=Depends(exigir(ESCOPO_GARIMPO, limite=LIMITE_ESCRITA_MIN))):
    """Registra um garimpo de bazar: 1 garimpo + N peças em RASCUNHO, numa transação só.
    201 = criado · 200 = essa Idempotency-Key já existia (devolve o mesmo garimpo, sem duplicar)."""
    chave = (request.headers.get("idempotency-key") or "").strip()
    if not re.fullmatch(r"[\x21-\x7e]{1,200}", chave):
        raise ApiErro(400, "idempotency_key_required",
                      "Mande o cabeçalho Idempotency-Key (1 a 200 caracteres, sem espaço).")
    payload = await _json(request, CORPO_MAX)
    try:
        resp, criado = await asyncio.to_thread(garimpos.criar, payload, chave, request.state.cliente, _ip(request),
                                              cred["raiz"])
    except garimpos.Invalido as e:
        raise ApiErro(400, "bad_request", str(e))
    return JSONAscii(resp, status_code=201 if criado else 200, headers={"Cache-Control": "no-store"})


@router.post("/pieces/{piece_id}/photos")
async def anexar_foto(piece_id: str, request: Request,
                      cred=Depends(exigir(ESCOPO_GARIMPO, limite=LIMITE_FOTOS_MIN, balde=":fotos"))):
    """Anexa 1 foto (multipart, campo `photo`) num rascunho criado por essa chave.
    201 = anexada · 200 = essa mesma foto já estava na peça (mesmo id e posição)."""
    recado = "Mande multipart/form-data com 1 foto por vez, no campo photo."
    if not request.headers.get("content-type", "").lower().startswith("multipart/form-data"):
        raise ApiErro(415, "unsupported_media_type", recado)
    grande = ApiErro(413, "payload_too_large", f"A foto passou de {garimpos.MAX_FOTO // (1024 * 1024)} MB.")
    tam = request.headers.get("content-length", "")
    if tam.isdigit() and int(tam) > garimpos.MAX_FOTO + 64 * 1024:
        raise grande
    try:
        form = await request.form(max_files=1, max_fields=5)
    except Exception:
        raise ApiErro(400, "bad_request", recado)
    try:
        arq = form.get("photo") or form.get("file")
        raw = await arq.read(garimpos.MAX_FOTO + 1) if hasattr(arq, "read") else b""
    finally:
        await form.close()
    if not raw:
        raise ApiErro(400, "bad_request", recado)
    if len(raw) > garimpos.MAX_FOTO:
        raise grande
    resp, criada = await _no_rascunho(piece_id, garimpos.anexar_foto, raw, cred["raiz"], request.state.cliente,
                                      _ip(request))
    return JSONAscii(resp, status_code=201 if criada else 200, headers={"Cache-Control": "no-store"})


@router.patch("/pieces/{piece_id}/note")
async def anotar(piece_id: str, request: Request,
                 cred=Depends(exigir(ESCOPO_GARIMPO, limite=LIMITE_NOTAS_MIN, balde=":notas"))):
    """Deixa ou troca a nota ({"note": "..."}; vazia apaga) num rascunho criado por essa chave."""
    payload = await _json(request, 64 * 1024)
    resp = await _no_rascunho(piece_id, garimpos.anotar, payload, cred["raiz"])
    return JSONAscii(resp, headers={"Cache-Control": "no-store"})


@router.get("/photos/{arquivo}")
async def foto(arquivo: str, exp: int = 0, sig: str = ""):
    """Foto por URL assinada: vale até `exp` (no máx. 1 h depois de gerada)."""
    agora = int(time.time())
    if (not re.fullmatch(r"[\w.\-]+", arquivo) or exp < agora or exp > agora + TTL_FOTO + 60
            or not hmac.compare_digest(_assinar_foto(arquivo, exp), sig or "")):
        raise ApiErro(403, "forbidden", "Link da foto inválido ou expirado.")
    caminho = settings.UPLOADS_DIR / arquivo
    if not caminho.is_file():
        raise ApiErro(404, "not_found", "Foto não encontrada.")
    return FileResponse(caminho, headers={"Cache-Control": "private, max-age=600"})


@router.api_route("/{resto:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def nao_existe(resto: str, _c=Depends(exigir())):
    raise ApiErro(404, "not_found", "Não encontrado.")
