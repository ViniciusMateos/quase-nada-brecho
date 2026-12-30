"""
Cliente da API oficial de publicação do Instagram. Publicar é igual nos dois logins que servem pra
conta própria (nenhum precisa de Página); muda o endereço e o token, e salvar_token() descobre qual é:
  - "facebook"  = Unified Login, o único que app novo da Meta oferece: graph.facebook.com, permissões
                  instagram_basic + instagram_content_publish. O token não se renova por aqui: ou não
                  vence, ou vence na data escolhida no painel.
  - "instagram" = Instagram Login (apps antigos): graph.instagram.com, permissões instagram_business_basic
                  + instagram_business_content_publish, token de 60 dias que renova sozinho.

O TOKEN fica só em data/.ig_publicacao.json (0600, fora do git). Entra por `python
configurar_instagram.py` no servidor: nunca passa pelo app, nunca sai em resposta nem em log. Vai no
cabeçalho Authorization (URL acaba em log); as únicas exceções são a renovação e a consulta da validade,
que a Meta só aceita com o token na URL. Todo texto de erro passa por _limpar() antes de sair daqui.

A API não tem agendamento: quem segura a hora é o postagem.py.
"""
import json
import logging
import os
import re
import time

import httpx

import settings

BASES = {"facebook": "https://graph.facebook.com", "instagram": "https://graph.instagram.com"}
ARQUIVO = settings.DATA_DIR / ".ig_publicacao.json"
VALIDADE = 60 * 86400              # token do Instagram Login: 60 dias
RENOVAR_FALTANDO = 30 * 86400      # renova sozinho quando faltar menos que isso

logging.getLogger("httpx").setLevel(logging.WARNING)      # em INFO o httpx escreve a URL inteira no log


class SemResposta(Exception):
    """Não deu pra saber o que aconteceu (timeout, conexão caiu, 5xx sem corpo)."""


class ErroIG(Exception):
    """O Instagram respondeu com erro. `tipo`:
      limite      = cota de publicação / ritmo de chamadas → para o lote inteiro
      token       = token vencido, revogado ou sem permissão → para o lote inteiro
      restrita    = conta bloqueada/restrita por atividade → para o lote inteiro
      nao_pronta  = a mídia ainda está processando → espera e tenta a MESMA de novo
      transitorio = soluço do lado deles → vale tentar de novo
      outro       = problema da peça (foto, legenda…) → só ela falha"""

    def __init__(self, tipo, msg, code=None, sub=None, http=None):
        super().__init__(msg)
        self.tipo, self.code, self.sub, self.http = tipo, code, sub, http


PARA_O_LOTE = ("limite", "token", "restrita")


# ───────────────────────────── token ─────────────────────────────
def _ler():
    try:
        return json.loads(ARQUIVO.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _gravar(d):
    tmp = ARQUIVO.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)     # já nasce fechado pra outros usuários
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(d, f)
    os.replace(tmp, ARQUIVO)


def conectado():
    d = _ler()
    return bool(d.get("token") and d.get("ig_id"))


def conta():
    """Só o que pode aparecer no app (nunca o token)."""
    d = _ler()
    if not (d.get("token") and d.get("ig_id")):
        return {"conectado": False, "usuario": None, "expira_em": None}
    return {"conectado": True, "usuario": d.get("usuario"), "expira_em": d.get("expira_em")}


def validade():
    """Pro configurar_instagram.py: 'nunca' | 'renova' | 'data' | 'desconhecida'."""
    d = _ler()
    if d.get("host", "instagram") == "instagram":
        return "renova"
    return "data" if d.get("expira_em") else "nunca" if d.get("nao_vence") else "desconhecida"


def remover():
    ARQUIVO.unlink(missing_ok=True)


def _contas_do_token(token):
    """(host, {usuario: id}) — descobre de qual login o token é perguntando pra cada um."""
    erro = None
    for host in (("instagram", "facebook") if token.startswith("IG") else ("facebook", "instagram")):
        try:
            if host == "facebook":         # aqui /me é o usuário do sistema, não a conta do Instagram
                r = _pedir("GET", "/me/assigned_instagram_accounts", token=token, host=host,
                           params={"fields": "id,username", "limit": 100})
            else:
                r = _pedir("GET", "/me", token=token, host=host, params={"fields": "user_id,username"})
        except ErroIG as e:
            if e.tipo in ("limite", "transitorio"):
                raise
            erro = erro or e
            continue
        achadas = r["data"] if isinstance(r.get("data"), list) else [r]
        return host, {str(c.get("username") or "").lower(): str(c.get("user_id") or c.get("id") or "") for c in achadas}
    raise erro


def _validade_unificado(token):
    """(expira_em, nao_vence) do token do Unified Login. (None, False) = a Meta não disse."""
    try:
        d = _pedir("GET", "/debug_token", token=token, host="facebook", params={"input_token": token}).get("data") or {}
        ate = d.get("expires_at")
        return (float(ate) if ate else None), ate == 0
    except (ErroIG, SemResposta, TypeError, ValueError):
        return None, False


def salvar_token(token):
    """Confere o token com a Meta e guarda. Recusa se for de outra conta ou se não puder publicar."""
    token = (token or "").strip()
    if not token:
        raise ValueError("token vazio")
    host, contas = _contas_do_token(token)
    if not contas:
        raise ValueError("o token funciona, mas não tem nenhuma conta do Instagram ligada a ele. No painel da "
                         f"Meta, adicione @{settings.IG_USUARIO} e gere outro")
    ig_id = contas.get(settings.IG_USUARIO)
    if not ig_id:
        raise ValueError(f"esse token é de {', '.join('@' + (u or '?') for u in contas)}, e o app só posta em "
                         f"@{settings.IG_USUARIO}")
    try:
        _pedir("GET", f"/{ig_id}/content_publishing_limit", token=token, host=host, params={"fields": "quota_usage"})
    except ErroIG as e:
        if e.tipo == "token":
            raise ValueError(f"o token é da conta certa, mas não pode publicar ({e})")
    agora = time.time()
    expira, nunca = (agora + VALIDADE, False) if host == "instagram" else _validade_unificado(token)
    _gravar({"token": token, "host": host, "ig_id": ig_id, "usuario": settings.IG_USUARIO, "salvo_em": agora,
             "expira_em": expira, "nao_vence": nunca})
    return conta()


def renovar_se_preciso():
    """Renova o token de 60 dias. None = não precisava; True/False = renovou? O do Unified Login não se
    renova: None se não tem data pra vencer, False quando a data está chegando (aí alguém avisa)."""
    d = _ler()
    if not d.get("token") or not d.get("expira_em"):
        return None
    agora = time.time()
    if d["expira_em"] - agora > RENOVAR_FALTANDO:
        return None
    if d.get("host", "instagram") != "instagram":
        return False
    if agora - d.get("salvo_em", 0) < 25 * 3600:
        return None
    try:
        r = _pedir("GET", "/refresh_access_token", versao=False, token=d["token"], no_cabecalho=False,
                   params={"grant_type": "ig_refresh_token", "access_token": d["token"]})
        if not r.get("access_token"):
            return False
        _gravar({**d, "token": r["access_token"], "salvo_em": agora,
                 "expira_em": agora + float(r.get("expires_in") or VALIDADE)})
        return True
    except (ErroIG, SemResposta):
        return False


# ───────────────────────────── chamadas ─────────────────────────────
def _limpar(txt, token=None):
    txt = str(txt or "")
    for t in (token, _ler().get("token")):
        if t:
            txt = txt.replace(t, "***")
    return re.sub(r"((?:access|input)_token=)[^&\s\"']+", r"\1***", txt)[:400]


_RECADOS = {       # subcódigo → o que dizer pro Vinicius
    2207042: "limite diário de posts do Instagram",
    2207050: "a conta do Instagram está restrita. Abra o app do Instagram e resolva o aviso",
    2207051: "o Instagram bloqueou a publicação por atividade suspeita",
    2207052: "o Instagram não conseguiu baixar a foto do servidor",
    2207003: "o Instagram demorou demais pra baixar a foto",
    2207004: "foto com mais de 8 MB",
    2207005: "formato de foto que o Instagram não aceita (só JPEG)",
    2207009: "proporção da foto fora do que o Instagram aceita",
    2207010: "legenda grande demais (2200 caracteres, 30 hashtags)",
    2207028: "quantidade de fotos que o Instagram não aceita no carrossel",
}


def _classificar(http, e):
    code, sub = e.get("code"), e.get("error_subcode")
    msg = _RECADOS.get(sub) or e.get("error_user_msg") or e.get("message") or f"erro {http}"
    if sub in (2207050, 2207051) or code == 25:
        tipo = "restrita"
    elif sub == 2207042 or http == 429 or code in (4, 9, 17, 32, 613, 80002):
        tipo = "limite"
    elif code in (102, 190):
        tipo, msg = "token", "o acesso ao Instagram venceu ou foi revogado. Precisa colocar um token novo"
    elif code == 10 or (isinstance(code, int) and 200 <= code <= 299):
        tipo, msg = "token", "o token do Instagram não tem permissão pra isso. Gere outro com a permissão de publicar"
    elif sub == 2207027 or code == 9007:
        tipo = "nao_pronta"
    elif e.get("is_transient") or code in (-1, -2, 1, 2) or sub in (2207001, 2207003, 2207008, 2207020, 2207052):
        tipo = "transitorio"
    else:
        tipo = "outro"
    return ErroIG(tipo, _limpar(msg), code, sub, http)


def _pedir(metodo, caminho, params=None, data=None, timeout=40, token=None, versao=True, no_cabecalho=True,
           host=None, corpo=None):
    salvo = _ler()
    token = token or salvo.get("token")
    if not token:
        raise ErroIG("token", "o Instagram ainda não foi conectado no servidor")
    url = BASES[host or salvo.get("host") or "instagram"] + (f"/{settings.IG_API_VERSAO}" if versao else "") + caminho
    cab = {"Authorization": f"Bearer {token}"} if no_cabecalho else {}
    try:
        r = httpx.request(metodo, url, params=params, data=data, headers=cab, timeout=timeout,
                          **({"json": corpo} if corpo else {}))
    except httpx.HTTPError as e:
        raise SemResposta(type(e).__name__) from None      # `from None`: o erro original carrega a URL
    _anotar_uso(r.headers)
    try:
        resp = r.json()
    except Exception:
        resp = None
    if isinstance(resp, dict) and isinstance(resp.get("error"), dict):
        raise _classificar(r.status_code, resp["error"])
    if r.status_code == 429:
        raise ErroIG("limite", "o Instagram pediu pra parar (429)", http=429)
    if r.status_code >= 500 or not isinstance(resp, dict):
        raise SemResposta(f"HTTP {r.status_code}")
    if r.status_code >= 400:
        raise ErroIG("outro", f"o Instagram recusou (HTTP {r.status_code})", http=r.status_code)
    return resp


def _eu():
    return _ler().get("ig_id") or "me"


_uso = {"pct": 0.0, "em": 0.0}


def _anotar_uso(cab):
    """Quanto da cota de chamadas a Meta diz que já foi: o maior dos 3 números (chamadas, CPU, tempo), em %."""
    try:
        bruto = cab.get("x-business-use-case-usage") or cab.get("x-app-usage")
        if not bruto:
            return
        d = json.loads(bruto)
        itens = [x for v in d.values() for x in v] if any(isinstance(v, list) for v in d.values()) else [d]
        _uso.update(pct=max(float(x.get(k) or 0) for x in itens for k in ("call_count", "total_cputime", "total_time")),
                    em=time.time())
    except Exception:
        pass


def uso():
    """% da cota usado (0 se a última notícia tem mais de 1 h)."""
    return _uso["pct"] if time.time() - _uso["em"] < 3600 else 0.0


def _id(r):
    if not r.get("id"):
        raise SemResposta("resposta sem id")
    return str(r["id"])


def criar_item(url):
    """Container de UMA foto do carrossel. Não publica nada."""
    return _id(_pedir("POST", f"/{_eu()}/media", data={"image_url": url, "is_carousel_item": "true"}, timeout=60))


def criar_foto(url, legenda):
    """Container de post com 1 foto só (o Instagram não faz carrossel com menos de 2)."""
    return _id(_pedir("POST", f"/{_eu()}/media", data={"image_url": url, "caption": legenda}, timeout=60))


def criar_carrossel(itens, legenda):
    """Container do carrossel: `itens` na ORDEM em que as fotos aparecem."""
    return _id(_pedir("POST", f"/{_eu()}/media", timeout=60,
                      data={"media_type": "CAROUSEL", "children": ",".join(itens), "caption": legenda}))


def situacao(container):
    """(status_code, detalhe): FINISHED | IN_PROGRESS | PUBLISHED | ERROR | EXPIRED."""
    r = _pedir("GET", f"/{container}", params={"fields": "status_code,status"})
    return r.get("status_code"), _limpar(r.get("status"))


def publicar(container):
    """Publica o container e devolve o id da mídia. SemResposta aqui NÃO quer dizer que não saiu."""
    return _id(_pedir("POST", f"/{_eu()}/media_publish", data={"creation_id": container}, timeout=100))


def midia(media_id):
    return _pedir("GET", f"/{media_id}",
                  params={"fields": "id,caption,permalink,shortcode,timestamp,media_type,children{id}"})


def recentes(quantos=50):
    """Últimos posts do perfil — pra saber se uma peça já está lá."""
    r = _pedir("GET", f"/{_eu()}/media", params={"fields": "id,caption,permalink,shortcode,timestamp",
                                                 "limit": quantos})
    return r.get("data") or []


def cota():
    """{usado, total} de publicações nas últimas 24 h, ou None se o Instagram não disser."""
    r = _pedir("GET", f"/{_eu()}/content_publishing_limit", params={"fields": "quota_usage,config"})
    d = (r.get("data") or [{}])[0]
    total = (d.get("config") or {}).get("quota_total")
    if d.get("quota_usage") is None or not total:
        return None
    return {"usado": int(d["quota_usage"]), "total": int(total)}


# ───────────────────────────── leitura (instagram_leitura.py) ─────────────────────────────
def _paginas(caminho, campos, por_vez, max_paginas=40):
    """Junta as páginas pelo cursor. O link `next` pronto da Meta não é usado: ele traz o token na URL."""
    tudo, depois = [], None
    for _ in range(max_paginas):
        r = _pedir("GET", caminho, params={"fields": campos, "limit": por_vez, **({"after": depois} if depois else {})})
        tudo += r.get("data") or []
        pag = r.get("paging") or {}
        depois = (pag.get("cursors") or {}).get("after")
        if not pag.get("next") or not depois:
            break
    return tudo


def todos_os_posts():
    return _paginas(f"/{_eu()}/media", "id,caption,permalink,shortcode,timestamp,media_type,media_url,thumbnail_url,"
                                       "like_count,comments_count", 100)


def contagens():
    """Contador de comentários e legenda de TODOS os posts (466 em ~3 s, 5 chamadas), pra volta rápida. A
    legenda vem só pra ela ver que MUDOU (vendida, preço); quem aplica a mudança é a volta inteira (ver
    instagram_leitura._sincronizar). Pedir só alguns posts (`?ids=`) a Meta não aceita mais (v26+)."""
    return _paginas(f"/{_eu()}/media", "id,caption,permalink,shortcode,timestamp,comments_count,like_count", 100)


def perfil():
    return _pedir("GET", f"/{_eu()}", params={"fields": "followers_count,media_count"})


def comentarios(media_id):
    """Comentários do post com as respostas. O Instagram não devolve todos (ver instagram_leitura.py)."""
    return _paginas(f"/{media_id}/comments", "id,text,timestamp,username,from{id,username},"
                                             "replies.limit(50){id,text,timestamp,username,from{id,username}}", 50)


def mensagem_privada(comentario_id, texto):
    """Direct pra quem comentou. A Meta só aceita 1 por comentário, até 7 dias depois dele."""
    return _pedir("POST", f"/{_eu()}/messages", corpo={"recipient": {"comment_id": comentario_id},
                                                       "message": {"text": texto}})


def responder_comentario(comentario_id, texto):
    """Resposta pública embaixo do comentário."""
    return _pedir("POST", f"/{comentario_id}/replies", data={"message": texto})


def dm_liberada():
    """A conta deixa outro app mexer no direct? É um ajuste dentro do app do Instagram."""
    try:
        _pedir("GET", f"/{_eu()}/conversations", params={"platform": "instagram", "limit": 1, "fields": "id"})
        return True
    except ErroIG as e:
        if e.code in (10, 200):
            return False
        raise
