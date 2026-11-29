import { buildMangaSpreadSvg } from '../src/utils/serverApiLogic.ts';

export function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const svg = buildMangaSpreadSvg(
    searchParams.get('mangaSlug') || 'manga',
    Number(searchParams.get('chapterNum')) || 1,
    Number(searchParams.get('pageNum')) || 1
  );
  return new Response(svg, {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
    },
  });
}
