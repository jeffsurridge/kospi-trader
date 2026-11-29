import { MAX_SCORE } from '@/lib/fundamentals';

const TITLE: Record<number, string> = {
  1: 'Tier 1: highly predictable',
  2: 'Tier 2: conditionally predictable',
  3: 'Tier 3: erratic / avoid',
};

/** Fundamentals tier from the checklist (11 scored checks). */
export default function TierBadge({ tier, score }: { tier: number | null | undefined; score?: number | null }) {
  if (!tier) return null;
  return (
    <span className={`tier t${tier}`} title={`${TITLE[tier]}${score != null ? ` · ${score}/${MAX_SCORE} checks passed` : ''}`}>
      T{tier}
    </span>
  );
}
