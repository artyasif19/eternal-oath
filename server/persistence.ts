import fs from 'fs';
import path from 'path';
import {
  BondHealState,
  BossState,
  ChestState,
  CollectibleState,
  CoopDoorState,
  DifficultyId,
  MarkerState,
  PlayerState,
  PuzzleState,
  ShrineState,
  StoryState
} from '../shared/types.js';

export interface PersistedRoomData {
  roomCode: string;
  createdAt: number;
  updatedAt: number;
  players: PlayerState[];
  bosses: BossState[];
  shrines: ShrineState[];
  chests: ChestState[];
  collectibles: CollectibleState[];
  coopDoors: CoopDoorState[];
  sharedLastShrineId: string;
  // --- Gameplay v3 (all optional: pre-v3 saves load with defaults) ---
  difficulty?: DifficultyId;
  puzzles?: PuzzleState[];
  bondHeal?: BondHealState;
  story?: StoryState;
  markers?: MarkerState[];
}

const DATA_DIR = path.resolve(process.cwd(), 'server', 'data');
const SAVE_FILE = path.join(DATA_DIR, 'rooms.json');
const ROOM_CODE_RE = /^[A-Z0-9]{4,8}$/;
const MAX_SAVED_ROOMS = 500;
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Structural check for a persisted room. Deliberately shallow (field-level
 * sanitization happens in GameRoom on load) but enough that a corrupt or
 * hand-edited entry is skipped instead of crashing room construction.
 */
function isPlausibleRoom(v: unknown): v is PersistedRoomData {
  if (!isRecord(v)) return false;
  return (
    typeof v.roomCode === 'string' &&
    ROOM_CODE_RE.test(v.roomCode) &&
    Array.isArray(v.players) &&
    v.players.length <= 2 &&
    v.players.every((p) => isRecord(p) && typeof p.playerToken === 'string') &&
    Array.isArray(v.bosses) &&
    Array.isArray(v.shrines) &&
    Array.isArray(v.chests) &&
    Array.isArray(v.collectibles) &&
    Array.isArray(v.coopDoors) &&
    // v3 fields, when present, must be structurally sane; absence is fine.
    (v.puzzles === undefined || Array.isArray(v.puzzles)) &&
    (v.markers === undefined || Array.isArray(v.markers)) &&
    (v.difficulty === undefined ||
      v.difficulty === 'easy' ||
      v.difficulty === 'normal' ||
      v.difficulty === 'hard' ||
      v.difficulty === 'nightmare')
  );
}

export class RoomStore {
  private rooms: Map<string, PersistedRoomData> = new Map();
  private savePending = false;
  private flushTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.load();
  }

  private ensureDir() {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  }

  private load() {
    try {
      this.ensureDir();
      if (!fs.existsSync(SAVE_FILE)) return;
      const raw = fs.readFileSync(SAVE_FILE, 'utf-8');
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) throw new Error('rooms.json is not an object');
      const now = Date.now();
      let skipped = 0;
      for (const [code, room] of Object.entries(parsed)) {
        if (!ROOM_CODE_RE.test(code) || !isPlausibleRoom(room)) {
          skipped += 1;
          continue;
        }
        if (now - (room.updatedAt || now) < MAX_AGE_MS) {
          this.rooms.set(code, room);
        }
      }
      this.prune();
      if (skipped > 0) {
        console.warn(
          JSON.stringify({ level: 'warn', event: 'room_store_skipped_entries', skipped })
        );
      }
    } catch (err) {
      // Preserve the corrupt file for manual recovery instead of letting the
      // next flush silently overwrite everyone's saves.
      try {
        if (fs.existsSync(SAVE_FILE)) {
          fs.renameSync(SAVE_FILE, `${SAVE_FILE}.corrupt-${Date.now()}`);
        }
      } catch {
        /* best effort */
      }
      console.warn(
        JSON.stringify({
          level: 'warn',
          event: 'room_store_load_failed',
          message: err instanceof Error ? err.message : 'unknown'
        })
      );
    }
  }

  get(code: string): PersistedRoomData | undefined {
    return this.rooms.get(code.toUpperCase());
  }

  has(code: string): boolean {
    return this.rooms.has(code.toUpperCase());
  }

  /** Number of saved rooms (aggregate only; safe for /api/health). */
  count(): number {
    return this.rooms.size;
  }

  set(data: PersistedRoomData) {
    data.updatedAt = Date.now();
    this.rooms.set(data.roomCode.toUpperCase(), data);
    this.prune();
    this.scheduleFlush();
  }

  /** Drop expired rooms and cap total size, evicting least-recently-updated. */
  private prune() {
    const now = Date.now();
    for (const [code, room] of this.rooms) {
      if (now - (room.updatedAt || now) >= MAX_AGE_MS) this.rooms.delete(code);
    }
    if (this.rooms.size > MAX_SAVED_ROOMS) {
      const byAge = [...this.rooms.entries()].sort(
        (a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0)
      );
      for (const [code] of byAge.slice(0, this.rooms.size - MAX_SAVED_ROOMS)) {
        this.rooms.delete(code);
      }
    }
  }

  private scheduleFlush() {
    if (this.savePending) return;
    this.savePending = true;
    this.flushTimer = setTimeout(() => {
      this.savePending = false;
      this.flushTimer = null;
      this.flushNow();
    }, 600);
    // Never keep the process alive just for a debounced save; shutdown
    // paths call flushNow() explicitly.
    this.flushTimer.unref?.();
  }

  flushNow() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
      this.savePending = false;
    }
    try {
      this.ensureDir();
      const obj: Record<string, PersistedRoomData> = {};
      for (const [k, v] of this.rooms.entries()) {
        obj[k] = v;
      }
      const tmp = `${SAVE_FILE}.tmp`;
      // Saves contain reconnect tokens: write owner-only where supported.
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tmp, SAVE_FILE);
      try {
        fs.chmodSync(SAVE_FILE, 0o600);
      } catch {
        /* Windows / exotic FS: best effort */
      }
    } catch (err) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          event: 'room_store_save_failed',
          message: err instanceof Error ? err.message : 'unknown'
        })
      );
    }
  }
}
