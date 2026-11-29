import { CAP_LABEL, CAP_TITLE, capTier } from '@/lib/capTier';
import { compactKrw } from './format';

export default function CapBadge({ cap, price }: { cap: number | null | undefined; price?: number | null }) {
  const t = capTier(cap, price);
  if (!t) return null;
  return (
    <span className={`cap ${t}`} title={`${CAP_TITLE[t]} · market cap ${compactKrw(cap)}`}>
      {CAP_LABEL[t]}
    </span>
  );
}
