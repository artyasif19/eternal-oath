import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import { spawn, ChildProcess } from 'child_process';
import { Server, Socket } from 'socket.io';
import {
  CharacterAppearance,
  CombatActionType,
  DifficultyId,
  EmoteType,
  PlayerStats,
  WeaponId
} from '../shared/types.js';
import {
  GameRoom,
  sanitizeAppearance,
  sanitizeDifficulty,
  sanitizeChatText,
  sanitizeMoveInput,
  sanitizePlayerToken
} from './gameRoom.js';
import { RoomStore } from './persistence.js';

// ---------------------------------------------------------------------------
// ETERNAL OATH authoritative server.
// Clients send intent only; all damage/loot/progression/positions are
// computed in GameRoom. Every socket payload is sanitized and rate-limited
// here (and again defensively in GameRoom) so malformed or hostile input
// is dropped gracefully instead of crashing a room.
// ---------------------------------------------------------------------------

const PORT = Number(process.env.PORT || 3001);
const VERSION = process.env.npm_package_version || '1.0.0';
const STARTED_AT = Date.now();

const MAX_SOCKETS = Number(process.env.EO_MAX_SOCKETS || 200);
const MAX_SOCKETS_PER_IP = Number(process.env.EO_MAX_SOCKETS_PER_IP || 12);
const MAX_ACTIVE_ROOMS = Number(process.env.EO_MAX_ACTIVE_ROOMS || 100);
/** Keep an emptied room alive briefly so a refresh/reconnect rejoins the
 *  live room (enemies, projectiles, boss state) instead of reloading. */
const ROOM_GRACE_MS = Number(process.env.EO_ROOM_GRACE_MS || 60_000);
/** Disconnect sockets that never join a room (idle connection farming). */
const UNBOUND_SOCKET_TIMEOUT_MS = 120_000;

function log(level: 'info' | 'warn' | 'error', event: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

// --- Token-bucket rate limiting -------------------------------------------
class TokenBucket {
  private tokens: number;
  private lastRefill = Date.now();
  constructor(
    private capacity: number,
    private refillPerSec: number
  ) {
    this.tokens = capacity;
  }
  /** Consume one token; returns 0 if allowed, else ms until next token. */
  tryConsume(): number {
    const now = Date.now();
    const elapsed = (now - this.lastRefill) / 1000;
    this.lastRefill = now;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerSec);
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return 0;
    }
    return Math.ceil(((1 - this.tokens) / this.refillPerSec) * 1000);
  }
}

/**
 * Per-socket buckets, sized around real client behaviour:
 *  move     client sends ~22/s            -> 40/s, burst 60
 *  combat   fastest weapon cycle ~0.28s   ->  8/s, burst 12
 *  interact key-repeat / revive presses   ->  5/s, burst 10
 *  chat     human typing                  ->  1 per 2s, burst 5
 *  action   emote/equip/upgrade/allocate  -> 10/s, burst 20
 *  ping     client every 2.5s             ->  2/s, burst 10
 *  join     create/join attempts          ->  5/min per socket
 *  total    everything combined           -> 90/s, burst 180
 */
function makeSocketBuckets() {
  return {
    move: new TokenBucket(60, 40),
    combat: new TokenBucket(12, 8),
    interact: new TokenBucket(10, 5),
    chat: new TokenBucket(5, 0.5),
    action: new TokenBucket(20, 10),
    ping: new TokenBucket(10, 2),
    marker: new TokenBucket(10, 2),
    join: new TokenBucket(5, 5 / 60),
    total: new TokenBucket(180, 90)
  };
}
type BucketName = keyof ReturnType<typeof makeSocketBuckets>;

// Per-IP join/create attempts (room-code guessing brake): burst 15, 15/min.
const ipJoinBuckets = new Map<string, TokenBucket>();
// Per-IP HTTP /api budget: burst 120, 120/min (health is exempt).
const ipHttpBuckets = new Map<string, TokenBucket>();
const socketsPerIp = new Map<string, number>();

function ipBucket(map: Map<string, TokenBucket>, ip: string, cap: number, refill: number) {
  let b = map.get(ip);
  if (!b) {
    if (map.size > 4096) map.clear(); // crude bound; buckets are soft limits
    b = new TokenBucket(cap, refill);
    map.set(ip, b);
  }
  return b;
}

function clientIp(socket: Socket): string {
  const xff = socket.handshake.headers['x-forwarded-for'];
  const first = Array.isArray(xff) ? xff[0] : xff?.split(',')[0];
  const ip = (first || socket.handshake.address || 'unknown').trim().slice(0, 64);
  return ip || 'unknown';
}


// --- CORS (split hosting: client on Cloudflare Pages, server on Render) ---
// ALLOWED_ORIGINS: comma-separated exact browser origins, e.g.
//   ALLOWED_ORIGINS=https://eternal-oath.pages.dev,https://play.example.com
// Entries may also be wildcard-subdomain patterns like https://*.pages.dev.
// By default any https://*.pages.dev origin is allowed so Pages production
// and preview deployments work before the exact project URL is known; set
// ALLOW_PAGES_DEV_ORIGINS=0 to require exact ALLOWED_ORIGINS entries only.
// localhost / 127.0.0.1 on any port are always allowed for local dev.
// Requests with no Origin header (same-origin, curl, health checks) pass.
// No cookies are used anywhere, so credentials are never allowed/reflected.
const ALLOWED_ORIGIN_PATTERNS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);
const ALLOW_PAGES_DEV_ORIGINS = process.env.ALLOW_PAGES_DEV_ORIGINS !== '0';

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // same-origin / non-browser client
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
  if (ALLOW_PAGES_DEV_ORIGINS && url.protocol === 'https:' && (host.endsWith('.pages.dev') || host.endsWith('.workers.dev'))) {
    return true;
  }
  for (const pattern of ALLOWED_ORIGIN_PATTERNS) {
    if (pattern === origin || pattern === url.origin) return true;
    // Wildcard subdomain pattern, e.g. https://*.pages.dev
    const m = pattern.match(/^(https?):\/\/\*\.(.+)$/i);
    if (m && url.protocol === `${m[1].toLowerCase()}:` && host.endsWith(`.${m[2].toLowerCase()}`)) {
      return true;
    }
  }
  return false;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    // Reflect only allowlisted origins; disallowed origins get no CORS
    // headers and the browser blocks the connection. Same-origin and
    // non-browser clients send no Origin and are unaffected.
    origin: (origin, callback) => callback(null, isAllowedOrigin(origin)),
    methods: ['GET', 'POST'],
    credentials: false
  },
  // Game payloads are tiny; cap frame size well below the 1MB default.
  maxHttpBufferSize: 64 * 1024,
  pingInterval: 20_000,
  pingTimeout: 25_000
});

const store = new RoomStore();
const activeRooms = new Map<string, GameRoom>();
const roomGraceTimers = new Map<string, NodeJS.Timeout>();

let detectedPublicUrl: string | null = process.env.PUBLIC_URL || null;
let tunnelStatus: 'disabled' | 'starting' | 'ready' | 'unavailable' = detectedPublicUrl ? 'ready' : 'starting';
let tunnelProc: ChildProcess | null = null;

function getLanUrls(): string[] {
  const urls: string[] = [];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.')) {
        urls.push(`http://${info.address}:${PORT}`);
      }
    }
  }
  return urls;
}

function findCloudflaredBinary(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'server', 'bin', 'cloudflared.exe'),
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
    'cloudflared'
  ];
  for (const c of candidates) {
    if (c === 'cloudflared' || fs.existsSync(c)) return c;
  }
  return null;
}

function startQuickTunnel() {
  const isCloudEnv =
    process.env.DISABLE_TUNNEL === '1' ||
    process.env.RENDER === 'true' ||
    Boolean(process.env.RAILWAY_ENVIRONMENT) ||
    Boolean(process.env.FLY_APP_NAME) ||
    process.platform !== 'win32';
  if (detectedPublicUrl || isCloudEnv) {
    tunnelStatus = detectedPublicUrl ? 'ready' : 'disabled';
    return;
  }
  const bin = findCloudflaredBinary();
  if (!bin) {
    tunnelStatus = 'unavailable';
    return;
  }
  try {
    tunnelProc = spawn(
      bin,
      ['tunnel', '--url', `http://127.0.0.1:${PORT}`, '--protocol', 'http2', '--no-autoupdate'],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      }
    );
    const onData = (chunk: Buffer) => {
      const txt = chunk.toString('utf8');
      const m = txt.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (m && !detectedPublicUrl) {
        detectedPublicUrl = m[0];
        tunnelStatus = 'ready';
        log('info', 'tunnel_ready', { publicUrl: detectedPublicUrl });
      }
    };
    tunnelProc.stdout?.on('data', onData);
    tunnelProc.stderr?.on('data', onData);
    tunnelProc.on('error', (err) => {
      log('warn', 'tunnel_spawn_error', { message: err.message });
      if (!detectedPublicUrl) tunnelStatus = 'unavailable';
    });
    tunnelProc.on('exit', (code) => {
      if (!detectedPublicUrl) {
        log('warn', 'tunnel_exited_early', { code });
        tunnelStatus = 'unavailable';
      }
    });
  } catch (err) {
    log('warn', 'tunnel_init_failed', {
      message: err instanceof Error ? err.message : 'unknown'
    });
    tunnelStatus = 'unavailable';
  }
}

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[crypto.randomInt(chars.length)];
  }
  return activeRooms.has(code) || store.has(code) ? generateRoomCode() : code;
}

function cancelRoomGrace(code: string) {
  const t = roomGraceTimers.get(code);
  if (t) {
    clearTimeout(t);
    roomGraceTimers.delete(code);
  }
}

function scheduleRoomGrace(room: GameRoom) {
  cancelRoomGrace(room.roomCode);
  const t = setTimeout(() => {
    roomGraceTimers.delete(room.roomCode);
    if (!room.hasConnectedPlayers()) {
      room.stop(); // saves state
      activeRooms.delete(room.roomCode);
      log('info', 'room_closed', { activeRooms: activeRooms.size });
    }
  }, ROOM_GRACE_MS);
  t.unref?.();
  roomGraceTimers.set(room.roomCode, t);
}

function getOrLoadRoom(code: string): GameRoom | null {
  const norm = code.trim().toUpperCase();
  const active = activeRooms.get(norm);
  if (active) {
    cancelRoomGrace(norm);
    return active;
  }
  const saved = store.get(norm);
  if (!saved) return null;
  const room = new GameRoom(norm, io, store, saved);
  room.start();
  activeRooms.set(norm, room);
  return room;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// --- HTTP ------------------------------------------------------------------
app.use(express.json({ limit: '16kb' }));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});
// CORS for the HTTP API (Socket.IO has its own config above). Preflights
// from disallowed origins are rejected; simple requests from disallowed
// origins simply receive no Access-Control-Allow-Origin header.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
    // Deliberately no Access-Control-Allow-Credentials: no cookies are used.
  }
  if (req.method === 'OPTIONS') {
    res.status(origin && !isAllowedOrigin(origin) ? 403 : 204).end();
    return;
  }
  next();
});
app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next(); // platform health checks
  const ip = (req.ip || 'unknown').slice(0, 64);
  const retry = ipBucket(ipHttpBuckets, ip, 120, 2).tryConsume();
  if (retry > 0) {
    res.status(429).json({ ok: false, error: 'Too many requests.', retryAfterMs: retry });
    return;
  }
  next();
});

app.get('/api/health', (_req, res) => {
  // Aggregate counts only — never room codes, player names or tokens.
  let playersConnected = 0;
  for (const room of activeRooms.values()) playersConnected += room.getConnectedCount();
  res.json({
    ok: true,
    game: 'ETERNAL OATH',
    version: VERSION,
    uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000),
    activeRooms: activeRooms.size,
    savedRooms: store.count(),
    playersConnected,
    sockets: io.engine.clientsCount,
    publicUrl: detectedPublicUrl,
    tunnelStatus
  });
});

app.get('/api/network-info', (_req, res) => {
  res.json({
    publicUrl: detectedPublicUrl,
    tunnelStatus,
    lanUrls: getLanUrls()
  });
});

app.get('/api/room/:code', (req, res) => {
  const code = String(req.params.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{4,8}$/.test(code)) {
    res.json({ exists: false, roomCode: code });
    return;
  }
  const active = activeRooms.get(code);
  if (active) {
    res.json({
      exists: true,
      roomCode: code,
      playersBound: active.players.length,
      playersConnected: active.getConnectedCount()
    });
    return;
  }
  const saved = store.get(code);
  if (saved) {
    res.json({
      exists: true,
      roomCode: code,
      playersBound: saved.players.length,
      playersConnected: 0
    });
    return;
  }
  res.json({ exists: false, roomCode: code });
});

// Serve built Vite client in same-origin mode. In split hosting
// (SERVE_STATIC=0 on Render) the client/models live on Cloudflare Pages and
// this server answers only /api + Socket.IO, so static bandwidth never
// touches Render's free allowance. Unset/1 keeps the old fallback behaviour.
const clientDist = path.resolve(process.cwd(), 'dist', 'client');
const serveStatic = process.env.SERVE_STATIC !== '0';
if (serveStatic && fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.json({
      ok: true,
      game: 'ETERNAL OATH',
      mode: 'api-only (split hosting: client served from Cloudflare Pages)',
      health: '/api/health'
    });
  });
}

// --- Sockets ---------------------------------------------------------------
io.on('connection', (socket) => {
  const ip = clientIp(socket);
  const ipCount = (socketsPerIp.get(ip) || 0) + 1;
  if (io.engine.clientsCount > MAX_SOCKETS || ipCount > MAX_SOCKETS_PER_IP) {
    socket.emit('server_error', {
      code: 'server_full',
      message: 'The realm is at capacity. Please try again shortly.'
    });
    socket.disconnect(true);
    log('warn', 'connection_rejected_capacity', { sockets: io.engine.clientsCount });
    return;
  }
  socketsPerIp.set(ip, ipCount);

  let boundRoom: GameRoom | null = null;
  const buckets = makeSocketBuckets();
  const lastErrorAt = new Map<string, number>();
  let violations = 0;

  const unboundTimer = setTimeout(() => {
    if (!boundRoom) socket.disconnect(true);
  }, UNBOUND_SOCKET_TIMEOUT_MS);
  unboundTimer.unref?.();

  /** Clear, throttled error event so clients can surface what happened. */
  const sendError = (code: string, message: string, retryAfterMs?: number) => {
    const now = Date.now();
    if (now - (lastErrorAt.get(code) || 0) < 2000) return;
    lastErrorAt.set(code, now);
    socket.emit('server_error', { code, message, ...(retryAfterMs ? { retryAfterMs } : {}) });
  };

  /** Returns true when the event may proceed. */
  const allow = (bucket: BucketName): boolean => {
    const totalRetry = buckets.total.tryConsume();
    const retry = totalRetry > 0 ? totalRetry : buckets[bucket].tryConsume();
    if (retry <= 0) return true;
    violations += 1;
    sendError('rate_limited', 'Too many actions — slow down a moment.', retry);
    if (violations >= 60) {
      sendError('rate_limited_disconnect', 'Disconnected for flooding the realm.');
      socket.disconnect(true);
    }
    return false;
  };

  /** Wrap a handler so a malformed payload can never crash the process. */
  const safe =
    <A extends unknown[]>(fn: (...args: A) => void) =>
    (...args: A) => {
      try {
        fn(...args);
      } catch (err) {
        log('error', 'socket_handler_failed', {
          message: err instanceof Error ? err.message : 'unknown'
        });
        sendError('internal_error', 'Something went wrong handling that action.');
      }
    };

  type JoinAck = (res: {
    ok: boolean;
    roomCode?: string;
    playerId?: string;
    error?: string;
    code?: string;
  }) => void;

  const parseJoinPayload = (
    payload: unknown,
    ack?: JoinAck
  ): { token: string; appearance: CharacterAppearance; difficulty: DifficultyId } | null => {
    if (!isRecord(payload)) {
      ack?.({ ok: false, error: 'Malformed join request.', code: 'bad_payload' });
      return null;
    }
    const token = sanitizePlayerToken(payload.playerToken);
    if (!token) {
      ack?.({
        ok: false,
        error: 'Invalid soul token. Refresh the page and try again.',
        code: 'bad_token'
      });
      return null;
    }
    return {
      token,
      appearance: sanitizeAppearance(payload.appearance),
      // create_room difficulty sets the room; join_room ignores it.
      difficulty: sanitizeDifficulty(payload.difficulty)
    };
  };

  const joinRateOk = (ack?: JoinAck): boolean => {
    if (!allow('join')) {
      ack?.({ ok: false, error: 'Too many attempts — wait a moment.', code: 'rate_limited' });
      return false;
    }
    const ipRetry = ipBucket(ipJoinBuckets, ip, 15, 15 / 60).tryConsume();
    if (ipRetry > 0) {
      ack?.({
        ok: false,
        error: 'Too many attempts from this connection — wait a moment.',
        code: 'rate_limited'
      });
      return false;
    }
    return true;
  };

  socket.on(
    'create_room',
    safe((payload: unknown, ack?: JoinAck) => {
      const reply: JoinAck | undefined = typeof ack === 'function' ? ack : undefined;
      if (boundRoom) {
        reply?.({ ok: false, error: 'Already bound to a realm.', code: 'already_in_room' });
        return;
      }
      if (!joinRateOk(reply)) return;
      const parsed = parseJoinPayload(payload, reply);
      if (!parsed) return;
      if (activeRooms.size >= MAX_ACTIVE_ROOMS) {
        reply?.({ ok: false, error: 'The realm is at capacity.', code: 'server_full' });
        return;
      }
      const roomCode = generateRoomCode();
      const room = new GameRoom(roomCode, io, store, undefined, parsed.difficulty);
      room.start();
      activeRooms.set(roomCode, room);
      const joined = room.joinPlayer(socket.id, parsed.token, parsed.appearance);
      if (!joined.ok) {
        room.stop();
        activeRooms.delete(roomCode);
        reply?.({ ok: false, error: joined.error });
        return;
      }
      boundRoom = room;
      clearTimeout(unboundTimer);
      socket.join(roomCode);
      log('info', 'room_created', { activeRooms: activeRooms.size });
      reply?.({ ok: true, roomCode, playerId: joined.player.id });
    })
  );

  socket.on(
    'join_room',
    safe((payload: unknown, ack?: JoinAck) => {
      const reply: JoinAck | undefined = typeof ack === 'function' ? ack : undefined;
      if (boundRoom) {
        reply?.({ ok: false, error: 'Already bound to a realm.', code: 'already_in_room' });
        return;
      }
      if (!joinRateOk(reply)) return;
      const parsed = parseJoinPayload(payload, reply);
      if (!parsed) return;
      const rawCode = isRecord(payload) ? payload.roomCode : '';
      const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
      if (!/^[A-Z0-9]{4,8}$/.test(code)) {
        reply?.({ ok: false, error: 'That realm code does not look right.', code: 'bad_code' });
        return;
      }
      const room = getOrLoadRoom(code);
      if (!room) {
        reply?.({ ok: false, error: `No realm found for code "${code}".`, code: 'not_found' });
        return;
      }
      const joined = room.joinPlayer(socket.id, parsed.token, parsed.appearance);
      if (!joined.ok) {
        if (!room.hasConnectedPlayers()) scheduleRoomGrace(room);
        reply?.({ ok: false, error: joined.error });
        return;
      }
      boundRoom = room;
      clearTimeout(unboundTimer);
      socket.join(code);
      io.to(code).emit('world_event', {
        id: `join_${Date.now()}`,
        kind: 'toast',
        title: 'SOUL BOUND',
        message: `${joined.player.appearance.name} has entered the realm!`
      });
      log('info', 'room_joined', { playersConnected: room.getConnectedCount() });
      reply?.({ ok: true, roomCode: code, playerId: joined.player.id });
    })
  );

  socket.on(
    'player_input',
    safe((input: unknown) => {
      if (!boundRoom || !allow('move')) return;
      boundRoom.handleMoveInput(socket.id, sanitizeMoveInput(input));
    })
  );

  socket.on(
    'combat_action',
    safe((payload: unknown) => {
      if (!boundRoom || !isRecord(payload) || !allow('combat')) return;
      const aimYaw =
        typeof payload.aimYaw === 'number' && Number.isFinite(payload.aimYaw)
          ? payload.aimYaw
          : undefined;
      boundRoom.handleCombatAction(socket.id, payload.action as CombatActionType, aimYaw);
    })
  );

  socket.on(
    'interact',
    safe(() => {
      if (!boundRoom || !allow('interact')) return;
      boundRoom.handleInteract(socket.id);
    })
  );

  const onChat = safe((payload: unknown) => {
    if (!boundRoom || !allow('chat')) return;
    const raw = isRecord(payload) ? (payload.message ?? payload.text) : payload;
    const message = sanitizeChatText(raw);
    if (!message) {
      sendError('bad_chat', 'Message was empty or contained unsupported characters.');
      return;
    }
    const sender = boundRoom.getBoundPlayer(socket.id);
    if (!sender) return;
    io.to(boundRoom.roomCode).emit('chat_message', {
      id: `chat_${Date.now().toString(36)}_${crypto.randomInt(1e6)}`,
      playerId: sender.id,
      name: sender.name,
      message,
      at: Date.now()
    });
  });
  socket.on('chat_message', onChat);
  socket.on('chat', onChat);

  socket.on(
    'emote',
    safe((payload: unknown) => {
      if (!boundRoom || !isRecord(payload) || !allow('action')) return;
      boundRoom.handleEmote(socket.id, payload.emote as EmoteType);
    })
  );

  socket.on(
    'equip_item',
    safe((payload: unknown) => {
      if (!boundRoom || !isRecord(payload) || !allow('action')) return;
      boundRoom.handleEquipItem(
        socket.id,
        payload.kind as 'weapon' | 'shield' | 'helmet' | 'armor' | 'gloves' | 'boots',
        typeof payload.itemId === 'string' ? payload.itemId : ''
      );
    })
  );

  socket.on(
    'upgrade_weapon',
    safe((payload: unknown) => {
      if (!boundRoom || !isRecord(payload) || !allow('action')) return;
      boundRoom.handleUpgradeWeapon(socket.id, payload.weaponId as WeaponId);
    })
  );

  socket.on(
    'allocate_stat',
    safe((payload: unknown) => {
      if (!boundRoom || !isRecord(payload) || !allow('action')) return;
      boundRoom.handleAllocateStat(socket.id, payload.stat as keyof PlayerStats);
    })
  );

  // --- Gameplay v3 events (all rate-limited like existing ones) ---
  socket.on(
    'set_difficulty',
    safe((payload: unknown) => {
      if (!boundRoom || !allow('action')) return;
      boundRoom.handleSetDifficulty(socket.id, isRecord(payload) ? payload.difficulty : payload);
    })
  );

  socket.on(
    'bond_heal',
    safe(() => {
      if (!boundRoom || !allow('combat')) return;
      boundRoom.handleBondHeal(socket.id);
    })
  );

  socket.on(
    'ping_marker',
    safe((payload: unknown) => {
      if (!boundRoom || !isRecord(payload) || !allow('marker')) return;
      boundRoom.handlePingMarker(socket.id, payload.kind, payload.pos);
    })
  );

  socket.on(
    'quick_chat',
    safe((payload: unknown) => {
      if (!boundRoom || !allow('chat')) return;
      boundRoom.handleQuickChat(socket.id, isRecord(payload) ? payload.keyword : payload);
    })
  );

  socket.on(
    'puzzle_interact',
    safe((payload: unknown) => {
      if (!boundRoom || !isRecord(payload) || !allow('interact')) return;
      boundRoom.handlePuzzleInteract(socket.id, payload.puzzleId, payload.nodeId);
    })
  );

  socket.on(
    'shop_buy',
    safe((payload: unknown) => {
      if (!boundRoom || !isRecord(payload) || !allow('action')) return;
      boundRoom.handleShopBuy(socket.id, payload.itemId);
    })
  );

  socket.on(
    'shrine_rest',
    safe(() => {
      if (!boundRoom || !allow('interact')) return;
      boundRoom.handleShrineRest(socket.id);
    })
  );

  socket.on(
    'shrine_travel',
    safe((payload: unknown) => {
      if (!boundRoom || !isRecord(payload) || !allow('action')) return;
      boundRoom.handleShrineTravel(socket.id, payload.shrineId);
    })
  );

  socket.on(
    'boss_rematch',
    safe((payload: unknown) => {
      if (!boundRoom || !isRecord(payload) || !allow('action')) return;
      boundRoom.handleBossRematch(socket.id, payload.bossId);
    })
  );

  socket.on(
    'change_character',
    safe((payload: unknown) => {
      if (!boundRoom || !isRecord(payload) || !allow('action')) return;
      boundRoom.handleChangeCharacter(socket.id, payload.appearance, payload.classId);
    })
  );

  socket.on(
    'set_emblem',
    safe((payload: unknown) => {
      if (!boundRoom || !allow('action')) return;
      boundRoom.handleSetEmblem(socket.id, isRecord(payload) ? payload.emblemId : payload);
    })
  );

  socket.on(
    'ping_check',
    safe((clientTime: unknown, ack?: (t: number) => void) => {
      if (!allow('ping')) return;
      if (typeof ack === 'function' && typeof clientTime === 'number' && Number.isFinite(clientTime)) {
        ack(clientTime);
      }
    })
  );

  socket.on(
    'report_ping',
    safe((pingMs: unknown) => {
      if (!boundRoom || !allow('ping')) return;
      if (typeof pingMs === 'number') boundRoom.handlePing(socket.id, pingMs);
    })
  );

  socket.on('disconnect', (reason) => {
    clearTimeout(unboundTimer);
    const remaining = (socketsPerIp.get(ip) || 1) - 1;
    if (remaining <= 0) socketsPerIp.delete(ip);
    else socketsPerIp.set(ip, remaining);

    if (boundRoom) {
      boundRoom.disconnectSocket(socket.id);
      log('info', 'player_disconnected', {
        reason: String(reason).slice(0, 64),
        playersConnected: boundRoom.getConnectedCount()
      });
      if (!boundRoom.hasConnectedPlayers()) {
        // Grace period: quick reconnects rejoin the live room; the room
        // saves and closes itself if nobody returns.
        boundRoom.saveState();
        scheduleRoomGrace(boundRoom);
      }
      boundRoom = null;
    }
  });
});

// --- Lifecycle -------------------------------------------------------------
let shuttingDown = false;
function gracefulShutdown(signal: string, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('info', 'shutdown_started', { signal, activeRooms: activeRooms.size });
  for (const t of roomGraceTimers.values()) clearTimeout(t);
  roomGraceTimers.clear();
  for (const room of activeRooms.values()) {
    try {
      room.stop(); // saves room state
    } catch {
      /* keep shutting down */
    }
  }
  activeRooms.clear();
  store.flushNow();
  tunnelProc?.kill();
  io.close(() => {
    server.close(() => process.exit(exitCode));
  });
  // Never hang a deploy on a stuck socket.
  setTimeout(() => process.exit(exitCode), 5000).unref?.();
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
  log('error', 'uncaught_exception', { message: err.message });
  gracefulShutdown('uncaughtException', 1);
});
process.on('unhandledRejection', (reason) => {
  log('error', 'unhandled_rejection', {
    message: reason instanceof Error ? reason.message : 'unknown'
  });
});

server.listen(PORT, '0.0.0.0', () => {
  log('info', 'server_listening', { port: PORT, version: VERSION });
  startQuickTunnel();
});
