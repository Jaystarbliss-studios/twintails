import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolveAnimeSeasons } from '../../src/utils/animeSeasonsResolver.ts';

type Req = IncomingMessage & { query?: Record<string, string | string[] | undefined> };
type Res = ServerResponse & {
  status?: (code: number) => Res;
  json?: (body: unknown) => void;
};

function readParam(req: Req, key: string): string | undefined {
  const fromQuery = req.query?.[key];
  if (typeof fromQuery === 'string') return fromQuery;
  if (Array.isArray(fromQuery)) return fromQuery[0];
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    return url.searchParams.get(key) ?? undefined;
  } catch {
    return undefined;
  }
}

export default async function handler(req: Req, res: Res): Promise<void> {
  if (req.method && req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  const result = await resolveAnimeSeasons({
    title: readParam(req, 'title'),
    anilistId: readParam(req, 'anilistId'),
  });

  if (result.status === 200) {
    res.setHeader('Cache-Control', 'public, max-age=1800, stale-while-revalidate=3600');
  }
  res.statusCode = result.status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(result.body));
}
