import {
  listNovelSources,
  readScrapedNovelChapter,
} from '../../src/lib/novels/providers/index.ts';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const url = (searchParams.get('url') || '').trim();
  const sourceRaw = searchParams.get('source');
  const source = sourceRaw ? sourceRaw.trim().slice(0, 40) : undefined;

  if (!url) {
    return Response.json(
      { error: 'Missing required "url" query parameter.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const chapter = await readScrapedNovelChapter({ url, source });
    return Response.json(
      {
        title: chapter.title,
        paragraphs: chapter.paragraphs,
        contentText: chapter.contentText,
        wordCount: chapter.wordCount,
        readingTimeMinutes: chapter.readingTimeMinutes,
        sourceUsed: chapter.sourceId,
        sourceName: chapter.sourceName,
        chapterUrl: chapter.chapterUrl,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'public, max-age=600, stale-while-revalidate=1200' },
      }
    );
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'Chapter currently unavailable from external sources';
    const isValidationError =
      /not permitted|invalid target url|blocked|unsupported|missing required|protocol|credentials/i.test(
        msg
      );
    return Response.json(
      {
        error: isValidationError
          ? msg
          : 'Chapter currently unavailable from external sources',
        availableSources: listNovelSources(),
      },
      {
        status: isValidationError ? 400 : 502,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  }
}
