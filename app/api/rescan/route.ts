import { notify } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function POST() {
  await notify('rescan');
  return Response.json({ ok: true });
}
