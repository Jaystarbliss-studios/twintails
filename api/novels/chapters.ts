import {
  listNovelSources,
  resolveNovelChapters,
} from '../../src/lib/novels/providers/index.ts';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const title = (searchParams.get('title') || '').trim().slice(0, 180);
  const sourceRaw = searchParams.get('source');
  const source = sourceRaw ? sourceRaw.trim().slice(0, 40) : undefined;
  const altTitlesRaw = (searchParams.get('altTitles') || '').slice(0, 600);
  const altTitles = altTitlesRaw
    ? altTitlesRaw
        .split('||')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 6)
    : [];

  if (!title) {
    return Response.json(
      {
        error: 'Missing required "title" query parameter.',
        availableSources: listNovelSources(),
        chapters: [],
      },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const result = await resolveNovelChapters({ title, altTitles, source });
    return Response.json(result, {
      status: 200,
      headers: {
        'Cache-Control':
          result.chapters.length > 0
            ? 'public, max-age=300, stale-while-revalidate=600'
            : 'no-store',
      },
    });
  } catch (err) {
    return Response.json(
      {
        error: err instanceof Error ? err.message : 'Unable to fetch chapters from external sources.',
        sourceUsed: null,
        sourceName: null,
        availableSources: listNovelSources(),
        novelTitleMatched: null,
        novelUrl: null,
        chapters: [],
        attemptedSources: [],
      },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
