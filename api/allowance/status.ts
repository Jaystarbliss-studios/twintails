import {
  DAILY_FREE_EPISODE_LIMIT,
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

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const nowMs = Date.now();
  const dayKey = getLagosViewingDayKey(nowMs);
  const nextResetMs = getNextLagosResetTimestamp(nowMs);
  const actorId = searchParams.get('actorId') || undefined;
  const bucketKeys = resolveBucketKeys(request, actorId);

  const merged = new Set<string>();
  for (const bk of bucketKeys) {
    const set = serverAllowanceLedger.get(bk);
    if (set) {
      for (const item of set) merged.add(item);
    }
  }
  const startedEpisodeKeys = Array.from(merged);
  const usedCount = startedEpisodeKeys.length;
  const remainingCount = Math.max(0, DAILY_FREE_EPISODE_LIMIT - usedCount);

  return Response.json(
    {
      dayKey,
      timezone: 'Africa/Lagos',
      resetHourLocal: '08:00 WAT',
      serverNowMs: nowMs,
      nextResetMs,
      maxAllowance: DAILY_FREE_EPISODE_LIMIT,
      startedEpisodeKeys,
      usedCount,
      remainingCount,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
