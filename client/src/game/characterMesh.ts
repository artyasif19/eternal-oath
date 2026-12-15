import * as THREE from 'three';
import { ARMORS, WEAPONS } from '../../../shared/gameData';
import {
  AnimState,
  CharacterAppearance,
  HelmetId,
  ShieldId,
  WeaponId
} from '../../../shared/types';
import { assetManager, ModelKey } from './assetLoader';

export interface HumanoidRig {
  root: THREE.Group;
  modelRoot: THREE.Group;
  mixer: THREE.AnimationMixer;
  actions: Partial<Record<AnimState, THREE.AnimationAction>>;
  currentAnim: AnimState | null;
  rightHandBone: THREE.Object3D | null;
  leftHandBone: THREE.Object3D | null;
  headBone: THREE.Object3D | null;
  rightWeaponSlot: THREE.Group;
  leftWeaponSlot: THREE.Group;
  headSlot: THREE.Group;
  bondBubble: THREE.Mesh;
  slashArc: THREE.Mesh;
  currentWeaponId?: WeaponId;
  currentShieldId?: ShieldId;
  currentHelmetId?: HelmetId;
}

function selectCharacterModelKey(appearance: CharacterAppearance): ModelKey {
  if (appearance.gender === 'female') {
    if (appearance.classId === 'mage') return 'char_q_woman_witch';
    if (appearance.classId === 'knight') return 'char_q_woman_soldier';
    return 'char_q_woman_med';
  }
  // Male Protagonists: King model brings sculpted beard & regal cloak;
  // Adventurer exposes detailed hair, eyes, and face cleanly for Knight/Mage/Assassin
  if (appearance.classId === 'warrior' || (appearance.facialHair && appearance.facialHair > 0)) {
    return 'char_q_man_king';
  }
  return 'char_q_man_adv';
}

function applyAppearanceToMaterials(model: THREE.Object3D, appearance: CharacterAppearance) {
  const armor = ARMORS[appearance.armorPreset] || ARMORS.oathkeeper;
  const skinCol = new THREE.Color(appearance.skinTone);
  const hairCol = new THREE.Color(appearance.hairColor);
  const primaryCol = new THREE.Color(armor.primaryColor);
  const trimCol = new THREE.Color(armor.trimColor);
  const cloakCol = new THREE.Color(armor.cloakColor);
  const eyeHex = appearance.eyeColor || (appearance.facePreset === 2 ? '#67e8f9' : appearance.facePreset === 3 ? '#fbbf24' : '#38bdf8');

  const clonedMats = new Map<THREE.Material, THREE.Material>();

  model.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;

    const handleMat = (orig: THREE.Material): THREE.Material => {
      if (clonedMats.has(orig)) return clonedMats.get(orig)!;
      const m = orig.clone() as THREE.MeshStandardMaterial;
      const n = (m.name || '').toLowerCase();

      if (n.includes('skin')) {
        m.color.copy(skinCol);
        m.roughness = 0.65;
      } else if (n.includes('hair') || n.includes('eyebrow') || n.includes('beard')) {
        m.color.copy(hairCol);
        m.roughness = 0.72;
      } else if (n.includes('eye')) {
        m.color.set(eyeHex);
        if (appearance.facePreset >= 2) {
          m.emissive.set(eyeHex);
          m.emissiveIntensity = 0.85;
        }
      } else if (n.includes('gold') || n.includes('yellow')) {
        m.color.copy(trimCol);
        m.metalness = 0.82;
        m.roughness = 0.28;
      } else if (
        n.includes('armor') ||
        n.includes('metal') ||
        n.includes('blue') ||
        n.includes('green') ||
        n.includes('purple')
      ) {
        m.color.copy(primaryCol);
        m.metalness = armor.metalness * 0.85;
        m.roughness = 0.4;
      } else if (n.includes('brown') || n.includes('beige') || n.includes('black') || n.includes('grey')) {
        m.color.copy(cloakCol).lerp(primaryCol, 0.35);
        m.roughness = 0.76;
      }

      clonedMats.set(orig, m);
      return m;
    };

    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map(handleMat);
    } else if (mesh.material) {
      mesh.material = handleMat(mesh.material);
    }
  });
}

function attachModelToBone(
  slot: THREE.Group,
  key: ModelKey,
  targetMeters: number,
  rotEuler: THREE.Euler,
  offset: THREE.Vector3
) {
  while (slot.children.length > 0) {
    slot.remove(slot.children[0]);
  }
  const child = assetManager.spawnClone(key);
  const asset = assetManager.getAsset(key);
  const rawH = asset ? Math.max(0.1, asset.rawSize.y) : 1;

  slot.updateMatrixWorld(true);
  const boneWorldScale = new THREE.Vector3();
  slot.getWorldScale(boneWorldScale);
  const invBone = boneWorldScale.x > 0.001 ? 1 / boneWorldScale.x : 1;

  const s = (targetMeters / rawH) * invBone;
  child.scale.setScalar(s);
  child.rotation.copy(rotEuler);
  child.position.copy(offset).multiplyScalar(invBone);
  slot.add(child);
}

export function createCharacterRig(appearance: CharacterAppearance): HumanoidRig {
  const root = new THREE.Group();
  const modelKey = selectCharacterModelKey(appearance);
  const baseH = appearance.gender === 'female' ? 1.82 : 1.92;
  const modelRoot = assetManager.spawnClone(modelKey, baseH);

  // Body build proportions
  const build = appearance.bodyBuild || 'balanced';
  if (build === 'slender') {
    modelRoot.scale.x *= 0.9;
    modelRoot.scale.z *= 0.9;
  } else if (build === 'broad') {
    modelRoot.scale.x *= 1.14;
    modelRoot.scale.z *= 1.1;
  }

  applyAppearanceToMaterials(modelRoot, appearance);
  root.add(modelRoot);

  const rightHandBone =
    modelRoot.getObjectByName('HandR') ||
    modelRoot.getObjectByName('MiddleHandR') ||
    modelRoot.getObjectByName('PalmR') ||
    null;
  const leftHandBone =
    modelRoot.getObjectByName('HandL') ||
    modelRoot.getObjectByName('MiddleHandL') ||
    modelRoot.getObjectByName('PalmL') ||
    null;
  const headBone = modelRoot.getObjectByName('Head') || null;

  const rightWeaponSlot = new THREE.Group();
  const leftWeaponSlot = new THREE.Group();
  const headSlot = new THREE.Group();
  if (rightHandBone) rightHandBone.add(rightWeaponSlot);
  if (leftHandBone) leftHandBone.add(leftWeaponSlot);
  if (headBone) headBone.add(headSlot);

  const mixer = new THREE.AnimationMixer(modelRoot);
  const clips = assetManager.getRetargetedHumanClips(modelKey);
  const actions: Partial<Record<AnimState, THREE.AnimationAction>> = {};
  const oneShotStates = new Set<AnimState>([
    'attack1',
    'attack2',
    'attack3',
    'heavy',
    'charged',
    'special',
    'parry',
    'dodge',
    'jump',
    'cast',
    'hit',
    'dead'
  ]);

  for (const [stateKey, clip] of Object.entries(clips) as Array<[AnimState, THREE.AnimationClip | undefined]>) {
    if (!clip) continue;
    const action = mixer.clipAction(clip);
    if (oneShotStates.has(stateKey)) {
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = stateKey === 'dead';
    } else {
      action.setLoop(THREE.LoopRepeat, Infinity);
    }
    actions[stateKey] = action;
  }

  actions.idle?.play();

  const bondBubble = new THREE.Mesh(
    new THREE.SphereGeometry(1.22, 24, 18),
    new THREE.MeshStandardMaterial({
      color: '#e879f9',
      emissive: '#c026d3',
      emissiveIntensity: 0.9,
      transparent: true,
      opacity: 0.22,
      wireframe: true
    })
  );
  bondBubble.position.y = 1.05;
  bondBubble.visible = false;
  root.add(bondBubble);

  const slashArc = new THREE.Mesh(
    new THREE.RingGeometry(0.95, 1.9, 24, 1, -Math.PI * 0.45, Math.PI * 0.9),
    new THREE.MeshBasicMaterial({
      color: '#d9e7ff',
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false
    })
  );
  slashArc.rotation.x = Math.PI / 2;
  slashArc.position.y = 1.15;
  slashArc.visible = false;
  root.add(slashArc);

  return {
    root,
    modelRoot,
    mixer,
    actions,
    currentAnim: 'idle',
    rightHandBone,
    leftHandBone,
    headBone,
    rightWeaponSlot,
    leftWeaponSlot,
    headSlot,
    bondBubble,
    slashArc
  };
}

export function equipRigGear(
  rig: HumanoidRig,
  weaponId: WeaponId,
  shieldId: ShieldId = 'none',
  helmetId: HelmetId = 'none'
) {
  const weaponChanged = rig.currentWeaponId !== weaponId;
  const shieldChanged = rig.currentShieldId !== shieldId;
  const helmetChanged = rig.currentHelmetId !== helmetId;

  if (weaponChanged || shieldChanged) {
    rig.currentWeaponId = weaponId;
    rig.currentShieldId = shieldId;

    while (rig.leftWeaponSlot.children.length > 0) {
      rig.leftWeaponSlot.remove(rig.leftWeaponSlot.children[0]);
    }

    const forwardRot = new THREE.Euler(Math.PI / 2, 0, 0);
    const wepOffset = new THREE.Vector3(0, 0.05, 0);

    if (weaponId === 'longsword') {
      attachModelToBone(rig.rightWeaponSlot, 'wep_sword', 1.15, forwardRot, wepOffset);
    } else if (weaponId === 'katana') {
      attachModelToBone(rig.rightWeaponSlot, 'wep_katana', 1.25, forwardRot, wepOffset);
    } else if (weaponId === 'greatsword') {
      attachModelToBone(rig.rightWeaponSlot, 'wep_greatsword', 1.6, forwardRot, wepOffset);
    } else if (weaponId === 'spear') {
      attachModelToBone(rig.rightWeaponSlot, 'wep_halberd', 1.95, forwardRot, wepOffset);
    } else if (weaponId === 'twin_daggers') {
      attachModelToBone(rig.rightWeaponSlot, 'wep_dagger', 0.62, forwardRot, wepOffset);
      attachModelToBone(rig.leftWeaponSlot, 'wep_dagger', 0.62, forwardRot, wepOffset);
    } else if (weaponId === 'war_axe') {
      attachModelToBone(rig.rightWeaponSlot, 'wep_axe_double', 1.32, forwardRot, wepOffset);
    } else if (weaponId === 'abyssal_halberd') {
      attachModelToBone(rig.rightWeaponSlot, 'wep_halberd', 2.05, forwardRot, wepOffset);
    } else if (weaponId === 'moonlit_blade') {
      attachModelToBone(rig.rightWeaponSlot, 'wep_moon_sword', 1.28, forwardRot, wepOffset);
    } else if (weaponId === 'sunfire_staff') {
      attachModelToBone(rig.rightWeaponSlot, 'wep_halberd', 1.65, forwardRot, wepOffset);
    } else {
      attachModelToBone(rig.rightWeaponSlot, 'wep_halberd', 1.55, forwardRot, wepOffset);
    }

    // Attach equipped Shield (unless dual-wielding daggers or 2H heavy)
    if (weaponId !== 'twin_daggers' && shieldId !== 'none') {
      const shKey: ModelKey =
        shieldId === 'wooden_shield'
          ? 'wep_shield_wood'
          : shieldId === 'iron_shield'
          ? 'wep_shield_iron'
          : shieldId === 'tower_shield'
          ? 'wep_shield_tower'
          : 'wep_shield';
      const shSize = shieldId === 'tower_shield' ? 0.92 : 0.72;
      attachModelToBone(
        rig.leftWeaponSlot,
        shKey,
        shSize,
        new THREE.Euler(0, Math.PI / 2, 0),
        new THREE.Vector3(0.06, 0, 0)
      );
    }

    const slashMat = rig.slashArc.material as THREE.MeshBasicMaterial;
    slashMat.color.set(WEAPONS[weaponId].trailColor);
  }

  if (helmetChanged) {
    rig.currentHelmetId = helmetId;
    while (rig.headSlot.children.length > 0) {
      rig.headSlot.remove(rig.headSlot.children[0]);
    }
    if (helmetId === 'iron_helm') {
      attachModelToBone(rig.headSlot, 'wep_helmet_1', 0.36, new THREE.Euler(0, 0, 0), new THREE.Vector3(0, 0.14, 0));
    } else if (helmetId === 'knight_helm') {
      attachModelToBone(rig.headSlot, 'wep_helmet_2', 0.42, new THREE.Euler(0, 0, 0), new THREE.Vector3(0, 0.15, 0));
    } else if (helmetId === 'royal_crown') {
      attachModelToBone(rig.headSlot, 'prop_crown', 0.18, new THREE.Euler(0, 0, 0), new THREE.Vector3(0, 0.28, 0));
    }
  }
}

// Keep backward-compatible helper name too
export function equipRigWeapon(rig: HumanoidRig, weaponId: WeaponId) {
  equipRigGear(rig, weaponId, rig.currentShieldId || 'none', rig.currentHelmetId || 'none');
}

export function updateHumanoidAnimation(
  rig: HumanoidRig,
  animState: AnimState,
  dt: number,
  animTimer: number
) {
  const nextState: AnimState = rig.actions[animState] ? animState : 'idle';
  if (rig.currentAnim !== nextState) {
    const prevAction = rig.currentAnim ? rig.actions[rig.currentAnim] : undefined;
    const nextAction = rig.actions[nextState];
    if (nextAction) {
      nextAction.reset();
      if (nextState === 'sprint') nextAction.setEffectiveTimeScale(1.25);
      else if (nextState === 'attack1' || nextState === 'attack2' || nextState === 'attack3')
        nextAction.setEffectiveTimeScale(1.65);
      else if (nextState === 'heavy' || nextState === 'charged' || nextState === 'special')
        nextAction.setEffectiveTimeScale(1.35);
      else if (nextState === 'dodge') nextAction.setEffectiveTimeScale(1.45);
      else nextAction.setEffectiveTimeScale(1.0);

      nextAction.play();
      if (prevAction && prevAction !== nextAction) {
        prevAction.crossFadeTo(nextAction, 0.14, true);
      }
      rig.currentAnim = nextState;
    }
  }

  rig.mixer.update(dt);

  const isAttack =
    animState === 'attack1' ||
    animState === 'attack2' ||
    animState === 'attack3' ||
    animState === 'heavy' ||
    animState === 'charged' ||
    animState === 'special';
  if (isAttack && animTimer > 0.05) {
    rig.slashArc.visible = true;
    rig.slashArc.rotation.z = (0.45 - animTimer) * 5.6;
    (rig.slashArc.material as THREE.MeshBasicMaterial).opacity = Math.min(0.88, animTimer * 2.2);
  } else {
    rig.slashArc.visible = false;
  }
}
