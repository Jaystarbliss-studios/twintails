import { extractMangaChapters } from '../../src/utils/mangaExtractor.ts';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const result = await extractMangaChapters({
    title: searchParams.get('title') || undefined,
    altTitle: searchParams.get('altTitle') || undefined,
    exclude: searchParams.get('exclude') || undefined,
  });

  return Response.json(result.body, {
    status: result.status,
    headers:
      result.status === 200
        ? { 'Cache-Control': 'public, max-age=600, stale-while-revalidate=1200' }
        : { 'Cache-Control': 'no-store' },
  });
}
