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
};
// histórico da peça: o que aconteceu com ela (vendida, preço mudou, nova…)
export type EventoPeca = {
  id: number;
  criado_em: string;           // 'YYYY-MM-DD HH:MM:SS' (UTC do SQLite)
  tipo: string | null;         // VENDIDA | ATUALIZADA | RELACIONADA | NOVA | CRIADA | DESMARCADA
  texto: string | null;        // mudanças ('preço R$20 → R$25'); pode ser vazio
  origem: string;              // scraper | manual | histórico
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

// ─── API externa (Muse) ───
export type ApiCredencial = {
  id: number; client_id: string; nome: string | null; secret_final: string; escopos: string[];
  criado_em: string; ultimo_uso: string | null; revogado_em: string | null; ativa: boolean;
  dias: number | null; trocar: boolean;
};
export type ApiAcesso = { criado_em: string; cliente: string | null; metodo: string; rota: string; status: number; ip: string };
export type ApiPainel = {
  base_url: string; token_url: string; escopos: string[]; ttl_token_min: number;
  credenciais: ApiCredencial[]; acessos: ApiAcesso[]; bloqueados: { ip: string; ate: number }[];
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
  // API externa (só leitura) do Muse — painel de credenciais
  apiExternaPainel: () => http.get<ApiPainel>('/brecho/api-externa'),
  apiExternaCriar: (substituir: boolean) =>
    http.post<{ credencial: ApiCredencial; client_secret: string }>('/brecho/api-externa/credenciais', { nome: 'Muse', substituir }),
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
