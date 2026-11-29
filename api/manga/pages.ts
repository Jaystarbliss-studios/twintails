import { extractMangaPages } from '../../src/utils/mangaExtractor.ts';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const result = await extractMangaPages({
    chapterId: searchParams.get('chapterId') || undefined,
    title: searchParams.get('title') || undefined,
    altTitle: searchParams.get('altTitle') || undefined,
    chapterNumber: searchParams.get('chapterNumber') || undefined,
    exclude: searchParams.get('exclude') || undefined,
  });

  return Response.json(result.body, {
    status: result.status,
    headers:
      result.status === 200
        ? { 'Cache-Control': 'public, max-age=900, stale-while-revalidate=1800' }
        : { 'Cache-Control': 'no-store' },
  });
}
