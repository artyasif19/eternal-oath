import { io, Socket } from 'socket.io-client';
import { assetManager } from './game/assetLoader';
import { GameEngine } from './game/GameEngine';
import {
  CharacterCreatorUI,
  ContinueInfo,
  DifficultyId,
  ExtendedAppearance,
  applyEoSettingsToDocument,
  loadDifficulty,
  loadEoSettings
} from './ui/CharacterCreator';
import { GameHUD } from './ui/GameHUD';
import { soundEngine } from './audio/soundEngine';
import './styles.css';
import { SERVER_ORIGIN } from './serverConfig';

const TOKEN_KEY = 'eternal_oath_player_token_v1';
/**
 * Last played realm, used for the main-menu Continue entry. Stores the room
 * code plus the player token that realm knows us by, so Continue rejoins as
 * the same soul and the server restores level/gear/progress from its save.
 */
const LAST_SESSION_KEY = 'eo-last-session';

interface LastSession extends ContinueInfo {
  playerToken: string;
}

function getOrCreatePlayerToken(): string {
  try {
    // Use sessionStorage per tab so opening 2 tabs on one PC acts as 2 distinct players,
    // while page refresh in the same tab still reconnects seamlessly!
    let token = sessionStorage.getItem(TOKEN_KEY);
    if (!token) {
      token = `soul_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      sessionStorage.setItem(TOKEN_KEY, token);
    }
    return token;
  } catch {
    return `soul_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

function loadLastSession(): LastSession | null {
  try {
    const raw = localStorage.getItem(LAST_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastSession>;
    if (!parsed.roomCode || !parsed.playerToken) return null;
    return {
      roomCode: String(parsed.roomCode).toUpperCase(),
      playerToken: String(parsed.playerToken),
      name: String(parsed.name || 'Ashen Wanderer'),
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now()
    };
  } catch {
    return null;
  }
}

function saveLastSession(session: LastSession) {
  try {
    localStorage.setItem(LAST_SESSION_KEY, JSON.stringify(session));
  } catch {
    // ignore
  }
}

function clearLastSession() {
  try {
    localStorage.removeItem(LAST_SESSION_KEY);
  } catch {
    // ignore
  }
}

const appRoot = document.getElementById('app')!;
const urlParams = new URLSearchParams(window.location.search);
const initialRoom = (urlParams.get('room') || '').trim().toUpperCase();

let activeSocket: Socket | null = null;
let activeEngine: GameEngine | null = null;
let creatorUI: CharacterCreatorUI | null = null;

function connectSocket(): Socket {
  if (activeSocket) {
    activeSocket.disconnect();
  }
  // Split hosting: SERVER_ORIGIN points at the Render server while this
  // page is served by Cloudflare Pages. Same-origin mode: '' -> page origin.
  // No cookies are used, so credentials stay off cross-origin.
  const socket = io(SERVER_ORIGIN || undefined, {
    transports: ['websocket', 'polling'],
    withCredentials: false
  });
  activeSocket = socket;
  return socket;
}

/** Unlock audio (user gesture) and re-apply the saved mute preference. */
function unlockAudio() {
  soundEngine.unlock();
  soundEngine.refreshSettingsFromStorage();
  const s = loadEoSettings();
  soundEngine.setMuted(s.muted || (s.musicVolume <= 0 && s.sfxVolume <= 0));
}

function enterGameWorld(
  socket: Socket,
  roomCode: string,
  playerId: string,
  playerToken: string,
  appearance: ExtendedAppearance
) {
  creatorUI?.dispose();
  creatorUI = null;

  saveLastSession({
    roomCode,
    playerToken,
    name: appearance.name,
    savedAt: Date.now()
  });

  const newUrl = `${window.location.pathname}?room=${encodeURIComponent(roomCode)}`;
  window.history.replaceState(null, '', newUrl);

  appRoot.innerHTML = `
    <div class="game-shell">
      <div id="viewport-3d" class="viewport-3d"></div>
      <div id="hud-layer" class="hud-layer"></div>
    </div>
  `;

  const viewport = document.getElementById('viewport-3d')!;
  const hudLayer = document.getElementById('hud-layer')!;

  activeEngine = new GameEngine(viewport, socket, playerId);
  const hud = new GameHUD(hudLayer, socket, activeEngine, roomCode, playerId, () => {
    hud.dispose();
    activeEngine?.dispose();
    activeEngine = null;
    socket.disconnect();
    activeSocket = null;
    // Refresh the Continue timestamp/name for the realm just left.
    const last = loadLastSession();
    if (last && last.roomCode === roomCode) {
      saveLastSession({ ...last, name: appearance.name, savedAt: Date.now() });
    }
    showCreator(roomCode);
  });
}

type RoomResponse = { ok: boolean; roomCode?: string; playerId?: string; error?: string };

/** Shared create/join/continue flow. Resolves true once in-world. */
function requestRoom(
  event: 'create_room' | 'join_room',
  payload: {
    playerToken: string;
    appearance: ExtendedAppearance;
    roomCode?: string;
    /** Gameplay v3: only create_room sets the realm difficulty (join ignores it). */
    difficulty?: DifficultyId;
  }
): Promise<boolean> {
  unlockAudio();
  const socket = connectSocket();
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };
    const timeout = setTimeout(() => {
      creatorUI?.setStatus('Could not reach multiplayer server. Make sure server is running.');
      finish(false);
    }, 8000);

    socket.once('connect', () => {
      socket.emit(event, payload, (res: RoomResponse) => {
        clearTimeout(timeout);
        if (res.ok && res.roomCode && res.playerId) {
          enterGameWorld(socket, res.roomCode, res.playerId, payload.playerToken, payload.appearance);
          finish(true);
        } else {
          const error = res.error || 'Failed to enter realm.';
          // A Continue target that no longer exists should not be offered again.
          if (/no realm found/i.test(error)) {
            clearLastSession();
            window.history.replaceState(null, '', window.location.pathname);
            showCreator('');
            creatorUI?.setStatus(`${error} Your saved Continue entry was cleared.`);
          } else {
            creatorUI?.setStatus(error);
          }
          finish(false);
        }
      });
    });
    socket.once('connect_error', () => {
      clearTimeout(timeout);
      creatorUI?.setStatus('Could not reach multiplayer server. Make sure server is running.');
      finish(false);
    });
  });
}

function showCreator(prefillRoom: string) {
  const last = loadLastSession();
  creatorUI = new CharacterCreatorUI(
    appRoot,
    prefillRoom,
    (appearance) =>
      requestRoom('create_room', {
        playerToken: getOrCreatePlayerToken(),
        appearance,
        difficulty: loadDifficulty()
      }),
    (code, appearance) =>
      requestRoom('join_room', {
        roomCode: code,
        playerToken: getOrCreatePlayerToken(),
        appearance
      }),
    {
      continueInfo: last
        ? { roomCode: last.roomCode, name: last.name, savedAt: last.savedAt }
        : null,
      onContinue: last
        ? (appearance) =>
            requestRoom('join_room', {
              roomCode: last.roomCode,
              playerToken: last.playerToken,
              appearance
            })
        : undefined
    }
  );
}

async function bootstrap() {
  applyEoSettingsToDocument(loadEoSettings());
  appRoot.innerHTML = `
    <div class="loading-screen">
      <div class="menu-eyebrow">Two Souls, One Destiny</div>
      <h1 class="serif loading-title">ETERNAL OATH</h1>
      <div class="loading-sub">SUMMONING THE REALM</div>
      <div class="loading-track"><div id="asset-progress-bar" class="loading-bar"></div></div>
      <div id="asset-progress-text" class="loading-text">Preparing…</div>
      <div id="asset-load-error"></div>
    </div>
  `;

  try {
    await assetManager.preloadAll((loaded, total) => {
      const bar = document.getElementById('asset-progress-bar');
      const txt = document.getElementById('asset-progress-text');
      if (bar) bar.style.width = `${Math.round((loaded / total) * 100)}%`;
      if (txt) txt.textContent = `${loaded} / ${total} models & textures loaded`;
    });
  } catch {
    const err = document.getElementById('asset-load-error');
    if (err) {
      err.innerHTML = `
        <p class="loading-error">Some realm assets could not be loaded. Check your connection and try again.</p>
        <button class="primary-btn loading-retry" id="btn-retry-load">Retry</button>`;
      document.getElementById('btn-retry-load')?.addEventListener('click', () => {
        window.location.reload();
      });
    }
    return;
  }

  showCreator(initialRoom);
}

bootstrap();
