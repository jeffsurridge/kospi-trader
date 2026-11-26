import { fetchOrderbook } from '@/lib/naver';
import { isCode } from '@/lib/queries';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get('code');
  if (!isCode(code)) return Response.json({ error: 'bad code' }, { status: 400 });
  try {
    return Response.json(await fetchOrderbook(code));
  } catch {
    return Response.json({ asks: [], bids: [], totalAsk: 0, totalBid: 0 });
  }
}
