import * as THREE from 'three';
import { BOSS_DEFS, ENEMY_DEFS } from '../../../shared/gameData';
import { BossId, BossState, EnemyState, EnemyType } from '../../../shared/types';
import { assetManager, ModelKey } from './assetLoader';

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
}

function tintModel(
  model: THREE.Object3D,
  primaryHex: string,
  emissiveHex: string,
  emissiveStrength = 0.5,
  opacity = 1.0
) {
  const prim = new THREE.Color(primaryHex);
  const em = new THREE.Color(emissiveHex);
  const cloned = new Map<THREE.Material, THREE.Material>();

  model.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (!m.isMesh) return;
    const convert = (orig: THREE.Material): THREE.Material => {
      if (cloned.has(orig)) return cloned.get(orig)!;
      const mat = orig.clone() as THREE.MeshStandardMaterial;
      const n = (mat.name || '').toLowerCase();
      if (n.includes('eye') || n.includes('glow') || n.includes('gold') || n.includes('material.001')) {
        mat.color.copy(em);
        mat.emissive.copy(em);
        mat.emissiveIntensity = emissiveStrength * 2.3;
      } else {
        mat.color.lerp(prim, 0.72);
        mat.emissive.copy(em);
        mat.emissiveIntensity = emissiveStrength * (opacity < 1 ? 0.65 : 0.14);
      }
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
        modelRoot.getObjectByName('MiddleHandR') ||
        modelRoot.getObjectByName('PalmR') ||
        modelRoot.getObjectByName('handslotr') ||
        modelRoot.getObjectByName('handr')
      : modelRoot.getObjectByName('HandL') ||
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

export function createEnemyVisual(type: EnemyType): CreatureVisual {
  const def = ENEMY_DEFS[type];
  const root = new THREE.Group();

  let modelKey: ModelKey = 'enemy_skel_war';
  let height = 1.95;
  let opacity = 1.0;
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
    opacity = 0.45;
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
  } else {
    modelKey = 'enemy_skel_war';
    height = 1.98;
  }

  const modelRoot = assetManager.spawnClone(modelKey, height);
  if (type === 'troll') {
    modelRoot.scale.x *= 1.25;
    modelRoot.scale.z *= 1.22;
  } else if (type === 'orc') {
    modelRoot.scale.x *= 1.12;
  }
  tintModel(
    modelRoot,
    def.color,
    def.accentColor,
    type === 'soul_wraith' || type === 'ghost' || type === 'cursed_knight' || type === 'shadow_wolf' ? 1.15 : 0.5,
    opacity
  );
  root.add(modelRoot);

  // Spectral glowing core on Soul Wraith
  let auraRing: THREE.Mesh | undefined;
  if (type === 'soul_wraith' || type === 'ghost') {
    auraRing = new THREE.Mesh(
      new THREE.RingGeometry(0.6, 0.88, 20),
      new THREE.MeshBasicMaterial({
        color: def.accentColor,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide
      })
    );
    auraRing.rotation.x = -Math.PI / 2;
    auraRing.position.y = 0.1;
    root.add(auraRing);
  }

  if (type === 'cursed_knight') {
    attachHandWeapon(modelRoot, 'wep_greatsword', 1.7);
  } else if (type === 'orc') {
    attachHandWeapon(modelRoot, 'wep_axe_double', 1.45, 'R');
    attachHandWeapon(modelRoot, 'wep_shield_iron', 0.85, 'L');
  } else if (type === 'troll') {
    attachHandWeapon(modelRoot, 'wep_club', 2.25, 'R');
  } else if (type === 'skeleton_warrior' || type === 'corrupted_soldier') {
    attachHandWeapon(modelRoot, 'wep_sword', 1.05);
  } else if (type === 'soul_wraith') {
    attachHandWeapon(modelRoot, 'wep_halberd', 1.75);
  }

  const asset = assetManager.getAsset(modelKey);
  const mixer = new THREE.AnimationMixer(modelRoot);
  const actions = buildCreatureActions(mixer, asset?.animations || [], animMap);

  const hpBarGrp = new THREE.Group();
  hpBarGrp.position.y = height + 0.45;
  const bg = new THREE.Mesh(
    new THREE.PlaneGeometry(1.15, 0.13),
    new THREE.MeshBasicMaterial({ color: 0x0b0b10, side: THREE.DoubleSide })
  );
  const hpFill = new THREE.Mesh(
    new THREE.PlaneGeometry(1.08, 0.08),
    new THREE.MeshBasicMaterial({ color: 0xdc2626, side: THREE.DoubleSide })
  );
  hpFill.position.z = 0.01;
  hpBarGrp.add(bg, hpFill);
  root.add(hpBarGrp);

  return { root, modelRoot, mixer, actions, currentAnim: 'idle', enemyType: type, auraRing, hpFill, hpBarGrp };
}

export function createBossVisual(id: BossId): CreatureVisual {
  const def = BOSS_DEFS[id];
  const root = new THREE.Group();

  let modelKey: ModelKey = 'char_q_knight';
  let height = 4.0;
  let mixer: THREE.AnimationMixer;
  let actions: Partial<Record<CreatureAnimKey, THREE.AnimationAction>>;

  if (id === 'hollow_beast') {
    modelKey = 'enemy_stag';
    height = 4.3;
    const modelRoot = assetManager.spawnClone(modelKey, height);
    tintModel(modelRoot, def.primaryColor, def.accentColor, 1.15);
    root.add(modelRoot);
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
    return finishBossVisual(root, modelRoot, mixer, actions, def.accentColor, height);
  }

  if (id === 'ashen_warden') {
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
  tintModel(modelRoot, def.primaryColor, def.accentColor, 1.15);
  root.add(modelRoot);

  if (id === 'ashen_warden') {
    attachHandWeapon(modelRoot, 'wep_greatsword', 3.4);
  } else if (id === 'fallen_king') {
    attachHandWeapon(modelRoot, 'wep_axe_double', 3.6);
  } else {
    attachHandWeapon(modelRoot, 'wep_halberd', 3.1);
  }

  mixer = new THREE.AnimationMixer(modelRoot);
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

  return finishBossVisual(root, modelRoot, mixer, actions, def.accentColor, height);
}

function finishBossVisual(
  root: THREE.Group,
  modelRoot: THREE.Group,
  mixer: THREE.AnimationMixer,
  actions: Partial<Record<CreatureAnimKey, THREE.AnimationAction>>,
  accentColor: string,
  height: number
): CreatureVisual {
  const halo = new THREE.Group();
  halo.position.y = height + 0.45;
  const crown = assetManager.spawnClone('prop_crown', 0.55);
  tintModel(crown, accentColor, accentColor, 1.4);
  halo.add(crown);
  root.add(halo);

  const auraRing = new THREE.Mesh(
    new THREE.RingGeometry(2.1, 2.55, 36),
    new THREE.MeshBasicMaterial({
      color: accentColor,
      transparent: true,
      opacity: 0.48,
      side: THREE.DoubleSide
    })
  );
  auraRing.rotation.x = -Math.PI / 2;
  auraRing.position.y = 0.08;
  root.add(auraRing);

  return { root, modelRoot, mixer, actions, currentAnim: 'idle', auraRing, halo };
}

function transitionCreatureAnim(vis: CreatureVisual, state: CreatureAnimKey, dt: number) {
  const next = vis.actions[state] ? state : 'idle';
  if (vis.currentAnim !== next) {
    const prevAct = vis.currentAnim ? vis.actions[vis.currentAnim] : undefined;
    const nextAct = vis.actions[next];
    if (nextAct) {
      nextAct.reset();
      nextAct.setEffectiveTimeScale(next === 'attack' ? 1.35 : 1.0);
      nextAct.play();
      if (prevAct && prevAct !== nextAct) {
        prevAct.crossFadeTo(nextAct, 0.16, true);
      }
      vis.currentAnim = next;
    }
  }
  vis.mixer.update(dt);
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
    vis.root.visible = false;
    return;
  }

  const distCam = Math.hypot(e.pos.x - cameraPos.x, e.pos.z - cameraPos.z);
  // Distance culling for mobile performance + ghost temporary invisibility
  const isInvisible = e.invisibleTimer > 0;
  vis.root.visible = distCam <= maxDrawDistance && !isInvisible;
  if (!vis.root.visible) return;

  const hoverOffset =
    e.type === 'soul_wraith' || e.type === 'ghost' ? 0.45 + Math.sin(time * 3.0 + e.pos.x) * 0.18 : 0;

  vis.root.position.set(e.pos.x, e.pos.y + hoverOffset, e.pos.z);
  vis.root.rotation.y = e.yaw;

  if (vis.auraRing) {
    vis.auraRing.rotation.z = time * 2.2;
  }

  if (vis.hpBarGrp && vis.hpFill) {
    vis.hpBarGrp.lookAt(cameraPos);
    const ratio = Math.max(0.001, e.hp / e.maxHp);
    vis.hpFill.scale.x = ratio;
    vis.hpFill.position.x = -(1 - ratio) * 0.54;
  }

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

  transitionCreatureAnim(vis, animKey, dt);
}

export function animateBossVisual(vis: CreatureVisual, b: BossState, time: number, dt: number) {
  if (b.defeated && b.stateTimer <= 0) {
    vis.root.visible = false;
    return;
  }
  vis.root.visible = true;
  vis.root.position.set(b.pos.x, b.pos.y, b.pos.z);
  vis.root.rotation.y = b.yaw;

  if (vis.halo) vis.halo.rotation.y = time * 1.4;
  if (vis.auraRing) {
    vis.auraRing.visible = b.phase >= 2 || b.state === 'windup' || b.state === 'intro';
    vis.auraRing.rotation.z = time * 1.8;
    vis.auraRing.scale.setScalar(1 + Math.sin(time * 4) * 0.08);
  }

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

  transitionCreatureAnim(vis, animKey, dt);
}
