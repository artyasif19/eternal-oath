import * as THREE from 'three';
import { BOSS_DEFS, ENEMY_DEFS } from '../../../shared/gameData';
import { BossId, BossState, EnemyState, EnemyType } from '../../../shared/types';
import { assetManager, ModelKey } from './assetLoader';

/**
 * Enemy / boss presentation. Server owns AI, damage and phases; this
 * module only makes state readable: wind-up telegraphs (ground ring +
 * emissive pulse + anticipation crouch), hit flash / stagger lean,
 * speed-matched locomotion, and boss phase escalation (aura, eye glow,
 * scale, halo) driven by the snapshot's phase/HP.
 *
 * Note: animate* no longer snaps root.position to the snapshot — the
 * engine interpolates root toward the authoritative target each frame,
 * and snapping here defeated that smoothing. Only hover height and yaw
 * (smoothed) are applied here.
 */

type CreatureAnimKey = 'idle' | 'walk' | 'chase' | 'windup' | 'attack' | 'staggered' | 'retreat' | 'dead';

export interface CreatureVisual {
  root: THREE.Group;
  modelRoot: THREE.Group;
  mixer: THREE.AnimationMixer;
  actions: Partial<Record<CreatureAnimKey, THREE.AnimationAction>>;
  currentAnim: CreatureAnimKey | null;
  enemyType?: EnemyType;
  auraRing?: THREE.Mesh;
  halo?: THREE.Object3D;
  hpFill?: THREE.Mesh;
  hpBarGrp?: THREE.Group;
  // --- additive presentation state ---
  /** Ground telegraph ring shown during wind-up. */
  telegraphRing?: THREE.Mesh;
  /** Boss phase aura shell (phase 2+). */
  phaseAura?: THREE.Mesh;
  bossId?: BossId;
  accentColor?: string;
  height?: number;
  baseModelScale?: THREE.Vector3;
  glowMats?: THREE.MeshStandardMaterial[];
  bodyMats?: THREE.MeshStandardMaterial[];
  hitFlash?: number;
  lastHp?: number;
  prevPos?: THREE.Vector3;
  measuredSpeed?: number;
  deathShownAt?: number;
  /** v3: last boss phase seen (transition burst detection). */
  prevPhase?: number;
  phaseBurst?: number;
  statusKind?: string | null;
}

interface TintResult {
  glowMats: THREE.MeshStandardMaterial[];
  bodyMats: THREE.MeshStandardMaterial[];
}

function tintModel(
  model: THREE.Object3D,
  primaryHex: string,
  emissiveHex: string,
  emissiveStrength = 0.5,
  opacity = 1.0,
  surface: { roughness?: number; metalness?: number } = {}
): TintResult {
  const prim = new THREE.Color(primaryHex);
  const em = new THREE.Color(emissiveHex);
  const cloned = new Map<THREE.Material, THREE.Material>();
  const glowMats: THREE.MeshStandardMaterial[] = [];
  const bodyMats: THREE.MeshStandardMaterial[] = [];

  model.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (!m.isMesh) return;
    const convert = (orig: THREE.Material): THREE.Material => {
      if (cloned.has(orig)) return cloned.get(orig)!;
      const mat = orig.clone() as THREE.MeshStandardMaterial;
      const n = (mat.name || '').toLowerCase();
      const meshName = (m.name || '').toLowerCase();
      const isGlow =
        n.includes('eye') || n.includes('glow') || n.includes('gold') ||
        n === 'material.001' || meshName.includes('eyes');
      if (isGlow) {
        mat.color.copy(em);
        mat.emissive.copy(em);
        mat.emissiveIntensity = emissiveStrength * 2.3;
        glowMats.push(mat);
      } else {
        mat.color.lerp(prim, 0.72);
        mat.emissive.copy(em);
        mat.emissiveIntensity = emissiveStrength * (opacity < 1 ? 0.65 : 0.14);
        if (surface.roughness !== undefined) mat.roughness = surface.roughness;
        if (surface.metalness !== undefined) mat.metalness = surface.metalness;
        bodyMats.push(mat);
      }
      // Remember rest emissive so flashes/pulses can return to it.
      mat.userData.baseEmissiveIntensity = mat.emissiveIntensity;
      mat.userData.baseEmissive = mat.emissive.getHex();
      if (opacity < 1.0) {
        mat.transparent = true;
        mat.opacity = opacity;
        mat.depthWrite = false;
      }
      cloned.set(orig, mat);
      return mat;
    };
    m.material = Array.isArray(m.material) ? m.material.map(convert) : convert(m.material);
  });
  return { glowMats, bodyMats };
}

function findClip(clips: THREE.AnimationClip[], candidates: string[]): THREE.AnimationClip | undefined {
  for (const cand of candidates) {
    const exact = clips.find((c) => c.name === cand || c.name.endsWith(`|${cand}`));
    if (exact) return exact;
  }
  for (const cand of candidates) {
    const partial = clips.find((c) => c.name.toLowerCase().includes(cand.toLowerCase()));
    if (partial) return partial;
  }
  return clips[0];
}

function attachHandWeapon(modelRoot: THREE.Object3D, wepKey: ModelKey, meters: number, boneSide: 'R' | 'L' = 'R') {
  const hand =
    boneSide === 'R'
      ? modelRoot.getObjectByName('HandR') ||
        modelRoot.getObjectByName('Hand.R') ||
        modelRoot.getObjectByName('MiddleHandR') ||
        modelRoot.getObjectByName('PalmR') ||
        modelRoot.getObjectByName('handslotr') ||
        modelRoot.getObjectByName('handr')
      : modelRoot.getObjectByName('HandL') ||
        modelRoot.getObjectByName('Hand.L') ||
        modelRoot.getObjectByName('MiddleHandL') ||
        modelRoot.getObjectByName('PalmL') ||
        modelRoot.getObjectByName('handslotl') ||
        modelRoot.getObjectByName('handl');
  if (!hand) return;

  const wep = assetManager.spawnClone(wepKey);
  const asset = assetManager.getAsset(wepKey);
  const rawH = asset ? Math.max(0.1, asset.rawSize.y) : 1;
  hand.updateMatrixWorld(true);
  const ws = new THREE.Vector3();
  hand.getWorldScale(ws);
  const inv = ws.x > 0.001 ? 1 / ws.x : 1;
  wep.scale.setScalar((meters / rawH) * inv);
  wep.rotation.set(boneSide === 'L' ? 0 : Math.PI / 2, boneSide === 'L' ? Math.PI / 2 : 0, 0);
  hand.add(wep);
}

function buildCreatureActions(
  mixer: THREE.AnimationMixer,
  clips: THREE.AnimationClip[],
  map: Record<CreatureAnimKey, string[]>
): Partial<Record<CreatureAnimKey, THREE.AnimationAction>> {
  const actions: Partial<Record<CreatureAnimKey, THREE.AnimationAction>> = {};
  const oneShot = new Set<CreatureAnimKey>(['attack', 'dead', 'staggered']);
  for (const [k, names] of Object.entries(map) as Array<[CreatureAnimKey, string[]]>) {
    const clip = findClip(clips, names);
    if (!clip) continue;
    const clean = new THREE.AnimationClip(
      k,
      clip.duration,
      clip.tracks.filter((t) => !t.name.endsWith('.position'))
    );
    const act = mixer.clipAction(clean);
    if (oneShot.has(k)) {
      act.setLoop(THREE.LoopOnce, 1);
      act.clampWhenFinished = k === 'dead';
    } else {
      act.setLoop(THREE.LoopRepeat, Infinity);
    }
    actions[k] = act;
  }
  actions.idle?.play();
  return actions;
}

const GEO_RING = new THREE.RingGeometry(0.82, 1, 36);
const GEO_SPHERE = new THREE.SphereGeometry(0.5, 14, 10);
const GEO_CONE = new THREE.ConeGeometry(0.5, 1, 10);

function makeGroundRing(color: string, radius: number, opacity: number): THREE.Mesh {
  const ring = new THREE.Mesh(
    GEO_RING,
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      side: THREE.DoubleSide,
      depthWrite: false
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.07;
  ring.scale.setScalar(radius);
  ring.visible = false;
  return ring;
}

type StatusKind = 'burn' | 'frost' | 'poison';
const STATUS_COLORS: Record<StatusKind, string> = {
  burn: '#f97316', frost: '#7dd3fc', poison: '#84cc16'
};
function strongestStatus(state: unknown): StatusKind | null {
  const list = (state as { statusEffects?: Array<{ kind?: string; remaining?: number }> } | null)
    ?.statusEffects;
  if (!Array.isArray(list)) return null;
  let best: StatusKind | null = null;
  let bestRem = 0;
  for (const e of list) {
    if ((e.kind === 'burn' || e.kind === 'frost' || e.kind === 'poison') &&
        (e.remaining ?? 1) > bestRem) {
      best = e.kind; bestRem = e.remaining ?? 1;
    }
  }
  return best;
}

/** v3 boss defs fallback until shared BOSS_DEFS lands (server owns stats). */
const V3_BOSS_FALLBACK: Record<string, { primaryColor: string; accentColor: string; speed: number }> = {
  thornmother: { primaryColor: '#1e3320', accentColor: '#84cc16', speed: 5.0 },
  drowned_choirmaster: { primaryColor: '#16283a', accentColor: '#38bdf8', speed: 4.0 }
};
function bossDef(id: string) {
  return (BOSS_DEFS as Record<string, typeof BOSS_DEFS[keyof typeof BOSS_DEFS]>)[id] ||
    V3_BOSS_FALLBACK[id] ||
    { primaryColor: '#22222e', accentColor: '#e8c877', speed: 4.2 };
}

export function createEnemyVisual(type: EnemyType): CreatureVisual {
  const def = ENEMY_DEFS[type];
  const root = new THREE.Group();

  let modelKey: ModelKey = 'enemy_skel_war';
  let height = 1.95;
  let opacity = 1.0;
  let surface: { roughness?: number; metalness?: number } = {};
  let animMap: Record<CreatureAnimKey, string[]> = {
    idle: ['Idle'],
    walk: ['Walking_A', 'Walking'],
    chase: ['Running_A', 'Running_B', 'Run'],
    windup: ['1H_Melee_Attack_Chop', 'Idle'],
    attack: ['1H_Melee_Attack_Slice_Diagonal', 'Attack'],
    staggered: ['Hit_A', 'Hit'],
    retreat: ['Walking_Backwards', 'Walking_A'],
    dead: ['Death_A', 'Death']
  };

  if (type === 'shadow_wolf') {
    modelKey = 'enemy_wolf';
    height = 1.15;
    surface = { roughness: 0.95, metalness: 0 };
    animMap = {
      idle: ['Idle', 'Idle_2'],
      walk: ['Walk'],
      chase: ['Gallop'],
      windup: ['Idle_2_HeadLow', 'Idle'],
      attack: ['Attack'],
      staggered: ['Idle_HitReact_Left'],
      retreat: ['Gallop'],
      dead: ['Death']
    };
  } else if (type === 'giant_spider') {
    modelKey = 'enemy_spider';
    height = 1.38;
    surface = { roughness: 0.28, metalness: 0.15 }; // glossy chitin
    animMap = {
      idle: ['Spider_Idle'],
      walk: ['Spider_Walk'],
      chase: ['Spider_Walk'],
      windup: ['Spider_Jump'],
      attack: ['Spider_Attack'],
      staggered: ['Spider_Idle'],
      retreat: ['Spider_Walk'],
      dead: ['Spider_Death']
    };
  } else if (type === 'forest_monster') {
    modelKey = 'enemy_stag';
    height = 2.55;
    surface = { roughness: 0.9, metalness: 0 };
    animMap = {
      idle: ['Idle', 'Idle_2'],
      walk: ['Walk'],
      chase: ['Gallop'],
      windup: ['Idle_Headlow'],
      attack: ['Attack_Headbutt', 'Attack_Kick'],
      staggered: ['Idle_HitReact_Left'],
      retreat: ['Walk'],
      dead: ['Death']
    };
  } else if (type === 'cursed_knight') {
    modelKey = 'char_q_knight';
    height = 2.38;
    surface = { roughness: 0.34, metalness: 0.85 }; // blackened plate
    animMap = {
      idle: ['Idle_swordRight', 'Idle'],
      walk: ['Walking'],
      chase: ['Run'],
      windup: ['Idle_swordRight'],
      attack: ['Run_swordAttack', 'swordAttackJump'],
      staggered: ['Idle'],
      retreat: ['Walking'],
      dead: ['Death']
    };
  } else if (type === 'orc') {
    modelKey = 'char_kk_barbarian';
    height = 2.32;
    surface = { roughness: 0.8, metalness: 0.1 };
    animMap = {
      idle: ['Idle'],
      walk: ['Walking_A'],
      chase: ['Running_B', 'Running_A'],
      windup: ['Block', '2H_Melee_Idle'],
      attack: ['2H_Melee_Attack_Chop', '1H_Melee_Attack_Chop'],
      staggered: ['Hit_A'],
      retreat: ['Walking_Backwards'],
      dead: ['Death_A']
    };
  } else if (type === 'troll') {
    modelKey = 'char_kk_barbarian';
    height = 3.25;
    surface = { roughness: 0.95, metalness: 0 };
    animMap = {
      idle: ['Idle'],
      walk: ['Walking_C', 'Walking_A'],
      chase: ['Running_A'],
      windup: ['2H_Melee_Idle'],
      attack: ['2H_Melee_Attack_Spin', '2H_Melee_Attack_Chop'],
      staggered: ['Hit_B', 'Hit_A'],
      retreat: ['Walking_Backwards'],
      dead: ['Death_B', 'Death_A']
    };
  } else if (type === 'soul_wraith') {
    modelKey = 'enemy_skel_mage';
    height = 2.15;
    opacity = 0.82;
    animMap = {
      idle: ['Spellcasting', 'Idle'],
      walk: ['Walking_A'],
      chase: ['Running_A'],
      windup: ['Spellcast_Raise'],
      attack: ['Spellcast_Shoot'],
      staggered: ['Hit_A'],
      retreat: ['Walking_Backwards'],
      dead: ['Death_A']
    };
  } else if (type === 'ghost') {
    modelKey = 'enemy_skel_min';
    height = 1.98;
    opacity = 0.42;
    animMap = {
      idle: ['Idle'],
      walk: ['Walking_A'],
      chase: ['Running_A'],
      windup: ['Spellcast_Raise'],
      attack: ['1H_Melee_Attack_Slice_Diagonal'],
      staggered: ['Hit_A'],
      retreat: ['Walking_Backwards'],
      dead: ['Death_A']
    };
  } else if (type === 'corrupted_soldier') {
    modelKey = 'enemy_skel_min';
    height = 1.88;
    surface = { roughness: 0.7, metalness: 0.3 };
  } else {
    modelKey = 'enemy_skel_war';
    height = 1.98;
    surface = { roughness: 0.55, metalness: 0.45 };
  }

  const modelRoot = assetManager.spawnClone(modelKey, height);
  // Distinct silhouettes from shared GLBs via proportion changes.
  if (type === 'troll') {
    modelRoot.scale.x *= 1.28;
    modelRoot.scale.z *= 1.24;
  } else if (type === 'orc') {
    modelRoot.scale.x *= 1.14;
    modelRoot.scale.y *= 0.96;
  } else if (type === 'shadow_wolf') {
    modelRoot.scale.x *= 0.88;
    modelRoot.scale.z *= 1.12;
  } else if (type === 'giant_spider') {
    modelRoot.scale.x *= 1.18;
    modelRoot.scale.y *= 0.88;
  } else if (type === 'forest_monster') {
    modelRoot.scale.x *= 1.08;
    modelRoot.scale.z *= 1.06;
  } else if (type === 'cursed_knight') {
    modelRoot.scale.x *= 1.1;
  } else if (type === 'soul_wraith') {
    modelRoot.scale.x *= 0.92;
  } else if (type === 'corrupted_soldier') {
    modelRoot.scale.y *= 0.97;
    // The minion's cloak belongs to the ghost; soldiers read as troops.
    const cloak = modelRoot.getObjectByName('Skeleton_Minion_Cloak');
    if (cloak) cloak.visible = false;
  }

  const tint = tintModel(
    modelRoot,
    def.color,
    def.accentColor,
    type === 'soul_wraith' || type === 'ghost' || type === 'cursed_knight' || type === 'shadow_wolf' ? 1.15 : 0.5,
    opacity,
    surface
  );
  root.add(modelRoot);

  // Elite / spectral ground aura (always-on identity ring).
  let auraRing: THREE.Mesh | undefined;
  if (type === 'soul_wraith' || type === 'ghost' || type === 'cursed_knight' || type === 'troll') {
    auraRing = makeGroundRing(def.accentColor, type === 'troll' ? 1.5 : 0.95, 0.32);
    auraRing.visible = true;
    root.add(auraRing);
  }

  // Wind-up telegraph ring for every enemy: readable attack timing.
  const telegraphRing = makeGroundRing(
    def.attackKind === 'ranged' ? '#facc15' : '#ef4444',
    Math.max(0.85, def.attackRange * 0.55),
    0
  );
  root.add(telegraphRing);

  // Silhouette attachments (root-anchored; small enough that the lack of
  // bone tracking is not noticeable, and they sell each type at range).
  const accentMat = new THREE.MeshStandardMaterial({
    color: def.accentColor,
    emissive: def.accentColor,
    emissiveIntensity: 0.9,
    roughness: 0.4
  });
  if (type === 'giant_spider') {
    for (const sx of [-1, 1]) {
      const sac = new THREE.Mesh(GEO_SPHERE, accentMat);
      sac.scale.set(0.34, 0.3, 0.4);
      sac.position.set(sx * 0.3, height * 0.72, -0.42);
      root.add(sac);
    }
  } else if (type === 'shadow_wolf') {
    const mane = new THREE.Mesh(GEO_CONE, new THREE.MeshStandardMaterial({
      color: def.color, roughness: 0.95
    }));
    mane.scale.set(0.5, 1.15, 0.24);
    mane.rotation.x = Math.PI / 2.3;
    mane.position.set(0, height * 0.86, -0.12);
    root.add(mane);
  } else if (type === 'troll') {
    const rockMat = new THREE.MeshStandardMaterial({ color: '#565b50', roughness: 1 });
    for (const sx of [-1, 1]) {
      const rock = new THREE.Mesh(GEO_SPHERE, rockMat);
      rock.scale.set(0.85, 0.7, 0.85);
      rock.position.set(sx * 0.82, height * 0.82, -0.05);
      rock.castShadow = true;
      root.add(rock);
    }
  } else if (type === 'forest_monster') {
    for (let i = 0; i < 5; i++) {
      const thorn = new THREE.Mesh(GEO_CONE, accentMat);
      thorn.scale.set(0.14, 0.55, 0.14);
      thorn.position.set(0, height * 0.88, 0.55 - i * 0.34);
      thorn.rotation.x = -0.35;
      root.add(thorn);
    }
  }

  if (type === 'cursed_knight') {
    attachHandWeapon(modelRoot, 'wep_greatsword', 1.7);
  } else if (type === 'orc') {
    attachHandWeapon(modelRoot, 'wep_axe_double', 1.45, 'R');
    attachHandWeapon(modelRoot, 'wep_shield_iron', 0.85, 'L');
  } else if (type === 'troll') {
    attachHandWeapon(modelRoot, 'wep_club', 2.25, 'R');
  } else if (type === 'skeleton_warrior') {
    attachHandWeapon(modelRoot, 'wep_sword', 1.05);
    attachHandWeapon(modelRoot, 'wep_shield_wood', 0.68, 'L');
  } else if (type === 'corrupted_soldier') {
    attachHandWeapon(modelRoot, 'wep_sword', 1.0);
    attachHandWeapon(modelRoot, 'wep_shield', 0.66, 'L');
  } else if (type === 'soul_wraith') {
    attachHandWeapon(modelRoot, 'wep_staff_gem', 1.7);
  }

  const asset = assetManager.getAsset(modelKey);
  const mixer = new THREE.AnimationMixer(modelRoot);
  const actions = buildCreatureActions(mixer, asset?.animations || [], animMap);

  const hpBarGrp = new THREE.Group();
  hpBarGrp.position.y = height + 0.45;
  const bg = new THREE.Mesh(
    new THREE.PlaneGeometry(1.15, 0.13),
    new THREE.MeshBasicMaterial({ color: 0x0b0b10, transparent: true, opacity: 0.78, side: THREE.DoubleSide })
  );
  const hpFill = new THREE.Mesh(
    new THREE.PlaneGeometry(1.08, 0.08),
    new THREE.MeshBasicMaterial({ color: 0xdc2626, side: THREE.DoubleSide })
  );
  hpFill.position.z = 0.01;
  hpBarGrp.add(bg, hpFill);
  root.add(hpBarGrp);

  return {
    root,
    modelRoot,
    mixer,
    actions,
    currentAnim: 'idle',
    enemyType: type,
    auraRing,
    telegraphRing,
    hpFill,
    hpBarGrp,
    accentColor: def.accentColor,
    height,
    baseModelScale: modelRoot.scale.clone(),
    glowMats: tint.glowMats,
    bodyMats: tint.bodyMats,
    hitFlash: 0,
    measuredSpeed: 0
  };
}

export function createBossVisual(idIn: BossId | string): CreatureVisual {
  const id = idIn as string;
  const def = bossDef(id);
  const root = new THREE.Group();

  let modelKey: ModelKey = 'char_q_knight';
  let height = 4.0;
  let mixer: THREE.AnimationMixer;
  let actions: Partial<Record<CreatureAnimKey, THREE.AnimationAction>>;
  let tint: TintResult;

  if (id === 'thornmother' || id === 'hollow_beast') {
    modelKey = 'enemy_stag';
    height = id === 'thornmother' ? 4.7 : 4.3;
    const modelRoot = assetManager.spawnClone(modelKey, height);
    modelRoot.scale.x *= id === 'thornmother' ? 1.22 : 1.12;
    if (id === 'thornmother') modelRoot.scale.z *= 1.1;
    tint = tintModel(modelRoot, def.primaryColor, def.accentColor, 1.3, 1, { roughness: 0.95 });
    root.add(modelRoot);
    if (id === 'thornmother') {
      // Thorn crown + poison sacs + vine rings: reads as forest mother,
      // not a recoloured Hollow Beast.
      const thornMat = new THREE.MeshStandardMaterial({
        color: '#365314', emissive: '#65a30d', emissiveIntensity: 0.7, roughness: 0.8
      });
      for (let i = 0; i < 9; i++) {
        const thorn = new THREE.Mesh(GEO_CONE, thornMat);
        const a = (i / 9) * Math.PI * 2;
        thorn.scale.set(0.34, 1.5 + (i % 3) * 0.4, 0.34);
        thorn.position.set(Math.sin(a) * 0.85, height * 0.82, Math.cos(a) * 0.85 - 0.2);
        thorn.rotation.set(Math.cos(a) * 0.55, 0, -Math.sin(a) * 0.55);
        thorn.castShadow = true;
        root.add(thorn);
      }
      for (const sx of [-1, 1]) {
        const sac = new THREE.Mesh(GEO_SPHERE, new THREE.MeshStandardMaterial({
          color: '#4d7c0f', emissive: '#a3e635', emissiveIntensity: 1.1, roughness: 0.35
        }));
        sac.scale.set(0.85, 0.7, 1.0);
        sac.position.set(sx * 1.05, height * 0.62, -0.7);
        root.add(sac);
      }
    }
    mixer = new THREE.AnimationMixer(modelRoot);
    actions = buildCreatureActions(mixer, assetManager.getAsset(modelKey)?.animations || [], {
      idle: ['Idle', 'Idle_2'],
      walk: ['Walk'],
      chase: ['Gallop'],
      windup: ['Idle_Headlow'],
      attack: ['Attack_Headbutt', 'Attack_Kick'],
      staggered: ['Idle_HitReact_Left'],
      retreat: ['Walk'],
      dead: ['Death']
    });
    return finishBossVisual(root, modelRoot, mixer, actions, def.accentColor, height, id as BossId, tint);
  }

  if (id === 'drowned_choirmaster') {
    // Wraith-like: translucent skeleton mage, tall, drowned blue.
    modelKey = 'enemy_skel_mage';
    height = 4.1;
  } else if (id === 'ashen_warden') {
    modelKey = 'char_q_knight';
    height = 4.05;
  } else if (id === 'queen_of_shadows') {
    modelKey = 'char_q_woman_witch';
    height = 3.55;
  } else {
    modelKey = 'char_q_man_king';
    height = 4.35;
  }

  const modelRoot = assetManager.spawnClone(modelKey, height);
  if (id === 'drowned_choirmaster') {
    modelRoot.scale.x *= 0.92;
  } else if (id === 'fallen_king') {
    modelRoot.scale.x *= 1.14;
    modelRoot.scale.z *= 1.1;
  } else if (id === 'ashen_warden') {
    modelRoot.scale.x *= 1.1;
  } else if (id === 'queen_of_shadows') {
    modelRoot.scale.x *= 0.94;
  }
  tint = tintModel(
    modelRoot, def.primaryColor, def.accentColor, 1.3,
    id === 'drowned_choirmaster' ? 0.78 : 1,
    {
      roughness: id === 'queen_of_shadows' || id === 'drowned_choirmaster' ? 0.55 : 0.38,
      metalness: id === 'queen_of_shadows' || id === 'drowned_choirmaster' ? 0.15 : 0.7
    }
  );
  root.add(modelRoot);
  if (id === 'drowned_choirmaster') {
    // Choir orbs: ring of drowned-light motes orbiting the conductor.
    const orbMat = new THREE.MeshStandardMaterial({
      color: '#bae6fd', emissive: '#38bdf8', emissiveIntensity: 1.8, roughness: 0.3
    });
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const orb = new THREE.Mesh(GEO_SPHERE, orbMat);
      orb.scale.setScalar(0.34);
      orb.position.set(Math.sin(a) * 1.7, height * 0.72 + Math.sin(a * 3) * 0.35, Math.cos(a) * 1.7);
      root.add(orb);
    }
    const haloRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.15, 0.06, 8, 32),
      new THREE.MeshBasicMaterial({ color: '#7dd3fc', transparent: true, opacity: 0.65 })
    );
    haloRing.rotation.x = Math.PI / 2.4;
    haloRing.position.y = height * 0.94;
    root.add(haloRing);
  }

  if (id === 'ashen_warden') {
    attachHandWeapon(modelRoot, 'wep_greatsword', 3.4);
  } else if (id === 'fallen_king') {
    attachHandWeapon(modelRoot, 'wep_axe_double', 3.6);
  } else if (id === 'drowned_choirmaster') {
    attachHandWeapon(modelRoot, 'wep_staff_gem', 3.2);
  } else {
    attachHandWeapon(modelRoot, 'wep_staff_sun', 3.1);
  }

  mixer = new THREE.AnimationMixer(modelRoot);
  if (id === 'drowned_choirmaster') {
    actions = buildCreatureActions(mixer, assetManager.getAsset(modelKey)?.animations || [], {
      idle: ['Spellcasting', 'Idle'],
      walk: ['Walking_A'],
      chase: ['Running_A'],
      windup: ['Spellcast_Raise'],
      attack: ['Spellcast_Shoot'],
      staggered: ['Hit_A'],
      retreat: ['Walking_Backwards'],
      dead: ['Death_A']
    });
    return finishBossVisual(root, modelRoot, mixer, actions, def.accentColor, height, id as BossId, tint);
  }
  const retClips = assetManager.getRetargetedHumanClips(modelKey);
  actions = {};
  const mapRet: Record<CreatureAnimKey, keyof typeof retClips> = {
    idle: 'idle',
    walk: 'walk',
    chase: 'run',
    windup: 'cast',
    attack: id === 'queen_of_shadows' ? 'cast' : 'heavy',
    staggered: 'hit',
    retreat: 'walk',
    dead: 'dead'
  };
  for (const [ck, rk] of Object.entries(mapRet) as Array<[CreatureAnimKey, keyof typeof retClips]>) {
    const clip = retClips[rk];
    if (!clip) continue;
    const act = mixer.clipAction(clip);
    if (ck === 'attack' || ck === 'dead' || ck === 'staggered') {
      act.setLoop(THREE.LoopOnce, 1);
      act.clampWhenFinished = ck === 'dead';
    } else {
      act.setLoop(THREE.LoopRepeat, Infinity);
    }
    actions[ck] = act;
  }
  actions.idle?.play();

  return finishBossVisual(root, modelRoot, mixer, actions, def.accentColor, height, id as BossId, tint);
}

function finishBossVisual(
  root: THREE.Group,
  modelRoot: THREE.Group,
  mixer: THREE.AnimationMixer,
  actions: Partial<Record<CreatureAnimKey, THREE.AnimationAction>>,
  accentColor: string,
  height: number,
  bossId: BossId,
  tint: TintResult
): CreatureVisual {
  const halo = new THREE.Group();
  halo.position.y = height + 0.45;
  const crown = assetManager.spawnClone('prop_crown', 0.55);
  tintModel(crown, accentColor, accentColor, 1.4);
  halo.add(crown);
  root.add(halo);

  const auraRing = makeGroundRing(accentColor, 2.35, 0.48);
  auraRing.visible = true;
  root.add(auraRing);

  const telegraphRing = makeGroundRing('#ef4444', 3.1, 0);
  root.add(telegraphRing);

  // Phase aura shell: hidden in phase 1, ignites in phase 2, rages in 3.
  const phaseAura = new THREE.Mesh(
    new THREE.SphereGeometry(1.55, 20, 14),
    new THREE.MeshBasicMaterial({
      color: accentColor,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      wireframe: true
    })
  );
  phaseAura.position.y = height * 0.48;
  phaseAura.scale.y = height / 2.6;
  phaseAura.visible = false;
  root.add(phaseAura);

  return {
    root,
    modelRoot,
    mixer,
    actions,
    currentAnim: 'idle',
    auraRing,
    telegraphRing,
    phaseAura,
    halo,
    bossId,
    accentColor,
    height,
    baseModelScale: modelRoot.scale.clone(),
    glowMats: tint.glowMats,
    bodyMats: tint.bodyMats,
    hitFlash: 0,
    measuredSpeed: 0
  };
}

function transitionCreatureAnim(vis: CreatureVisual, state: CreatureAnimKey, dt: number, timeScale = 1) {
  const next = vis.actions[state] ? state : 'idle';
  if (vis.currentAnim !== next) {
    const prevAct = vis.currentAnim ? vis.actions[vis.currentAnim] : undefined;
    const nextAct = vis.actions[next];
    if (nextAct) {
      nextAct.reset();
      nextAct.setEffectiveWeight(1);
      nextAct.play();
      if (prevAct && prevAct !== nextAct) {
        prevAct.crossFadeTo(nextAct, next === 'attack' || next === 'staggered' ? 0.08 : 0.16, true);
      }
      vis.currentAnim = next;
    }
  }
  const act = vis.currentAnim ? vis.actions[vis.currentAnim] : undefined;
  if (act) {
    const target =
      vis.currentAnim === 'attack' ? 1.35 :
      vis.currentAnim === 'windup' ? 0.85 :
      vis.currentAnim === 'staggered' ? 1.25 :
      timeScale;
    const cur = act.getEffectiveTimeScale();
    act.setEffectiveTimeScale(cur + (target - cur) * Math.min(1, dt * 10));
  }
  vis.mixer.update(dt);
}

function smoothYaw(current: number, target: number, dt: number, rate = 7): number {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const maxStep = rate * dt;
  const step = diff * (1 - Math.exp(-dt * 10));
  return current + THREE.MathUtils.clamp(step, -maxStep, maxStep);
}

/** Shared hit-flash / telegraph / lean presentation for enemies+bosses. */
function applyCombatPresentation(
  vis: CreatureVisual,
  state: string,
  stateTimer: number,
  hp: number,
  dt: number,
  time: number,
  opts: { statusKind?: StatusKind | null; telegraph?: number } = {}
) {
  // Hit flash on HP drop (server-authoritative HP; purely cosmetic).
  if (vis.lastHp !== undefined && hp < vis.lastHp - 0.5) {
    vis.hitFlash = 1;
  }
  vis.lastHp = hp;
  vis.hitFlash = Math.max(0, (vis.hitFlash || 0) - dt * 5.5);
  const flash = vis.hitFlash || 0;

  const windup = state === 'windup';
  // Prefer the server's explicit telegraph 0..1; fall back to timer math.
  const windupProgress = windup
    ? THREE.MathUtils.clamp(opts.telegraph ?? (1 - stateTimer / 0.8), 0, 1)
    : 0;
  const statusColor = opts.statusKind ? STATUS_COLORS[opts.statusKind] : null;
  const statusPulse = statusColor ? 0.45 + Math.sin(time * 10) * 0.3 : 0;
  const pulse = windup ? 0.55 + windupProgress * 1.5 + Math.sin(time * 26) * 0.22 : 0;

  for (const mat of vis.bodyMats || []) {
    const base = (mat.userData.baseEmissiveIntensity as number) || 0;
    mat.emissiveIntensity = base + flash * 1.5 + pulse * 0.35 + statusPulse;
    if (flash > 0.02) mat.emissive.setRGB(1, 0.32 + flash * 0.3, 0.25);
    else if (statusColor) mat.emissive.set(statusColor);
    else if (mat.userData.baseEmissive !== undefined) mat.emissive.setHex(mat.userData.baseEmissive as number);
  }
  for (const mat of vis.glowMats || []) {
    const base = (mat.userData.baseEmissiveIntensity as number) || 1;
    mat.emissiveIntensity = base * (1 + pulse * 0.9 + flash * 0.8);
  }

  if (vis.telegraphRing) {
    const ring = vis.telegraphRing;
    const mat = ring.material as THREE.MeshBasicMaterial;
    if (windup) {
      ring.visible = true;
      // Ring contracts toward the creature as the strike approaches.
      const baseR = vis.bossId ? 3.1 : Math.max(0.85, (ENEMY_DEFS[vis.enemyType as EnemyType]?.attackRange || 2.2) * 0.55);
      ring.scale.setScalar(baseR * (1.45 - windupProgress * 0.5));
      mat.opacity = 0.3 + windupProgress * 0.62;
      if (vis.bossId) mat.color.set(windupProgress > 0.75 ? '#fbbf24' : '#ef4444');
      ring.rotation.z = time * 2.6;
    } else if (state === 'attack') {
      ring.visible = true;
      ring.scale.multiplyScalar(1 + dt * 6);
      mat.opacity = Math.max(0, mat.opacity - dt * 3.2);
      if (mat.opacity <= 0.01) ring.visible = false;
    } else {
      ring.visible = false;
      mat.opacity = 0;
    }
  }

  // Anticipation crouch on wind-up, lunge lean on attack, reel on stagger.
  if (vis.baseModelScale) {
    const crouch = windup ? 1 - windupProgress * 0.07 : state === 'staggered' ? 0.96 : 1;
    const punch = 1 + flash * 0.045;
    const targetY = vis.baseModelScale.y * crouch;
    vis.modelRoot.scale.y += (targetY - vis.modelRoot.scale.y) * Math.min(1, dt * 14);
    if (!vis.bossId) {
      // Boss x/z scale is owned by the phase-growth easing instead.
      vis.modelRoot.scale.x = vis.baseModelScale.x * punch;
      vis.modelRoot.scale.z = vis.baseModelScale.z * punch;
    }
  }
  const leanTarget =
    state === 'attack' ? 0.16 :
    state === 'staggered' ? -0.2 :
    windup ? -0.08 - windupProgress * 0.05 :
    0;
  vis.modelRoot.rotation.x += (leanTarget - vis.modelRoot.rotation.x) * Math.min(1, dt * 11);
  if (state === 'staggered') {
    vis.modelRoot.rotation.z = Math.sin(time * 30) * 0.035;
  } else {
    vis.modelRoot.rotation.z *= Math.max(0, 1 - dt * 10);
  }
}

function measureSpeed(vis: CreatureVisual, pos: { x: number; z: number }, dt: number): number {
  if (!vis.prevPos) vis.prevPos = new THREE.Vector3(pos.x, 0, pos.z);
  const dx = pos.x - vis.prevPos.x;
  const dz = pos.z - vis.prevPos.z;
  vis.prevPos.set(pos.x, 0, pos.z);
  const instant = dt > 0.001 ? Math.hypot(dx, dz) / dt : 0;
  // Ignore teleport-sized jumps (respawn / dash) for clip-rate purposes.
  const sane = instant > 22 ? vis.measuredSpeed || 0 : instant;
  vis.measuredSpeed = (vis.measuredSpeed || 0) + (sane - (vis.measuredSpeed || 0)) * Math.min(1, dt * 7);
  return vis.measuredSpeed;
}

export function animateEnemyVisual(
  vis: CreatureVisual,
  e: EnemyState,
  dt: number,
  time: number,
  cameraPos: THREE.Vector3,
  maxDrawDistance: number
) {
  if (e.state === 'dead') {
    // Play the death clip briefly instead of vanishing instantly.
    if (vis.deathShownAt === undefined) vis.deathShownAt = time;
    const elapsed = time - vis.deathShownAt;
    vis.root.visible = elapsed < 1.5;
    if (vis.root.visible) {
      if (vis.hpBarGrp) vis.hpBarGrp.visible = false;
      if (vis.telegraphRing) vis.telegraphRing.visible = false;
      transitionCreatureAnim(vis, 'dead', dt);
    }
    return;
  }
  vis.deathShownAt = undefined;

  const distCam = Math.hypot(e.pos.x - cameraPos.x, e.pos.z - cameraPos.z);
  // Distance culling for mobile performance + ghost temporary invisibility
  const isInvisible = e.invisibleTimer > 0;
  vis.root.visible = distCam <= maxDrawDistance && !isInvisible;
  if (!vis.root.visible) return;

  const hoverOffset =
    e.type === 'soul_wraith' || e.type === 'ghost' ? 0.45 + Math.sin(time * 3.0 + e.pos.x) * 0.18 : 0;

  // x/z are interpolated by the engine toward the authoritative target;
  // only hover height is eased here so smoothing is not defeated.
  const targetY = e.pos.y + hoverOffset;
  vis.root.position.y += (targetY - vis.root.position.y) * Math.min(1, dt * 12);
  vis.root.rotation.y = smoothYaw(vis.root.rotation.y, e.yaw, dt, e.state === 'attack' ? 12 : 7);

  if (vis.auraRing) {
    vis.auraRing.rotation.z = time * 2.2;
    const mat = vis.auraRing.material as THREE.MeshBasicMaterial;
    mat.opacity = 0.26 + Math.sin(time * 3.4) * 0.09 + (e.state === 'windup' ? 0.25 : 0);
  }

  if (vis.hpBarGrp && vis.hpFill) {
    const ratio = Math.max(0.001, e.hp / e.maxHp);
    // Hide the bar at full HP while unaware; show once engaged/damaged.
    vis.hpBarGrp.visible = ratio < 0.999 || e.state === 'chase' || e.state === 'windup' || e.state === 'attack';
    if (vis.hpBarGrp.visible) {
      vis.hpBarGrp.lookAt(cameraPos);
      vis.hpFill.scale.x = ratio;
      vis.hpFill.position.x = -(1 - ratio) * 0.54;
      (vis.hpFill.material as THREE.MeshBasicMaterial).color.set(
        ratio > 0.5 ? 0xdc2626 : ratio > 0.25 ? 0xf97316 : 0xfacc15
      );
    }
  }

  const speed = measureSpeed(vis, e.pos, dt);
  applyCombatPresentation(vis, e.state, e.stateTimer, e.hp, dt, time, {
    statusKind: strongestStatus(e), telegraph: e.telegraph
  });

  const animKey: CreatureAnimKey =
    e.state === 'staggered'
      ? 'staggered'
      : e.state === 'windup'
      ? 'windup'
      : e.state === 'attack'
      ? 'attack'
      : e.state === 'retreat'
      ? 'retreat'
      : e.state === 'chase' || e.state === 'detect'
      ? 'chase'
      : e.state === 'patrol'
      ? 'walk'
      : 'idle';

  const nominal = animKey === 'chase' ? ENEMY_DEFS[e.type].speed : ENEMY_DEFS[e.type].speed * 0.35;
  const rate = THREE.MathUtils.clamp(speed / Math.max(0.6, nominal), 0.5, 1.55);
  transitionCreatureAnim(vis, animKey, dt, rate);
}

export function animateBossVisual(vis: CreatureVisual, b: BossState, time: number, dt: number) {
  const bx = b as BossState & {
    respawnTimer?: number; enraged?: boolean; rematchLevel?: number;
    statusEffects?: Array<{ kind: string; remaining: number }>;
  };
  const respawnTimer = bx.respawnTimer ?? 0;
  // v3 respawn ghost: defeated boss haunts its arena until respawnTimer
  // elapses; ring contracts as the timer runs down (300s full cycle).
  if ((b.defeated || b.state === 'dead') && respawnTimer > 0) {
    vis.root.visible = true;
    vis.root.position.x += (b.arenaCenter.x - vis.root.position.x) * Math.min(1, dt * 3);
    vis.root.position.z += (b.arenaCenter.z - vis.root.position.z) * Math.min(1, dt * 3);
    vis.root.position.y += (b.arenaCenter.y - vis.root.position.y) * Math.min(1, dt * 3);
    vis.root.rotation.y = time * 0.25;
    for (const mat of [...(vis.bodyMats || []), ...(vis.glowMats || [])]) {
      mat.transparent = true;
      mat.opacity = 0.3 + Math.sin(time * 2.4) * 0.08;
      mat.depthWrite = false;
    }
    if (vis.phaseAura) {
      vis.phaseAura.visible = true;
      const mat = vis.phaseAura.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.14 + Math.sin(time * 3) * 0.05;
      vis.phaseAura.rotation.y = time * 0.7;
    }
    if (vis.auraRing) {
      vis.auraRing.visible = true;
      const frac = THREE.MathUtils.clamp(respawnTimer / 300, 0, 1);
      vis.auraRing.scale.setScalar(0.6 + frac * 2.4);
      (vis.auraRing.material as THREE.MeshBasicMaterial).opacity = 0.35 + (1 - frac) * 0.4;
      vis.auraRing.rotation.z = time * 1.2;
    }
    if (vis.halo) vis.halo.rotation.y = time * 0.8;
    transitionCreatureAnim(vis, 'idle', dt, 0.5);
    return;
  }
  if (b.defeated && b.stateTimer <= 0) {
    vis.root.visible = false;
    return;
  }
  vis.root.visible = true;
  // Restore opacity after ghost state (choirmaster stays translucent).
  for (const mat of [...(vis.bodyMats || []), ...(vis.glowMats || [])]) {
    if (mat.opacity < 0.7) { mat.opacity = (vis.bossId as string) === 'drowned_choirmaster' ? 0.78 : 1; }
    if ((vis.bossId as string) !== 'drowned_choirmaster') mat.depthWrite = true;
  }
  // x/z interpolated by engine; ease height (queen hover handled server-side).
  vis.root.position.y += (b.pos.y - vis.root.position.y) * Math.min(1, dt * 12);
  vis.root.rotation.y = smoothYaw(vis.root.rotation.y, b.yaw, dt, b.state === 'attack' ? 10 : 5.5);

  const hpRatio = Math.max(0, b.hp / b.maxHp);
  const phase = b.phase || (hpRatio <= 0.33 ? 3 : hpRatio <= 0.66 ? 2 : 1);
  const enraged = phase >= 3 || Boolean(bx.enraged);
  const awakened = phase >= 2 || enraged;
  // Phase-transition burst: scale/glow spike decaying over ~0.7s.
  if (vis.prevPhase !== undefined && phase > vis.prevPhase && b.state !== 'dormant') {
    vis.phaseBurst = 1;
  }
  vis.prevPhase = phase;
  vis.phaseBurst = Math.max(0, (vis.phaseBurst || 0) - dt * 1.5);
  const burst = vis.phaseBurst || 0;

  if (vis.halo) {
    vis.halo.rotation.y = time * (enraged ? 2.6 : awakened ? 1.9 : 1.4);
    vis.halo.position.y = (vis.height || 4) + 0.45 + Math.sin(time * 2.2) * 0.07;
    const hs = enraged ? 1.22 : awakened ? 1.1 : 1;
    vis.halo.scale.setScalar(hs);
  }
  if (vis.auraRing) {
    vis.auraRing.visible = awakened || b.state === 'windup' || b.state === 'intro';
    vis.auraRing.rotation.z = time * (enraged ? 3.0 : 1.8);
    const base = enraged ? 1.28 : awakened ? 1.12 : 1;
    vis.auraRing.scale.setScalar(2.35 * base * (1 + Math.sin(time * 4) * 0.06));
    (vis.auraRing.material as THREE.MeshBasicMaterial).opacity = enraged ? 0.72 : 0.48;
  }
  if (vis.phaseAura) {
    vis.phaseAura.visible = awakened && b.state !== 'dormant' && b.state !== 'dead';
    if (vis.phaseAura.visible) {
      const mat = vis.phaseAura.material as THREE.MeshBasicMaterial;
      mat.opacity = (enraged ? 0.3 : 0.17) + Math.sin(time * (enraged ? 7 : 4.5)) * 0.07 + burst * 0.45;
      vis.phaseAura.rotation.y = time * (enraged ? 1.6 : 0.9) + burst * 2.2;
      const s = (enraged ? 1.14 : 1.02) * (1 + burst * 0.55);
      vis.phaseAura.scale.set(s, ((vis.height || 4) / 2.6) * s, s);
    }
  }

  // Phase growth: bosses visibly swell as phases advance (cosmetic only;
  // server hitbox/position unchanged).
  if (vis.baseModelScale) {
    const growth = (enraged ? 1.09 : awakened ? 1.045 : 1) * (1 + burst * 0.1);
    const tx = vis.baseModelScale.x * growth;
    const tz = vis.baseModelScale.z * growth;
    vis.modelRoot.scale.x += (tx - vis.modelRoot.scale.x) * Math.min(1, dt * 2.5);
    vis.modelRoot.scale.z += (tz - vis.modelRoot.scale.z) * Math.min(1, dt * 2.5);
  }
  // Eye/glow escalation with phase.
  for (const mat of vis.glowMats || []) {
    const base = (mat.userData.baseEmissiveIntensity as number) || 1;
    mat.emissiveIntensity = Math.max(
      mat.emissiveIntensity,
      base * (enraged ? 2.1 : awakened ? 1.55 : 1)
    );
  }

  const speed = measureSpeed(vis, b.pos, dt);
  applyCombatPresentation(vis, b.state, b.stateTimer, b.hp, dt, time, {
    statusKind: strongestStatus(bx), telegraph: b.telegraph
  });

  const animKey: CreatureAnimKey =
    b.state === 'dead'
      ? 'dead'
      : b.state === 'staggered'
      ? 'staggered'
      : b.state === 'windup'
      ? 'windup'
      : b.state === 'attack'
      ? 'attack'
      : b.state === 'chase'
      ? 'chase'
      : 'idle';

  const nominal = bossDef(b.id as string).speed;
  const rate = THREE.MathUtils.clamp(speed / Math.max(0.8, nominal), 0.55, 1.5);
  transitionCreatureAnim(vis, animKey, dt, rate);
}
