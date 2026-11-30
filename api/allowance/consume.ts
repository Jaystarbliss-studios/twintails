import {
  buildDailyEpisodeAllowanceKey,
  DAILY_FREE_EPISODE_LIMIT,
  evaluateEpisodeAllowance,
  getLagosViewingDayKey,
  getNextLagosResetTimestamp,
} from '../../src/utils/dailyAllowanceLogic.ts';

const serverAllowanceLedger = new Map<string, Set<string>>();

function resolveBucketKeys(request: Request, actorId?: string): string[] {
  const dayKey = getLagosViewingDayKey(Date.now());
  const forwarded = (
    request.headers.get('x-forwarded-for') ||
    request.headers.get('x-real-ip') ||
    'local'
  )
    .split(',')[0]
    .trim()
    .slice(0, 64);
  const cleanActor = String(actorId || '').trim().slice(0, 128);
  const keys: string[] = [];
  if (cleanActor) {
    keys.push(`${dayKey}::uid:${cleanActor}`);
  }
  if (forwarded) {
    keys.push(`${dayKey}::ip:${forwarded}`);
  }
  return keys.length > 0 ? keys : [`${dayKey}::anon`];
}

export async function POST(request: Request) {
  const nowMs = Date.now();
  const dayKey = getLagosViewingDayKey(nowMs);
  const nextResetMs = getNextLagosResetTimestamp(nowMs);

  let body: Record<string, unknown> = {};
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === 'object') {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    return Response.json(
      { error: 'Invalid JSON request body.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const actorId = typeof body.actorId === 'string' ? body.actorId : undefined;
  const animeSlug = String(body.animeSlug || '').trim().slice(0, 128);
  const episodeId = String(body.episodeId || '').trim().slice(0, 128);
  const isUnlimited = Boolean(body.isUnlimited);
  const clientKeys = Array.isArray(body.startedEpisodeKeys)
    ? body.startedEpisodeKeys.map((k) => String(k || '').trim()).filter(Boolean)
    : [];

  if (!animeSlug || !episodeId) {
    return Response.json(
      { error: 'animeSlug and episodeId are required.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const bucketKeys = resolveBucketKeys(request, actorId);
  const merged = new Set<string>();
  for (const k of clientKeys) {
    const clean = k.toLowerCase().slice(0, 160);
    if (clean) merged.add(clean);
  }
  for (const bk of bucketKeys) {
    const set = serverAllowanceLedger.get(bk);
    if (set) {
      for (const item of set) merged.add(item);
    }
  }
  const currentStarted = Array.from(merged);
  const targetKey = buildDailyEpisodeAllowanceKey(animeSlug, episodeId);

  const evaluation = evaluateEpisodeAllowance({
    startedEpisodeKeys: currentStarted,
    targetEpisodeKey: targetKey,
    isUnlimited,
    maxAllowance: DAILY_FREE_EPISODE_LIMIT,
  });

  const toStore = evaluation.allowed ? evaluation.updatedStartedEpisodeKeys : currentStarted;
  for (const bk of bucketKeys) {
    let set = serverAllowanceLedger.get(bk);
    if (!set) {
      set = new Set<string>();
      serverAllowanceLedger.set(bk, set);
    }
    for (const ek of toStore) set.add(ek);
  }

  return Response.json(
    {
      ...evaluation,
      dayKey,
      timezone: 'Africa/Lagos',
      resetHourLocal: '08:00 WAT',
      serverNowMs: nowMs,
      nextResetMs,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
