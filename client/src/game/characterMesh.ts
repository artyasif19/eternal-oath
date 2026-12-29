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

/**
 * Character presentation: rigs, appearance (hair/outfit/cloak/accessory),
 * gear attachment and animation blending.
 *
 * Model reality (verified by inspecting the bundled GLBs): every player
 * model is a single skinned body split into Body/Head/Legs/Feet meshes.
 * There is NO separate hair mesh to swap — hair is one material primitive
 * inside the Head mesh (Hair / Hair_Black / Hair_Brown / Hair_White, or
 * White+DarkBrown on q_woman_med). The 12 hairstyles are therefore built
 * as genuinely different silhouettes from attachment geometry (locks,
 * braids, buns, shells, fins, curls…) anchored to the Head bone and
 * tinted with the chosen hair colour, over the model's base hair cap.
 * Style 7 (Shaved Sides) is the one material-led variant: the base cap
 * is blended toward the skin tone so it reads as a close crop, plus a
 * short top strip.
 */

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
  /** v3: emblem currently decaled on shield/sword (see equipRigGear). */
  currentEmblemId?: string;
  classId?: string;
  /** Flask prop shown while animState==='drink'. */
  flaskProp?: THREE.Group;
  /** Translucent shell tinted by status effect / exhaustion. */
  statusShell?: THREE.Mesh;
  /** Model materials with rest colours, for status/exhausted tinting. */
  tintMats?: Array<{ mat: THREE.MeshStandardMaterial; color: number; emissive: number; emissiveIntensity: number }>;
  /** Smoothed procedural pose offsets (combo/dodge/drink/flinch). */
  poseYaw?: number;
  poseRoll?: number;
  // --- additive presentation state (optional; older callers ignore) ---
  /** Second, delayed weapon-trail arc for combo/heavy swings. */
  trailArc?: THREE.Mesh;
  /** Translucent shell shown while server i-frames are active. */
  iframeShell?: THREE.Mesh;
  /** Ring flashed during the parry window / on guard. */
  guardRing?: THREE.Mesh;
  /** Procedural cloak (present when a cloak colour is chosen). */
  cloakMesh?: THREE.Object3D;
  /** Smoothed procedural lean, radians. */
  leanX?: number;
  leanZ?: number;
  /** Accumulated rig clock for sway/idle motion. */
  animClock?: number;
  /** Rest-pose modelRoot scale, for squash/stretch reactions. */
  baseModelScale?: THREE.Vector3;
}

export interface HumanoidAnimOptions {
  /** Actual ground speed in m/s (measured from rig motion). Matches
   *  locomotion clip rate to velocity so feet do not slide. */
  speed?: number;
  /** Desired forward lean in radians (+ = into the run / uphill). */
  leanForward?: number;
  /** Desired side lean in radians (+ = lean to character's left). */
  leanSide?: number;
  /** 0..1 guard/parry-window flash strength. */
  guardFlash?: number;
  /** 0..1 i-frame shell strength (server iFrames or predicted dodge). */
  iframeStrength?: number;
  /** v3: server exhausted flag (0 stamina until 30%): grey desaturate + droop. */
  exhausted?: boolean;
  /** v3: strongest active status effect kind, for body tint. */
  statusKind?: 'burn' | 'frost' | 'poison' | null;
}

type ExtendedAppearance = CharacterAppearance & {
  cloakColor?: string;
  outfitColor?: string;
  accessory?: number;
};

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
function safeColor(value: unknown, fallback: string): THREE.Color {
  return new THREE.Color(typeof value === 'string' && HEX_RE.test(value) ? value : fallback);
}

function selectCharacterModelKey(appearance: CharacterAppearance): ModelKey {
  if (appearance.gender === 'female') {
    if (appearance.classId === 'mage') return 'char_q_woman_witch';
    if (appearance.classId === 'knight') return 'char_q_woman_soldier';
    return 'char_q_woman_med';
  }
  // Male: King model brings a sculpted beard & regal cloak, so it is used
  // ONLY when facial hair is actually chosen. (Bug fix v3: warriors with
  // facialHair 0 = Clean Shaven were forced onto the bearded King model.)
  if (appearance.facialHair && appearance.facialHair > 0) {
    return 'char_q_man_king';
  }
  return 'char_q_man_adv';
}

/**
 * Tint the model's material primitives from the appearance. Classification
 * is per-mesh because material names repeat with different meanings
 * (e.g. "Brown" is eyes on the head mesh but leather on the legs;
 * "White"/"DarkBrown" are hair on q_woman_med's head).
 */
function applyAppearanceToMaterials(model: THREE.Object3D, appearance: ExtendedAppearance) {
  const armor = ARMORS[appearance.armorPreset] || ARMORS.oathkeeper;
  const skinCol = safeColor(appearance.skinTone, '#e2b698');
  const hairCol = safeColor(appearance.hairColor, '#18181f');
  const outfitCol = safeColor(appearance.outfitColor, armor.primaryColor);
  const hasOutfit = typeof appearance.outfitColor === 'string' && HEX_RE.test(appearance.outfitColor);
  const trimCol = new THREE.Color(armor.trimColor);
  const cloakCol = safeColor(appearance.cloakColor, armor.cloakColor);
  const eyeHex =
    appearance.eyeColor ||
    (appearance.facePreset === 2 ? '#67e8f9' : appearance.facePreset === 3 ? '#fbbf24' : '#38bdf8');
  const hairStyle = Math.max(0, Math.min(15, Math.floor(appearance.hairStyle || 0)));

  const clonedMats = new Map<string, THREE.Material>();

  model.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const meshName = (mesh.name || '').toLowerCase();
    const isHead = meshName.includes('head');

    const handleMat = (orig: THREE.Material): THREE.Material => {
      const n = (orig.name || '').toLowerCase();
      // Category decides the clone so the same source material can be
      // hair on the head and leather on the legs.
      let cat = 'other';
      if (n.includes('skin')) cat = 'skin';
      else if (n.includes('hair') || n.includes('eyebrow') || n.includes('beard')) cat = 'hair';
      else if (isHead && (n === 'white' || n === 'darkbrown')) cat = 'hair';
      else if (n.includes('eye')) cat = 'eye';
      else if (isHead && (n === 'brown' || n === 'black')) cat = 'eye'; // female eye/brow primitive
      else if (n.includes('gold') || n.includes('yellow')) cat = 'trim';
      else if (n.includes('armor') || n.includes('metal')) cat = 'armor';
      else if (
        n.includes('green') || n.includes('purple') || n.includes('blue') ||
        n.includes('swat') || n === 'white'
      ) cat = 'outfit';
      else if (
        n.includes('brown') || n.includes('beige') || n.includes('black') ||
        n.includes('grey') || n.includes('gray')
      ) cat = 'cloak';

      const key = `${cat}|${orig.uuid}`;
      const cached = clonedMats.get(key);
      if (cached) return cached;
      const m = orig.clone() as THREE.MeshStandardMaterial;

      if (cat === 'skin') {
        m.color.copy(skinCol);
        m.roughness = 0.62;
        m.metalness = 0;
      } else if (cat === 'hair') {
        m.color.copy(hairCol);
        // Clean Shaven (facialHair 0): any baked beard primitive reads as skin.
        if (n.includes('beard') && !(appearance.facialHair && appearance.facialHair > 0)) {
          m.color.copy(skinCol);
        }
        // Shaved Sides: blend the cap toward skin so it reads as stubble.
        if (hairStyle === 7) m.color.lerp(skinCol, 0.5);
        // Modelled GLB hair (12-15) has a brown texture tinted toward the
        // chosen colour; match the base cap to it so no dark halo shows.
        if (hairStyle >= 12) m.color.lerp(new THREE.Color('#7a4a38'), 0.65);
        m.roughness = hairStyle === 7 ? 0.95 : 0.68;
        m.metalness = 0;
      } else if (cat === 'eye') {
        m.color.set(eyeHex);
        m.roughness = 0.25;
        if (appearance.facePreset >= 2) {
          m.emissive.set(eyeHex);
          m.emissiveIntensity = 0.85;
        } else {
          // Slight glow keeps the chosen eye colour readable in game light.
          m.emissive.set(eyeHex);
          m.emissiveIntensity = 0.28;
        }
      } else if (cat === 'trim') {
        m.color.copy(trimCol);
        m.metalness = 0.82;
        m.roughness = 0.28;
      } else if (cat === 'armor') {
        // Plate follows the outfit tint (darkened) when one is chosen,
        // otherwise the armour preset's primary colour.
        m.color.copy(outfitCol);
        if (hasOutfit) m.color.multiplyScalar(0.82);
        m.metalness = Math.max(0.35, armor.metalness * 0.85);
        m.roughness = 0.38;
      } else if (cat === 'outfit') {
        m.color.copy(outfitCol);
        if (n.includes('light')) m.color.lerp(new THREE.Color('#ffffff'), 0.22);
        m.metalness = armor.metalness * 0.3;
        m.roughness = 0.72;
      } else if (cat === 'cloak') {
        // Leather / cloak cloth takes the chosen cloak colour.
        m.color.copy(cloakCol).lerp(outfitCol, 0.22);
        m.metalness = 0.05;
        m.roughness = 0.82;
      }

      clonedMats.set(key, m);
      return m;
    };

    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map(handleMat);
    } else if (mesh.material) {
      mesh.material = handleMat(mesh.material);
    }
  });
}

/* ------------------------------------------------------------------ */
/* Procedural attachments (hair / accessory / cloak / beard)           */
/* ------------------------------------------------------------------ */

// Shared unit geometries — scaled per part, never allocated per rig.
const GEO_SPHERE = new THREE.SphereGeometry(0.5, 14, 10);
const GEO_CONE = new THREE.ConeGeometry(0.5, 1, 10);
const GEO_BOX = new THREE.BoxGeometry(1, 1, 1);
const GEO_CAPSULE = new THREE.CapsuleGeometry(0.5, 1, 4, 10);
const GEO_TORUS = new THREE.TorusGeometry(0.5, 0.09, 8, 20);

interface PartSpec {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
  pos: [number, number, number];
  scale: [number, number, number];
  rot?: [number, number, number];
}

function addParts(parent: THREE.Group, parts: PartSpec[]) {
  for (const p of parts) {
    const mesh = new THREE.Mesh(p.geo, p.mat);
    mesh.position.set(p.pos[0], p.pos[1], p.pos[2]);
    mesh.scale.set(p.scale[0], p.scale[1], p.scale[2]);
    if (p.rot) mesh.rotation.set(p.rot[0], p.rot[1], p.rot[2]);
    mesh.castShadow = true;
    parent.add(mesh);
  }
}

/**
 * Create a group parented to `bone` whose local axes match the model
 * (x = character's left, y = up, z = forward) at rest pose and whose
 * units are metres, regardless of the bone's world scale/orientation.
 * `worldPos` is where the group origin sits at rest.
 */
function alignedBoneGroup(
  bone: THREE.Object3D | null,
  modelRoot: THREE.Group,
  worldPos: THREE.Vector3
): THREE.Group {
  const group = new THREE.Group();
  modelRoot.updateMatrixWorld(true);
  if (!bone) {
    group.position.copy(modelRoot.worldToLocal(worldPos.clone()));
    const s = new THREE.Vector3();
    modelRoot.getWorldScale(s);
    group.scale.setScalar(s.x > 0.001 ? 1 / s.x : 1);
    modelRoot.add(group);
    return group;
  }
  bone.updateMatrixWorld(true);
  const boneQuat = new THREE.Quaternion();
  bone.getWorldQuaternion(boneQuat);
  const modelQuat = new THREE.Quaternion();
  modelRoot.getWorldQuaternion(modelQuat);
  group.quaternion.copy(boneQuat.invert().multiply(modelQuat));
  const boneScale = new THREE.Vector3();
  bone.getWorldScale(boneScale);
  group.scale.setScalar(boneScale.x > 0.001 ? 1 / boneScale.x : 1);
  group.position.copy(bone.worldToLocal(worldPos.clone()));
  bone.add(group);
  return group;
}

interface HeadMetrics {
  center: THREE.Vector3;
  size: THREE.Vector3;
}

function measureHead(modelRoot: THREE.Group, baseH: number): HeadMetrics {
  modelRoot.updateMatrixWorld(true);
  let headMesh: THREE.Object3D | null = null;
  modelRoot.traverse((o) => {
    if (!headMesh && (o as THREE.Mesh).isMesh && o.name.toLowerCase().includes('head')) {
      headMesh = o;
    }
  });
  if (headMesh) {
    const box = new THREE.Box3().setFromObject(headMesh);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    // Sanity-clamp: skinned bounds can include stray bind-pose verts.
    if (size.y > 0.12 && size.y < baseH * 0.45 && size.x > 0.08 && size.x < 0.7) {
      return { center, size };
    }
  }
  const k = baseH / 1.9;
  return {
    center: new THREE.Vector3(0, baseH * 0.875, 0),
    size: new THREE.Vector3(0.27 * k, 0.36 * k, 0.29 * k)
  };
}

/**
 * The 12 hairstyles. Coordinates are metres relative to head centre
 * (+z forward). `w/h/d` are the measured head size so styles fit both
 * the male and female models.
 */
function buildHairStyle(
  style: number,
  hairMat: THREE.Material,
  trimMat: THREE.Material,
  size: THREE.Vector3
): PartSpec[] {
  const w = size.x;
  const h = size.y;
  const d = size.z;
  const top = h * 0.46;
  const back = -d * 0.42;
  const side = w * 0.5;
  const S = GEO_SPHERE, C = GEO_CONE, B = GEO_BOX, CAP = GEO_CAPSULE, T = GEO_TORUS;
  const parts: PartSpec[] = [];

  switch (style) {
    case 1: // Flowing Locks — long back fall + side locks
      parts.push(
        // Scalp cap so the crown is not bald between the side locks (QA fix).
        { geo: S, mat: hairMat, pos: [0, top + 0.01, -d * 0.22], scale: [w * 1.05, h * 0.62, d * 1.0] },
        { geo: CAP, mat: hairMat, pos: [0, -h * 0.85, back - 0.03], scale: [w * 0.85, h * 1.55, d * 0.42], rot: [0.1, 0, 0] },
        { geo: CAP, mat: hairMat, pos: [-side - 0.015, -h * 0.55, -0.02], scale: [0.075, h * 0.95, 0.1] },
        { geo: CAP, mat: hairMat, pos: [side + 0.015, -h * 0.55, -0.02], scale: [0.075, h * 0.95, 0.1] }
      );
      break;
    case 2: // Twin Braids — segmented chains over each shoulder
      for (const sx of [-1, 1]) {
        for (let i = 0; i < 5; i++) {
          const r = 0.058 - i * 0.007;
          parts.push({
            geo: S, mat: hairMat,
            pos: [sx * (side + 0.03 - i * 0.004), -h * 0.12 - i * h * 0.3, d * 0.24],
            scale: [r * 2, r * 2.15, r * 2]
          });
        }
        parts.push({
          geo: T, mat: trimMat,
          pos: [sx * (side + 0.01), -h * 1.42, d * 0.24],
          scale: [0.07, 0.07, 0.07], rot: [Math.PI / 2, 0, 0]
        });
      }
      break;
    case 3: // Ashen Bob — rounded shell to the jaw + straight fringe
      parts.push(
        { geo: S, mat: hairMat, pos: [0, h * 0.16, -d * 0.3], scale: [w * 1.16, h * 1.05, d * 1.1] },
        { geo: CAP, mat: hairMat, pos: [-side, -h * 0.25, -0.01], scale: [0.07, h * 0.55, 0.1] },
        { geo: CAP, mat: hairMat, pos: [side, -h * 0.25, -0.01], scale: [0.07, h * 0.55, 0.1] },
        { geo: S, mat: hairMat, pos: [0, top - 0.02, d * 0.34], scale: [w * 0.84, h * 0.34, 0.09], rot: [0.12, 0, 0] }
      );
      break;
    case 4: // Crowned Mane — voluminous shell, spikes, long back
      parts.push(
        { geo: S, mat: hairMat, pos: [0, h * 0.2, -d * 0.32], scale: [w * 1.28, h * 1.15, d * 1.2] },
        { geo: CAP, mat: hairMat, pos: [0, -h * 0.8, back - 0.05], scale: [w * 1.05, h * 1.3, d * 0.5], rot: [0.12, 0, 0] }
      );
      for (let i = 0; i < 7; i++) {
        const a = (i / 6 - 0.5) * Math.PI * 1.15;
        parts.push({
          geo: C, mat: hairMat,
          pos: [Math.sin(a) * w * 0.52, top + 0.03, -Math.cos(a) * d * 0.3],
          scale: [0.09, 0.22, 0.09], rot: [Math.cos(a) * 0.35, 0, -Math.sin(a) * 0.55]
        });
      }
      break;
    case 5: // Warrior Topknot — knot + short tail
      parts.push(
        { geo: S, mat: hairMat, pos: [0, top + 0.055, -d * 0.1], scale: [0.15, 0.14, 0.15] },
        { geo: T, mat: trimMat, pos: [0, top + 0.01, -d * 0.1], scale: [0.13, 0.13, 0.13], rot: [Math.PI / 2, 0, 0] },
        { geo: CAP, mat: hairMat, pos: [0, top - h * 0.32, back - 0.02], scale: [0.085, h * 0.62, 0.085], rot: [0.22, 0, 0] }
      );
      break;
    case 6: // Moonlit Ponytail — high tie, long tapered tail
      parts.push(
        { geo: S, mat: hairMat, pos: [0, top + 0.02, back + 0.02], scale: [0.13, 0.12, 0.13] },
        { geo: T, mat: trimMat, pos: [0, top - 0.01, back], scale: [0.11, 0.11, 0.11], rot: [Math.PI / 2.4, 0, 0] },
        { geo: C, mat: hairMat, pos: [0, -h * 0.55, back - 0.09], scale: [0.17, h * 2.1, 0.17], rot: [Math.PI + 0.16, 0, 0] }
      );
      break;
    case 7: // Shaved Sides — close-crop cap (material blend) + top strip
      parts.push({
        geo: S, mat: hairMat, pos: [0, top + 0.005, -d * 0.05],
        scale: [w * 0.55, 0.09, d * 0.98], rot: [-0.06, 0, 0]
      });
      break;
    case 8: // Wild Curls — clustered curl spheres
      {
        const curls: Array<[number, number, number, number]> = [
          [0, top + 0.03, 0, 0.19], [-side * 0.8, top - 0.02, d * 0.18, 0.16],
          [side * 0.8, top - 0.02, d * 0.18, 0.16], [-side, h * 0.08, -d * 0.1, 0.17],
          [side, h * 0.08, -d * 0.1, 0.17], [0, top - 0.01, back, 0.18],
          [-side * 0.55, -h * 0.22, back + 0.01, 0.15], [side * 0.55, -h * 0.22, back + 0.01, 0.15],
          [0, -h * 0.3, back - 0.02, 0.16], [-w * 0.28, top + 0.05, -d * 0.28, 0.15],
          [w * 0.28, top + 0.05, -d * 0.28, 0.15]
        ];
        for (const [x, y, z, r] of curls) {
          parts.push({ geo: S, mat: hairMat, pos: [x, y, z], scale: [r * 0.8, r * 0.74, r * 0.8] });
        }
      }
      break;
    case 9: // Braided Crown — ring of braid beads + back fall
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        parts.push({
          geo: S, mat: hairMat,
          pos: [Math.sin(a) * w * 0.5, top + 0.005 + Math.cos(a * 2) * 0.008, Math.cos(a) * d * 0.46],
          scale: [0.075, 0.068, 0.075]
        });
      }
      parts.push({
        geo: CAP, mat: hairMat, pos: [0, -h * 0.62, back - 0.04],
        scale: [w * 0.72, h * 1.05, d * 0.4], rot: [0.08, 0, 0]
      });
      break;
    case 10: // Ashen Undercut — long swept side, cropped other side
      parts.push(
        { geo: CAP, mat: hairMat, pos: [-side - 0.005, -h * 0.35, -d * 0.05], scale: [0.085, h * 0.62, 0.13], rot: [0, 0, 0.05] },
        { geo: S, mat: hairMat, pos: [-w * 0.12, top, d * 0.1], scale: [w * 1.0, 0.12, d * 0.85], rot: [0.1, 0, -0.18] },
        { geo: CAP, mat: hairMat, pos: [-side, -h * 0.85, d * 0.14], scale: [0.07, h * 0.65, 0.09] }
      );
      break;
    case 11: // Veiled Waves — wide wavy fall + front strands
      parts.push(
        { geo: S, mat: hairMat, pos: [0, top + 0.01, -d * 0.22], scale: [w * 1.05, h * 0.62, d * 1.0] },
        { geo: CAP, mat: hairMat, pos: [-w * 0.3, -h * 0.78, back - 0.02], scale: [w * 0.48, h * 1.5, d * 0.4], rot: [0.09, 0, 0.07] },
        { geo: CAP, mat: hairMat, pos: [w * 0.3, -h * 0.78, back - 0.02], scale: [w * 0.48, h * 1.5, d * 0.4], rot: [0.09, 0, -0.07] },
        { geo: CAP, mat: hairMat, pos: [-side - 0.01, -h * 0.6, d * 0.22], scale: [0.06, h * 0.85, 0.08], rot: [0, 0, 0.05] },
        { geo: CAP, mat: hairMat, pos: [side + 0.01, -h * 0.6, d * 0.22], scale: [0.06, h * 0.85, 0.08], rot: [0, 0, -0.05] },
        { geo: S, mat: hairMat, pos: [0, top - 0.015, d * 0.36], scale: [w * 0.8, h * 0.3, 0.08], rot: [0.14, 0, 0] }
      );
      break;
    default: // 0 Noble Sweep — swept fringe wedge over the base cap
      parts.push(
        { geo: S, mat: hairMat, pos: [w * 0.08, top - 0.01, d * 0.18], scale: [w * 0.98, 0.11, d * 0.72], rot: [0.18, 0, 0.12] },
        { geo: CAP, mat: hairMat, pos: [0, -h * 0.3, back - 0.01], scale: [w * 0.72, h * 0.62, d * 0.36], rot: [0.07, 0, 0] }
      );
      break;
  }
  return parts;
}

function buildAccessory(
  accessory: number,
  mats: { trim: THREE.Material; silver: THREE.Material; dark: THREE.Material; crimson: THREE.Material; cloak: THREE.Material },
  size: THREE.Vector3,
  headGroup: THREE.Group,
  chestGroup: THREE.Group | null,
  baseH: number
) {
  const w = size.x, h = size.y, d = size.z;
  const top = h * 0.46;
  switch (accessory) {
    case 1: // Silver Circlet
      addParts(headGroup, [
        { geo: GEO_TORUS, mat: mats.silver, pos: [0, top - 0.05, 0], scale: [w * 1.16, d * 1.16, 0.55], rot: [Math.PI / 2, 0, 0] },
        { geo: GEO_SPHERE, mat: mats.trim, pos: [0, top - 0.06, d * 0.56], scale: [0.045, 0.06, 0.03] }
      ]);
      break;
    case 2: // Oath Pendant (chest)
      if (chestGroup) {
        addParts(chestGroup, [
          { geo: GEO_TORUS, mat: mats.silver, pos: [0, 0.1, 0.17], scale: [0.3, 0.36, 0.35], rot: [0.35, 0, 0] },
          { geo: GEO_CONE, mat: mats.trim, pos: [0, -0.09, 0.24], scale: [0.09, 0.16, 0.05], rot: [Math.PI, 0, 0] }
        ]);
      }
      break;
    case 3: // Raven Feather
      addParts(headGroup, [
        { geo: GEO_CONE, mat: mats.dark, pos: [w * 0.52, top + 0.1, -d * 0.12], scale: [0.055, 0.42, 0.13], rot: [0.5, 0, -0.42] },
        { geo: GEO_SPHERE, mat: mats.silver, pos: [w * 0.47, top - 0.03, -d * 0.05], scale: [0.045, 0.045, 0.045] }
      ]);
      break;
    case 4: // Moon Earring
      addParts(headGroup, [
        { geo: GEO_TORUS, mat: mats.silver, pos: [-w * 0.54, -h * 0.16, 0], scale: [0.085, 0.11, 0.085], rot: [0, Math.PI / 2, 0] },
        { geo: GEO_SPHERE, mat: mats.trim, pos: [-w * 0.54, -h * 0.3, 0], scale: [0.04, 0.055, 0.04] }
      ]);
      break;
    case 5: // Battle Scarf (neck wrap + tail, cloak colour)
      if (chestGroup) {
        addParts(chestGroup, [
          { geo: GEO_TORUS, mat: mats.cloak, pos: [0, baseH * 0.115, 0.01], scale: [0.42, 0.42, 0.8], rot: [Math.PI / 2, 0, 0] },
          { geo: GEO_BOX, mat: mats.cloak, pos: [0.14, -0.12, -0.2], scale: [0.17, 0.62, 0.035], rot: [0.18, 0, 0.08] }
        ]);
      }
      break;
    case 6: // Rune Brooch (chest)
      if (chestGroup) {
        addParts(chestGroup, [
          { geo: GEO_TORUS, mat: mats.trim, pos: [-0.17, 0.06, 0.21], scale: [0.14, 0.14, 0.5] },
          { geo: GEO_SPHERE, mat: mats.crimson, pos: [-0.17, 0.06, 0.24], scale: [0.055, 0.055, 0.04] }
        ]);
      }
      break;
    case 7: // Crimson Ribbon (bow at back of head)
      addParts(headGroup, [
        { geo: GEO_CONE, mat: mats.crimson, pos: [-0.09, top - 0.02, -d * 0.52], scale: [0.13, 0.2, 0.05], rot: [0, 0, Math.PI / 2.4] },
        { geo: GEO_CONE, mat: mats.crimson, pos: [0.09, top - 0.02, -d * 0.52], scale: [0.13, 0.2, 0.05], rot: [0, 0, -Math.PI / 2.4] },
        { geo: GEO_SPHERE, mat: mats.crimson, pos: [0, top - 0.02, -d * 0.54], scale: [0.06, 0.06, 0.05] },
        { geo: GEO_BOX, mat: mats.crimson, pos: [-0.05, top - h * 0.42, -d * 0.55], scale: [0.07, h * 0.75, 0.025], rot: [0.1, 0, 0.1] },
        { geo: GEO_BOX, mat: mats.crimson, pos: [0.05, top - h * 0.42, -d * 0.55], scale: [0.07, h * 0.75, 0.025], rot: [0.1, 0, -0.1] }
      ]);
      break;
    default:
      break;
  }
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


/* ------------------------------------------------------------------ */
/* v3 Emblems: procedural canvas sigils decaled on shield + sword      */
/* ------------------------------------------------------------------ */

export const EMBLEM_IDS = ['oath', 'knight', 'warrior', 'mage', 'assassin', 'dragon'] as const;
const EMBLEM_STYLE: Record<string, { bg: string; ring: string; fg: string }> = {
  oath: { bg: '#2a2118', ring: '#e8c877', fg: '#f5d98b' },
  knight: { bg: '#1d2735', ring: '#cbd5e1', fg: '#e2e8f0' },
  warrior: { bg: '#331a16', ring: '#e07b39', fg: '#fb923c' },
  mage: { bg: '#221a38', ring: '#a78bfa', fg: '#c4b5fd' },
  assassin: { bg: '#101820', ring: '#5fae9d', fg: '#99f6e4' },
  dragon: { bg: '#2b1014', ring: '#c0392b', fg: '#f87171' }
};
const CLASS_DEFAULT_EMBLEM: Record<string, string> = {
  knight: 'knight', warrior: 'warrior', mage: 'mage', assassin: 'assassin'
};
export function resolveEmblemId(emblemId: unknown, classId?: string): string {
  if (typeof emblemId === 'string' && (EMBLEM_IDS as readonly string[]).includes(emblemId)) return emblemId;
  // Numeric ids 0..5 are also accepted defensively.
  const n = typeof emblemId === 'number' ? emblemId : Number(emblemId);
  if (Number.isFinite(n) && EMBLEM_IDS[Math.floor(n)]) return EMBLEM_IDS[Math.floor(n)];
  return CLASS_DEFAULT_EMBLEM[classId || ''] || 'oath';
}

const emblemTexCache = new Map<string, THREE.CanvasTexture>();
function emblemTexture(id: string): THREE.CanvasTexture {
  const cached = emblemTexCache.get(id);
  if (cached) return cached;
  const st = EMBLEM_STYLE[id] || EMBLEM_STYLE.oath;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  // Shield-shaped field.
  ctx.beginPath();
  ctx.moveTo(c, 14); ctx.lineTo(size - 34, 44); ctx.lineTo(size - 34, 128);
  ctx.quadraticCurveTo(size - 34, 196, c, size - 14);
  ctx.quadraticCurveTo(34, 196, 34, 128); ctx.lineTo(34, 44); ctx.closePath();
  ctx.fillStyle = st.bg; ctx.fill();
  ctx.lineWidth = 10; ctx.strokeStyle = st.ring; ctx.stroke();
  ctx.beginPath(); ctx.arc(c, c - 6, 76, 0, Math.PI * 2);
  ctx.lineWidth = 5; ctx.strokeStyle = st.ring; ctx.globalAlpha = 0.75; ctx.stroke();
  ctx.globalAlpha = 1; ctx.fillStyle = st.fg; ctx.strokeStyle = st.fg;
  const sword = (x: number, y: number, len: number, w: number) => {
    ctx.beginPath();
    ctx.moveTo(x, y - len / 2); ctx.lineTo(x + w, y - len / 2 + 22);
    ctx.lineTo(x + w * 0.55, y + len / 2 - 16); ctx.lineTo(x - w * 0.55, y + len / 2 - 16);
    ctx.lineTo(x - w, y - len / 2 + 22); ctx.closePath(); ctx.fill();
    ctx.fillRect(x - 30, y + len / 2 - 18, 60, 9);       // crossguard
    ctx.fillRect(x - 5, y + len / 2 - 9, 10, 24);        // grip
    ctx.beginPath(); ctx.arc(x, y + len / 2 + 20, 8, 0, Math.PI * 2); ctx.fill();
  };
  if (id === 'oath') {
    sword(c, c - 12, 138, 13);
    ctx.beginPath(); ctx.arc(c, 58, 13, 0, Math.PI * 2); ctx.fill(); // oath star
  } else if (id === 'knight') {
    ctx.fillRect(c - 13, 52, 26, 140); ctx.fillRect(c - 46, 92, 92, 26); // cross
  } else if (id === 'warrior') {
    // Crossed axes.
    for (const dir of [-1, 1]) {
      ctx.save(); ctx.translate(c, c); ctx.rotate(dir * 0.62);
      ctx.fillRect(-5, -62, 10, 132);
      ctx.beginPath(); ctx.moveTo(0, -66); ctx.quadraticCurveTo(dir * 52, -52, dir * 46, -6);
      ctx.quadraticCurveTo(dir * 20, -22, 0, -18); ctx.closePath(); ctx.fill(); ctx.restore();
    }
  } else if (id === 'mage') {
    // Eight-point star + orb.
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 - Math.PI / 2;
      const r = i % 2 === 0 ? 72 : 26;
      const x = c + Math.cos(a) * r, y = c - 8 + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.arc(c, c - 8, 17, 0, Math.PI * 2);
    ctx.fillStyle = st.bg; ctx.fill();
  } else if (id === 'assassin') {
    // Crescent + dagger.
    ctx.beginPath(); ctx.arc(c - 8, c - 10, 58, Math.PI * 0.35, Math.PI * 1.65); ctx.lineWidth = 17; ctx.stroke();
    sword(c + 30, c - 4, 104, 10);
  } else {
    // Dragon: horned head silhouette from arcs/spikes + wing sweeps.
    ctx.beginPath();
    ctx.moveTo(c, 58); ctx.lineTo(c + 26, 96); ctx.lineTo(c + 58, 84); ctx.lineTo(c + 40, 122);
    ctx.lineTo(c + 66, 150); ctx.lineTo(c + 28, 146); ctx.lineTo(c + 16, 196); ctx.lineTo(c, 164);
    ctx.lineTo(c - 16, 196); ctx.lineTo(c - 28, 146); ctx.lineTo(c - 66, 150); ctx.lineTo(c - 40, 122);
    ctx.lineTo(c - 58, 84); ctx.lineTo(c - 26, 96); ctx.closePath(); ctx.fill();
    ctx.fillStyle = st.bg;
    for (const dir of [-1, 1]) { ctx.beginPath(); ctx.arc(c + dir * 17, 112, 6, 0, Math.PI * 2); ctx.fill(); }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  emblemTexCache.set(id, tex);
  return tex;
}

/** Decal plane parented to a weapon slot; sizes/offsets are in metres
 *  (compensated for the hand bone's world scale, like attachModelToBone). */
function addEmblemDecal(
  slot: THREE.Group, emblemId: string,
  w: number, h: number, pos: THREE.Vector3, rot: THREE.Euler
) {
  slot.updateMatrixWorld(true);
  const ws = new THREE.Vector3();
  slot.getWorldScale(ws);
  const inv = ws.x > 0.001 ? 1 / ws.x : 1;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshStandardMaterial({
      map: emblemTexture(emblemId), transparent: true, roughness: 0.42, metalness: 0.25,
      polygonOffset: true, polygonOffsetFactor: -2, side: THREE.DoubleSide
    })
  );
  mesh.name = 'emblem-decal';
  mesh.position.copy(pos).multiplyScalar(inv);
  mesh.rotation.copy(rot);
  mesh.scale.setScalar(inv);
  mesh.renderOrder = 2;
  slot.add(mesh);
}

export function createCharacterRig(appearanceIn: CharacterAppearance): HumanoidRig {
  const appearance = appearanceIn as ExtendedAppearance;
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
  root.updateMatrixWorld(true);

  const rightHandBone =
    modelRoot.getObjectByName('Hand.R') ||
    modelRoot.getObjectByName('HandR') ||
    modelRoot.getObjectByName('MiddleHand.R') ||
    modelRoot.getObjectByName('Palm.R') ||
    null;
  const leftHandBone =
    modelRoot.getObjectByName('Hand.L') ||
    modelRoot.getObjectByName('HandL') ||
    modelRoot.getObjectByName('MiddleHand.L') ||
    modelRoot.getObjectByName('Palm.L') ||
    null;
  const headBone = modelRoot.getObjectByName('Head') || null;
  const chestBone =
    modelRoot.getObjectByName('Chest') || modelRoot.getObjectByName('Torso') || null;

  const rightWeaponSlot = new THREE.Group();
  const leftWeaponSlot = new THREE.Group();
  const headSlot = new THREE.Group();
  if (rightHandBone) rightHandBone.add(rightWeaponSlot);
  if (leftHandBone) leftHandBone.add(leftWeaponSlot);
  if (headBone) headBone.add(headSlot);

  /* Appearance attachments ---------------------------------------- */
  const armor = ARMORS[appearance.armorPreset] || ARMORS.oathkeeper;
  const hairMat = new THREE.MeshStandardMaterial({
    color: safeColor(appearance.hairColor, '#18181f'),
    roughness: 0.68,
    metalness: 0
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(armor.trimColor),
    roughness: 0.3,
    metalness: 0.8
  });
  const cloakColor = safeColor(appearance.cloakColor, armor.cloakColor);
  const cloakMat = new THREE.MeshStandardMaterial({
    color: cloakColor,
    roughness: 0.86,
    metalness: 0.02,
    side: THREE.DoubleSide
  });

  const head = measureHead(modelRoot, baseH);
  const headGroup = alignedBoneGroup(headBone, modelRoot, head.center);
  const hairStyle = Math.max(0, Math.min(15, Math.floor(appearance.hairStyle || 0)));
  if (hairStyle >= 12) {
    // Modelled Sketchfab hairstyles (miccall, CC BY), normalised with head
    // centre at origin, face +Z, metres. Scale to measured head width and
    // tint the brown texture toward the chosen hair colour.
    const hairKeys: ModelKey[] = ['sf_hair_bob', 'sf_hair_hime', 'sf_hair_bun', 'sf_hair_waves'];
    const hairClone = assetManager.spawnClone(hairKeys[hairStyle - 12]);
    const tint = new THREE.Color(safeColor(appearance.hairColor, '#18181f'))
      .lerp(new THREE.Color('#ffffff'), 0.45);
    hairClone.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        const m = (mesh.material as THREE.MeshStandardMaterial).clone();
        m.color.copy(tint);
        m.roughness = 0.62;
        mesh.material = m;
        mesh.castShadow = true;
      }
    });
    const hs = (head.size.x / 0.21) * 1.06;
    hairClone.scale.setScalar(hs);
    hairClone.position.set(0, head.size.y * 0.04, -0.012);
    headGroup.add(hairClone);
  } else {
    addParts(headGroup, buildHairStyle(hairStyle, hairMat, trimMat, head.size));
  }

  // Facial hair overlay (male): 1 noble beard, 2 goatee, 3 full beard.
  const facialHair = appearance.gender === 'male' ? Math.floor(appearance.facialHair || 0) : 0;
  if (facialHair > 0) {
    const hw = head.size.x, hh = head.size.y, hd = head.size.z;
    if (facialHair === 2) {
      addParts(headGroup, [
        { geo: GEO_CONE, mat: hairMat, pos: [0, -hh * 0.52, hd * 0.34], scale: [0.11, hh * 0.55, 0.09], rot: [Math.PI + 0.15, 0, 0] },
        { geo: GEO_BOX, mat: hairMat, pos: [0, -hh * 0.26, hd * 0.46], scale: [hw * 0.42, 0.035, 0.03] }
      ]);
    } else {
      const len = facialHair === 3 ? hh * 1.05 : hh * 0.72;
      addParts(headGroup, [
        { geo: GEO_CONE, mat: hairMat, pos: [0, -hh * 0.34 - len * 0.32, hd * 0.26], scale: [hw * 0.82, len, hd * 0.62], rot: [Math.PI + 0.1, 0, 0] },
        { geo: GEO_BOX, mat: hairMat, pos: [0, -hh * 0.24, hd * 0.47], scale: [hw * 0.55, 0.045, 0.035] }
      ]);
    }
  }

  // Chest-anchored group for pendant/scarf/brooch + cloak.
  const chestWorld = new THREE.Vector3(0, baseH * 0.74, 0);
  const chestGroup = alignedBoneGroup(chestBone, modelRoot, chestWorld);

  const accessory = Math.max(0, Math.min(7, Math.floor(appearance.accessory || 0)));
  if (accessory > 0) {
    buildAccessory(
      accessory,
      {
        trim: trimMat,
        silver: new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.24, metalness: 0.9 }),
        dark: new THREE.MeshStandardMaterial({ color: '#14161f', roughness: 0.55, metalness: 0.1 }),
        crimson: new THREE.MeshStandardMaterial({ color: '#9f1239', roughness: 0.6, metalness: 0.05 }),
        cloak: cloakMat
      },
      head.size,
      headGroup,
      chestGroup,
      baseH
    );
  }

  // Procedural cloak when a cloak colour is explicitly chosen. (Without
  // one, the armour preset still tints the model's cloth/leather parts.)
  let cloakMesh: THREE.Object3D | undefined;
  if (typeof appearance.cloakColor === 'string' && HEX_RE.test(appearance.cloakColor)) {
    const cloakGroup = new THREE.Group();
    const cape = new THREE.Mesh(new THREE.ConeGeometry(0.46, baseH * 0.62, 14, 1, true), cloakMat);
    cape.scale.set(1, 1, 0.42);
    cape.position.set(0, -baseH * 0.24, -0.21);
    cape.rotation.x = 0.1;
    cape.castShadow = true;
    const mantle = new THREE.Mesh(GEO_TORUS, cloakMat);
    mantle.scale.set(0.62, 0.5, 1.1);
    mantle.rotation.x = Math.PI / 2;
    mantle.position.set(0, baseH * 0.085, -0.03);
    mantle.castShadow = true;
    cloakGroup.add(cape, mantle);
    chestGroup.add(cloakGroup);
    cloakMesh = cloakGroup;
  }

  /* Animation ------------------------------------------------------ */
  const mixer = new THREE.AnimationMixer(modelRoot);
  const clips = assetManager.getRetargetedHumanClips(modelKey);
  const actions: Partial<Record<AnimState, THREE.AnimationAction>> = {};
  const oneShotStates = new Set<string>([
    'attack1', 'attack2', 'attack3', 'heavy', 'charged', 'special',
    'parry', 'dodge', 'jump', 'cast', 'hit', 'dead',
    // v3 states (clips mapped in assetLoader; procedural pose layered on top)
    'drink', 'hurt', 'parry_success', 'boss_phase', 'emote_bow'
  ]);

  for (const [stateKey, clip] of Object.entries(clips) as Array<[AnimState, THREE.AnimationClip | undefined]>) {
    if (!clip) continue;
    const action = mixer.clipAction(clip);
    if (oneShotStates.has(stateKey as string)) {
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
      depthWrite: false,
      blending: THREE.AdditiveBlending
    })
  );
  slashArc.rotation.x = Math.PI / 2;
  slashArc.position.y = 1.15;
  slashArc.visible = false;
  root.add(slashArc);

  const trailArc = new THREE.Mesh(
    new THREE.RingGeometry(1.15, 2.15, 24, 1, -Math.PI * 0.4, Math.PI * 0.8),
    new THREE.MeshBasicMaterial({
      color: '#d9e7ff',
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    })
  );
  trailArc.rotation.x = Math.PI / 2;
  trailArc.position.y = 1.2;
  trailArc.visible = false;
  root.add(trailArc);

  const iframeShell = new THREE.Mesh(
    new THREE.SphereGeometry(0.95, 20, 14),
    new THREE.MeshBasicMaterial({
      color: '#a5f3fc',
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      wireframe: true
    })
  );
  iframeShell.position.y = 1.0;
  iframeShell.scale.y = 1.25;
  iframeShell.visible = false;
  root.add(iframeShell);

  const guardRing = new THREE.Mesh(
    new THREE.RingGeometry(0.72, 0.86, 28),
    new THREE.MeshBasicMaterial({
      color: '#fef08a',
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    })
  );
  guardRing.position.set(0, 1.15, 0.55);
  guardRing.visible = false;
  root.add(guardRing);

  // v3 flask prop (root-anchored; raised to the mouth during 'drink').
  const flaskProp = new THREE.Group();
  const flaskBody = new THREE.Mesh(
    new THREE.SphereGeometry(0.085, 14, 10),
    new THREE.MeshStandardMaterial({
      color: '#7f1d1d', emissive: '#dc2626', emissiveIntensity: 0.55,
      roughness: 0.25, metalness: 0.1, transparent: true, opacity: 0.92
    })
  );
  flaskBody.scale.set(1, 1.25, 1);
  const flaskNeck = new THREE.Mesh(
    new THREE.CylinderGeometry(0.028, 0.04, 0.1, 10),
    new THREE.MeshStandardMaterial({ color: '#b08d4f', roughness: 0.35, metalness: 0.8 })
  );
  flaskNeck.position.y = 0.13;
  flaskProp.add(flaskBody, flaskNeck);
  flaskProp.position.set(0.3, 0.95, 0.25);
  flaskProp.visible = false;
  root.add(flaskProp);

  // v3 status/exhausted shell (tinted in updateHumanoidAnimation).
  const statusShell = new THREE.Mesh(
    new THREE.SphereGeometry(0.92, 18, 12),
    new THREE.MeshBasicMaterial({
      color: '#9ca3af', transparent: true, opacity: 0, side: THREE.DoubleSide,
      depthWrite: false, blending: THREE.AdditiveBlending
    })
  );
  statusShell.position.y = 1.0;
  statusShell.scale.y = 1.22;
  statusShell.visible = false;
  root.add(statusShell);

  // Rest colours of the model's own (cloned) materials for tinting.
  // Collected before gear equip so shared weapon templates are excluded.
  const tintMats: NonNullable<HumanoidRig['tintMats']> = [];
  const seenMat = new Set<THREE.Material>();
  modelRoot.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      const std = m as THREE.MeshStandardMaterial;
      if (!std || !std.color || seenMat.has(std)) continue;
      seenMat.add(std);
      tintMats.push({
        mat: std, color: std.color.getHex(),
        emissive: std.emissive ? std.emissive.getHex() : 0,
        emissiveIntensity: std.emissiveIntensity || 0
      });
    }
  });

  return {
    root,
    modelRoot,
    mixer,
    actions,
    currentAnim: 'idle',
    classId: appearance.classId,
    currentEmblemId: resolveEmblemId(
      (appearance as ExtendedAppearance & { emblemId?: string }).emblemId, appearance.classId
    ),
    flaskProp,
    statusShell,
    tintMats,
    poseYaw: 0,
    poseRoll: 0,
    rightHandBone,
    leftHandBone,
    headBone,
    rightWeaponSlot,
    leftWeaponSlot,
    headSlot,
    bondBubble,
    slashArc,
    trailArc,
    iframeShell,
    guardRing,
    cloakMesh,
    leanX: 0,
    leanZ: 0,
    animClock: 0,
    baseModelScale: modelRoot.scale.clone()
  };
}

export function equipRigGear(
  rig: HumanoidRig,
  weaponId: WeaponId,
  shieldId: ShieldId = 'none',
  helmetId: HelmetId = 'none',
  emblemId?: string
) {
  const resolvedEmblem = resolveEmblemId(emblemId ?? rig.currentEmblemId, rig.classId);
  const weaponChanged = rig.currentWeaponId !== weaponId;
  const shieldChanged = rig.currentShieldId !== shieldId;
  const helmetChanged = rig.currentHelmetId !== helmetId;
  const emblemChanged = rig.currentEmblemId !== resolvedEmblem;

  if (weaponChanged || shieldChanged || emblemChanged) {
    rig.currentWeaponId = weaponId;
    rig.currentShieldId = shieldId;
    rig.currentEmblemId = resolvedEmblem;

    while (rig.leftWeaponSlot.children.length > 0) {
      rig.leftWeaponSlot.remove(rig.leftWeaponSlot.children[0]);
    }

    // Grip fix (v3): the old pure X-rotation left blades splayed outward
    // from the fist; a slight inward yaw/roll seats the grip in the palm
    // and aligns the blade flat with the forearm.
    const forwardRot = new THREE.Euler(Math.PI / 2, -0.1, 0.07);
    const wepOffset = new THREE.Vector3(0, 0.02, 0.03);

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
    } else if (weaponId === 'magic_staff') {
      attachModelToBone(rig.rightWeaponSlot, 'wep_staff_gem', 1.55, forwardRot, wepOffset);
    } else if (weaponId === 'sunfire_staff') {
      attachModelToBone(rig.rightWeaponSlot, 'wep_staff_sun', 1.65, forwardRot, wepOffset);
    } else if (weaponId === 'emberfang_dagger') {
      attachModelToBone(rig.rightWeaponSlot, 'sf_dagger', 0.62, forwardRot, wepOffset);
    } else if (weaponId === 'oathrune_sword') {
      attachModelToBone(rig.rightWeaponSlot, 'sf_sword', 1.25, forwardRot, wepOffset);
    } else if (weaponId === 'morning_star') {
      attachModelToBone(rig.rightWeaponSlot, 'sf_flail', 1.0, forwardRot, wepOffset);
    } else if (weaponId === 'miracle_blade') {
      attachModelToBone(rig.rightWeaponSlot, 'sf_miracle', 1.35, forwardRot, wepOffset);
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
      // Shield scale fix (v3): 0.72/0.92m read as a door on the forearm.
      const shSize = shieldId === 'tower_shield' ? 0.74 : 0.56;
      attachModelToBone(
        rig.leftWeaponSlot,
        shKey,
        shSize,
        new THREE.Euler(0, Math.PI / 2, 0),
        new THREE.Vector3(0.05, -0.02, 0)
      );
      // Emblem decal on the shield front (+x face of the left slot).
      addEmblemDecal(
        rig.leftWeaponSlot, resolvedEmblem,
        shSize * 0.62, shSize * 0.62,
        new THREE.Vector3(0.14, -0.01, 0),
        new THREE.Euler(0, Math.PI / 2, 0)
      );
    }

    // Emblem decal along the blade flat of sword-like weapons. Blade runs
    // +z in slot space after forwardRot; its flat faces +y, so the decal
    // lies flat, elongated along the blade, just above the surface.
    const bladeLen: Partial<Record<WeaponId, number>> = {
      longsword: 1.15, katana: 1.25, greatsword: 1.6, moonlit_blade: 1.28,
      oathrune_sword: 1.25, miracle_blade: 1.35, emberfang_dagger: 0.62
    };
    const bl = bladeLen[weaponId];
    if (bl) {
      addEmblemDecal(
        rig.rightWeaponSlot, resolvedEmblem,
        Math.min(0.17, bl * 0.16), bl * 0.42,
        new THREE.Vector3(0, 0.045, bl * 0.52),
        new THREE.Euler(-Math.PI / 2, 0, Math.PI)
      );
    }

    const trail = WEAPONS[weaponId].trailColor;
    (rig.slashArc.material as THREE.MeshBasicMaterial).color.set(trail);
    if (rig.trailArc) (rig.trailArc.material as THREE.MeshBasicMaterial).color.set(trail);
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
    } else if (helmetId === 'crusader_helm') {
      attachModelToBone(rig.headSlot, 'sf_helm', 0.40, new THREE.Euler(0, 0, 0), new THREE.Vector3(0, 0.13, 0));
    } else if (helmetId === 'royal_crown') {
      attachModelToBone(rig.headSlot, 'prop_crown', 0.18, new THREE.Euler(0, 0, 0), new THREE.Vector3(0, 0.28, 0));
    }
  }
}

// Keep backward-compatible helper name too
export function equipRigWeapon(rig: HumanoidRig, weaponId: WeaponId) {
  equipRigGear(rig, weaponId, rig.currentShieldId || 'none', rig.currentHelmetId || 'none');
}

const ATTACK_STATES = new Set<string>(['attack1', 'attack2', 'attack3', 'heavy', 'charged', 'special']);
const LOCOMOTION_STATES = new Set<string>(['walk', 'run', 'sprint', 'block']);
// Ground speed each locomotion clip reads naturally at (m/s). Server
// speeds: block 3.2, run 6.1, sprint 9.4 — clip rate scales from these
// nominals so stride length tracks actual velocity (no ground sliding).
// v3 BALANCE mirror: walk(normal move) 4.4 m/s, sprint 6.6 m/s.
const CLIP_NOMINAL_SPEED: Partial<Record<string, number>> = {
  walk: 2.2,
  run: 4.4,
  sprint: 6.6,
  block: 2.4
};

/** v3 anim states -> fallback clip if the dedicated clip is absent. */
const ANIM_FALLBACK: Record<string, string> = {
  drink: 'reviving', hurt: 'hit', parry_success: 'parry',
  boss_phase: 'special', emote_bow: 'reviving', emote_cheer: 'emote_wave'
};

export function updateHumanoidAnimation(
  rig: HumanoidRig,
  animStateIn: AnimState | string,
  dt: number,
  animTimer: number,
  opts: HumanoidAnimOptions = {}
) {
  const animState = animStateIn as string;
  rig.animClock = (rig.animClock || 0) + dt;
  const speed = typeof opts.speed === 'number' && Number.isFinite(opts.speed) ? Math.abs(opts.speed) : null;

  // Pick the locomotion clip that matches actual speed: a slow strafe
  // while blocking walks, a full run runs — even though the server only
  // reports run/sprint/block. (Presentation only; server owns motion.)
  let desired: string = animState;
  if (speed !== null && (animState === 'run' || animState === 'sprint' || animState === 'walk')) {
    if (speed < 0.35) desired = 'idle';
    else if (speed < 2.8 && rig.actions.walk) desired = 'walk';
    else if (speed < 5.9) desired = 'run';
    else desired = rig.actions.sprint ? 'sprint' : 'run';
  }
  const actions = rig.actions as Partial<Record<string, THREE.AnimationAction>>;
  if (!actions[desired] && ANIM_FALLBACK[desired]) desired = ANIM_FALLBACK[desired];
  const nextState = (actions[desired] ? desired : 'idle') as AnimState;
  if (rig.currentAnim !== nextState) {
    const prevAction = rig.currentAnim ? rig.actions[rig.currentAnim] : undefined;
    const nextAction = rig.actions[nextState];
    if (nextAction) {
      nextAction.reset();
      nextAction.setEffectiveWeight(1);
      if (nextState === 'attack1' || nextState === 'attack2' || nextState === 'attack3')
        nextAction.setEffectiveTimeScale(1.65);
      else if (nextState === 'heavy' || nextState === 'charged' || nextState === 'special')
        nextAction.setEffectiveTimeScale(1.35);
      else if (nextState === 'dodge') nextAction.setEffectiveTimeScale(1.45);
      else if ((nextState as string) === 'parry' || (nextState as string) === 'parry_success')
        nextAction.setEffectiveTimeScale(1.6);
      else if ((nextState as string) === 'hit' || (nextState as string) === 'hurt')
        nextAction.setEffectiveTimeScale(1.4);
      else if ((nextState as string) === 'drink') nextAction.setEffectiveTimeScale(0.85);
      else nextAction.setEffectiveTimeScale(1.0);

      nextAction.play();
      if (prevAction && prevAction !== nextAction) {
        const fade =
          nextState === 'dodge' || (nextState as string) === 'hit' ||
          (nextState as string) === 'hurt' || (nextState as string) === 'parry' ||
          (nextState as string) === 'parry_success'
            ? 0.06
            : ATTACK_STATES.has(nextState)
            ? 0.09
            : LOCOMOTION_STATES.has(nextState) || nextState === 'idle'
            ? 0.18
            : 0.13;
        prevAction.crossFadeTo(nextAction, fade, true);
      }
      rig.currentAnim = nextState;
    }
  }

  // Continuously match locomotion rate to measured velocity.
  const current = rig.currentAnim ? rig.actions[rig.currentAnim] : undefined;
  if (current && rig.currentAnim && LOCOMOTION_STATES.has(rig.currentAnim) && speed !== null) {
    const nominal = CLIP_NOMINAL_SPEED[rig.currentAnim] || 5;
    const target = THREE.MathUtils.clamp(speed / nominal, 0.45, 1.65);
    const cur = current.getEffectiveTimeScale();
    current.setEffectiveTimeScale(cur + (target - cur) * Math.min(1, dt * 10));
  }

  rig.mixer.update(dt);

  /* Procedural lean / squash --------------------------------------- */
  let leanF = opts.leanForward ?? 0;
  let leanS = opts.leanSide ?? 0;
  if (animState === 'sprint') leanF += 0.13;
  else if (animState === 'run') leanF += 0.06;
  else if (animState === 'dodge') leanF += 0.18;
  else if (animState === 'hit') leanF -= 0.16 * Math.min(1, animTimer * 3);
  else if (animState === 'block' || animState === 'parry') leanF += 0.05;
  leanF = THREE.MathUtils.clamp(leanF, -0.28, 0.34);
  leanS = THREE.MathUtils.clamp(leanS, -0.22, 0.22);
  const leanRate = 1 - Math.exp(-dt * 9);
  rig.leanX = (rig.leanX || 0) + (leanF - (rig.leanX || 0)) * leanRate;
  rig.leanZ = (rig.leanZ || 0) + (leanS - (rig.leanZ || 0)) * leanRate;

  /* v3 procedural pose layer (distinct combo/dodge/drink/flinch poses
     on top of the retargeted clips; phase from the server animTimer). */
  const phaseOf = (total: number) => THREE.MathUtils.clamp(1 - animTimer / total, 0, 1);
  let poseYaw = 0;
  let poseRoll = 0;
  let posePitch = 0;
  let rollSpin = 0; // full-body dodge roll, radians
  if (animState === 'attack1') {
    const ph = phaseOf(0.42); poseYaw = Math.sin(ph * Math.PI) * 0.55; posePitch = Math.sin(ph * Math.PI) * 0.12;
  } else if (animState === 'attack2') {
    const ph = phaseOf(0.42); poseYaw = -Math.sin(ph * Math.PI) * 0.7; poseRoll = Math.sin(ph * Math.PI) * 0.14;
  } else if (animState === 'attack3') {
    const ph = phaseOf(0.48); posePitch = Math.sin(ph * Math.PI) * 0.34; poseYaw = Math.sin(ph * Math.PI * 2) * 0.2;
  } else if (animState === 'heavy' || animState === 'charged') {
    const ph = phaseOf(0.68); posePitch = Math.sin(ph * Math.PI) * 0.3; poseYaw = Math.sin(ph * Math.PI) * 0.35;
  } else if (animState === 'special' || animState === 'boss_phase') {
    poseYaw = phaseOf(0.8) * Math.PI * 2; posePitch = 0.08;
  } else if (animState === 'dodge') {
    const ph = phaseOf(0.5);
    rollSpin = ph * Math.PI * 2; // full forward roll, not a slide
    posePitch = Math.sin(ph * Math.PI) * 0.1;
  } else if (animState === 'drink') {
    const ph = phaseOf(1.1);
    posePitch = -Math.sin(Math.min(1, ph * 1.15) * Math.PI) * 0.22; // head/arm raise, tilt back
    poseYaw = -0.18;
  } else if (animState === 'hurt' || animState === 'hit') {
    const ph = phaseOf(0.35);
    posePitch = -Math.sin(ph * Math.PI) * 0.26; // flinch back
    poseRoll = Math.sin(ph * Math.PI * 3) * 0.08 * (1 - ph);
  } else if (animState === 'parry_success' || animState === 'parry') {
    const ph = phaseOf(0.5);
    posePitch = Math.sin(ph * Math.PI) * 0.16; poseYaw = Math.sin(ph * Math.PI) * 0.3;
  } else if (animState === 'block') {
    poseYaw = 0.22; posePitch = 0.07; // shield-side brace
  } else if (animState === 'dead' && !actions.dead) {
    posePitch = -phaseOf(0.9) * Math.PI * 0.48; // death fall (no clip fallback)
  }
  const poseRate = animState === 'dodge' || animState === 'special' ? 1 : 1 - Math.exp(-dt * 16);
  rig.poseYaw = (rig.poseYaw || 0) + (poseYaw - (rig.poseYaw || 0)) * poseRate;
  rig.poseRoll = (rig.poseRoll || 0) + (poseRoll - (rig.poseRoll || 0)) * poseRate;
  rig.modelRoot.rotation.x = rig.leanX + posePitch + rollSpin;
  rig.modelRoot.rotation.y = rig.poseYaw;
  rig.modelRoot.rotation.z = -rig.leanZ + rig.poseRoll; // +leanSide = toward character left

  // Idle breathing + exhausted droop/heavy breath.
  const breathing = animState === 'idle' || animState === 'block';
  const breathRate = opts.exhausted ? 3.4 : 1.7;
  const breathAmp = opts.exhausted ? 0.016 : 0.008;
  rig.modelRoot.position.y = breathing
    ? Math.sin(rig.animClock * breathRate) * breathAmp - (opts.exhausted ? 0.03 : 0)
    : animState === 'dodge'
    ? Math.sin(phaseOf(0.5) * Math.PI) * 0.85 // roll around body centre, not feet
    : 0;

  // Flask prop: raised to the mouth and tilted while drinking.
  if (rig.flaskProp) {
    const drinking = animState === 'drink';
    rig.flaskProp.visible = drinking;
    if (drinking) {
      const ph = phaseOf(1.1);
      const lift = Math.sin(Math.min(1, ph * 1.2) * Math.PI);
      rig.flaskProp.position.set(0.24 - lift * 0.1, 1.05 + lift * 0.52, 0.3 - lift * 0.08);
      rig.flaskProp.rotation.set(-lift * 1.9, 0, lift * 0.35);
    }
  }

  // Status-effect / exhausted tinting (body materials + shell).
  const statusColor =
    opts.statusKind === 'burn' ? '#f97316' :
    opts.statusKind === 'frost' ? '#7dd3fc' :
    opts.statusKind === 'poison' ? '#84cc16' : null;
  if (rig.tintMats) {
    const pulse = 0.5 + Math.sin(rig.animClock * 9) * 0.5;
    for (const t of rig.tintMats) {
      if (statusColor) {
        t.mat.color.setHex(t.color).lerp(new THREE.Color(statusColor), 0.28 + pulse * 0.14);
        if (t.mat.emissive) {
          t.mat.emissive.set(statusColor);
          t.mat.emissiveIntensity = Math.max(t.emissiveIntensity, 0.32 + pulse * 0.3);
        }
      } else if (opts.exhausted) {
        // Desaturate toward grey + periodic dull flash.
        const base = new THREE.Color(t.color);
        const lum = 0.2126 * base.r + 0.7152 * base.g + 0.0722 * base.b;
        t.mat.color.copy(base).lerp(new THREE.Color(lum, lum, lum), 0.62)
          .multiplyScalar(0.82 + pulse * 0.1);
        if (t.mat.emissive) { t.mat.emissive.setHex(t.emissive); t.mat.emissiveIntensity = t.emissiveIntensity; }
      } else {
        t.mat.color.setHex(t.color);
        if (t.mat.emissive) { t.mat.emissive.setHex(t.emissive); t.mat.emissiveIntensity = t.emissiveIntensity; }
      }
    }
  }
  if (rig.statusShell) {
    const shellColor = statusColor || (opts.exhausted ? '#9ca3af' : null);
    rig.statusShell.visible = Boolean(shellColor);
    if (shellColor) {
      const mat = rig.statusShell.material as THREE.MeshBasicMaterial;
      mat.color.set(shellColor);
      mat.opacity = (opts.exhausted && !statusColor ? 0.1 : 0.16) +
        Math.sin(rig.animClock * 8) * 0.05;
      rig.statusShell.rotation.y = rig.animClock * 1.6;
    }
  }

  if (rig.baseModelScale) {
    const crouch =
      animState === 'block' ? 0.965 : animState === 'dodge' ? 0.9 :
      animState === 'charged' ? 0.97 : animState === 'drink' ? 0.985 :
      opts.exhausted ? 0.97 : 1;
    const sy = rig.baseModelScale.y * crouch;
    rig.modelRoot.scale.y += (sy - rig.modelRoot.scale.y) * Math.min(1, dt * 12);
  }

  if (rig.cloakMesh) {
    const sway = Math.sin(rig.animClock * 2.1) * 0.03 + Math.min(0.3, (speed || 0) * 0.028);
    rig.cloakMesh.rotation.x = sway;
    rig.cloakMesh.rotation.z = Math.sin(rig.animClock * 1.7) * 0.02 - (rig.leanZ || 0) * 0.5;
  }

  /* Weapon trails --------------------------------------------------- */
  const isAttack = ATTACK_STATES.has(animState) || animState === 'cast';
  if (isAttack && animTimer > 0.03) {
    // Swing phase 0..1 estimated from the server anim timer.
    const total = animState === 'heavy' || animState === 'charged' || animState === 'special' ? 0.68 : 0.42;
    const phase = THREE.MathUtils.clamp(1 - animTimer / total, 0, 1);
    const dir = animState === 'attack2' ? -1 : 1;
    const big = animState === 'heavy' || animState === 'charged' || animState === 'special';
    rig.slashArc.visible = true;
    rig.slashArc.rotation.x = animState === 'attack3' ? Math.PI / 2.6 : Math.PI / 2;
    rig.slashArc.rotation.z = dir * (phase - 0.5) * 4.6;
    rig.slashArc.scale.setScalar(big ? 1.35 : 1);
    (rig.slashArc.material as THREE.MeshBasicMaterial).opacity =
      Math.sin(Math.min(1, phase * 1.15) * Math.PI) * 0.85;
    if (rig.trailArc) {
      rig.trailArc.visible = true;
      rig.trailArc.rotation.z = dir * (Math.max(0, phase - 0.16) - 0.5) * 4.6;
      rig.trailArc.scale.setScalar(big ? 1.3 : 0.96);
      (rig.trailArc.material as THREE.MeshBasicMaterial).opacity =
        Math.sin(Math.min(1, phase * 1.15) * Math.PI) * 0.4;
    }
  } else {
    rig.slashArc.visible = false;
    if (rig.trailArc) rig.trailArc.visible = false;
  }

  /* Guard / parry-window ring + i-frame shell ----------------------- */
  if (rig.guardRing) {
    const g = Math.max(
      opts.guardFlash || 0,
      animState === 'parry' || animState === 'parry_success'
        ? Math.min(1, animTimer * 4) : 0
    );
    if (animState === 'parry_success') {
      (rig.guardRing.material as THREE.MeshBasicMaterial).color.set('#fbbf24');
    }
    rig.guardRing.visible = g > 0.02;
    if (rig.guardRing.visible) {
      (rig.guardRing.material as THREE.MeshBasicMaterial).opacity = g * 0.75;
      const s = 1 + (1 - g) * 0.45;
      rig.guardRing.scale.setScalar(s);
    }
  }
  if (rig.iframeShell) {
    const s = opts.iframeStrength || 0;
    rig.iframeShell.visible = s > 0.02;
    if (rig.iframeShell.visible) {
      (rig.iframeShell.material as THREE.MeshBasicMaterial).opacity = s * 0.4;
      rig.iframeShell.rotation.y = rig.animClock * 3.2;
    }
  }
}
