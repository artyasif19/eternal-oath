import * as THREE from 'three';
import {
  ARMORS,
  CLASSES,
  FACE_PRESETS,
  HAIR_COLORS,
  HAIR_STYLES,
  SKIN_TONES,
  WEAPONS
} from '../../../shared/gameData';
import { ArmorId, CharacterAppearance, ClassId, Gender } from '../../../shared/types';
import { createCharacterRig, equipRigWeapon, HumanoidRig, updateHumanoidAnimation } from '../game/characterMesh';

const STORAGE_KEY = 'eternal_oath_character_v1';

export function loadSavedAppearance(): CharacterAppearance {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw) as CharacterAppearance;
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
    armorPreset: 'oathkeeper',
    classId: 'knight'
  };
}

export function saveAppearance(app: CharacterAppearance) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(app));
  } catch {
    // ignore
  }
}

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

  private statusMsg = '';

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
    const startWep = WEAPONS[cls.startingWeapon];

    this.root.innerHTML = `
      <div class="creator-screen">
        <!-- Left Customization Panel -->
        <div class="panel-card">
          <div>
            <span class="field-label">Character Name</span>
            <input id="char-name" class="text-input" maxlength="20" value="${this.escapeHtml(this.appearance.name)}" placeholder="Enter Soul Name..." />
          </div>

          <div>
            <span class="field-label">Gender</span>
            <div class="btn-row">
              <button class="choice-btn ${this.appearance.gender === 'male' ? 'active' : ''}" data-gender="male">Male Protagonist</button>
              <button class="choice-btn ${this.appearance.gender === 'female' ? 'active' : ''}" data-gender="female">Female Protagonist</button>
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
                Weapon: <b>${startWep.name}</b> • Special [Q]: <b>${cls.specialName}</b><br/>
                VIG ${cls.baseStats.vigor} • STR ${cls.baseStats.strength} • DEX ${cls.baseStats.dexterity} • INT ${cls.baseStats.intelligence}
              </div>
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
            <span class="field-label">Facial Preset</span>
            <div class="btn-row">
              ${FACE_PRESETS.map(
                (label, idx) =>
                  `<button class="choice-btn ${this.appearance.facePreset === idx ? 'active' : ''}" data-face="${idx}">${label}</button>`
              ).join('')}
            </div>
          </div>

          <div>
            <span class="field-label">Starting Armor Preset</span>
            <div class="btn-row">
              ${(Object.keys(ARMORS) as ArmorId[])
                .map(
                  (id) =>
                    `<button class="choice-btn ${this.appearance.armorPreset === id ? 'active' : ''}" data-armor="${id}">${ARMORS[id].name.split(' ')[0]}</button>`
                )
                .join('')}
            </div>
          </div>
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
              ${this.appearance.gender === 'male' ? 'Male' : 'Female'} ${cls.name} • ${ARMORS[this.appearance.armorPreset].name}
            </div>
          </div>
        </div>

        <!-- Right Online Co-Op Session Panel -->
        <div class="panel-card" style="justify-content:space-between;">
          <div style="display:flex;flex-direction:column;gap:14px;">
            <div>
              <h2 class="serif" style="margin:0 0 4px 0;color:var(--gold-bright);font-size:1.15rem;">Online Co-Op Realm</h2>
              <p style="margin:0;font-size:0.82rem;color:var(--text-dim);line-height:1.45;">
                Awaken in a private 2-player world. Create a room and share the invitation link with your partner to explore, fight bosses, and weave the Eternal Bond together.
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

            <div style="border-top:1px solid rgba(255,255,255,0.1);padding-top:14px;">
              <span class="field-label">Or Join Partner by Room Code</span>
              <div style="display:flex;gap:8px;">
                <input id="join-code-input" class="text-input" maxlength="8" placeholder="e.g. A7K9P2" value="${this.escapeHtml(this.initialRoomCode)}" style="text-transform:uppercase;letter-spacing:0.12em;" />
                <button id="btn-join-room" class="secondary-btn" style="white-space:nowrap;border-color:var(--gold);color:var(--gold-bright);">Join Realm</button>
              </div>
            </div>

            <div id="creator-status" style="min-height:20px;font-size:0.82rem;color:#fca5a5;">${this.escapeHtml(this.statusMsg)}</div>
            <div id="lobby-public-info" style="font-size:0.75rem;color:var(--text-dim);word-break:break-all;"></div>
          </div>

          <div class="class-box" style="font-size:0.76rem;color:var(--text-dim);">
            <strong style="color:var(--gold);">Controls Guide</strong><br/>
            <b>WASD</b> Move • <b>Mouse</b> Camera • <b>Shift</b> Sprint<br/>
            <b>Left Click</b> Light Combo • <b>Right Click (Hold/Tap)</b> Block / Heavy<br/>
            <b>R</b> Heavy Attack • <b>Space</b> Dodge Roll • <b>V</b> Jump<br/>
            <b>Q</b> Class Special • <b>B</b> Eternal Bond Shield • <b>T</b> Lock-On<br/>
            <b>E</b> Interact / Revive • <b>H</b> Potion • <b>Tab</b> Gear & Stats • <b>1-3</b> Emotes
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

    this.root.querySelectorAll<HTMLElement>('[data-gender]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.gender = el.dataset.gender as Gender;
        saveAppearance(this.appearance);
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-class]').forEach((el) => {
      el.addEventListener('click', () => {
        const cid = el.dataset.class as ClassId;
        this.appearance.classId = cid;
        this.appearance.armorPreset = CLASSES[cid].startingArmor;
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

    this.root.querySelectorAll<HTMLElement>('[data-armor]').forEach((el) => {
      el.addEventListener('click', () => {
        this.appearance.armorPreset = el.dataset.armor as ArmorId;
        saveAppearance(this.appearance);
        this.render();
      });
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
    wrap.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 30);
    camera.position.set(0, 1.35, 3.6);
    camera.lookAt(0, 1.05, 0);

    const hemi = new THREE.HemisphereLight('#c7d2fe', '#1f1b24', 1.2);
    const key = new THREE.DirectionalLight('#ffd8a8', 1.8);
    key.position.set(2.5, 4, 3);
    const rim = new THREE.PointLight('#818cf8', 2.2, 8);
    rim.position.set(-2, 2.2, -2);
    scene.add(hemi, key, rim);

    // Pedestal
    const ped = new THREE.Mesh(
      new THREE.CylinderGeometry(0.95, 1.15, 0.2, 24),
      new THREE.MeshStandardMaterial({ color: '#1e1f2b', metalness: 0.7, roughness: 0.35 })
    );
    ped.position.y = -0.1;
    scene.add(ped);

    const rig = createCharacterRig(this.appearance);
    equipRigWeapon(rig, CLASSES[this.appearance.classId].startingWeapon);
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
