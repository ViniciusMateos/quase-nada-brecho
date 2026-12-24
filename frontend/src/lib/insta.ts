type Traduz = (k: string, p?: Record<string, string | number>) => string;

// epoch (s) → "há 5 min"; `agora` vem do servidor (o relógio do aparelho pode estar torto)
export function haQuanto(epoch: number, agora: number, t: Traduz): string {
  const min = Math.floor(Math.max(0, agora - epoch) / 60);
  if (min < 1) return t('insta.now');
  if (min < 60) return t('insta.min', { n: min });
  const h = Math.floor(min / 60);
  if (h < 24) return t('insta.hour', { n: h });
  const d = Math.floor(h / 24);
  return t(d === 1 ? 'insta.dayOne' : 'insta.dayN', { n: d });
}
