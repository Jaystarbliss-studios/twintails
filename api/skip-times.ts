import { resolveEpisodeSkipTimes } from '../src/utils/skipTimesResolver.ts';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const animeSlug = (searchParams.get('animeSlug') || '').trim().slice(0, 128);
  const animeTitle = (searchParams.get('title') || '').trim().slice(0, 180);
  const episodeId = (searchParams.get('episodeId') || '').trim().slice(0, 128);
  const episodeNumber = Number(searchParams.get('episode') || 1);
  const seasonParam = searchParams.get('season');
  const seasonNumber = seasonParam ? Number(seasonParam) : undefined;
  const anilistParam = searchParams.get('anilistId');
  const anilistId = anilistParam ? Number(anilistParam) : undefined;
  const malParam = searchParams.get('malId');
  const malId = malParam ? Number(malParam) : undefined;
  const durationParam = searchParams.get('duration');
  const durationSeconds = durationParam ? Number(durationParam) : undefined;
  const mediaTypeParam = searchParams.get('mediaType');
  const mediaType = mediaTypeParam ? mediaTypeParam.slice(0, 32) : undefined;

  if (!animeSlug || !episodeId) {
    return Response.json(
      { error: 'animeSlug and episodeId are required.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const result = await resolveEpisodeSkipTimes({
    animeSlug,
    animeTitle: animeTitle || animeSlug,
    anilistId: anilistId && Number.isInteger(anilistId) && anilistId > 0 ? anilistId : undefined,
    malId: malId && Number.isInteger(malId) && malId > 0 ? malId : undefined,
    seasonNumber:
      seasonNumber && Number.isInteger(seasonNumber) && seasonNumber > 0
        ? seasonNumber
        : undefined,
    episodeNumber:
      Number.isFinite(episodeNumber) && episodeNumber > 0 ? Math.floor(episodeNumber) : 1,
    episodeId,
    durationSeconds:
      durationSeconds && Number.isFinite(durationSeconds) && durationSeconds > 0
        ? durationSeconds
        : undefined,
    mediaType,
  });

  return Response.json(result, {
    status: 200,
    headers: {
      'Cache-Control':
        result.source === 'admin'
          ? 'no-store'
          : 'public, max-age=300, stale-while-revalidate=600',
    },
  });
}
