import * as THREE from 'three';
import { PlayerState, ProjectileState, Vec3 } from '../../../shared/types';

interface BurstParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
}

export class VFXManager {
  private scene: THREE.Scene;
  private bursts: BurstParticle[] = [];
  private rings: Array<{ mesh: THREE.Mesh; life: number; maxLife: number }> = [];
  private projectileMeshes = new Map<string, THREE.Mesh>();
  private bondBeam: THREE.Mesh;
  private lockReticle: THREE.Mesh;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // Eternal Bond Tether Cylinder
    const beamGeo = new THREE.CylinderGeometry(0.08, 0.08, 1, 8, 1, true);
    beamGeo.rotateX(Math.PI / 2);
    const beamMat = new THREE.MeshBasicMaterial({
      color: '#f5d0fe',
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide
    });
    this.bondBeam = new THREE.Mesh(beamGeo, beamMat);
    this.bondBeam.visible = false;
    this.scene.add(this.bondBeam);

    // Lock-on Reticle
    this.lockReticle = new THREE.Mesh(
      new THREE.RingGeometry(0.75, 0.92, 24),
      new THREE.MeshBasicMaterial({
        color: '#fbbf24',
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85
      })
    );
    this.lockReticle.rotation.x = -Math.PI / 2;
    this.lockReticle.visible = false;
    this.scene.add(this.lockReticle);
  }

  public spawnBurst(pos: Vec3, color: string | number, count = 12, speed = 5.5) {
    const geo = new THREE.OctahedronGeometry(0.11, 0);
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1 });
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(geo, mat.clone());
      m.position.set(pos.x, pos.y + 0.8, pos.z);
      const ang = Math.random() * Math.PI * 2;
      const spd = (0.4 + Math.random() * 0.8) * speed;
      const vel = new THREE.Vector3(Math.cos(ang) * spd, 1.5 + Math.random() * 3.5, Math.sin(ang) * spd);
      this.scene.add(m);
      this.bursts.push({ mesh: m, vel, life: 0.55, maxLife: 0.55 });
    }
  }

  public spawnShockwave(pos: Vec3, color: string | number, maxScale = 4.5) {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(0.4, 0.8, 28),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(pos.x, pos.y + 0.12, pos.z);
    mesh.userData.maxScale = maxScale;
    this.scene.add(mesh);
    this.rings.push({ mesh, life: 0.5, maxLife: 0.5 });
  }

  public syncProjectiles(projectiles: ProjectileState[]) {
    const activeIds = new Set(projectiles.map((p) => p.id));
    for (const [id, m] of this.projectileMeshes.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(m);
        this.projectileMeshes.delete(id);
      }
    }

    for (const p of projectiles) {
      let mesh = this.projectileMeshes.get(p.id);
      if (!mesh) {
        const col =
          p.kind === 'astral_bolt' || p.kind === 'astral_comet'
            ? '#60a5fa'
            : p.kind === 'lunar_arc'
            ? '#67e8f9'
            : p.kind === 'fire_wave'
            ? '#fb923c'
            : p.kind === 'venom_spit'
            ? '#4ade80'
            : p.kind === 'web_shot'
            ? '#e2e8f0'
            : p.kind === 'boulder_throw'
            ? '#78716c'
            : p.kind === 'soul_bolt'
            ? '#38bdf8'
            : p.kind === 'ghost_wisp'
            ? '#a5f3fc'
            : '#c084fc';
        const geo =
          p.kind === 'lunar_arc'
            ? new THREE.TorusGeometry(0.65, 0.1, 6, 14, Math.PI)
            : new THREE.OctahedronGeometry(p.radius * 0.55, 1);
        mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: col }));
        this.scene.add(mesh);
        this.projectileMeshes.set(p.id, mesh);
      }
      mesh.position.set(p.pos.x, p.pos.y, p.pos.z);
      mesh.rotation.y += 0.2;
      mesh.rotation.x += 0.12;
    }
  }

  public updateBondTether(players: PlayerState[], time: number) {
    if (players.length >= 2 && players[0].eternalBondTimer > 0 && players[1].eternalBondTimer > 0) {
      const a = new THREE.Vector3(players[0].pos.x, players[0].pos.y + 1.1, players[0].pos.z);
      const b = new THREE.Vector3(players[1].pos.x, players[1].pos.y + 1.1, players[1].pos.z);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      const dist = a.distanceTo(b);
      this.bondBeam.visible = dist > 0.1;
      this.bondBeam.position.copy(mid);
      this.bondBeam.scale.set(1 + Math.sin(time * 8) * 0.25, 1 + Math.sin(time * 8) * 0.25, dist);
      this.bondBeam.lookAt(b);
    } else {
      this.bondBeam.visible = false;
    }
  }

  public updateLockReticle(targetPos: Vec3 | null, time: number) {
    if (!targetPos) {
      this.lockReticle.visible = false;
      return;
    }
    this.lockReticle.visible = true;
    this.lockReticle.position.set(targetPos.x, targetPos.y + 0.12, targetPos.z);
    this.lockReticle.rotation.z = time * 2.4;
    const s = 1 + Math.sin(time * 6) * 0.08;
    this.lockReticle.scale.setScalar(s);
  }

  public update(dt: number) {
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.life -= dt;
      if (b.life <= 0) {
        this.scene.remove(b.mesh);
        this.bursts.splice(i, 1);
        continue;
      }
      b.vel.y -= 9.5 * dt;
      b.mesh.position.addScaledVector(b.vel, dt);
      (b.mesh.material as THREE.MeshBasicMaterial).opacity = b.life / b.maxLife;
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life -= dt;
      if (r.life <= 0) {
        this.scene.remove(r.mesh);
        this.rings.splice(i, 1);
        continue;
      }
      const p = 1 - r.life / r.maxLife;
      const maxS = r.mesh.userData.maxScale || 4.0;
      r.mesh.scale.setScalar(1 + p * maxS);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.85;
    }
  }
}
