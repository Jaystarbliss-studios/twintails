import { resolveAnimeSeasons } from '../src/utils/animeSeasonsResolver.ts';
import { verifyFirebaseIdToken } from '../src/utils/firebaseServerRest.ts';
import { verifyPlaybackToken } from '../src/utils/playbackTokenServer.ts';
import {
  checkWatchAccessServer,
  resolveRequestOriginFromHeaders,
} from '../src/utils/platformAccessServer.ts';
import { resolveLicensedStreamQuery } from '../src/utils/serverApiLogic.ts';
import { extractAnimeStream } from '../src/utils/streamExtractor.ts';

async function authorizeServerlessStreamRequest(
  request: Request,
  searchParams: URLSearchParams,
  options?: { requireUserScope?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  const rawPt = (searchParams.get('pt') || request.headers.get('x-playback-token') || '').trim();
  if (rawPt) {
    const check = verifyPlaybackToken(rawPt, { requireUserScope: options?.requireUserScope });
    if (check.ok) return { ok: true };
    return { ok: false, error: check.error || 'Invalid playback access token.' };
  }

  const authHeader = request.headers.get('authorization');
  const animeSlug = (searchParams.get('slug') || searchParams.get('animeSlug') || '').trim();
  const episodeId = (searchParams.get('episodeId') || searchParams.get('episode') || '').trim();
  if (authHeader && animeSlug && episodeId) {
    const auth = await verifyFirebaseIdToken(authHeader);
    if (auth.ok && auth.user) {
      const headerRec: Record<string, string | undefined> = {};
      request.headers.forEach((v, k) => {
        headerRec[k.toLowerCase()] = v;
      });
      const decision = await checkWatchAccessServer({
        verifiedUser: auth.user,
        animeSlug,
        episodeId,
        origin: resolveRequestOriginFromHeaders(headerRec),
        consume: false,
      });
      if (decision.allowed) return { ok: true };
      return {
        ok: false,
        error:
          decision.reason === 'PREMIUM_REQUIRED'
            ? 'Daily free episode limit reached. Upgrade to Premium or verify Student access.'
            : 'Daily free episode limit reached. Invite a friend to unlock unlimited episodes today.',
      };
    }
  }

  return {
    ok: false,
    error: options?.requireUserScope
      ? 'Sign in and verify episode access before downloading.'
      : 'Episode playback access denied. Verify watch access first.',
  };
}

export async function GET(request: Request) {
  const { pathname, searchParams } = new URL(request.url);
  const route = searchParams.get('__route') || '';

  if (route === 'provider-status' || pathname.endsWith('/provider-status')) {
    return Response.json({
      licensedStreamProviderConfigured: Boolean(process.env.LICENSED_STREAM_PROVIDER_URL),
    });
  }

  if (route === 'seasons' || pathname.endsWith('/anime/seasons')) {
    const result = await resolveAnimeSeasons({
      title: searchParams.get('title') || undefined,
      anilistId: searchParams.get('anilistId') || undefined,
    });
    return Response.json(result.body, {
      status: result.status,
      headers:
        result.status === 200
          ? { 'Cache-Control': 'public, max-age=1800, stale-while-revalidate=3600' }
          : { 'Cache-Control': 'no-store' },
    });
  }

  if (route === 'download' || pathname.endsWith('/download')) {
    const auth = await authorizeServerlessStreamRequest(request, searchParams, {
      requireUserScope: true,
    });
    if (!auth.ok) {
      return Response.json(
        { error: auth.error || 'Access denied.', code: 'ACCESS_DENIED' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return Response.json(
      {
        error: 'Direct server remuxing is unavailable in serverless mode.',
        fallbackAvailable: true,
      },
      { status: 501, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (route === 'resolve' || pathname.endsWith('/resolve')) {
    const auth = await authorizeServerlessStreamRequest(request, searchParams);
    if (!auth.ok) {
      return Response.json(
        { error: auth.error || 'Access denied.', code: 'ACCESS_DENIED' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const result = await resolveLicensedStreamQuery({
      animeId: searchParams.get('animeId') || undefined,
      slug: searchParams.get('slug') || undefined,
      anilistId: searchParams.get('anilistId') || undefined,
      season: searchParams.get('season') || undefined,
      episode: searchParams.get('episode') || undefined,
      audio: searchParams.get('audio') || undefined,
    });
    return Response.json(result.body, {
      status: result.status,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  const auth = await authorizeServerlessStreamRequest(request, searchParams);
  if (!auth.ok) {
    return Response.json(
      { error: auth.error || 'Access denied.', code: 'ACCESS_DENIED' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const result = await extractAnimeStream({
    title: searchParams.get('title') || undefined,
    anilistId: searchParams.get('anilistId') || undefined,
    season: searchParams.get('season') || undefined,
    episode: searchParams.get('episode') || undefined,
    provider: searchParams.get('provider') || undefined,
    exclude: searchParams.get('exclude') || undefined,
    audio: searchParams.get('audio') || undefined,
  });

  return Response.json(result.body, {
    status: result.status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

