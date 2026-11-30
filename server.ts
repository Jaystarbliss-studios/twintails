import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  PartyChatMessage,
  PartyParticipant,
  WatchPartyState,
} from './src/types/anime.ts';
import {
  appendMessageIdempotent,
  computeProjectedTime,
  generatePartyCode,
  normalizePartyCode,
  sanitizeChatText,
  sanitizeDisplayName,
} from './src/utils/watchPartyLogic.ts';
import {
  buildMangaSpreadSvg,
  fetchAniListMediaById,
  resolveLicensedStreamQuery,
  searchAniListCatalog,
} from './src/utils/serverApiLogic.ts';
import { extractAnimeStream } from './src/utils/streamExtractor.ts';
import { fetchAndProxyStream } from './src/utils/hlsProxyLogic.ts';
import { extractMangaChapters, extractMangaPages } from './src/utils/mangaExtractor.ts';
import { resolveAnimeSeasons } from './src/utils/animeSeasonsResolver.ts';
import { streamEpisodeDownloadToResponse } from './src/utils/episodeDownloadServer.ts';
import {
  clearAdminSkipOverride,
  resolveEpisodeSkipTimes,
  saveAdminSkipOverride,
} from './src/utils/skipTimesResolver.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PRIMARY_ADMIN_EMAIL = 'johnrufai242@gmail.com';

function loadFirebaseWebApiKey(): string {
  const fromEnv = (process.env.VITE_FIREBASE_API_KEY || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { apiKey?: string };
      if (parsed.apiKey) return String(parsed.apiKey).trim();
    }
  } catch {
    // ignore
  }
  return '';
}

async function verifyAdminBearerToken(
  authHeader: string | undefined
): Promise<{ ok: boolean; email?: string; error?: string }> {
  const raw = String(authHeader || '').trim();
  const match = raw.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) {
    return { ok: false, error: 'Admin authentication required.' };
  }
  const idToken = match[1].trim();
  const apiKey = loadFirebaseWebApiKey();
  if (!apiKey) {
    return { ok: false, error: 'Authentication service is not configured.' };
  }
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!res.ok) {
      return { ok: false, error: 'Invalid or expired admin session.' };
    }
    const data = (await res.json()) as {
      users?: Array<{ email?: string; emailVerified?: boolean; localId?: string }>;
    };
    const user = data.users?.[0];
    const email = (user?.email || '').trim().toLowerCase();
    if (!user || !email || !user.emailVerified) {
      return { ok: false, error: 'Verified admin account required.' };
    }
    if (email !== PRIMARY_ADMIN_EMAIL) {
      return { ok: false, error: 'Admin privileges required.' };
    }
    return { ok: true, email };
  } catch {
    return { ok: false, error: 'Unable to verify admin credentials.' };
  }
}

interface ServerRoom {
  roomCode: string;
  animeSlug: string;
  episodeId: string;
  hostClientId: string;
  hostOnlyControls: boolean;
  isPlaying: boolean;
  positionSeconds: number;
  playbackRate: number;
  updatedAt: number;
  participants: Map<string, PartyParticipant>;
  sockets: Map<string, WebSocket>;
  messages: PartyChatMessage[];
  cleanupTimer: ReturnType<typeof setTimeout> | null;
}

interface SocketMeta {
  clientId: string;
  roomCode: string | null;
}

const rooms = new Map<string, ServerRoom>();
const socketMeta = new WeakMap<WebSocket, SocketMeta>();

const ROOM_IDLE_TTL_MS = 5 * 60 * 1000;

function serializeRoom(room: ServerRoom): WatchPartyState {
  return {
    roomCode: room.roomCode,
    animeSlug: room.animeSlug,
    episodeId: room.episodeId,
    hostClientId: room.hostClientId,
    hostOnlyControls: room.hostOnlyControls,
    isPlaying: room.isPlaying,
    positionSeconds: computeProjectedTime({
      positionSeconds: room.positionSeconds,
      isPlaying: room.isPlaying,
      playbackRate: room.playbackRate,
      updatedAt: room.updatedAt,
    }),
    playbackRate: room.playbackRate,
    updatedAt: Date.now(),
    participants: Array.from(room.participants.values()).sort(
      (a, b) => Number(b.isHost) - Number(a.isHost) || a.joinedAt - b.joinedAt
    ),
    messages: room.messages,
  };
}

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastToRoom(room: ServerRoom, payload: unknown, excludeClientId?: string): void {
  const serialized = JSON.stringify(payload);
  for (const [cid, sock] of room.sockets.entries()) {
    if (excludeClientId && cid === excludeClientId) continue;
    if (sock.readyState === WebSocket.OPEN) {
      sock.send(serialized);
    }
  }
}

function addSystemMessage(room: ServerRoom, text: string): PartyChatMessage {
  const msg: PartyChatMessage = {
    id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    clientId: 'system',
    senderName: 'Watch Party',
    text: sanitizeChatText(text),
    kind: 'system',
    createdAt: Date.now(),
  };
  room.messages = appendMessageIdempotent(room.messages, msg);
  return msg;
}

function detachClientFromCurrentRoom(ws: WebSocket): void {
  const meta = socketMeta.get(ws);
  if (!meta || !meta.roomCode) return;

  const room = rooms.get(meta.roomCode);
  const leavingId = meta.clientId;
  meta.roomCode = null;
  if (!room) return;

  const existingSocket = room.sockets.get(leavingId);
  if (existingSocket && existingSocket !== ws) {
    return;
  }

  const participant = room.participants.get(leavingId);
  room.sockets.delete(leavingId);
  room.participants.delete(leavingId);

  if (participant) {
    const sysMsg = addSystemMessage(room, `${participant.displayName} left the watch party`);
    broadcastToRoom(room, { type: 'party:chat', message: sysMsg });
  }

  if (room.participants.size === 0) {
    if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
    room.cleanupTimer = setTimeout(() => {
      const latest = rooms.get(room.roomCode);
      if (latest && latest.participants.size === 0) {
        rooms.delete(room.roomCode);
      }
    }, ROOM_IDLE_TTL_MS);
    return;
  }

  // Transfer host if the host departed while others remain
  if (room.hostClientId === leavingId) {
    const nextHost = Array.from(room.participants.values()).sort(
      (a, b) => a.joinedAt - b.joinedAt
    )[0];
    if (nextHost) {
      room.hostClientId = nextHost.clientId;
      for (const p of room.participants.values()) {
        p.isHost = p.clientId === nextHost.clientId;
      }
      const hostMsg = addSystemMessage(room, `${nextHost.displayName} is now the host`);
      broadcastToRoom(room, { type: 'party:chat', message: hostMsg });
    }
  }

  broadcastToRoom(room, { type: 'party:state', state: serializeRoom(room) });
}

function createUniqueCode(): string {
  for (let i = 0; i < 12; i += 1) {
    const code = generatePartyCode(6);
    if (!rooms.has(code)) return code;
  }
  return generatePartyCode(8);
}



async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, activeParties: rooms.size });
  });

  app.get('/api/stream/provider-status', (_req, res) => {
    res.json({
      licensedStreamProviderConfigured: Boolean(process.env.LICENSED_STREAM_PROVIDER_URL),
    });
  });

  app.get('/api/stream/resolve', async (req, res) => {
    const result = await resolveLicensedStreamQuery({
      animeId: req.query.animeId ? String(req.query.animeId) : undefined,
      slug: req.query.slug ? String(req.query.slug) : undefined,
      anilistId: req.query.anilistId ? String(req.query.anilistId) : undefined,
      season: req.query.season ? String(req.query.season) : undefined,
      episode: req.query.episode ? String(req.query.episode) : undefined,
      audio: req.query.audio ? String(req.query.audio) : undefined,
    });
    res.status(result.status).json(result.body);
  });

  app.get('/api/stream', async (req, res) => {
    const result = await extractAnimeStream({
      title: req.query.title ? String(req.query.title) : undefined,
      anilistId: req.query.anilistId ? String(req.query.anilistId) : undefined,
      season: req.query.season ? String(req.query.season) : undefined,
      episode: req.query.episode ? String(req.query.episode) : undefined,
      provider: req.query.provider ? String(req.query.provider) : undefined,
      exclude: req.query.exclude ? String(req.query.exclude) : undefined,
      audio: req.query.audio ? String(req.query.audio) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=180, stale-while-revalidate=300');
    }
    res.status(result.status).json(result.body);
  });

  app.get('/api/stream/download', async (req, res) => {
    await streamEpisodeDownloadToResponse(req, res, {
      title: req.query.title ? String(req.query.title) : undefined,
      anilistId: req.query.anilistId ? String(req.query.anilistId) : undefined,
      season: req.query.season ? String(req.query.season) : undefined,
      episode: req.query.episode ? String(req.query.episode) : undefined,
      audio: req.query.audio ? String(req.query.audio) : undefined,
      quality: req.query.quality ? String(req.query.quality) : undefined,
    });
  });

  app.get('/api/anime/seasons', async (req, res) => {
    const result = await resolveAnimeSeasons({
      title: req.query.title ? String(req.query.title) : undefined,
      anilistId: req.query.anilistId ? String(req.query.anilistId) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=1800, stale-while-revalidate=3600');
    }
    res.status(result.status).json(result.body);
  });

  app.get('/api/skip-times', async (req, res) => {
    const animeSlug = String(req.query.animeSlug || '').trim().slice(0, 128);
    const animeTitle = String(req.query.title || '').trim().slice(0, 180);
    const episodeId = String(req.query.episodeId || '').trim().slice(0, 128);
    const episodeNumber = Number(req.query.episode || 1);
    const seasonNumber = req.query.season ? Number(req.query.season) : undefined;
    const anilistId = req.query.anilistId ? Number(req.query.anilistId) : undefined;
    const malId = req.query.malId ? Number(req.query.malId) : undefined;
    const durationSeconds = req.query.duration ? Number(req.query.duration) : undefined;
    const mediaType = req.query.mediaType ? String(req.query.mediaType).slice(0, 32) : undefined;

    if (!animeSlug || !episodeId) {
      res.status(400).json({ error: 'animeSlug and episodeId are required.' });
      return;
    }

    const result = await resolveEpisodeSkipTimes({
      animeSlug,
      animeTitle: animeTitle || animeSlug,
      anilistId: anilistId && Number.isInteger(anilistId) && anilistId > 0 ? anilistId : undefined,
      malId: malId && Number.isInteger(malId) && malId > 0 ? malId : undefined,
      seasonNumber:
        seasonNumber && Number.isInteger(seasonNumber) && seasonNumber > 0
          ? seasonNumber
          : undefined,
      episodeNumber:
        Number.isFinite(episodeNumber) && episodeNumber > 0 ? Math.floor(episodeNumber) : 1,
      episodeId,
      durationSeconds:
        durationSeconds && Number.isFinite(durationSeconds) && durationSeconds > 0
          ? durationSeconds
          : undefined,
      mediaType,
    });

    if (result.source === 'admin') {
      res.setHeader('Cache-Control', 'no-store');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    }
    res.json(result);
  });

  app.post('/api/skip-times/override', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req.headers.authorization);
    if (!authCheck.ok) {
      res.status(403).json({ error: authCheck.error || 'Forbidden' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const animeSlug = String(body.animeSlug || '').trim().slice(0, 128);
    const episodeId = String(body.episodeId || '').trim().slice(0, 128);
    if (!animeSlug || !episodeId) {
      res.status(400).json({ error: 'animeSlug and episodeId are required.' });
      return;
    }

    const parseOptionalNum = (val: unknown): number | null => {
      if (val === null || val === undefined || val === '') return null;
      const num = Number(val);
      return Number.isFinite(num) && num >= 0 ? num : null;
    };

    const introStart = parseOptionalNum(body.introStart);
    const introEnd = parseOptionalNum(body.introEnd);
    const outroStart = parseOptionalNum(body.outroStart);
    const outroEnd = parseOptionalNum(body.outroEnd);
    const durationSeconds = parseOptionalNum(body.durationSeconds) ?? undefined;

    const saved = saveAdminSkipOverride({
      animeSlug,
      episodeId,
      introStart,
      introEnd,
      outroStart,
      outroEnd,
      durationSeconds,
      updatedBy: authCheck.email,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(saved);
  });

  app.delete('/api/skip-times/override', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req.headers.authorization);
    if (!authCheck.ok) {
      res.status(403).json({ error: authCheck.error || 'Forbidden' });
      return;
    }

    const animeSlug = String(req.query.animeSlug || '').trim().slice(0, 128);
    const episodeId = String(req.query.episodeId || '').trim().slice(0, 128);
    if (!animeSlug || !episodeId) {
      res.status(400).json({ error: 'animeSlug and episodeId are required.' });
      return;
    }

    clearAdminSkipOverride(animeSlug, episodeId);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  app.get('/api/manga/chapters', async (req, res) => {
    const result = await extractMangaChapters({
      title: req.query.title ? String(req.query.title) : undefined,
      altTitle: req.query.altTitle ? String(req.query.altTitle) : undefined,
      exclude: req.query.exclude ? String(req.query.exclude) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=600, stale-while-revalidate=1200');
    }
    res.status(result.status).json(result.body);
  });

  app.get('/api/manga/pages', async (req, res) => {
    const result = await extractMangaPages({
      chapterId: req.query.chapterId ? String(req.query.chapterId) : undefined,
      title: req.query.title ? String(req.query.title) : undefined,
      altTitle: req.query.altTitle ? String(req.query.altTitle) : undefined,
      chapterNumber: req.query.chapterNumber ? String(req.query.chapterNumber) : undefined,
      exclude: req.query.exclude ? String(req.query.exclude) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=900, stale-while-revalidate=1800');
    }
    res.status(result.status).json(result.body);
  });

  app.options('/api/proxy', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
    res.status(204).end();
  });

  app.get('/api/proxy', async (req, res) => {
    const kindParam = req.query.kind ? String(req.query.kind) : '';
    const result = await fetchAndProxyStream({
      url: req.query.url ? String(req.query.url) : undefined,
      referer: req.query.referer ? String(req.query.referer) : undefined,
      userAgent: req.headers['user-agent'] ? String(req.headers['user-agent']) : undefined,
      rangeHeader: req.headers.range ? String(req.headers.range) : undefined,
      kind: kindParam === 'image' ? 'image' : 'stream',
    });

    for (const [key, val] of Object.entries(result.headers)) {
      res.setHeader(key, val);
    }

    if (result.errorBody) {
      res.status(result.status).json(result.errorBody);
      return;
    }

    if (typeof result.manifestBody === 'string') {
      res.status(result.status).send(result.manifestBody);
      return;
    }

    if (result.binaryBody) {
      res.status(result.status).send(Buffer.from(result.binaryBody));
      return;
    }

    if (result.upstreamResponse?.body) {
      res.status(result.status);
      const nodeStream = Readable.fromWeb(
        result.upstreamResponse.body as unknown as NodeWebReadableStream
      );
      req.on('close', () => {
        nodeStream.destroy();
      });
      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502).end();
        } else {
          res.end();
        }
      });
      nodeStream.pipe(res);
      return;
    }

    res.status(502).json({ error: 'Empty response from upstream media host.' });
  });

  app.get('/api/anilist/search', async (req, res) => {
    const result = await searchAniListCatalog({
      q: req.query.q ? String(req.query.q) : undefined,
      type: req.query.type ? String(req.query.type) : undefined,
      genre: req.query.genre ? String(req.query.genre) : undefined,
      format: req.query.format ? String(req.query.format) : undefined,
      status: req.query.status ? String(req.query.status) : undefined,
      sort: req.query.sort ? String(req.query.sort) : undefined,
      year: req.query.year ? String(req.query.year) : undefined,
      page: req.query.page ? String(req.query.page) : undefined,
      perPage: req.query.perPage ? String(req.query.perPage) : undefined,
      discover: req.query.discover ? String(req.query.discover) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    }
    res.status(result.status).json(result.body);
  });

  app.get('/api/anilist/media', async (req, res) => {
    const result = await fetchAniListMediaById({
      id: req.query.id ? String(req.query.id) : undefined,
      type: req.query.type ? String(req.query.type) : undefined,
    });
    if (result.status === 200) {
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    }
    res.status(result.status).json(result.body);
  });

  app.get('/api/manga/sample-page/:mangaSlug/:chapterNum/:pageNum', (req, res) => {
    const svg = buildMangaSpreadSvg(
      req.params.mangaSlug || 'manga',
      Number(req.params.chapterNum) || 1,
      Number(req.params.pageNum) || 1
    );
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(svg);
  });

  app.get('/api/party/:code', (req, res) => {
    const normalized = normalizePartyCode(req.params.code || '');
    if (!normalized) {
      res.status(400).json({ error: 'Invalid party code format.' });
      return;
    }
    const room = rooms.get(normalized);
    if (!room) {
      res.status(404).json({ exists: false });
      return;
    }
    res.json({
      exists: true,
      roomCode: room.roomCode,
      animeSlug: room.animeSlug,
      episodeId: room.episodeId,
      participantCount: room.participants.size,
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    try {
      const pathname = new URL(request.url || '/', 'http://localhost').pathname;
      if (pathname === '/ws/party') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      }
    } catch {
      // Leave non-party upgrades untouched so Vite HMR can handle them
    }
  });

  wss.on('connection', (ws) => {
    const fallbackClientId = `c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    socketMeta.set(ws, { clientId: fallbackClientId, roomCode: null });

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        sendJson(ws, { type: 'party:error', message: 'Malformed watch party packet.' });
        return;
      }

      const type = String(msg.type || '');
      const clientId = String(msg.clientId || socketMeta.get(ws)?.clientId || fallbackClientId).slice(
        0,
        80
      );

      if (type === 'party:create') {
        detachClientFromCurrentRoom(ws);

        const roomCode = createUniqueCode();
        const displayName = sanitizeDisplayName(
          typeof msg.displayName === 'string' ? msg.displayName : undefined
        );
        const photoURL = typeof msg.photoURL === 'string' ? msg.photoURL.slice(0, 60000) : '';
        const uid = typeof msg.uid === 'string' ? msg.uid.slice(0, 128) : undefined;
        const animeSlug = String(msg.animeSlug || '').slice(0, 128);
        const episodeId = String(msg.episodeId || '').slice(0, 128);

        if (!animeSlug || !episodeId) {
          sendJson(ws, { type: 'party:error', message: 'Select an episode before hosting a party.' });
          return;
        }

        const participant: PartyParticipant = {
          clientId,
          uid,
          displayName,
          photoURL,
          isHost: true,
          joinedAt: Date.now(),
        };

        const room: ServerRoom = {
          roomCode,
          animeSlug,
          episodeId,
          hostClientId: clientId,
          hostOnlyControls: true,
          isPlaying: Boolean(msg.isPlaying),
          positionSeconds: Math.max(0, Number(msg.positionSeconds) || 0),
          playbackRate: Math.min(4, Math.max(0.25, Number(msg.playbackRate) || 1)),
          updatedAt: Date.now(),
          participants: new Map([[clientId, participant]]),
          sockets: new Map([[clientId, ws]]),
          messages: [],
          cleanupTimer: null,
        };

        addSystemMessage(room, `${displayName} started the watch party`);
        rooms.set(roomCode, room);
        socketMeta.set(ws, { clientId, roomCode });

        sendJson(ws, { type: 'party:state', state: serializeRoom(room) });
        return;
      }

      if (type === 'party:join') {
        const normalized = normalizePartyCode(String(msg.roomCode || ''));
        if (!normalized) {
          sendJson(ws, {
            type: 'party:error',
            message: 'Enter a valid 4–16 character party code.',
          });
          return;
        }

        const room = rooms.get(normalized);
        if (!room) {
          sendJson(ws, {
            type: 'party:error',
            message: `Watch party "${normalized}" was not found or has ended.`,
          });
          return;
        }

        const currentMeta = socketMeta.get(ws);
        if (currentMeta?.roomCode && currentMeta.roomCode !== normalized) {
          detachClientFromCurrentRoom(ws);
        }

        if (room.cleanupTimer) {
          clearTimeout(room.cleanupTimer);
          room.cleanupTimer = null;
        }

        const displayName = sanitizeDisplayName(
          typeof msg.displayName === 'string' ? msg.displayName : undefined
        );
        const photoURL = typeof msg.photoURL === 'string' ? msg.photoURL.slice(0, 60000) : '';
        const uid = typeof msg.uid === 'string' ? msg.uid.slice(0, 128) : undefined;
        const alreadyInRoom = room.participants.has(clientId);

        if (room.participants.size === 0) {
          room.hostClientId = clientId;
        }

        const participant: PartyParticipant = {
          clientId,
          uid,
          displayName,
          photoURL,
          isHost: room.hostClientId === clientId,
          joinedAt: room.participants.get(clientId)?.joinedAt || Date.now(),
        };

        room.participants.set(clientId, participant);
        room.sockets.set(clientId, ws);
        socketMeta.set(ws, { clientId, roomCode: normalized });

        if (!alreadyInRoom) {
          addSystemMessage(room, `${displayName} joined the watch party`);
        }

        broadcastToRoom(room, { type: 'party:state', state: serializeRoom(room) });
        return;
      }

      if (type === 'party:playback') {
        const meta = socketMeta.get(ws);
        const normalized = normalizePartyCode(String(msg.roomCode || meta?.roomCode || ''));
        const room = normalized ? rooms.get(normalized) : undefined;
        if (!room) return;

        const isHost = room.hostClientId === clientId;
        if (room.hostOnlyControls && !isHost) {
          sendJson(ws, {
            type: 'party:error',
            message: 'Host-only playback mode is active.',
          });
          return;
        }

        const action = String(msg.action || 'sync');
        const nextPos = Math.max(0, Math.min(86400, Number(msg.positionSeconds) || 0));
        const nextPlaying = Boolean(msg.isPlaying);
        const nextRate = Math.min(4, Math.max(0.25, Number(msg.playbackRate) || 1));
        const nextAnimeSlug =
          typeof msg.animeSlug === 'string' && msg.animeSlug
            ? msg.animeSlug.slice(0, 128)
            : room.animeSlug;
        const nextEpisodeId =
          typeof msg.episodeId === 'string' && msg.episodeId
            ? msg.episodeId.slice(0, 128)
            : room.episodeId;

        const episodeChanged =
          nextAnimeSlug !== room.animeSlug || nextEpisodeId !== room.episodeId;

        room.positionSeconds = nextPos;
        room.isPlaying = nextPlaying;
        room.playbackRate = nextRate;
        room.animeSlug = nextAnimeSlug;
        room.episodeId = nextEpisodeId;
        room.updatedAt = Date.now();

        const sender = room.participants.get(clientId);
        const senderName = sender?.displayName || 'Viewer';
        let sysMsg: PartyChatMessage | null = null;

        if (episodeChanged) {
          const epTitle =
            typeof msg.episodeTitle === 'string' ? msg.episodeTitle.slice(0, 80) : nextEpisodeId;
          sysMsg = addSystemMessage(room, `${senderName} switched playback to ${epTitle}`);
        } else if (action === 'play') {
          sysMsg = addSystemMessage(room, `${senderName} resumed playback`);
        } else if (action === 'pause') {
          sysMsg = addSystemMessage(room, `${senderName} paused playback`);
        } else if (action === 'seek') {
          const mins = Math.floor(nextPos / 60);
          const secs = String(Math.floor(nextPos % 60)).padStart(2, '0');
          sysMsg = addSystemMessage(room, `${senderName} jumped to ${mins}:${secs}`);
        }

        if (sysMsg) {
          broadcastToRoom(room, { type: 'party:chat', message: sysMsg });
        }

        broadcastToRoom(
          room,
          {
            type: 'party:playback',
            action,
            actorClientId: clientId,
            state: serializeRoom(room),
          },
          action === 'heartbeat' ? clientId : undefined
        );
        return;
      }

      if (type === 'party:settings') {
        const meta = socketMeta.get(ws);
        const normalized = normalizePartyCode(String(msg.roomCode || meta?.roomCode || ''));
        const room = normalized ? rooms.get(normalized) : undefined;
        if (!room || room.hostClientId !== clientId) return;

        room.hostOnlyControls = Boolean(msg.hostOnlyControls);
        const sysMsg = addSystemMessage(
          room,
          room.hostOnlyControls
            ? 'Playback locked to host controls'
            : 'All participants can now control playback'
        );
        broadcastToRoom(room, { type: 'party:chat', message: sysMsg });
        broadcastToRoom(room, { type: 'party:state', state: serializeRoom(room) });
        return;
      }

      if (type === 'party:chat') {
        const meta = socketMeta.get(ws);
        const normalized = normalizePartyCode(String(msg.roomCode || meta?.roomCode || ''));
        const room = normalized ? rooms.get(normalized) : undefined;
        if (!room) {
          sendJson(ws, { type: 'party:error', message: 'Join a watch party to send messages.' });
          return;
        }

        const cleanText = sanitizeChatText(typeof msg.text === 'string' ? msg.text : '');
        if (!cleanText) return;

        const participant = room.participants.get(clientId);
        const msgId =
          typeof msg.id === 'string' && msg.id
            ? msg.id.slice(0, 80)
            : `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

        const chatMsg: PartyChatMessage = {
          id: msgId,
          clientId,
          uid: participant?.uid,
          senderName: participant?.displayName || 'Viewer',
          senderPhoto: participant?.photoURL || '',
          text: cleanText,
          kind: 'chat',
          createdAt: Date.now(),
        };

        const prevLen = room.messages.length;
        room.messages = appendMessageIdempotent(room.messages, chatMsg);
        if (room.messages.length > prevLen || prevLen === 150) {
          broadcastToRoom(room, { type: 'party:chat', message: chatMsg });
        }
        return;
      }

      if (type === 'party:leave') {
        detachClientFromCurrentRoom(ws);
        sendJson(ws, { type: 'party:left' });
      }
    });

    ws.on('close', () => {
      detachClientFromCurrentRoom(ws);
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: !hmrDisabled,
        ws: { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
          .split(',')[0]
          .trim();
        const safeHost = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ? rawHost : '';
        const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
          .split(',')[0]
          .trim()
          .toLowerCase();
        const safeProto = rawProto === 'http' ? 'http' : 'https';
        const envOrigin = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
        const origin = envOrigin || (safeHost ? `${safeProto}://${safeHost}` : '');

        if (origin) {
          const html = fs
            .readFileSync(indexHtml, 'utf8')
            .replace(/content="\/og-image\.png"/g, `content="${origin}/og-image.png"`)
            .replace(/"image": "\/og-image\.png"/g, `"image": "${origin}/og-image.png"`);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.send(html);
          return;
        }
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Production bundle not found. Run npm run build first.');
      }
    });
  }

  const port = Number(process.env.PORT) || 3000;
  server.listen(port, '0.0.0.0', () => {
    console.log(`TwinTails server listening on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start TwinTails server:', err);
  process.exit(1);
});
