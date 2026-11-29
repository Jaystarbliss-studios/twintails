import { fetchAndProxyStream } from '../src/utils/hlsProxyLogic.ts';

export function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
    },
  });
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const kindParam = searchParams.get('kind');
  const result = await fetchAndProxyStream({
    url: searchParams.get('url') || undefined,
    referer: searchParams.get('referer') || undefined,
    userAgent: searchParams.get('ua') || undefined,
    rangeHeader: request.headers.get('range') || undefined,
    kind: kindParam === 'image' ? 'image' : 'stream',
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
