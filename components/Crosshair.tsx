/** Sniper scope crosshair (the sniper watchlist icon). Uses currentColor. */
export function Crosshair({ size = 14, filled = false }: { size?: number; filled?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      aria-hidden="true"
      style={{ display: 'inline-block', verticalAlign: '-2px' }}
    >
      <circle cx="12" cy="12" r="8" fill={filled ? 'currentColor' : 'none'} fillOpacity={filled ? 0.18 : 0} />
      <path d="M12 1v5M12 18v5M1 12h5M18 12h5" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Toggle button: add / remove a stock from the sniper watchlist. */
export function SnipeToggle(props: { on: boolean; onToggle: (on: boolean) => void; size?: number; className?: string }) {
  return (
    <button
      className={`snipe ${props.on ? 'on' : ''} ${props.className ?? ''}`}
      title={props.on ? 'Remove from sniper watchlist' : 'Add to sniper watchlist'}
      onClick={(e) => {
        e.stopPropagation();
        props.onToggle(!props.on);
      }}
    >
      <Crosshair size={props.size ?? 14} filled={props.on} />
    </button>
  );
}
