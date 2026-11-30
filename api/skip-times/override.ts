import { verifyAdminBearerToken } from '../../src/utils/adminAuthServer.ts';
import {
  clearAdminSkipOverride,
  saveAdminSkipOverride,
} from '../../src/utils/skipTimesResolver.ts';

function parseOptionalNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

export async function POST(request: Request) {
  const authCheck = await verifyAdminBearerToken(request.headers.get('authorization'));
  if (!authCheck.ok) {
    return Response.json(
      { error: authCheck.error || 'Forbidden' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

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

  const animeSlug = String(body.animeSlug || '').trim().slice(0, 128);
  const episodeId = String(body.episodeId || '').trim().slice(0, 128);
  if (!animeSlug || !episodeId) {
    return Response.json(
      { error: 'animeSlug and episodeId are required.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const saved = saveAdminSkipOverride({
    animeSlug,
    episodeId,
    introStart: parseOptionalNum(body.introStart),
    introEnd: parseOptionalNum(body.introEnd),
    outroStart: parseOptionalNum(body.outroStart),
    outroEnd: parseOptionalNum(body.outroEnd),
    durationSeconds: parseOptionalNum(body.durationSeconds) ?? undefined,
    updatedBy: authCheck.email,
  });

  return Response.json(saved, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function DELETE(request: Request) {
  const authCheck = await verifyAdminBearerToken(request.headers.get('authorization'));
  if (!authCheck.ok) {
    return Response.json(
      { error: authCheck.error || 'Forbidden' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const { searchParams } = new URL(request.url);
  const animeSlug = (searchParams.get('animeSlug') || '').trim().slice(0, 128);
  const episodeId = (searchParams.get('episodeId') || '').trim().slice(0, 128);
  if (!animeSlug || !episodeId) {
    return Response.json(
      { error: 'animeSlug and episodeId are required.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  clearAdminSkipOverride(animeSlug, episodeId);
  return Response.json(
    { ok: true },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
