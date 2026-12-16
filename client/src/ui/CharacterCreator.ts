import * as THREE from 'three';
import {
  ARMORS,
  CLASSES,
  EYE_COLORS,
  EYE_SHAPES,
  FACE_PRESETS,
  FACIAL_HAIR_STYLES,
  HAIR_COLORS,
  HAIR_STYLES,
  SHIELDS,
  SKIN_TONES,
  WEAPONS
} from '../../../shared/gameData';
import {
  ArmorId,
  BodyBuild,
  CharacterAppearance,
  ClassId,
  Gender,
  ShieldId,
  WeaponId
} from '../../../shared/types';
import { createCharacterRig, equipRigGear, HumanoidRig, updateHumanoidAnimation } from '../game/characterMesh';
import { GraphicsQualityMode, loadUserSettings, saveUserSettings } from '../game/graphicsSettings';

const STORAGE_KEY = 'eternal_oath_character_v2';

export function loadSavedAppearance(): CharacterAppearance {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem('eternal_oath_character_v1');
    if (raw) {
      const parsed = JSON.parse(raw) as CharacterAppearance;
      return {
        eyeShape: 0,
        eyeColor: EYE_COLORS[0].hex,
        facialHair: 0,
        bodyBuild: 'balanced',
        startingWeapon: CLASSES[parsed.classId || 'knight'].startingWeapon,
        startingShield: CLASSES[parsed.classId || 'knight'].startingShield,
        ...parsed
      };
    }
  } catch {
    // ignore
  }
  return {
    gender: 'male',
    name: 'Kaelen',
    hairStyle: 0,
    hairColor: HAIR_COLORS[0].hex,
    skinTone: SKIN_TONES[1].hex,
    facePreset: 0,
    eyeShape: 0,
    eyeColor: EYE_COLORS[0].hex,
    facialHair: 0,
    bodyBuild: 'balanced',
    armorPreset: 'oathkeeper',
    classId: 'knight',
    startingWeapon: 'longsword',
    startingShield: 'knight_shield'
  };
}

export function saveAppearance(app: CharacterAppearance) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(app));
  } catch {
    // ignore
  }
}

const PREVIEW_WEAPONS: WeaponId[] = [
  'longsword',
  'katana',
  'greatsword',
  'spear',
  'twin_daggers',
  'war_axe',
  'magic_staff'
];

const PREVIEW_SHIELDS: ShieldId[] = [
  'none',
  'wooden_shield',
  'iron_shield',
  'knight_shield',
  'tower_shield'
];

export class CharacterCreatorUI {
  private root: HTMLElement;
  private appearance: CharacterAppearance;
  private initialRoomCode: string;
  private onCreateRoom: (app: CharacterAppearance) => Promise<void>;
  private onJoinRoom: (code: string, app: CharacterAppearance) => Promise<void>;

  private previewRenderer: THREE.WebGLRenderer | null = null;
  private previewScene: THREE.Scene | null = null;
  private previewCamera: THREE.PerspectiveCamera | null = null;
  private previewRig: HumanoidRig | null = null;
  private rafId = 0;
  private previewResizeHandler: (() => void) | null = null;

  private statusMsg = '';
  private activeCustomTab: 'identity' | 'face' | 'gear' = 'identity';
  private showWelcomeNote = true;

  constructor(
    root: HTMLElement,
    initialRoomCode: string,
    onCreateRoom: (app: CharacterAppearance) => Promise<void>,
    onJoinRoom: (code: string, app: CharacterAppearance) => Promise<void>
  ) {
    this.root = root;
    this.appearance = loadSavedAppearance();
    this.initialRoomCode = initialRoomCode;
    this.onCreateRoom = onCreateRoom;
    this.onJoinRoom = onJoinRoom;
    this.render();
  }

  public setStatus(msg: string) {
    this.statusMsg = msg;
    const el = this.root.querySelector('#creator-status');
    if (el) el.textContent = msg;
  }

  private render() {
    this.disposePreview();
    const cls = CLASSES[this.appearance.classId];
    const previewWep = WEAPONS[this.appearance.startingWeapon || cls.startingWeapon];
    const previewSh = SHIELDS[this.appearance.startingShield || cls.startingShield];
    const settings = loadUserSettings();

    this.root.innerHTML = `
      <div class="creator-screen">
        ${
          this.showWelcomeNote
            ? `
          <div id="welcome-note-overlay" class="welcome-backdrop" role="dialog" aria-modal="true" aria-label="Welcome Note">
            <div class="welcome-modal">
              <button id="welcome-close-x" class="welcome-close-x" aria-label="Close welcome note" title="Close">&times;</button>
              <h2 class="serif" style="margin:0 28px 10px 0;color:var(--gold-bright);font-size:1.25rem;letter-spacing:0.06em;">
                👋 Welcome to ETERNAL OATH!
              </h2>
              <p>Hi everyone! I'm Asif, the creator of this little passion project. ETERNAL OATH is a co-op dark fantasy RPG that I'm developing, and I'm excited to share it with you!</p>
              <p>I'd love for you to try it out and share your thoughts. Your feedback, suggestions, and ideas would really help me improve the game.</p>
              <p>Thank you for stopping by, and welcome to the world of ETERNAL OATH! ⚔️</p>
              <div class="welcome-link-row">
                🔗 <a href="https://eternal-oath.onrender.com/" target="_blank" rel="noopener noreferrer">https://eternal-oath.onrender.com/</a>
              </div>
              <button id="welcome-close-btn" class="primary-btn" style="margin-top:6px;">Close &amp; Enter Character Screen</button>
            </div>
          </div>
        `
            : ''
        }
        <!-- Left Customization Panel -->
        <div class="panel-card" style="overflow-y:auto;max-height:100vh;">
          <div>
            <span class="field-label">Character Name</span>
            <input id="char-name" class="text-input" maxlength="20" value="${this.escapeHtml(this.appearance.name)}" placeholder="Enter Soul Name..." />
          </div>

          <div class="btn-row">
            <button class="choice-btn ${this.activeCustomTab === 'identity' ? 'active' : ''}" data-ctab="identity">Class &amp; Body</button>
            <button class="choice-btn ${this.activeCustomTab === 'face' ? 'active' : ''}" data-ctab="face">Face &amp; Hair</button>
            <button class="choice-btn ${this.activeCustomTab === 'gear' ? 'active' : ''}" data-ctab="gear">Weapon &amp; Armor</button>
          </div>

          ${
            this.activeCustomTab === 'identity'
              ? `
            <div>
              <span class="field-label">Gender</span>
              <div class="btn-row">
                <button class="choice-btn ${this.appearance.gender === 'male' ? 'active' : ''}" data-gender="male">Male Protagonist</button>
                <button class="choice-btn ${this.appearance.gender === 'female' ? 'active' : ''}" data-gender="female">Female Protagonist</button>
              </div>
            </div>

            <div>
              <span class="field-label">Body Proportions</span>
              <div class="btn-row">
                ${(['slender', 'balanced', 'broad'] as BodyBuild[])
                  .map(
                    (b) =>
                      `<button class="choice-btn ${this.appearance.bodyBuild === b ? 'active' : ''}" data-build="${b}">${b[0].toUpperCase() + b.slice(1)}</button>`
                  )
                  .join('')}
              </div>
            </div>

            <div>
              <span class="field-label">Origin Class</span>
              <div class="btn-row">
                ${(Object.keys(CLASSES) as ClassId[])
                  .map(
                    (id) =>
                      `<button class="choice-btn ${this.appearance.classId === id ? 'active' : ''}" data-class="${id}">${CLASSES[id].name}</button>`
                  )
                  .join('')}
              </div>
              <div class="class-box" style="margin-top:8px;">
                <strong style="color:var(--gold-bright)">${cls.name} — ${cls.title}</strong><br/>
                <span style="color:var(--text-dim)">${cls.description}</span><br/>
                <div style="margin-top:5px;color:#cbd5e1;">
                  Special [Q]: <b>${cls.specialName}</b><br/>
                  VIG ${cls.baseStats.vigor} • STR ${cls.baseStats.strength} • DEX ${cls.baseStats.dexterity} • INT ${cls.baseStats.intelligence}
                </div>
              </div>
            </div>
          `
              : this.activeCustomTab === 'face'
              ? `
            <div>
              <span class="field-label">Face Preset</span>
              <div class="btn-row">
                ${FACE_PRESETS.map(
                  (label, idx) =>
                    `<button class="choice-btn ${this.appearance.facePreset === idx ? 'active' : ''}" data-face="${idx}">${label}</button>`
                ).join('')}
              </div>
            </div>

            <div>
              <span class="field-label">Eye Shape</span>
              <div class="btn-row">
                ${EYE_SHAPES.map(
                  (label, idx) =>
                    `<button class="choice-btn ${this.appearance.eyeShape === idx ? 'active' : ''}" data-eyeshape="${idx}">${label}</button>`
                ).join('')}
              </div>
            </div>

            <div>
              <span class="field-label">Eye Color</span>
              <div class="swatch-row">
                ${EYE_COLORS.map(
                  (c) =>
                    `<button class="swatch ${this.appearance.eyeColor === c.hex ? 'active' : ''}" style="background:${c.hex}" title="${c.name}" data-eyecolor="${c.hex}"></button>`
                ).join('')}
              </div>
            </div>

            <div>
              <span class="field-label">Skin Tone</span>
              <div class="swatch-row">
                ${SKIN_TONES.map(
                  (s) =>
                    `<button class="swatch ${this.appearance.skinTone === s.hex ? 'active' : ''}" style="background:${s.hex}" title="${s.name}" data-skintone="${s.hex}"></button>`
                ).join('')}
              </div>
            </div>

            <div>
              <span class="field-label">Hairstyle</span>
              <div class="btn-row">
                ${HAIR_STYLES.map(
                  (label, idx) =>
                    `<button class="choice-btn ${this.appearance.hairStyle === idx ? 'active' : ''}" data-hairstyle="${idx}">${label}</button>`
                ).join('')}
              </div>
            </div>

            <div>
              <span class="field-label">Hair Color</span>
              <div class="swatch-row">
                ${HAIR_COLORS.map(
                  (c) =>
                    `<button class="swatch ${this.appearance.hairColor === c.hex ? 'active' : ''}" style="background:${c.hex}" title="${c.name}" data-haircolor="${c.hex}"></button>`
                ).join('')}
              </div>
            </div>

            ${
              this.appearance.gender === 'male'
                ? `<div>
                    <span class="field-label">Facial Hair</span>
                    <div class="btn-row">
                      ${FACIAL_HAIR_STYLES.map(
                        (label, idx) =>
                          `<button class="choice-btn ${(this.appearance.facialHair || 0) === idx ? 'active' : ''}" data-facialhair="${idx}">${label}</button>`
                      ).join('')}
                    </div>
                  </div>`
                : ''
            }
          `
              : `
            <div>
              <span class="field-label">Preview &amp; Starting Weapon</span>
              <div class="btn-row">
                ${PREVIEW_WEAPONS.map(
                  (wid) =>
                    `<button class="choice-btn ${previewWep.id === wid ? 'active' : ''}" data-weapon="${wid}">${WEAPONS[wid].name.split(' ').slice(-1)[0]}</button>`
                ).join('')}
              </div>
              <div style="font-size:0.76rem;color:var(--text-dim);margin-top:4px;">${previewWep.name} — ${previewWep.description}</div>
            </div>

            <div>
              <span class="field-label">Preview &amp; Starting Shield</span>
              <div class="btn-row">
                ${PREVIEW_SHIELDS.map(
                  (sid) =>
                    `<button class="choice-btn ${previewSh.id === sid ? 'active' : ''}" data-shield="${sid}">${sid === 'none' ? 'None' : SHIELDS[sid].name.split(' ')[0]}</button>`
                ).join('')}
              </div>
            </div>

            <div>
              <span class="field-label">Armor &amp; Starting Outfit</span>
              <div class="btn-row">
                ${(Object.keys(ARMORS) as ArmorId[])
                  .map(
                    (id) =>
                      `<button class="choice-btn ${this.appearance.armorPreset === id ? 'active' : ''}" data-armor="${id}">${ARMORS[id].name.split(' ')[0]}</button>`
                  )
                  .join('')}
              </div>
              <div style="font-size:0.76rem;color:var(--text-dim);margin-top:4px;">${ARMORS[this.appearance.armorPreset].name} (DEF ${ARMORS[this.appearance.armorPreset].defense})</div>
            </div>
          `
          }
        </div>

        <!-- Center 3D Hero Stage -->
        <div class="preview-stage">
          <div class="title-banner" style="position:relative;z-index:2;">
            <h1>ETERNAL OATH</h1>
            <div class="subtitle">TWO SOULS, ONE DESTINY</div>
          </div>
          <div id="preview-canvas-wrap" class="preview-canvas-wrap"></div>
          <div class="preview-footer">
            <div class="serif" style="color:var(--gold-bright);font-size:1.1rem;">${this.escapeHtml(this.appearance.name || 'Unnamed Soul')}</div>
            <div style="font-size:0.78rem;color:var(--text-dim);">
              ${this.appearance.gender === 'male' ? 'Male' : 'Female'} ${cls.name} • ${previewWep.name} • ${ARMORS[this.appearance.armorPreset].name}
            </div>
          </div>
        </div>

        <!-- Right Online Co-Op Session Panel -->
        <div class="panel-card" style="justify-content:space-between;overflow-y:auto;max-height:100vh;">
          <div style="display:flex;flex-direction:column;gap:12px;">
            <div>
              <h2 class="serif" style="margin:0 0 4px 0;color:var(--gold-bright);font-size:1.15rem;">Online Co-Op Realm</h2>
              <p style="margin:0;font-size:0.82rem;color:var(--text-dim);line-height:1.45;">
                Awaken in a private 2-player world across PC, Android, or iPhone. Create a room and share the invitation link with your partner.
              </p>
            </div>

            ${
              this.initialRoomCode
                ? `
              <div class="class-box" style="border-color:var(--gold);">
                <div style="color:var(--gold-bright);font-weight:600;">Invitation Link Detected</div>
                <div style="font-size:0.8rem;color:var(--text-dim);margin-top:3px;">
                  You were invited to join realm <b style="color:#fff">${this.escapeHtml(this.initialRoomCode)}</b>.
                </div>
              </div>
            `
                : ''
            }

            <div>
              <button id="btn-create-room" class="primary-btn">Create Private Co-Op Room</button>
            </div>

            <div style="border-top:1px solid rgba(255,255,255,0.1);padding-top:12px;">
              <span class="field-label">Or Join Partner by Room Code</span>
              <div style="display:flex;gap:8px;">
                <input id="join-code-input" class="text-input" maxlength="8" placeholder="e.g. A7K9P2" value="${this.escapeHtml(this.initialRoomCode)}" style="text-transform:uppercase;letter-spacing:0.12em;" />
                <button id="btn-join-room" class="secondary-btn" style="white-space:nowrap;border-color:var(--gold);color:var(--gold-bright);">Join Realm</button>
              </div>
            </div>

            <div>
              <span class="field-label">Graphics Profile</span>
              <div class="btn-row">
                ${(['auto', 'ultra', 'high', 'medium', 'low'] as GraphicsQualityMode[])
                  .map(
                    (q) =>
                      `<button class="choice-btn ${settings.quality === q ? 'active' : ''}" data-quality="${q}">${q.toUpperCase()}</button>`
                  )
                  .join('')}
              </div>
            </div>

            <div id="creator-status" style="min-height:20px;font-size:0.82rem;color:#fca5a5;">${this.escapeHtml(this.statusMsg)}</div>
            <div id="lobby-public-info" style="font-size:0.75rem;color:var(--text-dim);word-break:break-all;"></div>
            <button id="btn-open-welcome" class="secondary-btn" style="font-size:0.74rem;padding:6px 10px;width:100%;">👋 Creator's Welcome Note</button>
          </div>

          <div class="class-box" style="font-size:0.75rem;color:var(--text-dim);">
            <strong style="color:var(--gold);">PC &amp; Mobile Controls</strong><br/>
            <b>WASD</b> Move • <b>Mouse</b> Camera • <b>Shift</b> Sprint<br/>
            <b>Left Click (Tap/Hold)</b> Light / Charged • <b>Right Click</b> Block/Parry &amp; Heavy<br/>
            <b>Space</b> Dodge • <b>F</b> Lock-On • <b>Q</b> Special • <b>R</b> Heal • <b>C</b> Switch Weapon<br/>
            <b>E</b> Interact / Revive • <b>B</b> Eternal Bond • <b>Tab</b> Inventory • <b>Esc</b> Pause
          </div>
        </div>
      </div>
    `;

    this.bindEvents();
    this.initPreview3D();
    this.pollPublicLink();
  }

  private async pollPublicLink() {
    const check = async () => {
      try {
        const res = await fetch('/api/network-info');
        if (!res.ok) return false;
        const data = (await res.json()) as { publicUrl: string | null; tunnelStatus: string };
        const el = this.root.querySelector<HTMLElement>('#lobby-public-info');
        if (el) {
          if (data.publicUrl) {
            el.innerHTML = `<span style="color:#4ade80;">Public Internet Co-Op Ready:</span> <span class="selectable" style="color:var(--gold-bright);">${this.escapeHtml(data.publicUrl)}</span>`;
            return true;
          } else if (data.tunnelStatus === 'starting') {
            el.textContent = 'Preparing public co-op internet tunnel...';
          }
        }
      } catch {
        // ignore
      }
      return false;
    };
    if (!(await check())) {
      const timer = window.setInterval(async () => {
        if (!document.body.contains(this.root) || (await check())) {
          clearInterval(timer);
        }
      }, 2200);
    }
  }

  private bindEvents() {
    const nameInput = this.root.querySelector<HTMLInputElement>('#char-name');
    nameInput?.addEventListener('input', () => {
      this.appearance.name = nameInput.value;
      saveAppearance(this.appearance);
      const footerName = this.root.querySelector('.preview-footer .serif');
      if (footerName) footerName.textContent = this.appearance.name || 'Unnamed Soul';
    });

    this.root.querySelectorAll<HTMLElement>('[data-ctab]').forEach((el) => {
      el.addEventListener('click', () => {
        this.activeCustomTab = el.dataset.ctab as typeof this.activeCustomTab;
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-gender]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.gender = el.dataset.gender as Gender;
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-build]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.bodyBuild = el.dataset.build as BodyBuild;
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-class]').forEach((el) => {
      el.addEventListener('click', () => {
        const cid = el.dataset.class as ClassId;
        this.appearance.classId = cid;
        this.appearance.armorPreset = CLASSES[cid].startingArmor;
        this.appearance.startingWeapon = CLASSES[cid].startingWeapon;
        this.appearance.startingShield = CLASSES[cid].startingShield;
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-hairstyle]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.hairStyle = Number(el.dataset.hairstyle);
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-haircolor]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.hairColor = el.dataset.haircolor || HAIR_COLORS[0].hex;
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-skintone]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.skinTone = el.dataset.skintone || SKIN_TONES[0].hex;
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-face]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.facePreset = Number(el.dataset.face);
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-eyeshape]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.eyeShape = Number(el.dataset.eyeshape);
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-eyecolor]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.eyeColor = el.dataset.eyecolor || EYE_COLORS[0].hex;
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-facialhair]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.facialHair = Number(el.dataset.facialhair);
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-weapon]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.startingWeapon = el.dataset.weapon as WeaponId;
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-shield]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.startingShield = el.dataset.shield as ShieldId;
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-armor]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.armorPreset = el.dataset.armor as ArmorId;
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-quality]').forEach((el) => {
      el.addEventListener('click', () => {
        const s = loadUserSettings();
        s.quality = el.dataset.quality as GraphicsQualityMode;
        saveUserSettings(s);
        this.render();
      });
    });

    const dismissWelcome = () => {
      this.showWelcomeNote = false;
      this.root.querySelector('#welcome-note-overlay')?.remove();
    };
    this.root.querySelector('#welcome-close-x')?.addEventListener('click', dismissWelcome);
    this.root.querySelector('#welcome-close-btn')?.addEventListener('click', dismissWelcome);
    this.root.querySelector('#welcome-note-overlay')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) dismissWelcome();
    });
    this.root.querySelector('#btn-open-welcome')?.addEventListener('click', () => {
      this.showWelcomeNote = true;
      this.render();
    });

    this.root.querySelector('#btn-create-room')?.addEventListener('click', async () => {
      const cleanName = (this.appearance.name || '').trim() || 'Ashen Wanderer';
      this.appearance.name = cleanName;
      saveAppearance(this.appearance);
      this.setStatus('Forging private realm...');
      await this.onCreateRoom(this.appearance);
    });

    this.root.querySelector('#btn-join-room')?.addEventListener('click', async () => {
      const codeInput = this.root.querySelector<HTMLInputElement>('#join-code-input');
      const code = (codeInput?.value || '').trim().toUpperCase();
      if (!code) {
        this.setStatus('Please enter a Room Code.');
        return;
      }
      const cleanName = (this.appearance.name || '').trim() || 'Ashen Wanderer';
      this.appearance.name = cleanName;
      saveAppearance(this.appearance);
      this.setStatus(`Connecting to realm ${code}...`);
      await this.onJoinRoom(code, this.appearance);
    });
  }

  private initPreview3D() {
    const wrap = this.root.querySelector<HTMLElement>('#preview-canvas-wrap');
    if (!wrap) return;
    const w = Math.max(300, wrap.clientWidth);
    const h = Math.max(300, wrap.clientHeight);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(w, h);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.2;
    wrap.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 30);
    camera.position.set(0, 1.28, 3.85);
    camera.lookAt(0, 0.96, 0);

    const onResize = () => {
      if (!this.previewRenderer || !this.previewCamera || !wrap.isConnected) return;
      const nw = Math.max(240, wrap.clientWidth);
      const nh = Math.max(220, wrap.clientHeight);
      this.previewCamera.aspect = nw / nh;
      this.previewCamera.updateProjectionMatrix();
      this.previewRenderer.setSize(nw, nh);
    };
    this.previewResizeHandler = onResize;
    window.addEventListener('resize', onResize);

    const hemi = new THREE.HemisphereLight('#c7d2fe', '#1f1b24', 1.35);
    const key = new THREE.DirectionalLight('#ffd8a8', 1.9);
    key.position.set(2.5, 4, 3);
    const rim = new THREE.PointLight('#818cf8', 2.2, 8);
    rim.position.set(-2, 2.2, -2);
    scene.add(hemi, key, rim);

    const ped = new THREE.Mesh(
      new THREE.CylinderGeometry(0.95, 1.15, 0.2, 24),
      new THREE.MeshStandardMaterial({ color: '#1e1f2b', metalness: 0.7, roughness: 0.35 })
    );
    ped.position.y = -0.1;
    scene.add(ped);

    const cls = CLASSES[this.appearance.classId];
    const rig = createCharacterRig(this.appearance);
    equipRigGear(
      rig,
      this.appearance.startingWeapon || cls.startingWeapon,
      this.appearance.startingShield || cls.startingShield,
      'none'
    );
    scene.add(rig.root);

    this.previewRenderer = renderer;
    this.previewScene = scene;
    this.previewCamera = camera;
    this.previewRig = rig;

    let lastT = performance.now();
    const animate = (now: number) => {
      this.rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.05, (now - lastT) / 1000);
      lastT = now;
      const t = now / 1000;
      if (this.previewRig) {
        this.previewRig.root.rotation.y = Math.sin(t * 0.65) * 0.55;
        updateHumanoidAnimation(this.previewRig, 'idle', dt, 0);
      }
      renderer.render(scene, camera);
    };
    this.rafId = requestAnimationFrame(animate);
  }

  public disposePreview() {
    cancelAnimationFrame(this.rafId);
    if (this.previewResizeHandler) {
      window.removeEventListener('resize', this.previewResizeHandler);
      this.previewResizeHandler = null;
    }
    if (this.previewRenderer) {
      this.previewRenderer.dispose();
      this.previewRenderer = null;
    }
    this.previewScene = null;
    this.previewCamera = null;
    this.previewRig = null;
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
