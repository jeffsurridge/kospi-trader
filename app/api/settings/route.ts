import { notify } from '@/lib/db';
import { DEFAULT_SETTINGS, getSettings, saveSettings, type Settings } from '@/lib/settings';

export const dynamic = 'force-dynamic';

export async function GET() {
  return Response.json(await getSettings());
}

export async function PUT(req: Request) {
  const body = (await req.json().catch(() => ({}))) as Partial<Settings>;
  const before = await getSettings();
  const clean: Record<string, unknown> = {};
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    if (k in body) clean[k] = body[k];
  }
  const saved = await saveSettings(clean as Partial<Settings>);
  // Markets changed -> the worker rebuilds the universe and rescans.
  if ([...before.markets].sort().join() !== [...saved.markets].sort().join()) await notify('rescan');
  await notify('setups');
  return Response.json(saved);
}
