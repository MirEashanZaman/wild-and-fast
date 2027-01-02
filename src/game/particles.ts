import * as THREE from 'three';
import type { QualityPreset } from './types';

interface SoftParticle {
  alive: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  startSize: number;
  endSize: number;
  baseAlpha: number;
  rotation: number;
  rotSpeed: number;
  color: THREE.Color;
}

/**
 * High-performance single-draw-call soft textured GPU billboard particle system:
 * - Soft noise-feathered billowing desert dust plumes (zero hard polygons!)
 * - Speed- and drift-slip-responsive emission size, opacity, and billow
 * - Soft radial circular sun-lit desert wind motes (zero square dots!)
 * - Quality-preset aware (Low / Medium / High) for locked 60 FPS on laptops
 */
export class DesertParticleSystem {
  private readonly maxCount = 520;
  private activeBudget = 360;

  private particles: SoftParticle[] = [];
  private cursor = 0;

  private geometry: THREE.BufferGeometry;
  private material: THREE.ShaderMaterial;
  private points: THREE.Points;

  private posAttr: THREE.BufferAttribute;
  private sizeAttr: THREE.BufferAttribute;
  private alphaAttr: THREE.BufferAttribute;
  private rotAttr: THREE.BufferAttribute;
  private colorAttr: THREE.BufferAttribute;

  private readonly sandColor = new THREE.Color('#ddb484');
  private readonly driftColor = new THREE.Color('#e8c394');
  private readonly nitroColor = new THREE.Color('#ff8c32');

  // Ambient soft circular sun-lit desert dust motes / snowfall
  private windMotes: THREE.Points;
  // Crisp 3D elongated wind-slanted rain streaks (1 draw call, LineSegments)
  private rainLines: THREE.LineSegments;
  private readonly rainCount = 480;
  private readonly rainBox = 66;
  private readonly rainDrops: { x: number; y: number; z: number; speed: number; len: number }[] = [];
  private moteMode: 'wind' | 'snow' | 'rain' | 'none' = 'wind';
  private readonly moteCount = 260;
  private readonly moteBox = 72;

  constructor(scene: THREE.Scene) {
    const positions = new Float32Array(this.maxCount * 3);
    const sizes = new Float32Array(this.maxCount);
    const alphas = new Float32Array(this.maxCount);
    const rotations = new Float32Array(this.maxCount);
    const colors = new Float32Array(this.maxCount * 3);

    for (let i = 0; i < this.maxCount; i++) {
      this.particles.push({
        alive: false,
        age: 0,
        maxAge: 1,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        startSize: 1,
        endSize: 3,
        baseAlpha: 0.4,
        rotation: 0,
        rotSpeed: 0,
        color: this.sandColor.clone(),
      });
    }

    this.geometry = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(positions, 3);
    this.sizeAttr = new THREE.BufferAttribute(sizes, 1);
    this.alphaAttr = new THREE.BufferAttribute(alphas, 1);
    this.rotAttr = new THREE.BufferAttribute(rotations, 1);
    this.colorAttr = new THREE.BufferAttribute(colors, 3);

    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.sizeAttr.setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.rotAttr.setUsage(THREE.DynamicDrawUsage);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);

    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('aSize', this.sizeAttr);
    this.geometry.setAttribute('aAlpha', this.alphaAttr);
    this.geometry.setAttribute('aRotation', this.rotAttr);
    this.geometry.setAttribute('aColor', this.colorAttr);

    const puffTexture = createSoftDustPuffTexture();

    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: {
        uMap: { value: puffTexture },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      },
      vertexShader: `
        attribute float aSize;
        attribute float aAlpha;
        attribute float aRotation;
        attribute vec3 aColor;
        uniform float uPixelRatio;
        varying float vAlpha;
        varying float vRotation;
        varying vec3 vColor;

        void main() {
          vAlpha = aAlpha;
          vRotation = aRotation;
          vColor = aColor;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPos;
          float dist = max(1.5, -mvPos.z);
          gl_PointSize = clamp(aSize * uPixelRatio * (340.0 / dist), 0.0, 260.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        varying float vAlpha;
        varying float vRotation;
        varying vec3 vColor;

        void main() {
          if (vAlpha <= 0.004) discard;
          vec2 centered = gl_PointCoord - 0.5;
          float radialDist = length(centered);
          // Smooth circular edge mask guarantees zero square corners at any rotation angle
          float circleMask = 1.0 - smoothstep(0.28, 0.5, radialDist);
          if (circleMask <= 0.004) discard;

          float c = cos(vRotation);
          float s = sin(vRotation);
          vec2 rotUv = vec2(centered.x * c - centered.y * s, centered.x * s + centered.y * c) + 0.5;
          vec4 tex = texture2D(uMap, clamp(rotUv, 0.0, 1.0));
          float alpha = tex.a * circleMask * vAlpha;
          if (alpha <= 0.004) discard;

          // Subtle top-lit warm sunlight gradient across each billowing dust cloud
          float sunShade = mix(0.82, 1.15, 1.0 - gl_PointCoord.y);
          gl_FragColor = vec4(vColor * tex.rgb * sunShade, alpha);
        }
      `,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
    scene.add(this.points);

    // Soft circular sun-lit ambient wind motes (no square dots!)
    const motePositions = new Float32Array(this.moteCount * 3);
    for (let i = 0; i < this.moteCount; i++) {
      motePositions[i * 3] = (Math.random() - 0.5) * this.moteBox;
      motePositions[i * 3 + 1] = Math.random() * 14 + 0.5;
      motePositions[i * 3 + 2] = (Math.random() - 0.5) * this.moteBox;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
    const moteTex = createSoftMoteTexture();
    const moteMat = new THREE.PointsMaterial({
      map: moteTex,
      color: '#ffe8bf',
      size: 0.38,
      transparent: true,
      opacity: 0.42,
      alphaTest: 0.01,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.windMotes = new THREE.Points(moteGeo, moteMat);
    this.windMotes.frustumCulled = false;
    scene.add(this.windMotes);

    // 3D delicate wind-slanted rain streaks (single LineSegments draw call, vertex-faded tails)
    const rainPositions = new Float32Array(this.rainCount * 2 * 3);
    const rainColors = new Float32Array(this.rainCount * 2 * 3);
    for (let i = 0; i < this.rainCount; i++) {
      const speedNorm = Math.random();
      const drop = {
        x: (Math.random() - 0.5) * this.rainBox,
        y: Math.random() * 20 + 0.5,
        z: (Math.random() - 0.5) * this.rainBox,
        speed: 20 + speedNorm * 22,
        len: 0.32 + speedNorm * 0.52 + Math.random() * 0.14,
      };
      this.rainDrops.push(drop);
      const base = i * 6;
      const slantX = drop.len * 0.09;
      const slantZ = drop.len * 0.04;
      rainPositions[base] = drop.x - slantX;
      rainPositions[base + 1] = drop.y + drop.len;
      rainPositions[base + 2] = drop.z - slantZ;
      rainPositions[base + 3] = drop.x;
      rainPositions[base + 4] = drop.y;
      rainPositions[base + 5] = drop.z;

      // Subtle per-drop brightness variation + faint top tail fading into crisp leading droplet
      const shade = 0.55 + Math.random() * 0.45;
      rainColors[base] = 0.32 * shade;
      rainColors[base + 1] = 0.36 * shade;
      rainColors[base + 2] = 0.42 * shade;
      rainColors[base + 3] = 0.85 * shade;
      rainColors[base + 4] = 0.90 * shade;
      rainColors[base + 5] = 0.96 * shade;
    }
    const rainGeo = new THREE.BufferGeometry();
    const rainPosAttr = new THREE.BufferAttribute(rainPositions, 3);
    rainPosAttr.setUsage(THREE.DynamicDrawUsage);
    rainGeo.setAttribute('position', rainPosAttr);
    rainGeo.setAttribute('color', new THREE.BufferAttribute(rainColors, 3));
    const rainMat = new THREE.LineBasicMaterial({
      color: '#cbd5e1',
      vertexColors: true,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.rainLines = new THREE.LineSegments(rainGeo, rainMat);
    this.rainLines.frustumCulled = false;
    this.rainLines.visible = false;
    this.rainLines.renderOrder = 4;
    scene.add(this.rainLines);
  }

  public setQuality(preset: QualityPreset, pixelRatio: number) {
    this.activeBudget = preset === 'low' ? 180 : preset === 'medium' ? 360 : this.maxCount;
    this.material.uniforms.uPixelRatio.value = pixelRatio;
    const rainBudget = preset === 'low' ? 220 : preset === 'medium' ? 360 : this.rainCount;
    this.rainLines.geometry.setDrawRange(0, rainBudget * 2);
    this.rainLines.visible = this.moteMode === 'rain';
    this.windMotes.visible =
      this.moteMode === 'snow' || (preset !== 'low' && this.moteMode === 'wind');
  }

  /** Applies map-specific weather palette and ambient particle motion (wind / snow / rain) */
  public applyMapWeather(weather: {
    dustColor: string;
    driftColor: string;
    ambientMoteColor: string;
    ambientMoteMode: 'wind' | 'snow' | 'rain' | 'none';
  }) {
    this.sandColor.set(weather.dustColor);
    this.driftColor.set(weather.driftColor);
    this.moteMode = weather.ambientMoteMode;
    const mat = this.windMotes.material as THREE.PointsMaterial;
    mat.color.set(weather.ambientMoteColor);
    mat.size = weather.ambientMoteMode === 'snow' ? 0.56 : 0.38;
    mat.opacity = weather.ambientMoteMode === 'snow' ? 0.82 : 0.42;
    mat.blending = weather.ambientMoteMode === 'snow' ? THREE.NormalBlending : THREE.AdditiveBlending;
    mat.needsUpdate = true;

    const rMat = this.rainLines.material as THREE.LineBasicMaterial;
    rMat.color.set('#cbd5e1');
    rMat.needsUpdate = true;

    this.rainLines.visible = this.moteMode === 'rain';
    this.windMotes.visible =
      this.moteMode === 'snow' || (this.activeBudget > 180 && this.moteMode === 'wind');
  }

  /**
   * Emits a soft billowing desert dust puff scaled by speed (0..1) and drift intensity (0..1).
   */
  public emitDust(
    origin: THREE.Vector3,
    speedNorm: number,
    driftNorm: number,
    backwardDir?: THREE.Vector3
  ) {
    const p = this.particles[this.cursor];
    this.cursor = (this.cursor + 1) % this.activeBudget;

    const intensity = Math.max(speedNorm, driftNorm);
    p.alive = true;
    p.age = 0;
    p.maxAge = 0.65 + intensity * 0.65 + Math.random() * 0.35;

    p.pos.copy(origin);
    p.pos.x += (Math.random() - 0.5) * (0.45 + driftNorm * 0.55);
    p.pos.y += 0.15 + Math.random() * 0.18;
    p.pos.z += (Math.random() - 0.5) * (0.45 + driftNorm * 0.55);

    const spread = 1.1 + driftNorm * 2.8 + speedNorm * 1.1;
    p.vel.set(
      (Math.random() - 0.5) * spread,
      0.85 + intensity * 1.9 + Math.random() * 1.1,
      (Math.random() - 0.5) * spread
    );
    if (backwardDir) {
      p.vel.addScaledVector(backwardDir, 1.5 + speedNorm * 3.8);
    }

    p.startSize = 0.95 + intensity * 0.95 + Math.random() * 0.35;
    p.endSize = p.startSize * (2.6 + driftNorm * 1.6);
    p.baseAlpha = THREE.MathUtils.clamp(0.16 + speedNorm * 0.22 + driftNorm * 0.3, 0.14, 0.58);
    p.rotation = Math.random() * Math.PI * 2;
    p.rotSpeed = (Math.random() - 0.5) * 1.6;
    p.color.copy(driftNorm > 0.25 ? this.driftColor : this.sandColor);
  }

  public emitNitro(origin: THREE.Vector3, backwardDir: THREE.Vector3) {
    const p = this.particles[this.cursor];
    this.cursor = (this.cursor + 1) % this.activeBudget;

    p.alive = true;
    p.age = 0;
    p.maxAge = 0.14 + Math.random() * 0.12;
    p.pos.copy(origin);
    p.pos.x += (Math.random() - 0.5) * 0.12;
    p.pos.y += (Math.random() - 0.5) * 0.1;
    p.vel.copy(backwardDir).multiplyScalar(11 + Math.random() * 7);
    p.vel.x += (Math.random() - 0.5) * 1.4;
    p.vel.y += (Math.random() - 0.25) * 1.1;
    p.startSize = 0.34 + Math.random() * 0.22;
    p.endSize = 0.78;
    p.baseAlpha = 0.62;
    p.rotation = Math.random() * Math.PI * 2;
    p.rotSpeed = (Math.random() - 0.5) * 5.0;
    p.color.copy(this.nitroColor);
  }

  public update(dt: number, anchorPos?: THREE.Vector3) {
    if (anchorPos && this.rainLines.visible) {
      const posAttr = this.rainLines.geometry.attributes.position as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const half = this.rainBox * 0.5;
      const activeRain = Math.min(this.rainCount, Math.floor(this.rainLines.geometry.drawRange.count / 2) || this.rainCount);
      for (let i = 0; i < activeRain; i++) {
        const d = this.rainDrops[i];
        d.x += 2.4 * dt;
        d.y -= d.speed * dt;
        d.z += 1.1 * dt;

        if (d.x - anchorPos.x > half) d.x -= this.rainBox;
        if (d.x - anchorPos.x < -half) d.x += this.rainBox;
        if (d.z - anchorPos.z > half) d.z -= this.rainBox;
        if (d.z - anchorPos.z < -half) d.z += this.rainBox;
        if (d.y < anchorPos.y - 1.5 || d.y > anchorPos.y + 22) {
          d.y = anchorPos.y + 15 + Math.random() * 6;
        }

        const base = i * 6;
        // Delicate wind-slanted top -> bottom rain streak proportional to drop length
        arr[base] = d.x - d.len * 0.09;
        arr[base + 1] = d.y + d.len;
        arr[base + 2] = d.z - d.len * 0.04;
        arr[base + 3] = d.x;
        arr[base + 4] = d.y;
        arr[base + 5] = d.z;
      }
      posAttr.needsUpdate = true;
    }

    if (anchorPos && this.windMotes.visible) {
      const posAttr = this.windMotes.geometry.attributes.position as THREE.BufferAttribute;
      const half = this.moteBox * 0.5;
      for (let i = 0; i < this.moteCount; i++) {
        let x = posAttr.getX(i);
        let y = posAttr.getY(i);
        let z = posAttr.getZ(i);
        if (this.moteMode === 'snow') {
          x += (Math.sin(i + y * 0.4) * 1.4 + 1.2) * dt;
          y -= (3.8 + (i % 5) * 0.45) * dt;
          z += 0.9 * dt;
        } else if (this.moteMode === 'rain') {
          x += 1.5 * dt;
          y -= 24.0 * dt;
          z += 0.8 * dt;
        } else {
          x += dt * 4.8;
          y += Math.sin(i + x * 0.15) * dt * 0.55;
          z += dt * 1.9;
        }

        if (x - anchorPos.x > half) x -= this.moteBox;
        if (x - anchorPos.x < -half) x += this.moteBox;
        if (z - anchorPos.z > half) z -= this.moteBox;
        if (z - anchorPos.z < -half) z += this.moteBox;
        if (y > anchorPos.y + 16 || y < anchorPos.y - 1) {
          y = this.moteMode === 'snow' || this.moteMode === 'rain'
            ? anchorPos.y + 13 + Math.random() * 3
            : anchorPos.y + 0.8 + Math.random() * 12;
        }
        posAttr.setXYZ(i, x, y, z);
      }
      posAttr.needsUpdate = true;
    }

    const posArr = this.posAttr.array as Float32Array;
    const sizeArr = this.sizeAttr.array as Float32Array;
    const alphaArr = this.alphaAttr.array as Float32Array;
    const rotArr = this.rotAttr.array as Float32Array;
    const colArr = this.colorAttr.array as Float32Array;

    for (let i = 0; i < this.maxCount; i++) {
      const p = this.particles[i];
      if (!p.alive || i >= this.activeBudget) {
        alphaArr[i] = 0;
        sizeArr[i] = 0;
        continue;
      }

      p.age += dt;
      if (p.age >= p.maxAge) {
        p.alive = false;
        alphaArr[i] = 0;
        sizeArr[i] = 0;
        continue;
      }

      const lifeT = p.age / p.maxAge;
      p.pos.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(Math.max(0, 1 - dt * 2.3));
      p.vel.y += dt * 0.35; // gentle warm thermal lift
      p.rotation += p.rotSpeed * dt;

      // Smooth fade-in (first 15%) and long silky fade-out
      const fadeIn = Math.min(1, lifeT / 0.15);
      const fadeOut = Math.pow(1 - lifeT, 1.45);
      const alpha = p.baseAlpha * fadeIn * fadeOut;
      const size = THREE.MathUtils.lerp(p.startSize, p.endSize, Math.pow(lifeT, 0.72));

      posArr[i * 3] = p.pos.x;
      posArr[i * 3 + 1] = p.pos.y;
      posArr[i * 3 + 2] = p.pos.z;
      sizeArr[i] = size;
      alphaArr[i] = alpha;
      rotArr[i] = p.rotation;
      colArr[i * 3] = p.color.r;
      colArr[i * 3 + 1] = p.color.g;
      colArr[i * 3 + 2] = p.color.b;
    }

    this.posAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.rotAttr.needsUpdate = true;
    this.colorAttr.needsUpdate = true;
  }

  public dispose(scene: THREE.Scene) {
    scene.remove(this.points);
    this.geometry.dispose();
    (this.material.uniforms.uMap.value as THREE.Texture)?.dispose();
    this.material.dispose();

    scene.remove(this.windMotes);
    this.windMotes.geometry.dispose();
    const mMat = this.windMotes.material as THREE.PointsMaterial;
    mMat.map?.dispose();
    mMat.dispose();

    scene.remove(this.rainLines);
    this.rainLines.geometry.dispose();
    (this.rainLines.material as THREE.LineBasicMaterial).dispose();
  }
}

/** Generates a soft, organic, feathered cloud-puff RGBA texture for realistic desert dust */
function createSoftDustPuffTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  // Layer 7 soft overlapping radial smoke lobes for an organic, wispy dust cloud
  const lobes: [number, number, number, number][] = [
    [0.5, 0.5, 0.44, 0.55],
    [0.39, 0.46, 0.31, 0.42],
    [0.62, 0.48, 0.3, 0.4],
    [0.48, 0.38, 0.28, 0.38],
    [0.54, 0.61, 0.29, 0.35],
    [0.36, 0.58, 0.24, 0.28],
    [0.64, 0.39, 0.23, 0.26],
  ];

  for (const [cx, cy, rad, alpha] of lobes) {
    const gx = cx * size;
    const gy = cy * size;
    const r = rad * size;
    const grad = ctx.createRadialGradient(gx, gy, r * 0.05, gx, gy, r);
    grad.addColorStop(0, `rgba(255, 250, 240, ${alpha})`);
    grad.addColorStop(0.45, `rgba(248, 238, 222, ${alpha * 0.58})`);
    grad.addColorStop(0.8, `rgba(235, 220, 200, ${alpha * 0.18})`);
    grad.addColorStop(1, 'rgba(235, 220, 200, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(gx, gy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Generates a soft circular radial glow texture for ambient desert wind motes */
function createSoftMoteTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, 'rgba(255, 252, 240, 1)');
  grad.addColorStop(0.35, 'rgba(255, 236, 200, 0.65)');
  grad.addColorStop(0.75, 'rgba(245, 210, 160, 0.14)');
  grad.addColorStop(1, 'rgba(245, 210, 160, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}
