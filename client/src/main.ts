import { io, Socket } from 'socket.io-client';
import { CharacterAppearance } from '../../shared/types';
import { assetManager } from './game/assetLoader';
import { GameEngine } from './game/GameEngine';
import { CharacterCreatorUI } from './ui/CharacterCreator';
import { GameHUD } from './ui/GameHUD';
import { soundEngine } from './audio/soundEngine';
import './styles.css';

const TOKEN_KEY = 'eternal_oath_player_token_v1';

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
  const socket = io({
    transports: ['websocket', 'polling']
  });
  activeSocket = socket;
  return socket;
}

function enterGameWorld(socket: Socket, roomCode: string, playerId: string) {
  creatorUI?.disposePreview();
  creatorUI = null;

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
  new GameHUD(hudLayer, socket, activeEngine, roomCode, playerId, () => {
    activeEngine?.dispose();
    activeEngine = null;
    socket.disconnect();
    activeSocket = null;
    showCreator(roomCode);
  });
}

function showCreator(prefillRoom: string) {
  creatorUI = new CharacterCreatorUI(
    appRoot,
    prefillRoom,
    async (appearance: CharacterAppearance) => {
      soundEngine.unlock();
      const socket = connectSocket();
      const playerToken = getOrCreatePlayerToken();

      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          creatorUI?.setStatus('Could not reach multiplayer server. Make sure server is running.');
          resolve();
        }, 6000);

        socket.once('connect', () => {
          clearTimeout(timeout);
          socket.emit(
            'create_room',
            { playerToken, appearance },
            (res: { ok: boolean; roomCode?: string; playerId?: string; error?: string }) => {
              if (res.ok && res.roomCode && res.playerId) {
                enterGameWorld(socket, res.roomCode, res.playerId);
              } else {
                creatorUI?.setStatus(res.error || 'Failed to create room.');
              }
              resolve();
            }
          );
        });
      });
    },
    async (code: string, appearance: CharacterAppearance) => {
      soundEngine.unlock();
      const socket = connectSocket();
      const playerToken = getOrCreatePlayerToken();

      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          creatorUI?.setStatus('Could not reach multiplayer server. Make sure server is running.');
          resolve();
        }, 6000);

        socket.once('connect', () => {
          clearTimeout(timeout);
          socket.emit(
            'join_room',
            { roomCode: code, playerToken, appearance },
            (res: { ok: boolean; roomCode?: string; playerId?: string; error?: string }) => {
              if (res.ok && res.roomCode && res.playerId) {
                enterGameWorld(socket, res.roomCode, res.playerId);
              } else {
                creatorUI?.setStatus(res.error || 'Failed to join room.');
              }
              resolve();
            }
          );
        });
      });
    }
  );
}

async function bootstrap() {
  appRoot.innerHTML = `
    <div style="width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;background:radial-gradient(circle,#1b172c 0%,#08090f 75%);gap:14px;">
      <h1 class="serif" style="color:#fde68a;letter-spacing:0.2em;margin:0;">ETERNAL OATH</h1>
      <div style="color:#d4af37;font-size:0.85rem;letter-spacing:0.15em;">SUMMONING 3D REALM ASSETS...</div>
      <div style="width:320px;height:8px;background:rgba(255,255,255,0.08);border:1px solid rgba(212,175,55,0.4);border-radius:4px;overflow:hidden;">
        <div id="asset-progress-bar" style="width:0%;height:100%;background:linear-gradient(90deg,#b88923,#fde68a);transition:width 0.12s;"></div>
      </div>
      <div id="asset-progress-text" style="color:#9ca3af;font-size:0.78rem;">0 / 70 models</div>
    </div>
  `;

  await assetManager.preloadAll((loaded, total) => {
    const bar = document.getElementById('asset-progress-bar');
    const txt = document.getElementById('asset-progress-text');
    if (bar) bar.style.width = `${Math.round((loaded / total) * 100)}%`;
    if (txt) txt.textContent = `${loaded} / ${total} 3D models & HDRI loaded`;
  });

  showCreator(initialRoom);
}

bootstrap();
