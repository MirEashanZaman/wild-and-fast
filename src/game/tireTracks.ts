import * as THREE from 'three';

/**
 * Single-draw-call GPU ring-buffer Tire Track system:
 * Stamps realistic knobby off-road tire impressions into the desert sand and rally track
 * behind all 4 grounded wheels, intensifying when drifting or braking.
 */
export class DesertTireTracks {
  private readonly maxQuads = 960;
  private quadCursor = 0;

  private positions: Float32Array;
  private uvs: Float32Array;
  private alphas: Float32Array;
  private geometry: THREE.BufferGeometry;
  private mesh: THREE.Mesh;

  private wheelLastPos: (THREE.Vector3 | null)[] = [null, null, null, null];
  private wheelVCoord: number[] = [0, 0, 0, 0];

  constructor(scene: THREE.Scene) {
    const vertCount = this.maxQuads * 4;
    const indexCount = this.maxQuads * 6;

    this.positions = new Float32Array(vertCount * 3);
    this.uvs = new Float32Array(vertCount * 2);
    this.alphas = new Float32Array(vertCount);
    const indices = new Uint16Array(indexCount);

    for (let i = 0; i < this.maxQuads; i++) {
      const v = i * 4;
      const idx = i * 6;
      indices[idx] = v;
      indices[idx + 1] = v + 1;
      indices[idx + 2] = v + 2;
      indices[idx + 3] = v + 1;
      indices[idx + 4] = v + 3;
      indices[idx + 5] = v + 2;
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(this.uvs, 2));
    this.geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1));
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));

    const treadTex = createOffroadTreadTexture();

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      uniforms: {
        uMap: { value: treadTex },
        uColor: { value: new THREE.Color('#3b2210') },
      },
      vertexShader: `
        attribute float aAlpha;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          vUv = uv;
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        uniform vec3 uColor;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.005) discard;
          float mask = texture2D(uMap, vUv).r;
          gl_FragColor = vec4(uColor, mask * vAlpha);
        }
      `,
    });

    this.mesh = new THREE.Mesh(this.geometry, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
  }

  public reset() {
    this.wheelLastPos = [null, null, null, null];
    this.alphas.fill(0);
    (this.geometry.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
  }

  /** Updates tire track color to match the active map surface (sand / snow / wet asphalt / mud) */
  public setTrackColor(hex: string) {
    const mat = this.mesh.material as THREE.ShaderMaterial;
    mat.uniforms.uColor.value.set(hex);
  }

  public updateWheel(
    wheelIndex: number,
    worldPos: THREE.Vector3,
    grounded: boolean,
    intensity: number, // 0..1 (higher when drifting/braking)
    tireWidth: number
  ) {
    if (!grounded || intensity <= 0.05) {
      this.wheelLastPos[wheelIndex] = null;
      return;
    }

    const prev = this.wheelLastPos[wheelIndex];
    if (!prev) {
      this.wheelLastPos[wheelIndex] = worldPos.clone();
      return;
    }

    const dist = prev.distanceTo(worldPos);
    if (dist < 0.5) return;
    if (dist > 6.0) {
      // Teleported / reset car: start fresh ribbon
      this.wheelLastPos[wheelIndex] = worldPos.clone();
      return;
    }

    const dir = new THREE.Vector3().subVectors(worldPos, prev).normalize();
    const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize().multiplyScalar(tireWidth * 0.56);

    const p0L = prev.clone().sub(side);
    const p0R = prev.clone().add(side);
    const p1L = worldPos.clone().sub(side);
    const p1R = worldPos.clone().add(side);

    const vStart = this.wheelVCoord[wheelIndex];
    const vEnd = vStart + dist * 1.4;
    this.wheelVCoord[wheelIndex] = vEnd;

    const q = this.quadCursor;
    this.quadCursor = (this.quadCursor + 1) % this.maxQuads;

    const vBase = q * 4;
    const pArr = this.positions;
    const uvArr = this.uvs;
    const aArr = this.alphas;

    const writeVert = (offset: number, p: THREE.Vector3, u: number, v: number, a: number) => {
      const vi = vBase + offset;
      pArr[vi * 3] = p.x;
      pArr[vi * 3 + 1] = p.y + 0.055;
      pArr[vi * 3 + 2] = p.z;
      uvArr[vi * 2] = u;
      uvArr[vi * 2 + 1] = v;
      aArr[vi] = a;
    };

    const alpha = THREE.MathUtils.clamp(intensity, 0.18, 0.82);
    writeVert(0, p0L, 0, vStart, alpha);
    writeVert(1, p0R, 1, vStart, alpha);
    writeVert(2, p1L, 0, vEnd, alpha);
    writeVert(3, p1R, 1, vEnd, alpha);

    // Softly fade out the quad just ahead of the write cursor so old tracks never pop abruptly
    const fadeQ = (this.quadCursor + 4) % this.maxQuads;
    const fBase = fadeQ * 4;
    for (let k = 0; k < 4; k++) {
      aArr[fBase + k] *= 0.25;
    }

    (this.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.attributes.uv as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;

    this.wheelLastPos[wheelIndex] = worldPos.clone();
  }

  public dispose(scene: THREE.Scene) {
    scene.remove(this.mesh);
    this.geometry.dispose();
    const mat = this.mesh.material as THREE.ShaderMaterial;
    (mat.uniforms.uMap.value as THREE.Texture)?.dispose();
    mat.dispose();
  }
}

/** Procedural off-road knobby tire tread mask (white = track impression, black = transparent) */
function createOffroadTreadTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);

  // Soft outer tire groove base
  const grad = ctx.createLinearGradient(0, 0, size, 0);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.14, 'rgba(255,255,255,0.45)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.32)');
  grad.addColorStop(0.86, 'rgba(255,255,255,0.45)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Alternating knobby off-road chevron lugs
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  for (let y = 4; y < size; y += 22) {
    // Left lug
    ctx.beginPath();
    ctx.moveTo(18, y);
    ctx.lineTo(54, y + 6);
    ctx.lineTo(54, y + 14);
    ctx.lineTo(18, y + 8);
    ctx.closePath();
    ctx.fill();

    // Right lug (staggered)
    const ry = (y + 11) % size;
    ctx.beginPath();
    ctx.moveTo(size - 18, ry);
    ctx.lineTo(size - 54, ry + 6);
    ctx.lineTo(size - 54, ry + 14);
    ctx.lineTo(size - 18, ry + 8);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}
