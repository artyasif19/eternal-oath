import * as THREE from 'three';
import { ARMORS, WEAPONS } from '../../../shared/gameData';
import { AnimState, CharacterAppearance, WeaponId } from '../../../shared/types';
import { assetManager, ModelKey } from './assetLoader';

export interface HumanoidRig {
  root: THREE.Group;
  modelRoot: THREE.Group;
  mixer: THREE.AnimationMixer;
  actions: Partial<Record<AnimState, THREE.AnimationAction>>;
  currentAnim: AnimState | null;
  rightHandBone: THREE.Object3D | null;
  leftHandBone: THREE.Object3D | null;
  rightWeaponSlot: THREE.Group;
  leftWeaponSlot: THREE.Group;
  bondBubble: THREE.Mesh;
  slashArc: THREE.Mesh;
  currentWeaponId?: WeaponId;
}

function selectCharacterModelKey(appearance: CharacterAppearance): ModelKey {
  if (appearance.gender === 'female') {
    if (appearance.classId === 'mage') return 'char_q_woman_witch';
    if (appearance.classId === 'knight') return 'char_q_woman_soldier';
    return 'char_q_woman_med';
  }
  // Male Protagonists
  if (appearance.classId === 'knight') return 'char_q_knight';
  if (appearance.classId === 'warrior') return 'char_q_man_king';
  return 'char_q_man_adv';
}

function applyAppearanceToMaterials(model: THREE.Object3D, appearance: CharacterAppearance) {
  const armor = ARMORS[appearance.armorPreset] || ARMORS.oathkeeper;
  const skinCol = new THREE.Color(appearance.skinTone);
  const hairCol = new THREE.Color(appearance.hairColor);
  const primaryCol = new THREE.Color(armor.primaryColor);
  const trimCol = new THREE.Color(armor.trimColor);
  const cloakCol = new THREE.Color(armor.cloakColor);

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
        m.roughness = 0.68;
      } else if (n.includes('hair') || n.includes('eyebrow')) {
        m.color.copy(hairCol);
        m.roughness = 0.72;
      } else if (n.includes('eye')) {
        if (appearance.facePreset === 2) {
          m.color.set('#67e8f9');
          m.emissive.set('#22d3ee');
          m.emissiveIntensity = 0.9;
        } else if (appearance.facePreset === 3) {
          m.color.set('#fbbf24');
          m.emissive.set('#f59e0b');
          m.emissiveIntensity = 0.6;
        }
      } else if (n.includes('gold') || n.includes('yellow')) {
        m.color.copy(trimCol);
        m.metalness = 0.78;
        m.roughness = 0.3;
      } else if (n.includes('armor') || n.includes('metal') || n.includes('blue') || n.includes('green') || n.includes('purple')) {
        m.color.copy(primaryCol);
        m.metalness = armor.metalness * 0.85;
        m.roughness = 0.42;
      } else if (n.includes('brown') || n.includes('beige') || n.includes('black') || n.includes('grey')) {
        m.color.copy(cloakCol).lerp(primaryCol, 0.35);
        m.roughness = 0.78;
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

function attachWeaponModel(slot: THREE.Group, wepKey: ModelKey, targetMeters: number, rotEuler: THREE.Euler, offset: THREE.Vector3) {
  while (slot.children.length > 0) {
    slot.remove(slot.children[0]);
  }
  const wep = assetManager.spawnClone(wepKey);
  const asset = assetManager.getAsset(wepKey);
  const rawH = asset ? Math.max(0.1, asset.rawSize.y) : 1;

  // Compensate for parent bone's world scale (Quaternius armatures use 100x node scale)
  slot.updateMatrixWorld(true);
  const boneWorldScale = new THREE.Vector3();
  slot.getWorldScale(boneWorldScale);
  const invBone = boneWorldScale.x > 0.001 ? 1 / boneWorldScale.x : 1;

  const s = (targetMeters / rawH) * invBone;
  wep.scale.setScalar(s);
  wep.rotation.copy(rotEuler);
  wep.position.copy(offset).multiplyScalar(invBone);
  slot.add(wep);
}

export function createCharacterRig(appearance: CharacterAppearance): HumanoidRig {
  const root = new THREE.Group();
  const modelKey = selectCharacterModelKey(appearance);
  const targetHeight = appearance.gender === 'female' ? 1.82 : 1.92;
  const modelRoot = assetManager.spawnClone(modelKey, targetHeight);
  applyAppearanceToMaterials(modelRoot, appearance);
  root.add(modelRoot);

  // Locate hand bones on the cloned skeleton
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

  const rightWeaponSlot = new THREE.Group();
  const leftWeaponSlot = new THREE.Group();
  if (rightHandBone) rightHandBone.add(rightWeaponSlot);
  if (leftHandBone) leftHandBone.add(leftWeaponSlot);

  // Build AnimationMixer & cross-fade actions
  const mixer = new THREE.AnimationMixer(modelRoot);
  const clips = assetManager.getRetargetedHumanClips(modelKey);
  const actions: Partial<Record<AnimState, THREE.AnimationAction>> = {};
  const oneShotStates = new Set<AnimState>([
    'attack1',
    'attack2',
    'attack3',
    'heavy',
    'special',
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

  // Start in idle
  if (actions.idle) {
    actions.idle.play();
  }

  // Eternal Bond aura shield sphere (transparent magical FX)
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

  // Sword slash energy arc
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
    rightWeaponSlot,
    leftWeaponSlot,
    bondBubble,
    slashArc
  };
}

export function equipRigWeapon(rig: HumanoidRig, weaponId: WeaponId) {
  if (rig.currentWeaponId === weaponId) return;
  rig.currentWeaponId = weaponId;

  while (rig.leftWeaponSlot.children.length > 0) {
    rig.leftWeaponSlot.remove(rig.leftWeaponSlot.children[0]);
  }

  const forwardRot = new THREE.Euler(Math.PI / 2, 0, 0);
  const wepOffset = new THREE.Vector3(0, 0.05, 0);

  if (weaponId === 'longsword') {
    attachWeaponModel(rig.rightWeaponSlot, 'wep_sword', 1.15, forwardRot, wepOffset);
    attachWeaponModel(rig.leftWeaponSlot, 'wep_shield', 0.72, new THREE.Euler(0, Math.PI / 2, 0), new THREE.Vector3(0.06, 0, 0));
  } else if (weaponId === 'greatsword') {
    attachWeaponModel(rig.rightWeaponSlot, 'wep_greatsword', 1.55, forwardRot, wepOffset);
  } else if (weaponId === 'twin_daggers') {
    attachWeaponModel(rig.rightWeaponSlot, 'wep_dagger', 0.62, forwardRot, wepOffset);
    attachWeaponModel(rig.leftWeaponSlot, 'wep_dagger', 0.62, forwardRot, wepOffset);
  } else if (weaponId === 'abyssal_halberd') {
    attachWeaponModel(rig.rightWeaponSlot, 'wep_halberd', 1.95, forwardRot, wepOffset);
  } else if (weaponId === 'moonlit_blade') {
    attachWeaponModel(rig.rightWeaponSlot, 'wep_moon_sword', 1.28, forwardRot, wepOffset);
    attachWeaponModel(rig.leftWeaponSlot, 'wep_shield', 0.68, new THREE.Euler(0, Math.PI / 2, 0), new THREE.Vector3(0.06, 0, 0));
  } else if (weaponId === 'sunfire_staff') {
    attachWeaponModel(rig.rightWeaponSlot, 'wep_halberd', 1.65, forwardRot, wepOffset);
  } else {
    // magic_staff
    attachWeaponModel(rig.rightWeaponSlot, 'wep_halberd', 1.55, forwardRot, wepOffset);
  }

  const slashMat = rig.slashArc.material as THREE.MeshBasicMaterial;
  slashMat.color.set(WEAPONS[weaponId].trailColor);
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
      else if (nextState === 'attack1' || nextState === 'attack2' || nextState === 'attack3') nextAction.setEffectiveTimeScale(1.65);
      else if (nextState === 'heavy' || nextState === 'special') nextAction.setEffectiveTimeScale(1.3);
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

  // Sword slash arc VFX during attack windows
  const isAttack =
    animState === 'attack1' ||
    animState === 'attack2' ||
    animState === 'attack3' ||
    animState === 'heavy' ||
    animState === 'special';
  if (isAttack && animTimer > 0.05) {
    rig.slashArc.visible = true;
    rig.slashArc.rotation.z = (0.45 - animTimer) * 5.2;
    (rig.slashArc.material as THREE.MeshBasicMaterial).opacity = Math.min(0.85, animTimer * 2.2);
  } else {
    rig.slashArc.visible = false;
  }
}
