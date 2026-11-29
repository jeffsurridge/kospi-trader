import { fetchUsdKrw } from '@/lib/naver';

export const dynamic = 'force-dynamic';

const g = globalThis as unknown as { __fx?: { rate: number; at: string | null; ts: number } };

export async function GET() {
  if (g.__fx && Date.now() - g.__fx.ts < 5 * 60_000) return Response.json(g.__fx);
  try {
    g.__fx = { ...(await fetchUsdKrw()), ts: Date.now() };
    return Response.json(g.__fx);
  } catch {
    return g.__fx ? Response.json(g.__fx) : Response.json({ error: 'fx unavailable' }, { status: 502 });
  }
}
