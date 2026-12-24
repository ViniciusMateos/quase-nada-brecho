import type { PecaPostagem } from '@/lib/api';

const p2 = (n: number) => String(n).padStart(2, '0');

// epoch (s) → "09/12" e "21:00" no fuso do aparelho
export function dataHora(epoch: number): { d: string; h: string } {
  const x = new Date(epoch * 1000);
  return { d: `${p2(x.getDate())}/${p2(x.getMonth() + 1)}`, h: `${p2(x.getHours())}:${p2(x.getMinutes())}` };
}

// 'AAAA-MM-DD' + 'HH:MM' → epoch (s); null se a hora não é válida
export function paraEpoch(iso: string, hora: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  const h = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hora || '');
  if (!d || !h) return null;
  return new Date(+d[1], +d[2] - 1, +d[3], +h[1], +h[2]).getTime() / 1000;
}

export const hojeISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
};

type Traduz = (k: string, p?: Record<string, string | number>) => string;

// "14 no ar · 1 pendente" — vazio quando nada foi agendado ainda. `quando` mostra o horário junto.
export function textoResumo(pecas: PecaPostagem[], t: Traduz, comHorario = false): string {
  const r = resumoPostagem(pecas);
  const q = comHorario && r.quando != null ? dataHora(r.quando) : null;
  const um = (k: string, n: number) => (n ? t(n === 1 ? `${k}One` : k, { n }) : '');
  return [
    r.publicadas ? t('post.nPublished', { n: r.publicadas }) : '',
    r.publicando ? t('post.nPublishing', { n: r.publicando }) : '',
    q ? t(r.agendadas === 1 ? 'post.cardScheduledOne' : 'post.cardScheduled', { n: r.agendadas, d: q.d, h: q.h }) : um('post.nScheduled', r.agendadas),
    um('post.nFailed', r.falharam),
    um('post.nPending', r.pendentes),
  ].filter(Boolean).join(' · ');
}

// resumo do drop pra tela do drop e pro topo da tela de postagem
export function resumoPostagem(pecas: PecaPostagem[]) {
  const n = (s: PecaPostagem['status']) => pecas.filter((p) => p.status === s).length;
  const ag = pecas.filter((p) => p.status === 'agendada' && p.publicar_em != null);
  return {
    agendadas: n('agendada'), publicando: n('publicando'), publicadas: n('publicada'), falharam: n('falhou'),
    // pendente de verdade = ficou de fora de um lote (limite, token…), não a que nunca foi agendada
    pendentes: pecas.filter((p) => p.status === 'pendente' && p.erro).length,
    quando: ag.length ? Math.min(...ag.map((p) => p.publicar_em as number)) : null,
    // ainda tem o que fazer por aqui? (drop antigo, já postado na mão, não mostra o botão)
    interessa: pecas.some((p) => !p.no_instagram || p.status !== 'pendente'),
  };
}
