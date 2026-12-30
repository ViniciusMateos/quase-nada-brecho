import { baseUrl, http } from '@/lib/apiClient';
import { getToken } from '@/lib/tokenStorage';
import { getLang } from '@/i18n';
import { env } from '@/config/env';

export type Peca = {
  id: number;
  nome: string | null;
  item: string | null;
  tamanho: string | null;
  largura: string | null;
  comprimento: string | null;
  medida: string | null;
  observacao: string | null;
  condicao: string | null;
  compra: number;
  venda: number;
  vendida: boolean;
  consignado: boolean;
  consig_pct: number | null;
  consig_tipo: 'pct' | 'valor';
  consig_valor: number | null;
  so_manual: boolean;
  template: string | null;
  num: number | null;
  imagem_url: string | null;
  drop_id: number | null;
  drop_nome: string | null;
  drop_data: string | null;
  origem: string;
  code: string | null;
  postado_em: string | null;
  vendida_em: string | null;      // data da venda (YYYY-MM-DD) — pro calendário
  venda_estimada: boolean;        // data chutada (backfill/scraper) → pede confirmação
  // garimpo registrado pela API: entra como rascunho (fora de drop, dashboard e estoque) até completar
  rascunho: boolean;
  garimpo_id: number | null;
  fonte: string | null;           // onde foi comprada (ex.: "Igreja Batista")
  adquirida_em: string | null;    // YYYY-MM-DD
  garimpo_nota: string | null;    // anotação interna: nunca vai pra legenda
  nota_muse: string | null;       // nota que o Muse deixou no rascunho: idem, fica só de registro
  fila?: number;                  // quantas pessoas comentaram "fila" no post (só vem no listPecas)
};
// histórico da peça: o que aconteceu com ela (vendida, preço mudou, nova…)
export type EventoPeca = {
  id: number;
  criado_em: string;           // 'YYYY-MM-DD HH:MM:SS' (UTC do SQLite)
  tipo: string | null;         // VENDIDA | ATUALIZADA | RELACIONADA | NOVA | CRIADA | DESMARCADA
  texto: string | null;        // mudanças ('preço R$20 → R$25'); pode ser vazio
  origem: string;              // scraper | manual | histórico | garimpo | app
};
// prontidão da raspagem pelo emulador (painel "tá pronto pra rodar?")
export type ContaProntidao = {
  conta: string;
  estado: 'apta' | 'descansando' | 'bloqueada';
  motivo: string | null;
  ate?: number;                 // epoch (só quando descansando)
  ultima_raspagem: number | null;
};
export type Prontidao = {
  pronto: boolean;
  resumo: string;
  agente_online: boolean;
  ultimo_ping_ha_s: number;
  emulador_ocupado: boolean;
  proxima: string | null;
  contas: ContaProntidao[];
  erro?: boolean;               // true = o backend do brechó não falou com os Bots
};
export type PecaCampos = Partial<Pick<Peca,
  'nome' | 'item' | 'tamanho' | 'largura' | 'comprimento' | 'medida' | 'observacao' | 'condicao' | 'compra' | 'venda' | 'vendida' | 'drop_id' | 'consignado' | 'consig_pct' | 'consig_tipo' | 'consig_valor' | 'so_manual' | 'template' | 'vendida_em' | 'venda_estimada'>>;

export type Drop = {
  id: number;
  nome: string;
  data: string | null;
  status: string;
  ordem: number;
  qtd_pecas: number;
};
export type DropDetalhe = Drop & { pecas: Peca[] };
export type DropCampos = Partial<Pick<Drop, 'nome' | 'data' | 'status' | 'ordem'>>;

// resumo unificado (manual + histórico do scraper) com saldo
export type DropResumo = {
  tipo: 'manual' | 'historico';
  id: number | null;
  numero: number;
  nome: string | null;
  data: string | null;
  status: string;
  qtd_pecas: number;
  vendidas: number;
  disponiveis: number;
  faturamento: number;
  projecao: number;
  projecao_lucro: number;
  gasto: number;
  lucro: number;
  sold_out: boolean;
};

export type Kpis = {
  total: number; vendidas: number; disponiveis: number; taxa_venda: number;
  faturamento: number; cmv: number; lucro: number; margem_pct: number; roi_pct: number;
  ticket_medio: number; custo_medio: number; investido_total: number;
  estoque_valor: number; estoque_custo: number; estoque_lucro_potencial: number;
};
export type Grupo = { total: number; vendidas: number; faturamento: number; lucro: number };
export type DashboardDrop = Grupo & { drop: string; numero: number | null };
export type DashboardCategoria = Grupo & { item: string };
export type Dashboard = {
  existe: boolean; kpis: Kpis | null; por_drop: DashboardDrop[]; por_categoria: DashboardCategoria[];
};

// ── scraper / runs ──
export type Progresso = { done: number; total: number; label: string };
export type RunInfo = {
  id: string; status: string; started_at: number; ended_at?: number | null;
  returncode?: number | null; params: Record<string, unknown>; linhas: number;
  progress?: Progresso | null; titulo?: string;
};
export type RunDetail = RunInfo & { log: string[] };
export type ImportStats = { novas: number; atualizadas: number; total: number };
export type RunHistorico = {
  id: string; bot: string; dry_run: boolean;
  started_at: number | null; ended_at: number | null; duracao_s: number | null;
  status: string; bloqueio: boolean; saldo: Record<string, number | string>; backfill?: boolean;
};
export type IgCookie = {
  name: string; value: string; domain?: string; path?: string;
  httpOnly?: boolean; secure?: boolean; sameSite?: string; session?: boolean; expirationDate?: number;
};
export type ConnectResult = { runs: { id: string }[] };
export type IgStatus = { conectado: boolean; usuario: string | null; conectado_em: string | null };
export type IgVerificar = { resultado: 'ok' | 'sem_sessao' | 'erro'; usuario: string | null; conectado: boolean };

// ─── fotos do drop (pasta do drop + carrossel de cada peça) ───
export type AjustesFoto = { exposicao: number; contraste: number; saturacao: number; temperatura: number };
export type FotoDrop = {
  id: number; drop_id: number; peca_id: number | null; ordem: number; url: string; arquivo: string; criado_em: string;
  ajustes?: AjustesFoto; editada?: boolean;
};

// ─── postagem do drop no Instagram (API oficial; quem publica na hora é o servidor) ───
export type StatusPostagem = 'pendente' | 'agendada' | 'publicando' | 'publicada' | 'falhou';
export type PecaPostagem = {
  peca_id: number; num: number | null; nome: string | null; legenda: string; fotos: string[]; n_fotos: number;
  status: StatusPostagem; no_instagram: boolean;
  bloqueio: string | null;        // por que não dá pra postar
  avisos: string[]; pode_agendar: boolean;
  publicar_em: number | null;     // epoch (s)
  preparada: boolean;             // carrossel já montado no Instagram, só falta a hora
  container_id: string | null; media_id: string | null; permalink: string | null;
  publicada_em: number | null; erro: string | null; erro_tipo: string | null;
};
export type ContaPublicacao = { conectado: boolean; usuario: string | null; expira_em: number | null };
export type PainelPostagem = {
  drop_id: number; conta: ContaPublicacao; fotos_sem_peca: number; pecas: PecaPostagem[];
  teste: { peca_id: number; estado: 'rodando' | 'ok' | 'erro'; msg: string } | null; agora: number;
};
export type ResultadoAgendar = {
  lote: string | null; publicar_em: number;
  agendadas: { peca_id: number; num: number | null; nome: string | null; n_fotos: number }[];
  puladas: { peca_id: number; num: number | null; nome: string | null; motivo: string }[];
};
export type SituacaoPublicacao = ContaPublicacao & { cota: { usado: number; total: number } | null; erro: string | null };

// ─── Instagram da loja: o servidor lê sozinho (de 20 em 20 s o que muda; 5 em 5 min o resto) ───
export type ComentarioInsta = {
  id: string; usuario: string | null; texto: string | null; criado_em: number | null;
  fila: boolean; posicao: number | null;                  // posição na fila (só quem pediu)
  resposta: string | null;                                // o que a loja respondeu no post
  sumiu: boolean;                                         // apagado do post depois de lido
  dm: 'enviando' | 'enviada' | 'falhou' | null; dm_erro: string | null;
  resp: 'enviando' | 'enviada' | 'falhou' | null; resp_erro: string | null;      // a resposta automática no post
};
export type PostInsta = {
  permalink: string; curtidas: number; comentarios: number;
  escondidos: number;                                     // comentários que o Instagram conta e não mostra
  publicado_em: number | null; dias_ate_vender: number | null; lista: ComentarioInsta[];
};
export type PecaFila = {
  peca_id: number; nome: string | null; num: number | null; vendida: boolean; venda: number; imagem_url: string | null;
  permalink: string; escondidos: number; fila: ComentarioInsta[]; esperando: number; ultimo: number;
};
export type MensagemAuto = {
  ligada: boolean; problema: string | null; enviadas: number;
  texto: string; padrao: string;                          // peça à venda
  texto_vendida: string; padrao_vendida: string;          // peça que já saiu
  responder: boolean; problema_resposta: string | null;   // depois do direct, responde o comentário
  texto_resposta: string; padrao_resposta: string;
};
export type SituacaoInsta = {
  conectado: boolean; rodando: boolean; ultima: number | null; erro: string | null; intervalo_min: number; agora: number;
  rapido_s?: number;                                      // a fila e o direct andam nesse ritmo, em segundos (servidor de 28/12 em diante)
};
export type MudancaInsta = {                              // o que o Instagram mudou numa peça
  id: number; criado_em: string; tipo: string | null; texto: string | null;
  origem: 'instagram' | 'scraper';                        // checagem automática | raspagem pelo emulador
  peca_id: number; num: number | null; nome: string | null; vendida: boolean; imagem_url: string | null;
};
// baixa de venda no Instagram: marcou vendida no app → o robô do emulador troca a legenda, posta o story e tira do destaque
export type EtapaBaixa = 'legenda' | 'story' | 'destaque';
export type Baixa = {
  id: number; status: 'agendada' | 'enviada' | 'feita' | 'parcial' | 'falhou' | 'cancelada';
  passos: EtapaBaixa[]; etapas: Partial<Record<EtapaBaixa, string>>;   // 'ok' | 'ja_estava' | 'nao_estava' | 'falhou: …' | 'pulada: …'
  criado_em: number; sair_em: number; enviada_em: number | null; atualizado_em: number | null; erro: string | null;
};
export type EstadoBaixa = { ligada: boolean; motivo: string | null; agora: number; espera_s: number; baixa: Baixa | null };
export type PainelFila = { pecas: PecaFila[]; esperando: number; dm: MensagemAuto; situacao: SituacaoInsta };
export type NumerosInsta = {
  seguidores: number | null; seguidores_dif: number | null; seguidores_desde: string | null; curtidas_media: number | null;
  categorias: { item: string; pecas: number; curtidas: number | null; fila: number; vendidas_pct: number; preco: number | null; dias: number | null }[];
  mais_curtidas: { peca_id: number; nome: string | null; num: number | null; curtidas: number; fila: number; vendida: boolean; dias: number | null; permalink: string }[];
};

// ─── API externa (Muse) ───
export type ApiTipo = 'leitura' | 'escrita';
export type ApiEscrita = {
  id: number; criado_em: string; cliente: string | null; ip: string | null; garimpo_id: number | null;
  pecas: number; total_cents: number; resultado: 'criado' | 'repetido'; fonte: string | null;
};
export type ApiCredencial = {
  tipo: ApiTipo;
  id: number; client_id: string; nome: string | null; secret_final: string; escopos: string[];
  criado_em: string; ultimo_uso: string | null; revogado_em: string | null; ativa: boolean;
  dias: number | null; trocar: boolean;
  chave_unica: boolean;        // false = par client_id + client_secret antigo (OAuth)
};
export type ApiAcesso = { criado_em: string; cliente: string | null; metodo: string; rota: string; status: number; ip: string };
export type ApiPainel = {
  base_url: string; token_url: string; escopos: string[]; ttl_token_min: number;
  credenciais: ApiCredencial[]; acessos: ApiAcesso[]; bloqueados: { ip: string; ate: number }[];
  garimpo_url: string; escopo_escrita: string; escritas: ApiEscrita[];
};

export const api = {
  // dashboard — período opcional (janela de vendas, YYYY-MM-DD)
  getDashboard: (desde?: string | null, ate?: string | null) => {
    const qs = new URLSearchParams();
    if (desde) qs.set('desde', desde);
    if (ate) qs.set('ate', ate);
    const q = qs.toString();
    return http.get<Dashboard>(`/brecho/dashboard${q ? `?${q}` : ''}`);
  },

  // peças
  listPecas: () => http.get<{ pecas: Peca[] }>('/brecho/pecas'),
  addPeca: (campos: PecaCampos) => http.post<Peca>('/brecho/pecas', campos),
  editPeca: (id: number, campos: PecaCampos) => http.put<Peca>(`/brecho/pecas/${id}`, campos),
  delPeca: (id: number) => http.del(`/brecho/pecas/${id}`),
  uploadImagem: (id: number, form: FormData) => http.upload<Peca>(`/brecho/pecas/${id}/imagem`, form),
  pecaHistorico: (id: number) => http.get<{ eventos: EventoPeca[] }>(`/brecho/pecas/${id}/historico`),
  // vendeu só uma parte de um conjunto: a parte vira peça vendida, o conjunto fica com o resto
  dividirPeca: (id: number, campos: { nome: string; venda: number; vendida_em?: string }) =>
    http.post<{ original: Peca; parte: Peca }>(`/brecho/pecas/${id}/dividir`, campos),
  // rascunho do garimpo → peça de verdade (o servidor exige só o nome; o preço pode vir depois)
  completarPeca: (id: number) => http.post<Peca>(`/brecho/pecas/${id}/completar`, {}),
  // várias de uma vez (seleção da tela de Peças): uma que falhar não segura as outras
  completarPecas: (ids: number[]) =>
    http.post<{ completadas: number[]; falhas: { id: number; motivo: string }[] }>('/brecho/pecas/completar', { ids }),
  // prints que o Muse anexou no garimpo: só referência, ficam fora do carrossel do post
  garimpoFotos: (id: number) => http.get<{ fotos: string[] }>(`/brecho/pecas/${id}/garimpo-fotos`),
  prontidaoEmulador: () => http.get<Prontidao>('/scraper/emulador/prontidao'),
  // fotos do drop: a pasta do drop + o carrossel (ordenado) de cada peça
  listFotosDrop: (dropId: number) => http.get<{ drop_id: number; fotos: FotoDrop[] }>(`/drops/${dropId}/fotos`),
  uploadFotoDrop: (dropId: number, form: FormData) => http.upload<FotoDrop>(`/drops/${dropId}/fotos`, form),
  atribuirFotoDrop: (fotoId: number, pecaId: number | null) =>
    http.put<FotoDrop>(`/drops/fotos/${fotoId}`, { peca_id: pecaId }),
  moverFotoDrop: (fotoId: number, direcao: -1 | 1) =>
    http.post<{ fotos: FotoDrop[] }>(`/drops/fotos/${fotoId}/mover`, { direcao }),
  delFotoDrop: (fotoId: number) => http.del<{ ok: boolean }>(`/drops/fotos/${fotoId}`),
  // carrossel da peça na ordem dada (arrastar pra reordenar) — manda a lista COMPLETA
  ordenarCarrossel: (pecaId: number, ids: number[]) =>
    http.put<{ fotos: FotoDrop[] }>(`/drops/pecas/${pecaId}/fotos-ordem`, { ids }),
  // edição (exposição, contraste, saturação, temperatura de -100 a 100); tudo 0 = volta pro original
  editarFotoDrop: (fotoId: number, ajustes: AjustesFoto) =>
    http.post<FotoDrop>(`/drops/fotos/${fotoId}/editar`, { ajustes }),
  // várias de uma vez: atribuir (na ordem dos ids; pecaId null = volta pra pasta) ou excluir
  loteFotosDrop: (dropId: number, acao: 'atribuir' | 'excluir', ids: number[], pecaId: number | null = null) =>
    http.post<{ drop_id: number; fotos: FotoDrop[] }>(`/drops/${dropId}/fotos/lote`, { acao, ids, peca_id: pecaId }),
  // postagem do drop no Instagram
  postagemDrop: (dropId: number) => http.get<PainelPostagem>(`/drops/${dropId}/postagem`),
  agendarPostagem: (dropId: number, publicarEm: number, pecas: number[]) =>
    http.post<ResultadoAgendar>(`/drops/${dropId}/postagem/agendar`, { publicar_em: publicarEm, pecas }),
  cancelarPostagem: (dropId: number, pecas?: number[]) =>
    http.post<{ canceladas: number }>(`/drops/${dropId}/postagem/cancelar`, pecas ? { pecas } : {}),
  testarPostagem: (dropId: number, pecaId: number) =>
    http.post<unknown>(`/drops/${dropId}/postagem/testar`, { peca_id: pecaId }),
  liberarPostagem: (dropId: number, pecaId: number) =>
    http.post<{ ok: boolean }>(`/drops/${dropId}/postagem/liberar`, { peca_id: pecaId }),
  situacaoPublicacao: () => http.get<SituacaoPublicacao>('/instagram/publicacao'),
  // Instagram lido pelo servidor: fila dos comentários, números e mensagem automática
  fila: () => http.get<PainelFila>('/brecho/fila'),
  pecaInstagram: (id: number) => http.get<{ post: PostInsta | null }>(`/brecho/pecas/${id}/instagram`),
  instaSituacao: () => http.get<SituacaoInsta>('/brecho/insta'),
  instaMudancas: () => http.get<{ mudancas: MudancaInsta[]; situacao: SituacaoInsta }>('/brecho/insta/mudancas'),
  pecaBaixa: (id: number) => http.get<EstadoBaixa>(`/brecho/pecas/${id}/baixa`),
  pecaBaixaAcao: (id: number, acao: 'cancelar' | 'agora' | 'refazer') => http.post<EstadoBaixa>(`/brecho/pecas/${id}/baixa`, { acao }),
  baixaConfig: () => http.get<{ ligada: boolean; espera_s: number }>('/brecho/insta/baixa'),
  setBaixaConfig: (ligada: boolean) => http.put<{ ligada: boolean; espera_s: number }>('/brecho/insta/baixa', { ligada }),
  instaConferir: () => http.post<SituacaoInsta>('/brecho/insta/conferir', {}),
  instaNumeros: () => http.get<{ numeros: NumerosInsta | null }>('/brecho/insta/numeros'),
  instaMensagem: (campos: { ligada?: boolean; texto?: string; texto_vendida?: string; responder?: boolean; texto_resposta?: string }) => http.put<MensagemAuto>('/brecho/insta/dm', campos),
  // API externa do Muse — painel das chaves (uma de leitura, outra só pra registrar garimpo)
  apiExternaPainel: () => http.get<ApiPainel>('/brecho/api-externa'),
  apiExternaCriar: (tipo: ApiTipo, substituir: boolean) =>
    http.post<{ credencial: ApiCredencial; client_secret: string }>('/brecho/api-externa/credenciais', { nome: 'Muse', tipo, substituir }),
  apiExternaRevogar: (id: number) => http.post<ApiCredencial>(`/brecho/api-externa/credenciais/${id}/revogar`, {}),

  // drops
  listDrops: () => http.get<{ drops: Drop[] }>('/drops'),
  listDropsTodos: () => http.get<{ drops: DropResumo[] }>('/drops/todos'),
  getHistorico: (data: string) => http.get<{ pecas: Peca[] }>(`/drops/historico?data=${encodeURIComponent(data)}`),
  getDrop: (id: number) => http.get<DropDetalhe>(`/drops/${id}`),
  addDrop: (campos: DropCampos) => http.post<DropDetalhe>('/drops', campos),
  editDrop: (id: number, campos: DropCampos) => http.put<DropDetalhe>(`/drops/${id}`, campos),
  delDrop: (id: number) => http.del(`/drops/${id}`),
  setPecasDrop: (id: number, peca_ids: number[]) => http.put<DropDetalhe>(`/drops/${id}/pecas`, { peca_ids }),

  // scraper / runs — manda o idioma do app pras notificações saírem em PT/EN
  startRun: (params: Record<string, unknown>) => http.post<RunInfo>('/runs', { ...params, lang: getLang() }),
  rasparEmulador: (params: Record<string, unknown>) => http.post<RunInfo>('/scraper/emulador/raspar', { ...params, lang: getLang() }),
  listRuns: () => http.get<RunInfo[]>('/runs'),
  getRunsHistorico: () => http.get<RunHistorico[]>('/runs/history'),
  getRun: (id: string) => http.get<RunDetail>(`/runs/${id}`),
  stopRun: (id: string) => http.post(`/runs/${id}/stop`),
  setLiveActivity: (runId: string, token: string, bundle?: string) =>
    http.post(`/runs/${runId}/liveactivity`, { token, bundle }),
  importarPlanilha: () => http.post<ImportStats>('/scraper/importar'),
  connectInstagram: (cookies: IgCookie[], usuario?: string) =>
    http.post<ConnectResult>('/instagram/session', { cookies, usuario, lang: getLang() }),
  igStatus: () => http.get<IgStatus>('/instagram/status'),
  igVerificar: () => http.post<IgVerificar>('/instagram/verificar'),
  registerDevice: (token: string) => http.post<{ ok: boolean; devices: number }>('/devices', { token }),
};

// URL do WebSocket de log (http→ws, com o token na query).
// `desde` = quantas linhas o app já recebeu: ao reconectar o server manda só o que falta (e abre com
// "[inicio] K"). Sem ele o server reenvia o histórico inteiro.
export async function logsWsUrl(runId: string, desde?: number): Promise<string> {
  const base = (await baseUrl()).replace(/^http/, 'ws');
  const token = (await getToken()) || env.apiToken;
  const d = desde != null ? `&desde=${desde}` : '';
  return `${base}/runs/${runId}/logs?token=${encodeURIComponent(token ?? '')}${d}`;
}
