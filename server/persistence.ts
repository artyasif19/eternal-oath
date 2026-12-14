import fs from 'fs';
import path from 'path';
import {
  BossState,
  ChestState,
  CollectibleState,
  CoopDoorState,
  PlayerState,
  ShrineState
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
}

const DATA_DIR = path.resolve(process.cwd(), 'server', 'data');
const SAVE_FILE = path.join(DATA_DIR, 'rooms.json');

export class RoomStore {
  private rooms: Map<string, PersistedRoomData> = new Map();
  private savePending = false;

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
      const parsed = JSON.parse(raw) as Record<string, PersistedRoomData>;
      const now = Date.now();
      const maxAge = 14 * 24 * 60 * 60 * 1000;
      for (const [code, room] of Object.entries(parsed)) {
        if (now - (room.updatedAt || now) < maxAge) {
          this.rooms.set(code, room);
        }
      }
    } catch (err) {
      console.warn('[RoomStore] Could not load rooms.json:', err);
    }
  }

  get(code: string): PersistedRoomData | undefined {
    return this.rooms.get(code.toUpperCase());
  }

  has(code: string): boolean {
    return this.rooms.has(code.toUpperCase());
  }

  set(data: PersistedRoomData) {
    data.updatedAt = Date.now();
    this.rooms.set(data.roomCode.toUpperCase(), data);
    this.scheduleFlush();
  }

  private scheduleFlush() {
    if (this.savePending) return;
    this.savePending = true;
    setTimeout(() => {
      this.savePending = false;
      this.flushNow();
    }, 600);
  }

  flushNow() {
    try {
      this.ensureDir();
      const obj: Record<string, PersistedRoomData> = {};
      for (const [k, v] of this.rooms.entries()) {
        obj[k] = v;
      }
      const tmp = `${SAVE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf-8');
      fs.renameSync(tmp, SAVE_FILE);
    } catch (err) {
      console.warn('[RoomStore] Failed saving rooms.json:', err);
    }
  }
}
