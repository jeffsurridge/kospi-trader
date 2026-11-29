import { cachedNews, scanNews } from '@/lib/news';
import { isCode } from '@/lib/queries';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/** Last news scan for a stock (null if it hasn't been scanned). Never calls Gemini. */
export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get('code');
  if (!isCode(code)) return Response.json({ error: 'bad code' }, { status: 400 });
  return Response.json(cachedNews(code));
}

/** Run a news scan now (Naver headlines -> Gemini). */
export async function POST(req: Request) {
  const code = new URL(req.url).searchParams.get('code');
  if (!isCode(code)) return Response.json({ error: 'bad code' }, { status: 400 });
  try {
    return Response.json(await scanNews(code));
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : 'scan failed' }, { status: 502 });
  }
}
