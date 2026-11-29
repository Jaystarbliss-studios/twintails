import { extractAnimeStream } from '../src/utils/streamExtractor.ts';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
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
    headers: {
      'Cache-Control': result.status === 200 ? 'public, max-age=180' : 'no-store',
    },
  });
}
