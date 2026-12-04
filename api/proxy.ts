import { fetchAndProxyStream } from '../src/utils/hlsProxyLogic.ts';
import { verifyPlaybackToken } from '../src/utils/playbackTokenServer.ts';

export function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, Content-Type, Accept, X-Playback-Token',
    },
  });
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const kindParam = searchParams.get('kind');
  const isImageProxy = kindParam === 'image';
  const rawPt = (searchParams.get('pt') || request.headers.get('x-playback-token') || '').trim();
  if (!isImageProxy) {
    const check = verifyPlaybackToken(rawPt);
    if (!check.ok) {
      return Response.json(
        { error: check.error || 'Playback access token required.', code: 'ACCESS_DENIED' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }
  }
  const audioParam = (searchParams.get('audio') || '').toLowerCase();
  const result = await fetchAndProxyStream({
    url: searchParams.get('url') || undefined,
    referer: searchParams.get('referer') || undefined,
    userAgent: searchParams.get('ua') || request.headers.get('user-agent') || undefined,
    rangeHeader: request.headers.get('range') || undefined,
    kind: isImageProxy ? 'image' : 'stream',
    preferredAudio:
      audioParam === 'dub' ? 'dub' : audioParam === 'sub' ? 'sub' : undefined,
    playbackToken: isImageProxy ? undefined : rawPt,
  });

  if (result.errorBody) {
    return Response.json(result.errorBody, {
      status: result.status,
      headers: result.headers,
    });
  }

  if (result.manifestBody !== undefined) {
    return new Response(result.manifestBody, {
      status: result.status,
      headers: result.headers,
    });
  }

  if (result.binaryBody !== undefined) {
    return new Response(Buffer.from(result.binaryBody), {
      status: result.status,
      headers: result.headers,
    });
  }

  return new Response(result.upstreamResponse?.body || null, {
    status: result.status,
    headers: result.headers,
  });
}
