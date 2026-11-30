import {
  fetchAniListNovelById,
  fetchAniListNovelsCatalog,
  fetchRelatedNovelsForMedia,
} from '../src/lib/novels/anilistNovels.ts';
import { listNovelSources } from '../src/lib/novels/providers/index.ts';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const sources = listNovelSources();

  try {
    const idRaw = searchParams.get('id');
    const idParam = idRaw ? Number(idRaw) : undefined;
    if (idParam && Number.isInteger(idParam) && idParam > 0) {
      const novel = await fetchAniListNovelById(idParam);
      if (!novel) {
        return Response.json(
          { error: 'Novel not found on AniList.', sources },
          { status: 404, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      return Response.json(
        { novel, sources },
        {
          status: 200,
          headers: { 'Cache-Control': 'public, max-age=300, stale-while-revalidate=600' },
        }
      );
    }

    const relatedAnilistRaw = searchParams.get('relatedToAnilistId');
    const relatedAnilistId = relatedAnilistRaw ? Number(relatedAnilistRaw) : undefined;
    const relatedTitle = (searchParams.get('relatedTitle') || '').trim();
    const relatedMediaType =
      (searchParams.get('mediaType') || 'ANIME').toUpperCase() === 'MANGA' ? 'MANGA' : 'ANIME';

    if (
      (relatedAnilistId && Number.isInteger(relatedAnilistId) && relatedAnilistId > 0) ||
      relatedTitle
    ) {
      const novels = await fetchRelatedNovelsForMedia({
        anilistId:
          relatedAnilistId && Number.isInteger(relatedAnilistId) && relatedAnilistId > 0
            ? relatedAnilistId
            : undefined,
        title: relatedTitle || undefined,
        mediaType: relatedMediaType,
      });
      return Response.json(
        { novels, sources },
        {
          status: 200,
          headers: { 'Cache-Control': 'public, max-age=300, stale-while-revalidate=600' },
        }
      );
    }

    const pageParam = searchParams.get('page');
    const perPageParam = searchParams.get('perPage');
    const catalog = await fetchAniListNovelsCatalog({
      q: searchParams.get('q') || undefined,
      genre: searchParams.get('genre') || undefined,
      status: searchParams.get('status') || undefined,
      sort: searchParams.get('sort') || undefined,
      page: pageParam ? Number(pageParam) : 1,
      perPage: perPageParam ? Number(perPageParam) : 24,
    });

    return Response.json(
      { ...catalog, sources },
      {
        status: 200,
        headers: { 'Cache-Control': 'public, max-age=300, stale-while-revalidate=600' },
      }
    );
  } catch (err) {
    return Response.json(
      {
        error: err instanceof Error ? err.message : 'Unable to fetch novels metadata from AniList.',
        novels: [],
        sources,
      },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
