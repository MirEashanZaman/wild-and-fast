import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildNormalMapFromHeight, tileableFBM } from '../textures';
import { applySubsurfaceScattering, ensureAOChannel } from '../shaders';
import type {
  MapConfig,
  MapSceneryContext,
  MapSceneryResult,
  SurfaceZone,
  TrackLimitsConfig,
} from './types';

export const SNOW_TRACK_LIMITS: TrackLimitsConfig = {
  carWidthMeters: 2.4,
  shoulderCarWidths: 1.5,
  sharpCornerExtraCarWidths: 1.0,
  cornerCurvatureStart: 0.30,
  cornerCurvatureFull: 0.62,
  shoulderDrag: 0.32,
  offTrackDrag: 1.25,
  offTrackResetSeconds: 3.0,
  rockClearanceBufferMeters: 1.6,
};

const SNOW_CONTROL_POINTS: [number, number, number][] = [
  [0, 0, 0],
  [5, 1.5, -100],
  [70, 5.5, -175],
  [165, 9.5, -165],
  [230, 11.0, -90],
  [210, 7.5, 5],
  [135, 4.0, 45],
  [175, 5.0, 130],
  [105, 6.5, 195],
  [10, 4.0, 175],
  [-65, 2.0, 115],
  [-55, 0.8, 40],
];

const ICE_PATCH_TS = [0.12, 0.27, 0.43, 0.59, 0.74, 0.89];

function buildSnowIceZones(): SurfaceZone[] {
  const curve = new THREE.CatmullRomCurve3(
    SNOW_CONTROL_POINTS.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    true,
    'catmullrom',
    0.48
  );
  return ICE_PATCH_TS.map((t) => {
    const pt = curve.getPointAt(t);
    return {
      type: 'ice',
      x: pt.x,
      z: pt.z,
      radius: 10.5,
      gripMultiplier: 0.42,
      extraDrag: 0,
    };
  });
}

function createSnowTerrainTextures(): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const drift = tileableFBM(u, v, 6, 4, 419);
      const ripple = Math.sin((v * 10 + (drift - 0.5) * 2.4) * Math.PI * 2) * 0.5 + 0.5;
      const sparkle = tileableFBM(u, v, 32, 2, 733);
      heights[y * size + x] = drift * 0.55 + ripple * 0.35 + sparkle * 0.1;

      const idx = (y * size + x) * 4;
      const base = 210 + drift * 32 + ripple * 10 + (sparkle > 0.78 ? 14 : 0);
      img.data[idx] = Math.min(255, Math.floor(base * 0.94));
      img.data[idx + 1] = Math.min(255, Math.floor(base * 0.97));
      img.data[idx + 2] = Math.min(255, Math.floor(base * 1.03));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const normalC = buildNormalMapFromHeight(heights, size, 2.6);

  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(36, 36);
  map.anisotropy = 4;
  map.colorSpace = THREE.SRGBColorSpace;

  const normalMap = new THREE.CanvasTexture(normalC);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(36, 36);
  normalMap.anisotropy = 4;
  return { map, normalMap };
}

function createPackedSnowRoadTextures(): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const fbm = tileableFBM(u, v, 8, 4, 613);
      const grit = tileableFBM(u, v, 28, 3, 881);

      const rutL = Math.exp(-Math.pow((u - 0.28) / 0.09, 2));
      const rutR = Math.exp(-Math.pow((u - 0.72) / 0.09, 2));
      const rut = Math.max(rutL, rutR);
      heights[y * size + x] = 0.62 - rut * 0.36 + (fbm - 0.5) * 0.18 + (grit - 0.5) * 0.12;

      const edgeNoise = (fbm - 0.5) * 0.06;
      const edgeT = Math.max(0, Math.min(1, Math.min((u + edgeNoise) / 0.14, (1 - u + edgeNoise) / 0.14)));
      const softAlpha = edgeT * edgeT * (3 - 2 * edgeT);

      let r = 178 - rut * 42 + (fbm - 0.5) * 20 + (grit - 0.5) * 14;
      let g = 192 - rut * 38 + (fbm - 0.5) * 18 + (grit - 0.5) * 12;
      let b = 212 - rut * 30 + (fbm - 0.5) * 16 + (grit - 0.5) * 10;

      const isEdgeLine = (u > 0.12 && u < 0.136) || (u > 0.864 && u < 0.88);
      if (isEdgeLine && grit > 0.32) {
        r = r * 0.4 + 225 * 0.6;
        g = g * 0.4 + 78 * 0.6;
        b = b * 0.4 + 54 * 0.6;
      }

      const idx = (y * size + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.floor(r)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.floor(g)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.floor(b)));
      img.data[idx + 3] = Math.floor(softAlpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const normalC = buildNormalMapFromHeight(heights, size, 3.6);

  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(1, 120);
  map.anisotropy = 8;
  map.colorSpace = THREE.SRGBColorSpace;

  const normalMap = new THREE.CanvasTexture(normalC);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(1, 120);
  normalMap.anisotropy = 8;
  return { map, normalMap };
}

export const SNOW_MAP_CONFIG: MapConfig = {
  id: 'snow',
  name: 'Alpine Frost',
  subtitle: 'Mountain Pass & Low-Grip Ice Circuit',
  badge: 'Snow Rally',
  accentColor: '#38bdf8',
  available: true,
  track: {
    controlPoints: SNOW_CONTROL_POINTS,
    roadWidth: 18,
    checkpointCount: 12,
    boostPadTs: [0.05, 0.31, 0.54, 0.81],
    terrainSize: 740,
    terrainSegs: 112,
    terrainCenter: [80, 10],
    limits: SNOW_TRACK_LIMITS,
    aiRivals: [
      { id: 'ai-1', name: 'Frostbite', vehicleId: 'frost-rally', t: 0.995, lane: 3.4, speed: 44 },
      { id: 'ai-2', name: 'Avalanche', vehicleId: 'glacier-truck', t: 0.977, lane: 3.4, speed: 40 },
      { id: 'ai-3', name: 'Blizzard', vehicleId: 'polar-subie', t: 0.968, lane: -3.4, speed: 42 },
    ],
    sampleGroundHeight: (x, z, roadY, dist, roadWidth) => {
      // Alpine mountain slopes & rolling snowdrifts
      const ridge =
        Math.sin(x * 0.014 + z * 0.01) * 7.5 +
        Math.cos(x * 0.022 - z * 0.018) * 4.2 +
        Math.sin(z * 0.008) * 5.0;
      const halfRoad = roadWidth * 0.55;
      if (dist <= halfRoad) return roadY;
      const blend = THREE.MathUtils.smoothstep(dist, halfRoad, halfRoad + 28);
      const outerPeaks = Math.max(0, (dist - 115) * 0.16);
      return THREE.MathUtils.lerp(roadY, roadY + ridge + outerPeaks, blend);
    },
    surfaceZones: buildSnowIceZones(),
  },
  sky: {
    hdriUrl: '/assets/hdri/snowy_hillside_1k.hdr',
    backgroundIntensity: 0.92,
    fogColor: '#c9dff0',
    fogDensity: 0.00145,
    envIntensity: { low: 0.52, medium: 0.62, high: 0.72 },
  },
  lighting: {
    hemiSky: '#e0f2fe',
    hemiGround: '#7d9ab5',
    hemiIntensity: 0.58,
    sunColor: '#fff4e0',
    sunIntensity: 2.65,
    exposure: 0.92,
    enableLightShafts: false,
    colorGrade: {
      exposure: 1.0,
      contrast: 1.03,
      saturation: 1.05,
      vignette: 0.16,
      heatStrength: { low: 0.0, medium: 0.0, high: 0.0 },
    },
  },
  ground: {
    terrainFriction: 0.92,
    terrainRestitution: 0.04,
    createTerrainMaterial: () => {
      const { map, normalMap } = createSnowTerrainTextures();
      const mat = new THREE.MeshStandardMaterial({
        map,
        normalMap,
        normalScale: new THREE.Vector2(1.15, 1.15),
        roughness: 0.84,
        metalness: 0.04,
      });
      return {
        material: mat,
        dispose: () => {
          map.dispose();
          normalMap.dispose();
          mat.dispose();
        },
      };
    },
    createRoadMaterial: () => {
      const { map, normalMap } = createPackedSnowRoadTextures();
      const mat = new THREE.MeshStandardMaterial({
        map,
        normalMap,
        normalScale: new THREE.Vector2(1.3, 1.3),
        roughness: 0.72,
        metalness: 0.06,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      return {
        material: mat,
        dispose: () => {
          map.dispose();
          normalMap.dispose();
          mat.dispose();
        },
      };
    },
    tireTrackColor: '#6f859c',
  },
  scenery: {
    build: buildSnowScenery,
  },
  weather: {
    dustColor: '#edf6ff',
    driftColor: '#ffffff',
    ambientMoteColor: '#ffffff',
    ambientMoteMode: 'snow',
  },
  grip: {
    roadGripMultiplier: 0.92,
  },
  sounds: {
    surfaceType: 'snow',
    skidBaseFreq: 1150,
    skidQ: 0.9,
  },
  cars: {
    allowedVehicleIds: ['frost-rally', 'glacier-truck', 'polar-subie'],
    defaultVehicleId: 'frost-rally',
  },
};

function buildSnowScenery(ctx: MapSceneryContext): MapSceneryResult {
  const {
    group,
    curve,
    roadWidth,
    terrainCenter,
    limitsConfig,
    maxShoulder,
    getTrackLimitsAt,
    getClosestSample,
    sampleGroundHeight,
    addCylinderCollider,
    trackDisposable,
  } = ctx;

  const localDisposables: { dispose: () => void }[] = [];
  const own = <T extends { dispose: () => void }>(r: T): T => {
    localDisposables.push(r);
    trackDisposable(r);
    return r;
  };

  const up = new THREE.Vector3(0, 1, 0);
  const roadHalfWidth = roadWidth * 0.5;
  const [centerX, centerZ] = terrainCenter;

  // 1. Glossy Low-Grip Ice Patches directly on the alpine road
  const iceMat = own(new THREE.MeshPhysicalMaterial({
    color: '#bae6fd',
    roughness: 0.08,
    metalness: 0.08,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  }));
  const iceGeo = own(new THREE.CircleGeometry(10.0, 24));
  iceGeo.rotateX(-Math.PI / 2);

  for (const t of ICE_PATCH_TS) {
    const pt = curve.getPointAt(t);
    const ice = new THREE.Mesh(iceGeo, iceMat);
    ice.position.set(pt.x, pt.y + 0.13, pt.z);
    ice.scale.set(0.82, 1, 1.25);
    ice.renderOrder = 1;
    group.add(ice);
  }

  // 2. Instanced Snow-Dusted Pine Trees + Frosted Alpine Boulders (4 draw calls total!)
  const seededRand = mulberry32(90210);
  const minTrackCorridor =
    roadHalfWidth + maxShoulder + limitsConfig.rockClearanceBufferMeters + 2.4;

  const pineMatrices: THREE.Matrix4[] = [];
  const rockMatrices: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();

  for (let i = 0; i < 210; i++) {
    const rx = centerX + (seededRand() - 0.5) * 520;
    const rz = centerZ + (seededRand() - 0.5) * 480;
    const { dist } = getClosestSample(rx, rz);

    if (seededRand() < 0.76) {
      // Pine tree
      if (dist < minTrackCorridor + 1.8) continue;
      const ry = sampleGroundHeight(rx, rz);
      const s = 0.85 + seededRand() * 0.95;
      dummy.position.set(rx, ry - 0.25, rz);
      dummy.rotation.set(0, seededRand() * Math.PI * 2, 0);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      pineMatrices.push(dummy.matrix.clone());
      addCylinderCollider(rx, ry + 3.2 * s, rz, 3.2 * s, 0.55 * s, 'tree');
    } else {
      // Frosted alpine boulder
      const s = 1.3 + seededRand() * 3.0;
      const sx = s * (1.1 + seededRand() * 0.3);
      const sy = s * (0.65 + seededRand() * 0.35);
      const sz = s * (1.0 + seededRand() * 0.25);
      const visualRadius = Math.max(sx, sz) * 1.08;
      if (dist < minTrackCorridor + visualRadius) continue;

      const ry = sampleGroundHeight(rx, rz);
      dummy.position.set(rx, ry + sy * 0.2, rz);
      dummy.rotation.set(seededRand() * 0.3, seededRand() * Math.PI * 2, seededRand() * 0.3);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      rockMatrices.push(dummy.matrix.clone());
      if (s >= 1.6) {
        addCylinderCollider(rx, ry + sy * 0.5, rz, sy * 0.75, visualRadius * 0.92, 'rock');
      }
    }
  }

  if (pineMatrices.length > 0) {
    const trunkMat = own(new THREE.MeshStandardMaterial({ color: '#4a3525', roughness: 0.92 }));
    const needleMat = own(applySubsurfaceScattering(
      new THREE.MeshStandardMaterial({ color: '#1b4332', roughness: 0.86 }),
      '#52b788',
      0.42,
      0.22
    ));
    const snowCapMat = own(applySubsurfaceScattering(
      new THREE.MeshStandardMaterial({ color: '#e8f4fc', roughness: 0.82 }),
      '#bae6fd',
      0.32,
      0.2
    ));

    const trunkGeo = own(new THREE.CylinderGeometry(0.24, 0.42, 3.4, 7));
    trunkGeo.translate(0, 1.7, 0);

    const lowerConeGeo = own(new THREE.ConeGeometry(2.35, 5.2, 8));
    lowerConeGeo.translate(0, 4.4, 0);

    const upperConeGeo = own(new THREE.ConeGeometry(1.6, 4.2, 8));
    upperConeGeo.translate(0, 7.2, 0);

    const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, pineMatrices.length);
    const lowerInst = new THREE.InstancedMesh(lowerConeGeo, needleMat, pineMatrices.length);
    const upperInst = new THREE.InstancedMesh(upperConeGeo, snowCapMat, pineMatrices.length);

    trunkInst.castShadow = true;
    lowerInst.castShadow = true;
    lowerInst.receiveShadow = true;
    upperInst.castShadow = true;
    upperInst.receiveShadow = true;

    pineMatrices.forEach((m, idx) => {
      trunkInst.setMatrixAt(idx, m);
      lowerInst.setMatrixAt(idx, m);
      upperInst.setMatrixAt(idx, m);
    });
    trunkInst.instanceMatrix.needsUpdate = true;
    lowerInst.instanceMatrix.needsUpdate = true;
    upperInst.instanceMatrix.needsUpdate = true;
    group.add(trunkInst, lowerInst, upperInst);
  }

  if (rockMatrices.length > 0) {
    const raw = new THREE.IcosahedronGeometry(1.0, 2);
    const rockGeo = own(mergeVertices(raw, 1e-4));
    raw.dispose();
    const pos = rockGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const n = Math.sin(x * 2.1 + 17) * Math.cos(z * 1.9 - 9) * 0.22;
      pos.setXYZ(i, x * (1 + n), y * (1 + n * 0.6), z * (1 + n));
    }
    rockGeo.computeVertexNormals();
    ensureAOChannel(rockGeo);

    const rockMat = own(new THREE.MeshStandardMaterial({
      color: '#94a3b8',
      roughness: 0.88,
      metalness: 0.05,
    }));
    const rockInst = new THREE.InstancedMesh(rockGeo, rockMat, rockMatrices.length);
    rockInst.castShadow = true;
    rockInst.receiveShadow = true;
    rockMatrices.forEach((m, idx) => rockInst.setMatrixAt(idx, m));
    rockInst.instanceMatrix.needsUpdate = true;
    group.add(rockInst);
  }

  // 3. Alpine Red/White Snow-Pole Markers along outer shoulders
  const poleCount = 48;
  const poleGeo = own(new THREE.CylinderGeometry(0.06, 0.06, 2.6, 6));
  const poleMat = own(new THREE.MeshStandardMaterial({ color: '#ef4444', roughness: 0.5 }));
  const poleInst = new THREE.InstancedMesh(poleGeo, poleMat, poleCount);
  for (let i = 0; i < poleCount; i++) {
    const t = i / poleCount;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const side = i % 2 === 0 ? 1 : -1;
    const lim = getTrackLimitsAt(t);
    const p = pt.clone().addScaledVector(right, side * (lim.offTrackRadius + 0.7));
    dummy.position.set(p.x, sampleGroundHeight(p.x, p.z) + 1.3, p.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    poleInst.setMatrixAt(i, dummy.matrix);
  }
  poleInst.instanceMatrix.needsUpdate = true;
  group.add(poleInst);

  return {
    lightShafts: [],
    dispose: () => {
      for (const r of localDisposables) {
        r.dispose();
      }
      localDisposables.length = 0;
    },
  };
}

function mulberry32(seed: number) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
