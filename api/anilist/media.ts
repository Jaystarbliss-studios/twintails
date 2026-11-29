import { fetchAniListMediaById } from '../../src/utils/serverApiLogic.ts';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const result = await fetchAniListMediaById({
    id: searchParams.get('id') || undefined,
    type: searchParams.get('type') || undefined,
  });
  return Response.json(result.body, {
    status: result.status,
    headers:
      result.status === 200
        ? { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' }
        : undefined,
  });
}
