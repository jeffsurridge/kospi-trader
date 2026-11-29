import { q } from '@/lib/db';
import { isCode } from '@/lib/queries';
import { ensureStock } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const term = (new URL(req.url).searchParams.get('q') ?? '').trim();
  if (!term) return Response.json({ results: [] });
  const find = () =>
    q(
      `select code, name, market from stocks
       where code like $1 || '%' or name ilike '%' || $1 || '%'
       order by (code = $1) desc, active desc, length(name) limit 20`,
      [term.toUpperCase()],
    );
  let results = await find();
  if (!results.length && isCode(term.toUpperCase())) {
    try {
      if (await ensureStock(term.toUpperCase())) results = await find();
    } catch {}
  }
  return Response.json({ results });
}
