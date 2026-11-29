import type { IncomingMessage, ServerResponse } from 'node:http';

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method && req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  // Serverless environments without ffmpeg signal the client to assemble segments locally
  res.statusCode = 501;
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify({
      error: 'Direct server remuxing is unavailable in serverless mode.',
      fallbackAvailable: true,
    })
  );
}
