import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { spawn, ChildProcess } from 'child_process';
import { Server } from 'socket.io';
import {
  CharacterAppearance,
  CombatActionType,
  EmoteType,
  PlayerMoveInput,
  PlayerStats,
  WeaponId
} from '../shared/types.js';
import { GameRoom } from './gameRoom.js';
import { RoomStore } from './persistence.js';

const PORT = Number(process.env.PORT || 3001);
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

const store = new RoomStore();
const activeRooms = new Map<string, GameRoom>();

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
        console.log(`[ETERNAL OATH] Public Co-Op URL ready: ${detectedPublicUrl}`);
      }
    };
    tunnelProc.stdout?.on('data', onData);
    tunnelProc.stderr?.on('data', onData);
    tunnelProc.on('error', (err) => {
      console.warn('[ETERNAL OATH] Tunnel spawn error:', err.message);
      if (!detectedPublicUrl) tunnelStatus = 'unavailable';
    });
    tunnelProc.on('exit', (code) => {
      if (!detectedPublicUrl) {
        console.warn('[ETERNAL OATH] Tunnel exited early with code:', code);
        tunnelStatus = 'unavailable';
      }
    });
  } catch (err) {
    console.warn('[ETERNAL OATH] Tunnel init failed:', err);
    tunnelStatus = 'unavailable';
  }
}

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return activeRooms.has(code) || store.has(code) ? generateRoomCode() : code;
}

function getOrLoadRoom(code: string): GameRoom | null {
  const norm = code.trim().toUpperCase();
  const active = activeRooms.get(norm);
  if (active) return active;

  const saved = store.get(norm);
  if (!saved) return null;

  const room = new GameRoom(norm, io, store, saved);
  room.start();
  activeRooms.set(norm, room);
  return room;
}

app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    game: 'ETERNAL OATH',
    activeRooms: activeRooms.size,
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
  const code = String(req.params.code || '').toUpperCase();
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

// Serve built Vite client in production
const clientDist = path.resolve(process.cwd(), 'dist', 'client');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

io.on('connection', (socket) => {
  let boundRoom: GameRoom | null = null;

  socket.on(
    'create_room',
    (
      payload: { playerToken: string; appearance: CharacterAppearance },
      ack?: (res: { ok: boolean; roomCode?: string; playerId?: string; error?: string }) => void
    ) => {
      try {
        const roomCode = generateRoomCode();
        const room = new GameRoom(roomCode, io, store);
        room.start();
        activeRooms.set(roomCode, room);

        const joined = room.joinPlayer(socket.id, payload.playerToken, payload.appearance);
        if (!joined.ok) {
          ack?.({ ok: false, error: joined.error });
          return;
        }
        boundRoom = room;
        socket.join(roomCode);
        ack?.({ ok: true, roomCode, playerId: joined.player.id });
      } catch (err) {
        ack?.({ ok: false, error: 'Failed to create room.' });
      }
    }
  );

  socket.on(
    'join_room',
    (
      payload: { roomCode: string; playerToken: string; appearance: CharacterAppearance },
      ack?: (res: { ok: boolean; roomCode?: string; playerId?: string; error?: string }) => void
    ) => {
      try {
        const code = String(payload.roomCode || '').trim().toUpperCase();
        const room = getOrLoadRoom(code);
        if (!room) {
          ack?.({ ok: false, error: `No realm found for code "${code}".` });
          return;
        }
        const joined = room.joinPlayer(socket.id, payload.playerToken, payload.appearance);
        if (!joined.ok) {
          ack?.({ ok: false, error: joined.error });
          return;
        }
        boundRoom = room;
        socket.join(code);
        io.to(code).emit('world_event', {
          id: `join_${Date.now()}`,
          kind: 'toast',
          title: 'SOUL BOUND',
          message: `${payload.appearance.name} has entered the realm!`
        });
        ack?.({ ok: true, roomCode: code, playerId: joined.player.id });
      } catch (err) {
        ack?.({ ok: false, error: 'Failed to join room.' });
      }
    }
  );

  socket.on('player_input', (input: PlayerMoveInput) => {
    boundRoom?.handleMoveInput(socket.id, input);
  });

  socket.on('combat_action', (payload: { action: CombatActionType; aimYaw?: number }) => {
    boundRoom?.handleCombatAction(socket.id, payload.action, payload.aimYaw);
  });

  socket.on('interact', () => {
    boundRoom?.handleInteract(socket.id);
  });

  socket.on('emote', (payload: { emote: EmoteType }) => {
    boundRoom?.handleEmote(socket.id, payload.emote);
  });

  socket.on('equip_item', (payload: { kind: 'weapon' | 'shield' | 'helmet' | 'armor' | 'gloves' | 'boots'; itemId: string }) => {
    boundRoom?.handleEquipItem(socket.id, payload.kind, payload.itemId);
  });

  socket.on('upgrade_weapon', (payload: { weaponId: WeaponId }) => {
    boundRoom?.handleUpgradeWeapon(socket.id, payload.weaponId);
  });

  socket.on('allocate_stat', (payload: { stat: keyof PlayerStats }) => {
    boundRoom?.handleAllocateStat(socket.id, payload.stat);
  });

  socket.on('ping_check', (clientTime: number, ack?: (t: number) => void) => {
    ack?.(clientTime);
  });

  socket.on('report_ping', (pingMs: number) => {
    boundRoom?.handlePing(socket.id, pingMs);
  });

  socket.on('disconnect', () => {
    if (boundRoom) {
      boundRoom.disconnectSocket(socket.id);
      if (!boundRoom.hasConnectedPlayers()) {
        boundRoom.stop();
        activeRooms.delete(boundRoom.roomCode);
      }
      boundRoom = null;
    }
  });
});

process.on('SIGINT', () => {
  for (const room of activeRooms.values()) {
    room.stop();
  }
  store.flushNow();
  tunnelProc?.kill();
  process.exit(0);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[ETERNAL OATH] Authoritative multiplayer server running on http://localhost:${PORT}`);
  startQuickTunnel();
});
