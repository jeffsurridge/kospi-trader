export const krw = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? '—' : `₩${Math.round(n).toLocaleString('en-US')}`;

export const num = (n: number | null | undefined, dp = 0) =>
  n == null || !Number.isFinite(n)
    ? '—'
    : n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });

export const pct = (n: number | null | undefined, dp = 2) =>
  n == null || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(dp)}%`;

/** 1.2조 / 350억 style is native to Korean traders; show compact KRW instead. */
export const compactKrw = (n: number | null | undefined) => {
  if (n == null || !Number.isFinite(n)) return '—';
  if (n >= 1e12) return `₩${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `₩${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `₩${(n / 1e6).toFixed(1)}M`;
  return krw(n);
};

/** KRW amount shown in USD at the given USD/KRW rate. */
export const usd = (krwAmt: number | null | undefined, rate: number | null | undefined) => {
  if (krwAmt == null || !rate || !Number.isFinite(krwAmt)) return '';
  const v = krwAmt / rate;
  return '$' + v.toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) < 100 ? 2 : 0 });
};

export const kstTime =(iso: string | number) =>
  new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' });

export const kstDay = (iso: string | number) =>
  new Date(iso).toLocaleDateString('en-AU', { timeZone: 'Asia/Seoul', day: 'numeric', month: 'short' });

export const STATE_LABEL: Record<string, string> = {
  idle: 'Waiting',
  armed: 'Above 9 EMA',
  triggered: 'Pullback hit',
};

export const KIND_LABEL: Record<string, string> = {
  sniper: 'SNIPER',
  entry: 'ENTRY',
  watch: 'WATCH',
  swing: 'SWING',
};

/** "+₩1.2M" / "−₩350,000" for P&L (compact above a million). */
export const signedKrw = (n: number | null | undefined) => {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : '−'}${compactKrw(Math.abs(n))}`;
};
