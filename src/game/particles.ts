import * as THREE from 'three';

interface DustParticle {
  alive: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  scale: number;
  color: THREE.Color;
}

/**
 * High-performance InstancedMesh desert dust & nitro spark emitter.
 */
export class DesertParticleSystem {
  private readonly maxCount = 260;
  private mesh: THREE.InstancedMesh;
  private particles: DustParticle[] = [];
  private cursor = 0;
  private dummy = new THREE.Object3D();

  private readonly sandColor = new THREE.Color('#deb17a');
  private readonly driftColor = new THREE.Color('#e8c391');
  private readonly nitroColor = new THREE.Color('#38bdf8');

  // Ambient sun-lit wind-blown desert dust motes floating around the camera
  private windMotes: THREE.Points;
  private readonly moteCount = 320;
  private readonly moteBox = 75;

  constructor(scene: THREE.Scene) {
    const geo = new THREE.DodecahedronGeometry(0.45, 0);
    const mat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 1.0,
      metalness: 0.0,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
    });

    this.mesh = new THREE.InstancedMesh(geo, mat, this.maxCount);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;

    const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < this.maxCount; i++) {
      this.particles.push({
        alive: false,
        age: 0,
        maxAge: 0.6,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        scale: 1,
        color: this.sandColor.clone(),
      });
      this.mesh.setMatrixAt(i, zeroMat);
      this.mesh.setColorAt(i, this.sandColor);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;

    scene.add(this.mesh);

    // Build ambient drifting desert sand motes
    const motePositions = new Float32Array(this.moteCount * 3);
    for (let i = 0; i < this.moteCount; i++) {
      motePositions[i * 3] = (Math.random() - 0.5) * this.moteBox;
      motePositions[i * 3 + 1] = Math.random() * 14 + 0.5;
      motePositions[i * 3 + 2] = (Math.random() - 0.5) * this.moteBox;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
    const moteMat = new THREE.PointsMaterial({
      color: '#fde2b2',
      size: 0.22,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.windMotes = new THREE.Points(moteGeo, moteMat);
    this.windMotes.frustumCulled = false;
    scene.add(this.windMotes);
  }

  public emitDust(origin: THREE.Vector3, isDrift: boolean) {
    const p = this.particles[this.cursor];
    this.cursor = (this.cursor + 1) % this.maxCount;

    p.alive = true;
    p.age = 0;
    p.maxAge = isDrift ? 0.72 + Math.random() * 0.35 : 0.45 + Math.random() * 0.25;
    p.pos.copy(origin);
    p.pos.x += (Math.random() - 0.5) * 0.6;
    p.pos.z += (Math.random() - 0.5) * 0.6;
    p.vel.set(
      (Math.random() - 0.5) * (isDrift ? 3.2 : 1.5),
      1.2 + Math.random() * (isDrift ? 2.4 : 1.1),
      (Math.random() - 0.5) * (isDrift ? 3.2 : 1.5)
    );
    p.scale = isDrift ? 1.05 + Math.random() * 0.7 : 0.65 + Math.random() * 0.4;
    p.color.copy(isDrift ? this.driftColor : this.sandColor);
  }

  public emitNitro(origin: THREE.Vector3, backwardDir: THREE.Vector3) {
    const p = this.particles[this.cursor];
    this.cursor = (this.cursor + 1) % this.maxCount;

    p.alive = true;
    p.age = 0;
    p.maxAge = 0.22 + Math.random() * 0.14;
    p.pos.copy(origin);
    p.vel.copy(backwardDir).multiplyScalar(8 + Math.random() * 6);
    p.vel.y += (Math.random() - 0.3) * 1.5;
    p.scale = 0.36 + Math.random() * 0.25;
    p.color.copy(this.nitroColor);
  }

  public update(dt: number, anchorPos?: THREE.Vector3) {
    if (anchorPos) {
      const posAttr = this.windMotes.geometry.attributes.position as THREE.BufferAttribute;
      const half = this.moteBox * 0.5;
      for (let i = 0; i < this.moteCount; i++) {
        let x = posAttr.getX(i) + dt * 5.2;
        let y = posAttr.getY(i) + Math.sin(i + x * 0.15) * dt * 0.6;
        let z = posAttr.getZ(i) + dt * 2.1;

        if (x - anchorPos.x > half) x -= this.moteBox;
        if (x - anchorPos.x < -half) x += this.moteBox;
        if (z - anchorPos.z > half) z -= this.moteBox;
        if (z - anchorPos.z < -half) z += this.moteBox;
        if (y > anchorPos.y + 16 || y < anchorPos.y - 1) {
          y = anchorPos.y + 0.8 + Math.random() * 13;
        }
        posAttr.setXYZ(i, x, y, z);
      }
      posAttr.needsUpdate = true;
    }

    for (let i = 0; i < this.maxCount; i++) {
      const p = this.particles[i];
      if (!p.alive) {
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      p.age += dt;
      if (p.age >= p.maxAge) {
        p.alive = false;
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      const lifeT = p.age / p.maxAge;
      p.pos.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(1 - dt * 2.2);

      // Billow outward then fade by shrinking near end of life
      const sizeCurve = lifeT < 0.7 ? 0.5 + lifeT * 1.9 : (1 - lifeT) / 0.3 * 1.83;
      const s = Math.max(0.01, p.scale * sizeCurve);

      this.dummy.position.copy(p.pos);
      this.dummy.rotation.set(p.age * 1.8, p.age * 1.3, 0);
      this.dummy.scale.setScalar(s);
      this.dummy.updateMatrix();

      this.mesh.setMatrixAt(i, this.dummy.matrix);
      this.mesh.setColorAt(i, p.color);
    }

    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  public dispose(scene: THREE.Scene) {
    scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    scene.remove(this.windMotes);
    this.windMotes.geometry.dispose();
    (this.windMotes.material as THREE.Material).dispose();
  }
}
