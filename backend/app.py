"""
Quase Nada Brechó — API.

Gestão do brechó: cataloga peças (com foto), organiza em drops e agenda o
cronograma. Fonte de verdade = SQLite local (data/brecho.db) + imagens em
data/uploads (servidas em /uploads).

Rodar local:   uvicorn app:app --reload --port 8020
Auth:          header `Authorization: Bearer <BRECHO_API_TOKEN>`
"""
import asyncio
import shutil
import uuid
from pathlib import Path

from fastapi import Depends, FastAPI, Header, HTTPException, UploadFile, File, WebSocket
from fastapi.responses import FileResponse, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

import api_externa
import baixa_venda
import drops
import fotos_drop
import garimpos
import history
import instagram_leitura
import liveactivity
import notify
import pecas
import postagem
import scraper
import settings
from db import init_db
from run_manager import RunManager

app = FastAPI(title="Quase Nada Brechó — API", version="1.5.2")
app.add_middleware(
    CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"],
)
init_db()
app.mount("/uploads", StaticFiles(directory=str(settings.UPLOADS_DIR)), name="uploads")
mgr = RunManager()

# API externa (/v1) pro Muse — OAuth 2.0 Client Credentials: lê tudo e, com credencial própria, registra
# garimpo. O middleware fica POR FORA do CORS (registrado depois = mais externo): recusa o preflight e
# tira os Access-Control-* de /v1.
fotos_drop.init()
garimpos.init()
api_externa.init()
postagem.init()
instagram_leitura.init()
baixa_venda.init()
app.include_router(api_externa.router)
app.add_exception_handler(api_externa.ApiErro, api_externa.handler_erro)


@app.middleware("http")
async def _api_externa_mw(request, call_next):
    return await api_externa.middleware(request, call_next)


@app.on_event("startup")
def _ligar_postagem():
    postagem.ligar()        # relógio que publica os drops agendados na hora (só no servidor de verdade)
    instagram_leitura.ligar()      # 20 em 20 s: comentários, direct e legenda que mudou; 5 em 5 min o resto
    baixa_venda.ligar()            # marcou vendida no app → legenda, story e destaque pelo robô do emulador


def auth(authorization: str = Header(None)):
    if authorization != f"Bearer {settings.API_TOKEN}":
        raise HTTPException(401, "token inválido")


# ─────────────── painel da API externa (no app, com o token do app) ───────────────
@app.get("/brecho/api-externa", dependencies=[Depends(auth)])
async def api_externa_painel():
    return api_externa.painel()


@app.post("/brecho/api-externa/credenciais", dependencies=[Depends(auth)])
async def api_externa_criar(payload: dict = None):
    p = payload or {}
    try:
        return api_externa.criar_credencial(p.get("nome"), bool(p.get("substituir")), p.get("tipo") or "leitura")
    except ValueError as e:
        raise HTTPException(409, str(e))


@app.post("/brecho/api-externa/credenciais/{cred_id}/revogar", dependencies=[Depends(auth)])
async def api_externa_revogar(cred_id: int):
    r = api_externa.revogar_credencial(cred_id)
    if not r:
        raise HTTPException(404, "credencial não encontrada")
    return r


# ───────────────────────────── geral ─────────────────────────────
@app.get("/health")
async def health():
    return {"ok": True, "app": "quase-nada-brecho"}


# ───────────────────────────── dashboard ─────────────────────────
@app.get("/brecho/dashboard", dependencies=[Depends(auth)])
async def dashboard(desde: str | None = None, ate: str | None = None):
    # desde/ate = janela de vendas (YYYY-MM-DD); sem eles, retorna tudo
    return pecas.dashboard(desde=desde or None, ate=ate or None)


# ───────────────────────────── peças ─────────────────────────────
@app.get("/brecho/pecas", dependencies=[Depends(auth)])
async def listar_pecas():
    r = pecas.listar()
    na_fila = instagram_leitura.resumo_por_peca()      # só aqui: a API externa usa o pecas.listar() puro
    for p in r["pecas"]:
        p["fila"] = na_fila.get(p["id"], 0)
    return r


@app.post("/brecho/pecas", dependencies=[Depends(auth)])
async def add_peca(payload: dict):
    return pecas.add(payload)


@app.put("/brecho/pecas/{peca_id}", dependencies=[Depends(auth)])
async def editar_peca(peca_id: int, payload: dict):
    antes = pecas.obter(peca_id)
    p = pecas.editar(peca_id, payload)
    if not p:
        raise HTTPException(404, "peça não encontrada")
    # marcou vendida no app → baixa no Instagram (o robô); desmarcou antes dela sair → cancela
    if antes and "vendida" in (payload or {}) and bool(antes.get("vendida")) != bool(p.get("vendida")):
        try:
            if p.get("vendida"):
                await asyncio.to_thread(baixa_venda.agendar, peca_id)
            else:
                await asyncio.to_thread(baixa_venda.cancelar, peca_id)
        except baixa_venda.Recusado:
            pass                 # o robô já começou: a peça desmarca igual, o app mostra a baixa
    return p


@app.get("/brecho/pecas/{peca_id}/historico", dependencies=[Depends(auth)])
async def peca_historico(peca_id: int):
    """Histórico da peça: o que aconteceu com ela (vendida, preço mudou, nova…) — do mais novo
    pro mais antigo. Alimenta a seção 'Histórico' no detalhe da peça."""
    return await asyncio.to_thread(pecas.historico, peca_id)


@app.delete("/brecho/pecas/{peca_id}", dependencies=[Depends(auth)])
async def remover_peca(peca_id: int):
    pecas.remover(peca_id)
    return {"ok": True}


@app.post("/brecho/pecas/{peca_id}/dividir", dependencies=[Depends(auth)])
async def dividir_peca(peca_id: int, payload: dict):
    """Vendeu só uma parte de um conjunto: a parte vira peça vendida, o conjunto fica com o resto."""
    try:
        return pecas.dividir(peca_id, payload)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/brecho/pecas/completar", dependencies=[Depends(auth)])
async def completar_pecas(payload: dict = None):
    """{ids: [...]}: tira várias do rascunho de uma vez. Devolve {completadas, falhas: [{id, motivo}]}."""
    ids = (payload or {}).get("ids")
    if not isinstance(ids, list) or not ids:
        raise HTTPException(400, "mande ids")
    try:
        return await asyncio.to_thread(pecas.completar_varias, ids)
    except (TypeError, ValueError):
        raise HTTPException(400, "ids inválidos")


@app.post("/brecho/pecas/{peca_id}/completar", dependencies=[Depends(auth)])
async def completar_peca(peca_id: int):
    """Rascunho do garimpo vira peça de verdade (precisa do nome; o preço pode vir depois)."""
    try:
        p = pecas.completar(peca_id)
    except ValueError as e:
        raise HTTPException(400, str(e))
    if not p:
        raise HTTPException(404, "peça não encontrada")
    return p


@app.get("/brecho/pecas/{peca_id}/garimpo-fotos", dependencies=[Depends(auth)])
async def garimpo_fotos(peca_id: int):
    """Prints que o Muse anexou (referência do garimpo, fora do carrossel do post)."""
    return {"fotos": garimpos.fotos(peca_id)}


@app.post("/brecho/pecas/{peca_id}/imagem", dependencies=[Depends(auth)])
async def upload_imagem(peca_id: int, file: UploadFile = File(...)):
    if not pecas.obter(peca_id):
        raise HTTPException(404, "peça não encontrada")
    ext = Path(file.filename or "").suffix.lower() or ".jpg"
    if ext not in (".jpg", ".jpeg", ".png", ".webp", ".heic"):
        raise HTTPException(400, "formato de imagem não suportado")
    nome = f"{peca_id}-{uuid.uuid4().hex[:8]}{ext}"
    destino = settings.UPLOADS_DIR / nome
    with destino.open("wb") as f:
        shutil.copyfileobj(file.file, f)
    return pecas.set_imagem(peca_id, nome)


@app.get("/mini/{arquivo}")
async def miniatura(arquivo: str):
    """Foto pequena pras listas (a inteira continua em /uploads, aberta do mesmo jeito)."""
    if Path(arquivo).name != arquivo or arquivo.startswith("."):
        raise HTTPException(404, "foto não encontrada")
    cam = await asyncio.to_thread(fotos_drop.miniatura, arquivo)
    if not cam:
        raise HTTPException(404, "foto não encontrada")
    return FileResponse(cam, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400"})


# ─────────────── Instagram da loja: fila dos comentários, números e mensagem automática ───────────────
async def _insta(fn, *args, **kw):
    try:
        return await asyncio.to_thread(fn, *args, **kw)
    except instagram_leitura.Recusado as e:
        raise HTTPException(409, str(e))


@app.get("/brecho/pecas/{peca_id}/instagram", dependencies=[Depends(auth)])
async def peca_instagram(peca_id: int):
    """Curtidas, comentários e a fila dessa peça. {"post": null} = ainda sem post."""
    return await _insta(instagram_leitura.da_peca, peca_id)


@app.get("/brecho/fila", dependencies=[Depends(auth)])
async def fila_do_brecho():
    """Quem comentou "fila" em cada peça, por ordem de chegada."""
    return await _insta(instagram_leitura.fila)


@app.get("/brecho/insta", dependencies=[Depends(auth)])
async def insta_situacao():
    return await _insta(instagram_leitura.situacao)


@app.post("/brecho/insta/conferir", dependencies=[Depends(auth)])
async def insta_conferir():
    """Confere agora em vez de esperar a próxima volta."""
    return await _insta(instagram_leitura.conferir_agora)


@app.get("/brecho/insta/numeros", dependencies=[Depends(auth)])
async def insta_numeros():
    return await _insta(instagram_leitura.numeros)


@app.get("/brecho/insta/mudancas", dependencies=[Depends(auth)])
async def insta_mudancas():
    """O que a checagem (e a raspagem) mudou nas peças nos últimos 45 dias + a situação da checagem."""
    return await _insta(instagram_leitura.mudancas)


async def _baixa(fn, *args):
    try:
        return await asyncio.to_thread(fn, *args)
    except baixa_venda.Recusado as e:
        raise HTTPException(409, str(e))


@app.get("/brecho/pecas/{peca_id}/baixa", dependencies=[Depends(auth)])
async def peca_baixa(peca_id: int):
    """A baixa da peça no Instagram (legenda, story, destaque): a última e se dá pra fazer."""
    return await _baixa(baixa_venda.estado, peca_id)


@app.post("/brecho/pecas/{peca_id}/baixa", dependencies=[Depends(auth)])
async def peca_baixa_acao(peca_id: int, payload: dict = None):
    """{acao: cancelar | agora | refazer}."""
    acao = (payload or {}).get("acao")
    fn = {"cancelar": baixa_venda.cancelar, "agora": baixa_venda.agora_ja, "refazer": baixa_venda.refazer}.get(acao)
    if not fn:
        raise HTTPException(400, "ação inválida")
    return await _baixa(fn, peca_id)


@app.post("/brecho/baixas/{baixa_id}/resultado", dependencies=[Depends(auth)])
async def baixa_resultado(baixa_id: int, payload: dict = None):
    """O robô do PC terminou: {etapas: {legenda, story, destaque}, run_id}."""
    return await _baixa(baixa_venda.resultado, baixa_id, (payload or {}).get("etapas") or {})


@app.get("/brecho/insta/baixa", dependencies=[Depends(auth)])
async def insta_baixa():
    return {**baixa_venda.config(), "recentes": await asyncio.to_thread(baixa_venda.lista, 30)}


@app.put("/brecho/insta/baixa", dependencies=[Depends(auth)])
async def insta_baixa_config(payload: dict = None):
    return await _baixa(baixa_venda.configurar, bool((payload or {}).get("ligada")))


@app.put("/brecho/insta/dm", dependencies=[Depends(auth)])
async def insta_dm(payload: dict):
    """{ligada?, texto?, texto_vendida?, responder?, texto_resposta?} — mensagem automática pra quem quer a peça
    e a resposta no comentário depois dela."""
    p = payload or {}
    return await _insta(instagram_leitura.configurar_dm, *map(p.get, ("ligada", "texto", "texto_vendida", "responder", "texto_resposta")))


# ───────────────────────────── drops ─────────────────────────────
@app.get("/drops", dependencies=[Depends(auth)])
async def listar_drops():
    return drops.listar()


@app.get("/drops/todos", dependencies=[Depends(auth)])
async def listar_drops_todos():
    return drops.listar_todos()


@app.get("/drops/historico", dependencies=[Depends(auth)])
async def historico_drop(data: str = None):
    return drops.pecas_por_data(data)


@app.get("/drops/{drop_id}", dependencies=[Depends(auth)])
async def obter_drop(drop_id: int):
    d = drops.obter(drop_id)
    if not d:
        raise HTTPException(404, "drop não encontrado")
    return d


@app.post("/drops", dependencies=[Depends(auth)])
async def add_drop(payload: dict):
    return drops.add(payload)


@app.put("/drops/{drop_id}", dependencies=[Depends(auth)])
async def editar_drop(drop_id: int, payload: dict):
    d = drops.editar(drop_id, payload)
    if not d:
        raise HTTPException(404, "drop não encontrado")
    return d


@app.delete("/drops/{drop_id}", dependencies=[Depends(auth)])
async def remover_drop(drop_id: int):
    fotos_drop.remover_do_drop(drop_id)    # apaga os arquivos da pasta de fotos do drop
    drops.remover(drop_id)
    return {"ok": True}


# ─────────────── postagem do drop no Instagram (API oficial; a fila é o postagem.py) ───────────────
async def _postagem(fn, *args):
    try:
        return await asyncio.to_thread(fn, *args)
    except postagem.Recusado as e:
        raise HTTPException(409, str(e))
    except (TypeError, ValueError):
        raise HTTPException(400, "pedido inválido")


@app.get("/instagram/publicacao", dependencies=[Depends(auth)])
async def instagram_publicacao():
    """Conta conectada pra publicar, validade do acesso e cota do dia. O token nunca sai do servidor."""
    return await asyncio.to_thread(postagem.situacao_conta)


@app.get("/drops/{drop_id}/postagem", dependencies=[Depends(auth)])
async def postagem_painel(drop_id: int):
    r = await asyncio.to_thread(postagem.painel, drop_id)
    if r is None:
        raise HTTPException(404, "drop não encontrado")
    return r


@app.post("/drops/{drop_id}/postagem/agendar", dependencies=[Depends(auth)])
async def postagem_agendar(drop_id: int, payload: dict):
    """{publicar_em: epoch, pecas?: [ids]} — sem `pecas` agenda o drop inteiro."""
    return await _postagem(postagem.agendar, drop_id, payload.get("publicar_em"), payload.get("pecas"))


@app.post("/drops/{drop_id}/postagem/cancelar", dependencies=[Depends(auth)])
async def postagem_cancelar(drop_id: int, payload: dict = None):
    return await _postagem(postagem.cancelar, drop_id, (payload or {}).get("pecas"))


@app.post("/drops/{drop_id}/postagem/testar", dependencies=[Depends(auth)])
async def postagem_testar(drop_id: int, payload: dict):
    """Ensaio com 1 peça: o Instagram aceita ou recusa, e nada é publicado."""
    return await _postagem(postagem.testar, drop_id, payload.get("peca_id"))


@app.post("/drops/{drop_id}/postagem/liberar", dependencies=[Depends(auth)])
async def postagem_liberar(drop_id: int, payload: dict):
    """Post apagado no Instagram: a peça volta a poder ser postada."""
    return await _postagem(postagem.liberar, drop_id, payload.get("peca_id"))


# ─────────────── fotos do drop: a pasta do drop + o carrossel de cada peça ───────────────
@app.get("/drops/{drop_id}/fotos", dependencies=[Depends(auth)])
async def fotos_do_drop(drop_id: int):
    if not drops.obter(drop_id):
        raise HTTPException(404, "drop não encontrado")
    return fotos_drop.listar(drop_id)


@app.post("/drops/{drop_id}/fotos", dependencies=[Depends(auth)])
async def subir_foto_drop(drop_id: int, file: UploadFile = File(...)):
    if not drops.obter(drop_id):
        raise HTTPException(404, "drop não encontrado")
    ext = Path(file.filename or "").suffix.lower() or ".jpg"
    if ext not in (".jpg", ".jpeg", ".png", ".webp", ".heic"):
        raise HTTPException(400, "formato de imagem não suportado")
    return fotos_drop.adicionar(drop_id, file.file, file.filename)


@app.post("/drops/{drop_id}/fotos/lote", dependencies=[Depends(auth)])
async def lote_fotos_drop(drop_id: int, payload: dict):
    """{acao: 'atribuir', ids: [...], peca_id: N|null} ou {acao: 'excluir', ids: [...]}."""
    p = payload or {}
    try:
        return fotos_drop.lote(drop_id, p.get("acao"), p.get("ids") or [], p.get("peca_id"))
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.put("/drops/fotos/{foto_id}", dependencies=[Depends(auth)])
async def atribuir_foto_drop(foto_id: int, payload: dict):
    """{peca_id: N} põe a foto no fim do carrossel da peça; {peca_id: null} devolve pra pasta."""
    try:
        f = fotos_drop.atribuir(foto_id, (payload or {}).get("peca_id"))
    except ValueError as e:
        raise HTTPException(400, str(e))
    if not f:
        raise HTTPException(404, "foto não encontrada")
    return f


@app.put("/drops/pecas/{peca_id}/fotos-ordem", dependencies=[Depends(auth)])
async def ordenar_carrossel(peca_id: int, payload: dict):
    """Carrossel da peça na ordem {ids: [...]} (arrastar pra reordenar)."""
    try:
        return fotos_drop.ordenar(peca_id, (payload or {}).get("ids") or [])
    except ValueError as e:
        raise HTTPException(409, str(e))


@app.get("/drops/fotos/{foto_id}/previa", dependencies=[Depends(auth)])
async def previa_foto_drop(foto_id: int, exposicao: int = 0, contraste: int = 0, saturacao: int = 0,
                           temperatura: int = 0):
    """Prévia (900px) com os ajustes, pro editor mostrar ao vivo."""
    aj = {"exposicao": exposicao, "contraste": contraste, "saturacao": saturacao, "temperatura": temperatura}
    dados = await asyncio.to_thread(fotos_drop.previa, foto_id, aj)
    if dados is None:
        raise HTTPException(404, "foto não encontrada")
    return Response(dados, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@app.post("/drops/fotos/{foto_id}/editar", dependencies=[Depends(auth)])
async def editar_foto_drop(foto_id: int, payload: dict):
    """{ajustes: {exposicao, contraste, saturacao, temperatura}} (-100..100) → grava a versão editada
    a partir do original. Tudo zero = volta pro original."""
    f = await asyncio.to_thread(fotos_drop.editar, foto_id, (payload or {}).get("ajustes") or {})
    if not f:
        raise HTTPException(404, "foto não encontrada")
    return f


@app.post("/drops/fotos/{foto_id}/mover", dependencies=[Depends(auth)])
async def mover_foto_drop(foto_id: int, payload: dict):
    r = fotos_drop.mover(foto_id, int((payload or {}).get("direcao") or 1))
    if not r:
        raise HTTPException(404, "foto não encontrada")
    return r


@app.delete("/drops/fotos/{foto_id}", dependencies=[Depends(auth)])
async def remover_foto_drop(foto_id: int):
    if not fotos_drop.remover(foto_id):
        raise HTTPException(404, "foto não encontrada")
    return {"ok": True}


@app.put("/drops/{drop_id}/pecas", dependencies=[Depends(auth)])
async def set_pecas_drop(drop_id: int, payload: dict):
    if not drops.obter(drop_id):
        raise HTTPException(404, "drop não encontrado")
    return drops.set_pecas(drop_id, payload.get("peca_ids", []))


# ─────────────────────── scraper / runs ──────────────────────────
@app.post("/scraper/importar", dependencies=[Depends(auth)])
async def scraper_importar():
    """Importa a planilha atual do worker pro banco (sem raspar)."""
    return await asyncio.to_thread(scraper.importar)


# ── raspagem pelo EMULADOR (conta auxiliar lê o perfil no app; server não loga mais) ──
@app.post("/scraper/emulador/raspar", dependencies=[Depends(auth)])
async def scraper_emulador_raspar(payload: dict = None):
    """O app pede a raspagem no emulador: cria um Run do brechó que ESPELHA a run do backend
    dos Bots (progresso/log/Live Activity na MESMA tela de Run do app). Devolve o run.info() —
    mesma forma do /runs — pra tela de Run funcionar sem mudança no app."""
    run = await mgr.start_emulador(payload or {})
    return run.info()


@app.get("/scraper/emulador/prontidao", dependencies=[Depends(auth)])
async def scraper_emulador_prontidao():
    """Proxy pro backend dos Bots: prontidão da raspagem (emulador/PC online + contas auxiliares
    aptas). O token dos Bots fica no server, nunca no app. Alimenta o painel de prontidão da tela."""
    return await asyncio.to_thread(scraper.prontidao_emulador)


@app.get("/scraper/emulador/alvos", dependencies=[Depends(auth)])
async def scraper_emulador_alvos():
    """O device busca aqui no início da run: peças disponíveis (p/ checar venda pelo link) +
    codes recentes conhecidos (p/ parar os posts novos no 1º já visto). Fora dos params do job."""
    return await asyncio.to_thread(scraper.alvos_emulador)


@app.post("/scraper/emulador/posts", dependencies=[Depends(auth)])
async def scraper_emulador_posts(payload: dict = None):
    """O device devolve os posts raspados (code, legenda, taken_at, imagem_b64). Reusa o
    MESMO parser + reconciliação por code; grava a foto (print) como arquivo local."""
    payload = payload or {}
    stats = await asyncio.to_thread(
        scraper.reconciliar_emulador, payload.get("posts") or [], False)
    # acumula os eventos/números deste lote por run (p/ o _finalizar_emulador logar peça-a-peça +
    # "resumo:" no fim, igual à raspagem antiga). run_id = id da run dos Bots que o device ecoa.
    mgr.acumular_emulador(payload.get("run_id"), stats)
    return stats


# ── job "fotos": recapturar a foto (limpa dos overlays do IG) de TODAS as peças com link ──
@app.post("/scraper/emulador/fotos/raspar", dependencies=[Depends(auth)])
async def scraper_emulador_fotos_raspar(payload: dict = None):
    """Dispara a recaptura de fotos no emulador pelo MESMO espelho da raspagem (progresso/log/LA na
    tela de Run). Demora (~2h pra ~390 peças) — 409 se já tem uma rodando."""
    if any(r.bots_id is not None and r.params.get("modo") == "fotos"
           and r.status in ("rodando", "iniciando") for r in mgr.runs.values()):
        raise HTTPException(409, "Já tem uma recaptura de fotos rodando — espera terminar.")
    run = await mgr.start_emulador({"lang": (payload or {}).get("lang") or "pt", "modo": "fotos"})
    return run.info()


@app.get("/scraper/emulador/fotos/alvos", dependencies=[Depends(auth)])
async def scraper_emulador_fotos_alvos():
    """O device busca aqui as peças do job "fotos": toda peça com link do post, menos as travadas
    (so_manual). [{code, num, nome}] — à venda primeiro, mais novas primeiro."""
    return await asyncio.to_thread(scraper.alvos_fotos_emulador)


@app.post("/scraper/emulador/fotos", dependencies=[Depends(auth)])
async def scraper_emulador_fotos(payload: dict = None):
    """O device devolve SÓ as fotos recapturadas ({run_id, posts:[{code, imagem_b64}]}). Grava igual
    à raspagem (scraper-<code>.jpg, pula peça travada) sem tocar em nenhum outro dado da peça."""
    payload = payload or {}
    stats = await asyncio.to_thread(scraper.salvar_fotos_emulador, payload.get("posts") or [])
    mgr.acumular_emulador(payload.get("run_id"), stats)   # resumo no fim da run espelhada
    return stats


@app.post("/runs", dependencies=[Depends(auth)])
async def start_run(payload: dict = None):
    payload = payload or {}
    # não deixa DUAS raspagens ao mesmo tempo (conectar Instagram é outro tipo, não conta)
    if not payload.get("import_cookies") and any(
        r.status in ("rodando", "iniciando") and not r.params.get("import_cookies")
        for r in mgr.runs.values()
    ):
        raise HTTPException(409, "Já tem uma raspagem rodando — espera terminar.")
    run = await mgr.start(payload)
    return run.info()


@app.get("/runs", dependencies=[Depends(auth)])
async def list_runs():
    return mgr.listar()


# precisa vir ANTES de /runs/{run_id} (senão "history" casa como run_id)
@app.get("/runs/history", dependencies=[Depends(auth)])
async def runs_history(status: str = None, desde: float = None, ate: float = None):
    return history.listar(status=status, desde=desde, ate=ate)


@app.get("/runs/{run_id}", dependencies=[Depends(auth)])
async def run_detail(run_id: str):
    r = mgr.get(run_id)
    if not r:
        raise HTTPException(404, "run não encontrado")
    return {**r.info(), "log": list(r.linhas)[-300:]}


@app.post("/runs/{run_id}/stop", dependencies=[Depends(auth)])
async def stop_run(run_id: str):
    if not await mgr.stop(run_id):
        raise HTTPException(404, "run não encontrado")
    return {"stopped": True}


@app.post("/runs/{run_id}/liveactivity", dependencies=[Depends(auth)])
async def run_liveactivity(run_id: str, payload: dict):
    """O app manda o push token da Live Activity que iniciou pra esta run — a partir
    daí o server empurra os updates da barra viva via APNs."""
    run = mgr.get(run_id)
    if not run:
        raise HTTPException(404, "run não encontrado")
    run.la_token = (payload.get("token") or "").strip() or None
    # o app manda o bundle do PRÓPRIO build (.dev/.preview) — é ele que vira o tópico
    # do APNs. Sem isso, dev e preview brigariam pelo APNS_BUNDLE_ID do .env.
    run.la_bundle = liveactivity.bundle_valido(payload.get("bundle")) or None
    print(f"[la] token recebido p/ {run_id}: {'sim (' + str(len(run.la_token)) + ' chars)' if run.la_token else 'VAZIO'} "
          f"| bundle={run.la_bundle or '(do .env)'} | configurado={liveactivity.configurado()}", flush=True)
    return {"ok": True}


@app.websocket("/runs/{run_id}/logs")
async def ws_logs(ws: WebSocket, run_id: str, token: str = "", desde: int = -1):
    """Log da run ao vivo. `desde` (app novo, 10/12): índice GLOBAL da 1ª linha que o app ainda não
    tem — ao reconectar manda só o que falta (antes reenviava tudo e o app apagava e redesenhava o
    log a cada reconexão). A 1ª mensagem é "[inicio] K" = índice global da 1ª linha enviada (K maior
    que `desde` = o buffer já esqueceu umas; K=0 com o app em outro ponto = run nova, recomeça).
    Sem `desde` (app velho) = histórico inteiro, sem o cabeçalho, como sempre foi."""
    if token != settings.API_TOKEN:
        await ws.close(code=4401)
        return
    r = mgr.get(run_id)
    if not r:
        await ws.close(code=4404)
        return
    await ws.accept()
    q = asyncio.Queue()
    # foto do histórico + assinatura SEM await no meio: nenhuma linha cai entre os dois
    hist = list(r.linhas)
    total = r.total
    primeiro = total - len(hist)              # índice global da 1ª linha que o deque ainda tem
    final = r.fechado                         # já mandou o sinal de fim: não vem mais linha
    if not final:
        r.subs.add(q)
    try:
        if desde >= 0:
            ini = desde if primeiro <= desde <= total else primeiro
            await ws.send_text(f"[inicio] {ini}")
            hist = hist[ini - primeiro:]
        for l in hist:                        # histórico (ou só o que falta) primeiro
            await ws.send_text(l)
        if final:
            await ws.close()
            return
        while True:
            l = await q.get()
            if l is None:
                break
            await ws.send_text(l)
    except Exception:
        pass
    finally:
        r.subs.discard(q)
        try:
            await ws.close()
        except Exception:
            pass


# ─────────────────────── conexão Instagram ───────────────────────
@app.post("/instagram/session", dependencies=[Depends(auth)])
async def conectar_instagram(payload: dict):
    """Recebe os cookies capturados no app (WebView), grava a sessão do worker e
    dispara a importação (vira uma run que o app acompanha pelo log)."""
    cookies = payload.get("cookies")
    if not isinstance(cookies, list) or not cookies:
        raise HTTPException(400, "envie 'cookies' (lista não-vazia)")
    if not any(str(c.get("name")) == "sessionid" for c in cookies):
        raise HTTPException(400, "cookies sem 'sessionid' — sessão não está logada")
    arquivo = scraper.salvar_cookies(cookies)
    scraper.salvar_meta(payload.get("usuario"))   # rótulo da conta (só o @usuário) pro cartão de status
    run = await mgr.start({"import_cookies": arquivo, "lang": payload.get("lang") or "pt"})
    return {"runs": [{"id": run.id}]}


@app.get("/instagram/status", dependencies=[Depends(auth)])
async def instagram_status():
    """Estado da sessão salva SEM bater no IG (instantâneo): tem sessão? de qual conta?"""
    meta = scraper.ler_meta()
    return {"conectado": scraper.tem_sessao(),
            "usuario": meta.get("usuario"),
            "conectado_em": meta.get("conectado_em")}


@app.post("/instagram/verificar", dependencies=[Depends(auth)])
async def instagram_verificar():
    """Checa AO VIVO se a sessão salva ainda loga (abre um mini-browser ~10-20s no worker).
    Não roda junto de uma raspagem (evita dois Chromes no server) → 409."""
    if any(r.status in ("rodando", "iniciando") and not r.params.get("import_cookies")
           for r in mgr.runs.values()):
        raise HTTPException(409, "Tem raspagem rodando — espera terminar pra verificar.")
    resultado = await asyncio.to_thread(scraper.checar_sessao)
    meta = scraper.ler_meta()
    return {"resultado": resultado, "usuario": meta.get("usuario"),
            "conectado": scraper.tem_sessao()}


# ─────────────────────── push (devices) ──────────────────────────
@app.post("/devices", dependencies=[Depends(auth)])
async def registrar_device(payload: dict):
    if not notify.registrar(payload.get("token")):
        raise HTTPException(400, "token vazio")
    return {"ok": True, "devices": len(notify.listar())}
