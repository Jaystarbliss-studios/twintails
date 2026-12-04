import crypto from 'node:crypto';

let cachedFallbackSecret: string | null = null;

function getSigningSecret(): string {
  const configured = (process.env.PLAYBACK_TOKEN_SECRET || '').trim();
  if (configured.length >= 16) {
    return configured;
  }
  if (!cachedFallbackSecret) {
    cachedFallbackSecret = crypto.randomBytes(32).toString('hex');
  }
  return cachedFallbackSecret;
}

export interface PlaybackTokenPayload {
  sub: string;
  ep: string;
  scope: 'user' | 'guest';
  exp: number;
  iat: number;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

export function mintPlaybackToken(params: {
  sub: string;
  episodeKey: string;
  scope: 'user' | 'guest';
  ttlSeconds?: number;
  nowMs?: number;
}): string {
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const ttl = Math.max(
    60,
    Math.min(14400, Math.floor(params.ttlSeconds ?? (params.scope === 'guest' ? 600 : 7200)))
  );
  const payload: PlaybackTokenPayload = {
    sub: String(params.sub || 'guest').slice(0, 128),
    ep: String(params.episodeKey || '*').trim().toLowerCase().slice(0, 200),
    scope: params.scope,
    iat: nowSec,
    exp: nowSec + ttl,
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest();
  return `${encodedPayload}.${base64UrlEncode(sig)}`;
}

export function verifyPlaybackToken(
  token: string | null | undefined,
  options?: {
    expectedEpisodeKey?: string;
    requireUserScope?: boolean;
    nowMs?: number;
  }
): { ok: boolean; payload?: PlaybackTokenPayload; error?: string } {
  const raw = String(token || '').trim();
  if (!raw || !raw.includes('.')) {
    return { ok: false, error: 'Missing or malformed playback access token.' };
  }
  const parts = raw.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, error: 'Malformed playback access token.' };
  }

  const [encodedPayload, encodedSig] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', getSigningSecret()).update(encodedPayload).digest()
  );

  const a = Buffer.from(encodedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'Invalid playback access token signature.' };
  }

  let parsed: PlaybackTokenPayload;
  try {
    parsed = JSON.parse(base64UrlDecode(encodedPayload)) as PlaybackTokenPayload;
  } catch {
    return { ok: false, error: 'Corrupted playback token payload.' };
  }

  const nowSec = Math.floor((options?.nowMs ?? Date.now()) / 1000);
  if (typeof parsed.exp !== 'number' || parsed.exp <= nowSec) {
    return { ok: false, error: 'Playback access token has expired.' };
  }

  if (options?.requireUserScope && parsed.scope !== 'user') {
    return { ok: false, error: 'Authenticated playback access token required.' };
  }

  if (options?.expectedEpisodeKey && parsed.ep !== '*') {
    const wanted = options.expectedEpisodeKey.trim().toLowerCase();
    if (wanted && parsed.ep !== wanted) {
      return { ok: false, error: 'Playback token does not match the requested episode.' };
    }
  }

  return { ok: true, payload: parsed };
}
