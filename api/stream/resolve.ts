import { resolveLicensedStreamQuery } from '../../src/utils/serverApiLogic.ts';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const result = await resolveLicensedStreamQuery({
    animeId: searchParams.get('animeId') || undefined,
    slug: searchParams.get('slug') || undefined,
    anilistId: searchParams.get('anilistId') || undefined,
    season: searchParams.get('season') || undefined,
    episode: searchParams.get('episode') || undefined,
    audio: searchParams.get('audio') || undefined,
  });
  return Response.json(result.body, { status: result.status });
}
