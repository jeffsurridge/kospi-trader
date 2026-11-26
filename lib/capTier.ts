// Market-cap label for the scanner. Thresholds in KRW.
export type CapTier = 'large' | 'mid' | 'small' | 'dog';

export const CAP_TIERS = {
  large: 10e12, // ₩10T+ (~US$7.4B)
  mid: 2e12, // ₩2T-10T
  small: 300e9, // ₩300B-2T
} as const;

/** Under ₩300B, or a sub-₩1,000 penny stock = dogshit. */
export function capTier(marketCap: number | null | undefined, price?: number | null): CapTier | null {
  if (!marketCap) return null;
  if (price != null && price > 0 && price < 1000) return 'dog';
  if (marketCap >= CAP_TIERS.large) return 'large';
  if (marketCap >= CAP_TIERS.mid) return 'mid';
  if (marketCap >= CAP_TIERS.small) return 'small';
  return 'dog';
}

export const CAP_LABEL: Record<CapTier, string> = {
  large: 'Large',
  mid: 'Mid',
  small: 'Small',
  dog: '💩',
};

export const CAP_TITLE: Record<CapTier, string> = {
  large: 'Large cap (₩10T+)',
  mid: 'Mid cap (₩2T–10T)',
  small: 'Small cap (₩300B–2T)',
  dog: 'Dogshit (under ₩300B or a sub-₩1,000 penny stock)',
};
