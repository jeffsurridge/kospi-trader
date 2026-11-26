import { isCode } from '@/lib/queries';
import { setState } from '@/lib/store';

export const dynamic = 'force-dynamic';

/** The stock open in the dashboard gets live quotes even if it isn't a candidate. */
export async function POST(req: Request) {
  const { code } = await req.json().catch(() => ({}));
  if (isCode(code)) await setState('focus', code);
  return Response.json({ ok: true });
}
