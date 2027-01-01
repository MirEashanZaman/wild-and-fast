import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { buildNormalMapFromHeight, tileableFBM } from '../textures';
import { createVolumetricShaftMaterial, createWaterCausticsMaterial } from '../shaders';
import { mountInstancedGLBProp } from './glbInstancer';
import type {
  MapConfig,
  MapSceneryContext,
  MapSceneryResult,
  SurfaceZone,
  TrackLimitsConfig,
} from './types';

export const CITY_TRACK_LIMITS: TrackLimitsConfig = {
  carWidthMeters: 2.4,
  shoulderCarWidths: 1.5,
  sharpCornerExtraCarWidths: 1.0,
  cornerCurvatureStart: 0.30,
  cornerCurvatureFull: 0.62,
  shoulderDrag: 0.18,
  offTrackDrag: 0.95,
  offTrackResetSeconds: 3.0,
  rockClearanceBufferMeters: 1.4,
};

const CITY_CONTROL_POINTS: [number, number, number][] = [
  [0, 0, 0],
  [0, 0, -115],
  [55, 0.8, -190],
  [160, 2.0, -190],
  [235, 2.5, -115],
  [235, 1.0, 15],
  [165, 0.4, 70],
  [195, 0.8, 155],
  [110, 1.5, 205],
  [5, 0.6, 175],
  [-65, 0.2, 110],
  [-55, 0, 35],
];

const WET_PUDDLE_TS = [0.09, 0.24, 0.41, 0.58, 0.73, 0.88];

function buildCityWetZones(): SurfaceZone[] {
  const curve = new THREE.CatmullRomCurve3(
    CITY_CONTROL_POINTS.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    true,
    'catmullrom',
    0.45
  );
  return WET_PUDDLE_TS.map((t) => {
    const pt = curve.getPointAt(t);
    return {
      type: 'wet',
      x: pt.x,
      z: pt.z,
      radius: 11.5,
      gripMultiplier: 0.74,
      extraDrag: 0.06,
    };
  });
}

function createCityTerrainTextures(): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  aoMap: THREE.CanvasTexture;
} {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);

  const roughC = document.createElement('canvas');
  roughC.width = size;
  roughC.height = size;
  const rCtx = roughC.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);

  const aoC = document.createElement('canvas');
  aoC.width = size;
  aoC.height = size;
  const aoCtx = aoC.getContext('2d')!;
  const aoImg = aoCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const macro = tileableFBM(u, v, 4, 4, 809);
      const grain = tileableFBM(u, v, 28, 3, 941);
      const damp = tileableFBM(u, v, 7, 3, 617);
      const isJoint = ((u * 8) % 1) < 0.025 || ((v * 8) % 1) < 0.025;
      const isPuddle = damp > 0.58;
      const puddleDark = isPuddle ? 0.72 : 1.0;

      heights[y * size + x] = isJoint ? 0.25 : isPuddle ? 0.48 : 0.52 + (macro - 0.5) * 0.22 + (grain - 0.5) * 0.20;

      let base = (22 + macro * 18 + grain * 12) * puddleDark;
      if (isJoint) base *= 0.62;

      const idx = (y * size + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.floor(base * 0.88)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.floor(base * 0.96)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.floor(base * 1.18)));
      img.data[idx + 3] = 255;

      // Glossy wet concrete puddles (~28), damp concrete (~145), matte joints (~215)
      const roughVal = isJoint
        ? 215
        : isPuddle
          ? Math.floor(24 + grain * 24)
          : Math.floor(135 + grain * 45);
      rImg.data[idx] = roughVal;
      rImg.data[idx + 1] = roughVal;
      rImg.data[idx + 2] = roughVal;
      rImg.data[idx + 3] = 255;

      const aoVal = isJoint ? 105 : Math.max(135, Math.min(255, Math.floor(210 + (grain - 0.5) * 42)));
      aoImg.data[idx] = aoVal;
      aoImg.data[idx + 1] = aoVal;
      aoImg.data[idx + 2] = aoVal;
      aoImg.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  aoCtx.putImageData(aoImg, 0, 0);
  const normalC = buildNormalMapFromHeight(heights, size, 2.4);

  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(34, 34);
  map.anisotropy = 4;
  map.colorSpace = THREE.SRGBColorSpace;

  const normalMap = new THREE.CanvasTexture(normalC);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(34, 34);
  normalMap.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(roughC);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(34, 34);
  roughnessMap.anisotropy = 4;

  const aoMap = new THREE.CanvasTexture(aoC);
  aoMap.wrapS = THREE.RepeatWrapping;
  aoMap.wrapT = THREE.RepeatWrapping;
  aoMap.repeat.set(34, 34);
  aoMap.anisotropy = 4;

  return { map, normalMap, roughnessMap, aoMap };
}

function createWetAsphaltRoadTextures(): {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  aoMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
} {
  const size = 512;
  const albedoC = document.createElement('canvas');
  albedoC.width = size;
  albedoC.height = size;
  const aCtx = albedoC.getContext('2d')!;

  const roughC = document.createElement('canvas');
  roughC.width = size;
  roughC.height = size;
  const rCtx = roughC.getContext('2d')!;

  const aoC = document.createElement('canvas');
  aoC.width = size;
  aoC.height = size;
  const aoCtx = aoC.getContext('2d')!;

  const emC = document.createElement('canvas');
  emC.width = size;
  emC.height = size;
  const emCtx = emC.getContext('2d')!;

  const aImg = aCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const aoImg = aoCtx.createImageData(size, size);
  const emImg = emCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const grain = tileableFBM(u, v, 24, 3, 511);
      const puddleNoise = tileableFBM(u, v, 5, 3, 907);
      const isPuddle = puddleNoise > 0.56;
      heights[y * size + x] = isPuddle ? 0.45 : 0.5 + (grain - 0.5) * 0.25;

      // Dark wet asphalt base
      let r = 24 + grain * 14 - (isPuddle ? 8 : 0);
      let g = 27 + grain * 14 - (isPuddle ? 7 : 0);
      let b = 34 + grain * 16 - (isPuddle ? 4 : 0);

      // Crisp urban lane markings: solid white outer lines + dashed amber center divider
      const isOuterLine = (u > 0.06 && u < 0.085) || (u > 0.915 && u < 0.94);
      const isCenterDash = u > 0.488 && u < 0.512 && ((v * 6) % 1) < 0.52;
      if (isOuterLine) {
        r = 215; g = 228; b = 240;
      } else if (isCenterDash) {
        r = 245; g = 185; b = 45;
      }

      const idx = (y * size + x) * 4;
      aImg.data[idx] = Math.max(0, Math.min(255, Math.floor(r)));
      aImg.data[idx + 1] = Math.max(0, Math.min(255, Math.floor(g)));
      aImg.data[idx + 2] = Math.max(0, Math.min(255, Math.floor(b)));
      aImg.data[idx + 3] = 255;

      // Wet puddles are glossy (low roughness ~28), damp asphalt ~105
      const roughVal = isPuddle ? Math.floor(24 + grain * 22) : Math.floor(105 + grain * 42);
      rImg.data[idx] = roughVal;
      rImg.data[idx + 1] = roughVal;
      rImg.data[idx + 2] = roughVal;
      rImg.data[idx + 3] = 255;

      const curbShadow = (u < 0.06 || u > 0.94) ? 45 : 0;
      const aoVal = Math.max(110, Math.min(255, Math.floor(215 - curbShadow + (grain - 0.5) * 34)));
      aoImg.data[idx] = aoVal;
      aoImg.data[idx + 1] = aoVal;
      aoImg.data[idx + 2] = aoVal;
      aoImg.data[idx + 3] = 255;

      // Dedicated Emissive Map: subtle neon-cyan road edge strips + glowing amber center lane markers
      if (isOuterLine) {
        emImg.data[idx] = 56;
        emImg.data[idx + 1] = 189;
        emImg.data[idx + 2] = 248;
      } else if (isCenterDash) {
        emImg.data[idx] = 251;
        emImg.data[idx + 1] = 191;
        emImg.data[idx + 2] = 36;
      } else {
        emImg.data[idx] = 0;
        emImg.data[idx + 1] = 0;
        emImg.data[idx + 2] = 0;
      }
      emImg.data[idx + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  aoCtx.putImageData(aoImg, 0, 0);
  emCtx.putImageData(emImg, 0, 0);
  const normalC = buildNormalMapFromHeight(heights, size, 2.2);

  const map = new THREE.CanvasTexture(albedoC);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(1, 115);
  map.anisotropy = 8;
  map.colorSpace = THREE.SRGBColorSpace;

  const normalMap = new THREE.CanvasTexture(normalC);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(1, 115);
  normalMap.anisotropy = 8;

  const roughnessMap = new THREE.CanvasTexture(roughC);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(1, 115);
  roughnessMap.anisotropy = 8;

  const aoMap = new THREE.CanvasTexture(aoC);
  aoMap.wrapS = THREE.RepeatWrapping;
  aoMap.wrapT = THREE.RepeatWrapping;
  aoMap.repeat.set(1, 115);
  aoMap.anisotropy = 8;

  const emissiveMap = new THREE.CanvasTexture(emC);
  emissiveMap.wrapS = THREE.RepeatWrapping;
  emissiveMap.wrapT = THREE.RepeatWrapping;
  emissiveMap.repeat.set(1, 115);
  emissiveMap.anisotropy = 8;
  emissiveMap.colorSpace = THREE.SRGBColorSpace;

  return { map, normalMap, roughnessMap, aoMap, emissiveMap };
}

export const CITY_MAP_CONFIG: MapConfig = {
  id: 'city',
  name: 'Neon Harbor',
  subtitle: 'Midnight Wet Asphalt Street Circuit',
  badge: 'Night Street',
  accentColor: '#c084fc',
  available: true,
  track: {
    controlPoints: CITY_CONTROL_POINTS,
    roadWidth: 19,
    checkpointCount: 12,
    boostPadTs: [0.06, 0.27, 0.52, 0.79],
    terrainSize: 740,
    terrainSegs: 96,
    terrainCenter: [85, 8],
    limits: CITY_TRACK_LIMITS,
    aiRivals: [
      { id: 'ai-1', name: 'Phantom', vehicleId: 'apex-v10', t: 0.995, lane: 3.4, speed: 46 },
      { id: 'ai-2', name: 'Hellcat', vehicleId: 'hemi-challenger', t: 0.977, lane: 3.4, speed: 44 },
      { id: 'ai-3', name: 'Kuro', vehicleId: 'tokyo-drift', t: 0.968, lane: -3.4, speed: 45 },
    ],
    sampleGroundHeight: (_x, _z, roadY, dist, roadWidth) => {
      const halfRoad = roadWidth * 0.55;
      if (dist <= halfRoad) return roadY;
      const blend = THREE.MathUtils.smoothstep(dist, halfRoad, halfRoad + 22);
      return THREE.MathUtils.lerp(roadY, 0, blend);
    },
    surfaceZones: buildCityWetZones(),
  },
  sky: {
    hdriUrl: '/assets/hdri/shanghai_bund_1k.hdr',
    backgroundIntensity: 0.85,
    fogColor: '#0c1226',
    fogDensity: 0.0018,
    envIntensity: { low: 0.65, medium: 0.82, high: 0.95 },
  },
  lighting: {
    hemiSky: '#3b82f6',
    hemiGround: '#1e1b4b',
    hemiIntensity: 0.68,
    sunColor: '#a5b4fc',
    sunIntensity: 1.55,
    exposure: 1.04,
    enableLightShafts: true,
    colorGrade: {
      exposure: 1.06,
      contrast: 1.06,
      saturation: 1.18,
      vignette: 0.24,
      heatStrength: { low: 0.0, medium: 0.0, high: 0.0 },
      shadowTint: [0.91, 0.94, 1.07],
      highlightTint: [1.04, 0.97, 1.06],
    },
  },
  ground: {
    terrainFriction: 0.95,
    terrainRestitution: 0.04,
    createTerrainMaterial: () => {
      const { map, normalMap, roughnessMap, aoMap } = createCityTerrainTextures();
      const mat = new THREE.MeshStandardMaterial({
        map,
        normalMap,
        normalScale: new THREE.Vector2(1.1, 1.1),
        roughnessMap,
        roughness: 1.0,
        aoMap,
        aoMapIntensity: 0.82,
        metalness: 0.16,
      });
      return {
        material: mat,
        dispose: () => {
          map.dispose();
          normalMap.dispose();
          roughnessMap.dispose();
          aoMap.dispose();
          mat.dispose();
        },
      };
    },
    createRoadMaterial: () => {
      const { map, normalMap, roughnessMap, aoMap, emissiveMap } = createWetAsphaltRoadTextures();
      const mat = new THREE.MeshStandardMaterial({
        map,
        normalMap,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughnessMap,
        roughness: 1.0,
        aoMap,
        aoMapIntensity: 0.82,
        emissive: new THREE.Color('#ffffff'),
        emissiveMap,
        emissiveIntensity: 1.25,
        metalness: 0.24,
        envMapIntensity: 1.55,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      return {
        material: mat,
        dispose: () => {
          map.dispose();
          normalMap.dispose();
          roughnessMap.dispose();
          aoMap.dispose();
          emissiveMap.dispose();
          mat.dispose();
        },
      };
    },
    tireTrackColor: '#090d16',
  },
  scenery: {
    build: buildCityScenery,
  },
  weather: {
    dustColor: '#8ba4be',
    driftColor: '#cbd5e1',
    ambientMoteColor: '#93c5fd',
    ambientMoteMode: 'rain',
  },
  grip: {
    roadGripMultiplier: 0.94,
  },
  sounds: {
    surfaceType: 'asphalt',
    skidBaseFreq: 1380,
    skidQ: 2.2,
  },
  cars: {
    allowedVehicleIds: ['apex-v10', 'hemi-challenger', 'tokyo-drift'],
    defaultVehicleId: 'apex-v10',
  },
};

function buildCityScenery(ctx: MapSceneryContext): MapSceneryResult {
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
    addBoxCollider,
    trackDisposable,
  } = ctx;

  let disposed = false;
  const localDisposables: { dispose: () => void }[] = [];
  const own = <T extends { dispose: () => void }>(r: T): T => {
    localDisposables.push(r);
    trackDisposable(r);
    return r;
  };

  const up = new THREE.Vector3(0, 1, 0);
  const roadHalfWidth = roadWidth * 0.5;
  const [centerX, centerZ] = terrainCenter;
  const dummy = new THREE.Object3D();

  // 1. Realistic Instanced Asian Night City Buildings (Sketchfab CC-BY 4.0) + Glowing Neon Trims!
  const seededRand = mulberry32(2077);
  const minBuildingCorridor =
    roadHalfWidth + maxShoulder + limitsConfig.rockClearanceBufferMeters + 5.5;

  const buildingClusterMats: THREE.Matrix4[] = [];
  const cyanNeonMats: THREE.Matrix4[] = [];
  const magentaNeonMats: THREE.Matrix4[] = [];
  const purpleNeonMats: THREE.Matrix4[] = [];

  for (let i = 0; i < 65; i++) {
    if (buildingClusterMats.length >= 26) break;
    const bx = centerX + (seededRand() - 0.5) * 520;
    const bz = centerZ + (seededRand() - 0.5) * 480;
    const scale = 0.72 + seededRand() * 0.65;
    const halfFoot = 15 * scale;
    const { dist } = getClosestSample(bx, bz);
    if (dist < minBuildingCorridor + halfFoot) continue;

    const by = sampleGroundHeight(bx, bz);
    const yaw = Math.floor(seededRand() * 4) * (Math.PI / 2);
    dummy.position.set(bx, by - 0.3, bz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.setScalar(scale);
    dummy.updateMatrix();
    buildingClusterMats.push(dummy.matrix.clone());

    addBoxCollider(bx, by + 20 * scale, bz, halfFoot * 0.75, 20 * scale, halfFoot * 0.75, yaw, 'building');
  }

  mountInstancedGLBProp(
    '/assets/props/city_buildings.glb',
    group,
    buildingClusterMats,
    {
      targetHeight: 54,
      castShadow: false,
      receiveShadow: true,
      emissiveBoost: 1.65,
      filterMesh: (m) => !/flare/i.test(m.name),
    },
    () => disposed,
    own
  );

  // AAA Overhead Glowing Neon Highway Archways spanning the wet night boulevard
  for (const archT of [0.14, 0.36, 0.62, 0.86]) {
    const pt = curve.getPointAt(archT);
    const tan = curve.getTangentAt(archT).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const lim = getTrackLimitsAt(archT);
    const archHalf = lim.offTrackRadius + 1.8;
    const yaw = Math.atan2(tan.x, tan.z);
    const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);

    // Overhead glowing neon crossbar + twin vertical neon pylons
    dummy.position.set(pt.x, pt.y + 8.6, pt.z);
    dummy.quaternion.copy(q);
    dummy.scale.set(archHalf * 2 + 1.2, 0.42, 0.42);
    dummy.updateMatrix();
    if (archT < 0.5) cyanNeonMats.push(dummy.matrix.clone());
    else magentaNeonMats.push(dummy.matrix.clone());

    for (const side of [-1, 1]) {
      const pp = pt.clone().addScaledVector(right, side * archHalf);
      dummy.position.set(pp.x, pt.y + 4.3, pp.z);
      dummy.quaternion.copy(q);
      dummy.scale.set(0.38, 8.6, 0.38);
      dummy.updateMatrix();
      purpleNeonMats.push(dummy.matrix.clone());
      addBoxCollider(pp.x, pt.y + 4.3, pp.z, 0.42, 4.3, 0.42, yaw, 'barrier');
    }
  }

  const unitBox = own(new THREE.BoxGeometry(1, 1, 1));
  const cyanNeonMat = own(new THREE.MeshBasicMaterial({
    color: new THREE.Color('#22d3ee').multiplyScalar(2.6),
  }));
  const magentaNeonMat = own(new THREE.MeshBasicMaterial({
    color: new THREE.Color('#f43f5e').multiplyScalar(2.6),
  }));
  const purpleNeonMat = own(new THREE.MeshBasicMaterial({
    color: new THREE.Color('#c084fc').multiplyScalar(2.4),
  }));

  // 2. Concrete Jersey Barriers + Glowing Streetlamps & Neon Roadside Ribbons (strictly outside offTrackRadius!)
  const barrierMats: THREE.Matrix4[] = [];
  const poleMats: THREE.Matrix4[] = [];
  const lampHeadMats: THREE.Matrix4[] = [];

  const pushBarrierClear = (x: number, z: number, halfW: number) => {
    let cx = x;
    let cz = z;
    for (let iter = 0; iter < 5; iter++) {
      const { sample, dist } = getClosestSample(cx, cz);
      const req = sample.limits.rockClearanceRadius + halfW + 0.4;
      if (dist >= req) break;
      const dx = cx - sample.point.x;
      const dz = cz - sample.point.z;
      const len = Math.max(0.001, Math.hypot(dx, dz));
      cx += (dx / len) * (req - dist + 0.25);
      cz += (dz / len) * (req - dist + 0.25);
    }
    return { x: cx, z: cz };
  };

  const segCount = 96;
  for (let i = 0; i < segCount; i++) {
    const t = i / segCount;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const lim = getTrackLimitsAt(t);
    const yaw = Math.atan2(tan.x, tan.z);
    const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);

    // Streetlamps & neon signs every 2nd segment on alternating sides
    if (i % 2 === 0) {
      const side = i % 4 === 0 ? 1 : -1;
      const lp = pt.clone().addScaledVector(right, side * (lim.rockClearanceRadius + 1.3));
      const ly = sampleGroundHeight(lp.x, lp.z);
      dummy.position.set(lp.x, ly + 4.8, lp.z);
      dummy.quaternion.copy(q);
      dummy.scale.set(0.24, 9.6, 0.24);
      dummy.updateMatrix();
      poleMats.push(dummy.matrix.clone());
      ctx.addCylinderCollider(lp.x, ly + 4.5, lp.z, 4.5, 0.32, 'barrier');

      const headPos = lp.clone().addScaledVector(right, -side * 1.4);
      dummy.position.set(headPos.x, ly + 9.4, headPos.z);
      dummy.scale.set(2.8, 0.28, 0.42);
      dummy.updateMatrix();
      lampHeadMats.push(dummy.matrix.clone());

      // Roadside vertical neon light bar
      dummy.position.set(lp.x, ly + 5.2, lp.z);
      dummy.scale.set(0.32, 3.6, 0.32);
      dummy.updateMatrix();
      if (side > 0) cyanNeonMats.push(dummy.matrix.clone());
      else magentaNeonMats.push(dummy.matrix.clone());
    }

    // Solid concrete barriers on sharp outer turns (outside rockClearanceRadius)
    const tNext = (t + 0.02) % 1;
    const tanNext = curve.getTangentAt(tNext).normalize();
    const crossY = new THREE.Vector3().crossVectors(tan, tanNext).y;
    if (Math.abs(crossY) >= 0.085) {
      const outsideSign = crossY > 0 ? 1 : -1;
      const halfW = 0.55;
      const raw = pt.clone().addScaledVector(right, outsideSign * (lim.rockClearanceRadius + halfW + 0.45));
      const safe = pushBarrierClear(raw.x, raw.z, halfW);
      const by = sampleGroundHeight(safe.x, safe.z);
      barrierMats.push(
        new THREE.Matrix4().compose(
          new THREE.Vector3(safe.x, by + 0.65, safe.z),
          q,
          new THREE.Vector3(1.1, 1.3, 5.2)
        )
      );
      addBoxCollider(safe.x, by + 0.65, safe.z, halfW, 0.65, 2.6, yaw, 'barrier');
    }
  }

  if (cyanNeonMats.length > 0) {
    const inst = new THREE.InstancedMesh(unitBox, cyanNeonMat, cyanNeonMats.length);
    inst.frustumCulled = false;
    cyanNeonMats.forEach((m, idx) => inst.setMatrixAt(idx, m));
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }
  if (magentaNeonMats.length > 0) {
    const inst = new THREE.InstancedMesh(unitBox, magentaNeonMat, magentaNeonMats.length);
    inst.frustumCulled = false;
    magentaNeonMats.forEach((m, idx) => inst.setMatrixAt(idx, m));
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }
  if (purpleNeonMats.length > 0) {
    const inst = new THREE.InstancedMesh(unitBox, purpleNeonMat, purpleNeonMats.length);
    inst.frustumCulled = false;
    purpleNeonMats.forEach((m, idx) => inst.setMatrixAt(idx, m));
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }
  if (poleMats.length > 0) {
    const poleMat = own(new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.4, metalness: 0.7 }));
    const pInst = new THREE.InstancedMesh(unitBox, poleMat, poleMats.length);
    pInst.frustumCulled = false;
    poleMats.forEach((m, idx) => pInst.setMatrixAt(idx, m));
    pInst.instanceMatrix.needsUpdate = true;
    group.add(pInst);

    const lampMat = own(new THREE.MeshBasicMaterial({ color: new THREE.Color('#fef08a').multiplyScalar(1.9) }));
    const lInst = new THREE.InstancedMesh(unitBox, lampMat, lampHeadMats.length);
    lInst.frustumCulled = false;
    lampHeadMats.forEach((m, idx) => lInst.setMatrixAt(idx, m));
    lInst.instanceMatrix.needsUpdate = true;
    group.add(lInst);
  }
  if (barrierMats.length > 0) {
    const barMat = own(new THREE.MeshStandardMaterial({ color: '#64748b', roughness: 0.72, metalness: 0.15 }));
    const barInst = new THREE.InstancedMesh(unitBox, barMat, barrierMats.length);
    barInst.frustumCulled = false;
    barInst.castShadow = true;
    barInst.receiveShadow = true;
    barrierMats.forEach((m, idx) => barInst.setMatrixAt(idx, m));
    barInst.instanceMatrix.needsUpdate = true;
    group.add(barInst);
  }

  // 4. Planar Reflection: Neon Harbor Mirror Basin in the central plaza (auto-disabled on Low for 60 FPS)
  const basinX = 95;
  const basinZ = -55;
  const basinY = sampleGroundHeight(basinX, basinZ) + 0.18;
  const basinGeo = own(new THREE.CircleGeometry(24, 32));
  const basinReflector = new Reflector(basinGeo, {
    clipBias: 0.003,
    textureWidth: 256,
    textureHeight: 256,
    color: 0x3b5998,
  });
  basinReflector.rotation.x = -Math.PI / 2;
  basinReflector.position.set(basinX, basinY, basinZ);
  group.add(basinReflector);
  localDisposables.push({ dispose: () => basinReflector.dispose() });

  const basinFallbackMat = own(new THREE.MeshPhysicalMaterial({
    color: '#1e3a5f',
    roughness: 0.06,
    metalness: 0.35,
    clearcoat: 1.0,
    transparent: true,
    opacity: 0.88,
  }));
  const basinFallback = new THREE.Mesh(basinGeo, basinFallbackMat);
  basinFallback.rotation.x = -Math.PI / 2;
  basinFallback.position.set(basinX, basinY, basinZ);
  basinFallback.visible = false;
  group.add(basinFallback);

  // Animated neon-cyan harbor water caustics overlay
  const basinCausticsMat = own(createWaterCausticsMaterial());
  basinCausticsMat.uniforms.uColor.value.set('#38bdf8');
  const basinCaustics = new THREE.Mesh(basinGeo, basinCausticsMat);
  basinCaustics.rotation.x = -Math.PI / 2;
  basinCaustics.position.set(basinX, basinY + 0.06, basinZ);
  basinCaustics.renderOrder = 2;
  group.add(basinCaustics);

  // 5. Volumetric Neon-Blue / Moonlight Shafts (5 additive skybeams, auto-disabled on Low)
  const lightShafts: THREE.Mesh[] = [];
  const shaftMat = own(createVolumetricShaftMaterial('#818cf8', 0.14));
  const shaftGeo = own(new THREE.CylinderGeometry(4.0, 14.0, 96, 12, 1, true));
  const shaftTs = [0.06, 0.25, 0.48, 0.68, 0.88];
  for (let i = 0; i < shaftTs.length; i++) {
    const pt = curve.getPointAt(shaftTs[i]);
    const shaft = new THREE.Mesh(shaftGeo, shaftMat);
    const side = i % 2 === 0 ? 1 : -1;
    shaft.position.set(pt.x + side * 28, pt.y + 38, pt.z - 16);
    shaft.rotation.z = side * 0.16;
    shaft.renderOrder = 3;
    group.add(shaft);
    lightShafts.push(shaft);
  }

  // 6. Urban Boulevard Ornamental Trees with Nocturnal Backlit Subsurface Scattering & Shadow Wrap
  const boulevardTreeMats: THREE.Matrix4[] = [];
  const treeSamples = 28;
  for (let i = 0; i < treeSamples; i++) {
    const t = (i + 0.35) / treeSamples;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const lim = getTrackLimitsAt(t);
    const side = i % 2 === 0 ? -1 : 1;
    const tp = pt.clone().addScaledVector(right, side * (lim.rockClearanceRadius + 4.8));
    const check = getClosestSample(tp.x, tp.z);
    if (check.dist < check.sample.limits.rockClearanceRadius + 3.2) continue;
    const ty = sampleGroundHeight(tp.x, tp.z);
    const s = 0.72 + seededRand() * 0.35;
    dummy.position.set(tp.x, ty - 0.1, tp.z);
    dummy.rotation.set(0, seededRand() * Math.PI * 2, 0);
    dummy.scale.setScalar(s);
    dummy.updateMatrix();
    boulevardTreeMats.push(dummy.matrix.clone());
    ctx.addCylinderCollider(tp.x, ty + 2.6 * s, tp.z, 2.6 * s, 0.46 * s, 'tree');
  }
  if (boulevardTreeMats.length > 0) {
    mountInstancedGLBProp(
      '/assets/props/oak_tree.glb',
      group,
      boulevardTreeMats,
      {
        targetHeight: 8.2,
        castShadow: false,
        receiveShadow: true,
        foliageSssColor: '#38bdf8',
      },
      () => disposed,
      own
    );
  }

  return {
    lightShafts,
    setPlanarReflectionsEnabled: (enabled: boolean) => {
      basinReflector.visible = enabled;
      basinFallback.visible = !enabled;
    },
    updateShaders: (timeSec: number) => {
      basinCausticsMat.uniforms.uTime.value = timeSec;
      shaftMat.uniforms.uTime.value = timeSec;
    },
    dispose: () => {
      disposed = true;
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
