import { searchAniListCatalog } from '../../src/utils/serverApiLogic.ts';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const result = await searchAniListCatalog({
    q: searchParams.get('q') || undefined,
    type: searchParams.get('type') || undefined,
    genre: searchParams.get('genre') || undefined,
    format: searchParams.get('format') || undefined,
    status: searchParams.get('status') || undefined,
    sort: searchParams.get('sort') || undefined,
    year: searchParams.get('year') || undefined,
    page: searchParams.get('page') || undefined,
    perPage: searchParams.get('perPage') || undefined,
    discover: searchParams.get('discover') || undefined,
  });
  return Response.json(result.body, {
    status: result.status,
    headers:
      result.status === 200
        ? { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' }
        : undefined,
  });
}
