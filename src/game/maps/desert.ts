import * as THREE from 'three';
import { createGLTFLoader, loadKTX2Texture } from '../ktx2';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createRallyRoadTextures } from '../textures';
import {
  applySubsurfaceScattering,
  createBlendedDesertTerrainMaterial,
  createVolumetricShaftMaterial,
  createWaterCausticsMaterial,
  DESERT_SUN_DIR,
  ensureAOChannel,
} from '../shaders';
import type { MapConfig, MapSceneryContext, MapSceneryResult, TrackLimitsConfig } from './types';

export const DESERT_TRACK_LIMITS: TrackLimitsConfig = {
  carWidthMeters: 2.4,
  shoulderCarWidths: 1.5,
  sharpCornerExtraCarWidths: 1.0,
  cornerCurvatureStart: 0.30,
  cornerCurvatureFull: 0.62,
  shoulderDrag: 0.28,
  offTrackDrag: 1.15,
  offTrackResetSeconds: 3.0,
  rockClearanceBufferMeters: 1.5,
};

export const DESERT_MAP_CONFIG: MapConfig = {
  id: 'desert',
  name: 'Mojave Canyon',
  subtitle: 'Sun-Baked Red-Rock Rally Circuit',
  badge: 'Desert Rally',
  accentColor: '#f59e0b',
  available: true,
  track: {
    controlPoints: [
      [0, 0, 0],
      [0, 0, -95],
      [45, 2.2, -165],
      [135, 5.5, -180],
      [215, 4.0, -125],
      [235, 1.2, -35],
      [185, 0.5, 45],
      [210, 2.0, 125],
      [135, 4.5, 185],
      [45, 2.0, 170],
      [-45, 1.0, 125],
      [-60, 0.5, 55],
    ],
    roadWidth: 17,
    checkpointCount: 12,
    boostPadTs: [0.06, 0.28, 0.56, 0.84],
    terrainSize: 720,
    terrainSegs: 112,
    terrainCenter: [85, 5],
    limits: DESERT_TRACK_LIMITS,
    aiRivals: [
      { id: 'ai-1', name: 'Scorpion', vehicleId: 'mirage-gt', t: 0.995, lane: 3.4, speed: 44 },
      { id: 'ai-2', name: 'Sandstorm', vehicleId: 'baja-titan', t: 0.977, lane: 3.4, speed: 41 },
      { id: 'ai-3', name: 'Sidewinder', vehicleId: 'dune-viper', t: 0.968, lane: -3.4, speed: 38 },
    ],
    sampleGroundHeight: (x, z, roadY, dist, roadWidth) => {
      // Domain-warped wind-sculpted natural desert dunes (barchan ridges + rolling swells)
      const warpX = x + Math.sin(z * 0.013) * 18.0;
      const warpZ = z + Math.cos(x * 0.011) * 16.0;
      const ridge1 = 1.0 - Math.abs(Math.sin(warpX * 0.018 + warpZ * 0.012));
      const ridge2 = 1.0 - Math.abs(Math.sin(warpX * 0.032 - warpZ * 0.024 + 1.4));
      const swell = Math.sin(x * 0.0085 - z * 0.0105) * 4.8;
      const dune = Math.pow(ridge1, 1.55) * 7.8 + Math.pow(ridge2, 1.4) * 2.9 + swell - 3.6;

      const halfRoad = roadWidth * 0.55;
      if (dist <= halfRoad) {
        return roadY;
      }
      const blend = THREE.MathUtils.smoothstep(dist, halfRoad, halfRoad + 30);
      const outerRise = Math.max(0, (dist - 140) * 0.085);
      return THREE.MathUtils.lerp(roadY, roadY + dune + outerRise, blend);
    },
    surfaceZones: [],
  },
  sky: {
    hdriUrl: '/assets/hdri/syferfontein_1d_clear_puresky_1k.hdr',
    backgroundIntensity: 0.95,
    fogColor: '#c88e5a',
    fogDensity: 0.00095,
    envIntensity: { low: 0.46, medium: 0.54, high: 0.62 },
  },
  lighting: {
    hemiSky: '#ffe8c8',
    hemiGround: '#8c623d',
    hemiIntensity: 0.42,
    sunColor: '#ffc98c',
    sunIntensity: 3.15,
    exposure: 0.94,
    enableLightShafts: true,
    colorGrade: {
      exposure: 1.02,
      contrast: 1.02,
      saturation: 1.1,
      vignette: 0.18,
      heatStrength: { low: 0.0, medium: 0.55, high: 0.95 },
    },
  },
  ground: {
    terrainFriction: 1.05,
    terrainRestitution: 0.04,
    createTerrainMaterial: () => {
      const mat = createBlendedDesertTerrainMaterial();
      return {
        material: mat,
        dispose: () => {
          (mat.userData.disposeKTX2 as (() => void) | undefined)?.();
          mat.dispose();
        },
      };
    },
    createRoadMaterial: () => {
      const roadPBR = createRallyRoadTextures();
      const mat = new THREE.MeshStandardMaterial({
        map: roadPBR.map,
        normalMap: roadPBR.normalMap,
        normalScale: new THREE.Vector2(1.35, 1.35),
        roughnessMap: roadPBR.roughnessMap,
        roughness: 1.0,
        aoMap: roadPBR.aoMap,
        aoMapIntensity: 0.82,
        metalness: 0.02,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      return {
        material: mat,
        dispose: () => {
          roadPBR.map.dispose();
          roadPBR.normalMap.dispose();
          roadPBR.roughnessMap.dispose();
          roadPBR.aoMap.dispose();
          mat.dispose();
        },
      };
    },
    tireTrackColor: '#5c3c22',
  },
  scenery: {
    build: buildDesertScenery,
  },
  weather: {
    dustColor: '#ddb484',
    driftColor: '#e8c394',
    ambientMoteColor: '#ffe8bf',
    ambientMoteMode: 'wind',
  },
  grip: {
    roadGripMultiplier: 1.0,
  },
  sounds: {
    surfaceType: 'sand',
    skidBaseFreq: 750,
    skidQ: 1.4,
  },
  cars: {
    allowedVehicleIds: ['dune-viper', 'baja-titan', 'mirage-gt'],
    defaultVehicleId: 'dune-viper',
  },
};

function buildDesertScenery(ctx: MapSceneryContext): MapSceneryResult {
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

  // Real Poly Haven CC0 PBR Sandstone Rock Material (KTX2 compressed) for Mesas, Boulders & Canyon Arches
  const bindRockKTX2 = (
    mat: THREE.MeshStandardMaterial,
    rx: number,
    ry: number
  ) => {
    const hDiff = own(loadKTX2Texture(
      '/assets/textures/rock_boulder_dry_diff_1k.ktx2',
      '/assets/textures/rock_boulder_dry_diff_1k.jpg',
      { isColor: true, repeatX: rx, repeatY: ry, anisotropy: 4 },
      (t) => { mat.map = t; mat.needsUpdate = true; }
    ));
    const hNor = own(loadKTX2Texture(
      '/assets/textures/rock_boulder_dry_nor_1k.ktx2',
      '/assets/textures/rock_boulder_dry_nor_1k.jpg',
      { isColor: false, isNormal: true, repeatX: rx, repeatY: ry, anisotropy: 4 },
      (t) => { mat.normalMap = t; mat.needsUpdate = true; }
    ));
    const hRough = own(loadKTX2Texture(
      '/assets/textures/rock_boulder_dry_rough_1k.ktx2',
      '/assets/textures/rock_boulder_dry_rough_1k.jpg',
      { isColor: false, repeatX: rx, repeatY: ry, anisotropy: 4 },
      (t) => { mat.roughnessMap = t; mat.needsUpdate = true; }
    ));
    const hAo = own(loadKTX2Texture(
      '/assets/textures/rock_boulder_dry_ao_1k.ktx2',
      '/assets/textures/rock_boulder_dry_ao_1k.jpg',
      { isColor: false, repeatX: rx, repeatY: ry, anisotropy: 4 },
      (t) => { mat.aoMap = t; mat.needsUpdate = true; }
    ));
    mat.map = hDiff.placeholder;
    mat.normalMap = hNor.placeholder;
    mat.roughnessMap = hRough.placeholder;
    mat.aoMap = hAo.placeholder;
  };

  const rockMat = own(new THREE.MeshStandardMaterial({
    color: '#d99e7c',
    normalScale: new THREE.Vector2(1.45, 1.45),
    roughness: 1.0,
    aoMapIntensity: 0.88,
    metalness: 0.03,
  }));
  bindRockKTX2(rockMat, 3, 2);

  const boulderMat = own(new THREE.MeshStandardMaterial({
    color: '#cc8f6c',
    normalScale: new THREE.Vector2(1.55, 1.55),
    roughness: 1.0,
    aoMapIntensity: 0.9,
    metalness: 0.03,
  }));
  bindRockKTX2(boulderMat, 1.5, 1.5);

  const volumetricMat = own(createVolumetricShaftMaterial());
  const shaftGeo = own(new THREE.CylinderGeometry(3.5, 11.5, 52, 12, 1, true));
  const lightShafts: THREE.Mesh[] = [];

  for (const archT of [0.22, 0.44, 0.76]) {
    const pt = curve.getPointAt(archT);
    const tan = curve.getTangentAt(archT).normalize();
    const archBaseRadius = 5.2;
    const archHalf =
      roadHalfWidth + maxShoulder + limitsConfig.rockClearanceBufferMeters + archBaseRadius + 0.8;
    buildCanyonArch(group, pt, tan, archHalf, rockMat, own);

    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    for (const side of [-1, 1]) {
      const bp = pt.clone().addScaledVector(right, side * archHalf);
      addCylinderCollider(bp.x, bp.y + 7.0, bp.z, 7.0, archBaseRadius, 'arch');
    }

    const shaft = new THREE.Mesh(shaftGeo, volumetricMat);
    shaft.position.set(pt.x, pt.y + 18, pt.z);
    shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), DESERT_SUN_DIR);
    group.add(shaft);
    lightShafts.push(shaft);
  }

  for (const [sx, sz] of [
    [12, -32],
    [148, 62],
  ]) {
    const sy = sampleGroundHeight(sx, sz);
    const shaft = new THREE.Mesh(shaftGeo, volumetricMat);
    shaft.position.set(sx, sy + 20, sz);
    shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), DESERT_SUN_DIR);
    group.add(shaft);
    lightShafts.push(shaft);
  }

  const seededRand = mulberry32(42026);
  const mesaPositions: [number, number, number, number][] = [
    [-95, -90, 32, 34],
    [110, -260, 44, 42],
    [295, -170, 38, 48],
    [310, 20, 42, 36],
    [280, 200, 36, 44],
    [70, 255, 48, 38],
    [-125, 165, 36, 40],
    [-130, 15, 28, 30],
    [95, -20, 26, 26],
    [72, 65, 22, 22],
  ];
  const minTrackCorridor =
    roadHalfWidth + maxShoulder + limitsConfig.rockClearanceBufferMeters + 2.5;
  const pushClearOfTrack = (x: number, z: number, objRadius: number): { x: number; z: number } => {
    let cx = x;
    let cz = z;
    const reqDist = minTrackCorridor + objRadius;
    for (let iter = 0; iter < 5; iter++) {
      const { sample, dist } = getClosestSample(cx, cz);
      if (dist >= reqDist) break;
      const dx = cx - sample.point.x;
      const dz = cz - sample.point.z;
      const len = Math.max(0.001, Math.hypot(dx, dz));
      const push = reqDist - dist + 1.5;
      cx += (dx / len) * push;
      cz += (dz / len) * push;
    }
    return { x: cx, z: cz };
  };

  for (const [rawMx, rawMz, radius, height] of mesaPositions) {
    const mesaColRadius = radius * 1.08;
    const safe = pushClearOfTrack(rawMx, rawMz, mesaColRadius);
    const my = sampleGroundHeight(safe.x, safe.z);
    const mesa = createMesa(radius, height, rockMat, seededRand, own);
    mesa.position.set(safe.x, my - 2.5, safe.z);
    group.add(mesa);
    addCylinderCollider(safe.x, my + height * 0.4, safe.z, height * 0.48, mesaColRadius, 'mesa');
  }

  // Desert Oasis with Real-Time Planar Reflections (Med/High) + Fast Fallback (Low) + Solid Palm Colliders
  const safeOasis = pushClearOfTrack(148, 62, 18.5);
  const oasisResult = buildDesertOasis(
    group,
    safeOasis.x,
    safeOasis.z,
    sampleGroundHeight(safeOasis.x, safeOasis.z),
    () => disposed,
    own
  );
  for (const p of oasisResult.palmPositions) {
    addCylinderCollider(p.x, p.y + 4.5, p.z, 4.5, 0.46, 'palm');
  }

  // Roadside Rally Pennant Flags & Dakar Corner Chevron Boards + Low Sharp-Corner Barriers
  const pushBarrierClear = (x: number, z: number, halfWidth: number): { x: number; z: number } => {
    let cx = x;
    let cz = z;
    for (let iter = 0; iter < 5; iter++) {
      const { sample, dist } = getClosestSample(cx, cz);
      const reqDist = sample.limits.rockClearanceRadius + halfWidth + 0.35;
      if (dist >= reqDist) break;
      const dx = cx - sample.point.x;
      const dz = cz - sample.point.z;
      const len = Math.max(0.001, Math.hypot(dx, dz));
      const push = reqDist - dist + 0.25;
      cx += (dx / len) * push;
      cz += (dz / len) * push;
    }
    return { x: cx, z: cz };
  };
  buildRoadsideDetails(group, curve, getTrackLimitsAt, own);
  buildCornerChevrons(group, curve, getTrackLimitsAt, pushBarrierClear, boulderMat, addBoxCollider, own);

  // Instanced Saguaro Cacti (with Subsurface Scattering), Desert Shrubs & Smooth PBR Boulders
  const cactusMat = own(applySubsurfaceScattering(
    new THREE.MeshStandardMaterial({ color: '#3b6e38', roughness: 0.82 }),
    '#9be15d',
    0.45,
    0.26
  ));
  const shrubMat = own(new THREE.MeshStandardMaterial({ color: '#6b7042', roughness: 0.88 }));
  const dryShrubMat = own(new THREE.MeshStandardMaterial({ color: '#8a764c', roughness: 0.92 }));

  const cactusMatrices: THREE.Matrix4[] = [];
  const greenShrubMatrices: THREE.Matrix4[] = [];
  const dryShrubMatrices: THREE.Matrix4[] = [];
  const boulderMatrices: THREE.Matrix4[] = [];

  const dummy = new THREE.Object3D();
  for (let i = 0; i < 165; i++) {
    const rx = centerX + (seededRand() - 0.5) * 520;
    const rz = centerZ + (seededRand() - 0.5) * 480;
    const { dist } = getClosestSample(rx, rz);

    const roll = seededRand();
    if (roll < 0.34) {
      if (dist < minTrackCorridor + 1.2) continue;
      const ry = sampleGroundHeight(rx, rz);
      const s = 0.8 + seededRand() * 0.85;
      dummy.position.set(rx, ry - 0.15, rz);
      dummy.rotation.set(0, seededRand() * Math.PI * 2, 0);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      cactusMatrices.push(dummy.matrix.clone());
      addCylinderCollider(rx, ry + 2.2 * s, rz, 2.2 * s, 0.42 * s, 'tree');
    } else if (roll < 0.72) {
      if (dist < minTrackCorridor + 1.4) continue;
      const ry = sampleGroundHeight(rx, rz);
      const s = 0.8 + seededRand() * 1.1;
      dummy.position.set(rx, ry + 0.15 * s, rz);
      dummy.rotation.set(0, seededRand() * Math.PI * 2, 0);
      dummy.scale.set(s * 1.25, s * 0.72, s * 1.15);
      dummy.updateMatrix();
      if (seededRand() > 0.4) {
        greenShrubMatrices.push(dummy.matrix.clone());
      } else {
        dryShrubMatrices.push(dummy.matrix.clone());
      }
    } else {
      const s = 1.1 + seededRand() * 3.2;
      const sx = s * (1.15 + seededRand() * 0.28);
      const sy = s * (0.58 + seededRand() * 0.32);
      const sz = s * (0.95 + seededRand() * 0.25);
      const visualRadius = Math.max(sx, sz) * 1.08;
      if (dist < minTrackCorridor + visualRadius) continue;

      const ry = sampleGroundHeight(rx, rz);
      dummy.position.set(rx, ry + sy * 0.22, rz);
      dummy.rotation.set(seededRand() * 0.35, seededRand() * Math.PI * 2, seededRand() * 0.35);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      boulderMatrices.push(dummy.matrix.clone());

      if (s >= 1.15) {
        addCylinderCollider(rx, ry + sy * 0.55, rz, sy * 0.78, visualRadius * 0.94, 'rock');
      }
    }
  }

  if (cactusMatrices.length > 0) {
    const trunkGeo = own(new THREE.CapsuleGeometry(0.32, 3.8, 4, 7));
    trunkGeo.translate(0, 2.2, 0);
    const trunkInst = new THREE.InstancedMesh(trunkGeo, cactusMat, cactusMatrices.length);
    trunkInst.frustumCulled = false;
    trunkInst.castShadow = true;
    trunkInst.receiveShadow = true;

    const armGeo = own(new THREE.CapsuleGeometry(0.21, 1.35, 3, 6));
    armGeo.rotateZ(0.25);
    armGeo.translate(-0.68, 2.45, 0);
    const armInst = new THREE.InstancedMesh(armGeo, cactusMat, cactusMatrices.length);
    armInst.frustumCulled = false;
    armInst.castShadow = true;

    cactusMatrices.forEach((m, idx) => {
      trunkInst.setMatrixAt(idx, m);
      armInst.setMatrixAt(idx, m);
    });
    trunkInst.instanceMatrix.needsUpdate = true;
    armInst.instanceMatrix.needsUpdate = true;
    group.add(trunkInst, armInst);
  }

  const shrubGeo = own(new THREE.IcosahedronGeometry(0.85, 1));
  displaceRockGeometry(shrubGeo, 0.32, 91);
  const addInstancedGroup = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    mats: THREE.Matrix4[],
    castShadow: boolean
  ) => {
    if (mats.length === 0) return;
    const inst = new THREE.InstancedMesh(geo, mat, mats.length);
    inst.frustumCulled = false;
    inst.castShadow = castShadow;
    inst.receiveShadow = true;
    mats.forEach((m, idx) => inst.setMatrixAt(idx, m));
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };
  addInstancedGroup(shrubGeo, shrubMat, greenShrubMatrices, false);
  addInstancedGroup(shrubGeo, dryShrubMat, dryShrubMatrices, false);

  const boulderGeo = own(createSmoothRockGeometry(1.0, 2, 0.22, 404));
  addInstancedGroup(boulderGeo, boulderMat, boulderMatrices, true);

  return {
    lightShafts,
    setPlanarReflectionsEnabled: oasisResult.setPlanarReflectionsEnabled,
    updateShaders: (timeSec: number) => {
      volumetricMat.uniforms.uTime.value = timeSec;
      oasisResult.updateCaustics(timeSec);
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

function displaceRockGeometry(geo: THREE.BufferGeometry, strength: number, seed: number) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n =
      Math.sin(x * 1.9 + seed) * Math.cos(z * 1.7 - seed * 0.5) * 0.55 +
      Math.sin((x + y + z) * 3.1 + seed * 1.3) * 0.45;
    const scale = 1 + n * strength;
    pos.setXYZ(i, x * scale, y * (1 + n * strength * 0.55), z * scale);
  }
  geo.computeVertexNormals();
  ensureAOChannel(geo);
}

function createSmoothRockGeometry(
  radius: number,
  detail: number,
  strength: number,
  seed: number
): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(radius, detail);
  const welded = mergeVertices(raw, 1e-4);
  raw.dispose();
  displaceRockGeometry(welded, strength, seed);
  return welded;
}

function createMesa(
  radius: number,
  height: number,
  mat: THREE.Material,
  rand: () => number,
  own: <T extends { dispose: () => void }>(r: T) => T
): THREE.Group {
  const g = new THREE.Group();
  const baseGeo = own(new THREE.CylinderGeometry(radius * 0.72, radius * 1.06, height * 0.45, 16, 4));
  displaceRockGeometry(baseGeo, 0.14, rand() * 50);
  const base = new THREE.Mesh(baseGeo, mat);
  base.position.y = height * 0.22;
  base.castShadow = true;
  base.receiveShadow = true;

  const midGeo = own(new THREE.CylinderGeometry(radius * 0.62, radius * 0.74, height * 0.42, 16, 4));
  displaceRockGeometry(midGeo, 0.12, rand() * 80);
  const mid = new THREE.Mesh(midGeo, mat);
  mid.position.y = height * 0.62;
  mid.castShadow = true;
  mid.receiveShadow = true;

  const capGeo = own(new THREE.CylinderGeometry(radius * 0.54, radius * 0.64, height * 0.18, 16, 2));
  displaceRockGeometry(capGeo, 0.08, rand() * 110);
  const cap = new THREE.Mesh(capGeo, mat);
  cap.position.y = height * 0.89;
  cap.castShadow = true;
  cap.receiveShadow = true;

  g.add(base, mid, cap);
  return g;
}

function buildCanyonArch(
  parent: THREE.Group,
  pos: THREE.Vector3,
  tan: THREE.Vector3,
  halfSpan: number,
  rockMat: THREE.Material,
  own: <T extends { dispose: () => void }>(r: T) => T
) {
  const group = new THREE.Group();
  const archSegments = 11;
  const archHeight = 16.5;
  const segGeo = own(createSmoothRockGeometry(4.8, 2, 0.18, 333));

  for (let i = 0; i <= archSegments; i++) {
    const u = i / archSegments;
    const angle = u * Math.PI;
    const x = Math.cos(angle) * halfSpan;
    const y = Math.sin(angle) * archHeight;
    const seg = new THREE.Mesh(segGeo, rockMat);
    seg.position.set(x, y, 0);
    const thickness = i === 0 || i === archSegments ? 1.38 : 1.05;
    seg.scale.set(thickness, thickness * 1.15, thickness * 1.05);
    seg.rotation.set(i * 0.4, i * 0.7, angle);
    seg.castShadow = true;
    seg.receiveShadow = true;
    group.add(seg);
  }

  group.position.copy(pos);
  group.lookAt(pos.clone().add(tan));
  parent.add(group);
}

function buildDesertOasis(
  parent: THREE.Group,
  x: number,
  z: number,
  y: number,
  isDisposed: () => boolean,
  own: <T extends { dispose: () => void }>(r: T) => T
): {
  palmPositions: THREE.Vector3[];
  setPlanarReflectionsEnabled: (enabled: boolean) => void;
  updateCaustics: (timeSec: number) => void;
} {
  // Real-time Planar Reflection mirror for the Oasis pool (Med/High), with zero-cost fallback on Low
  const reflectGeo = own(new THREE.CircleGeometry(14.5, 32));
  const reflector = new Reflector(reflectGeo, {
    clipBias: 0.003,
    textureWidth: 512,
    textureHeight: 512,
    color: 0x7fd4d4,
  });
  reflector.rotation.x = -Math.PI / 2;
  reflector.position.set(x, y + 0.09, z);
  parent.add(reflector);
  own({ dispose: () => reflector.dispose() });

  const waterGeo = own(new THREE.CircleGeometry(14.5, 24));
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = own(new THREE.MeshStandardMaterial({
    color: '#1b6d72',
    roughness: 0.16,
    metalness: 0.12,
    envMapIntensity: 0.9,
  }));
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.position.set(x, y + 0.08, z);
  water.receiveShadow = true;
  water.visible = false;
  parent.add(water);

  // Animated refracted Water Caustics dancing across the oasis pool surface
  const causticsGeo = own(new THREE.CircleGeometry(14.3, 32));
  causticsGeo.rotateX(-Math.PI / 2);
  const causticsMat = own(createWaterCausticsMaterial());
  const causticsMesh = new THREE.Mesh(causticsGeo, causticsMat);
  causticsMesh.position.set(x, y + 0.12, z);
  causticsMesh.renderOrder = 2;
  parent.add(causticsMesh);

  const setPlanarReflectionsEnabled = (enabled: boolean) => {
    reflector.visible = enabled;
    water.visible = !enabled;
  };
  const updateCaustics = (timeSec: number) => {
    causticsMat.uniforms.uTime.value = timeSec;
  };

  const rimGeo = own(new THREE.RingGeometry(13.8, 17.8, 24));
  rimGeo.rotateX(-Math.PI / 2);
  const rimMat = own(new THREE.MeshStandardMaterial({ color: '#8f6b43', roughness: 0.92 }));
  const rim = new THREE.Mesh(rimGeo, rimMat);
  rim.position.set(x, y + 0.05, z);
  rim.receiveShadow = true;
  parent.add(rim);

  const palmPositions: THREE.Vector3[] = [];
  const palmTransformsA: THREE.Matrix4[] = [];
  const palmTransformsB: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();
  const totalPalms = 12;

  for (let i = 0; i < totalPalms; i++) {
    const angle = (i / totalPalms) * Math.PI * 2 + 0.25;
    const dist = 15.6 + (i % 3) * 2.4;
    const px = x + Math.cos(angle) * dist;
    const pz = z + Math.sin(angle) * dist;
    const scale = 0.85 + (i % 3) * 0.18;

    palmPositions.push(new THREE.Vector3(px, y, pz));
    dummy.position.set(px, y - 0.15, pz);
    dummy.rotation.set(0, angle + i * 1.1, 0);
    dummy.scale.setScalar(scale);
    dummy.updateMatrix();

    if (i % 2 === 0) palmTransformsA.push(dummy.matrix.clone());
    else palmTransformsB.push(dummy.matrix.clone());
  }

  const gltfLoader = createGLTFLoader();
  gltfLoader
    .loadAsync('/assets/props/palm_trees.glb')
    .then((gltf) => {
      if (isDisposed()) return;
      const mountInstancedPalm = (nodeName: string, matrices: THREE.Matrix4[]) => {
        if (matrices.length === 0) return;
        const src = gltf.scene.getObjectByName(nodeName) as THREE.Mesh | undefined;
        if (!src || !src.isMesh) return;

        const geo = own(src.geometry.clone());
        geo.computeBoundingBox();
        const box = geo.boundingBox!;
        const rawH = Math.max(0.1, box.max.y - box.min.y);
        const normScale = 10.5 / rawH;
        geo.translate(-(box.min.x + box.max.x) * 0.5, -box.min.y, -(box.min.z + box.max.z) * 0.5);
        geo.scale(normScale, normScale, normScale);

        const srcMat = src.material as THREE.MeshStandardMaterial;
        if (srcMat?.map) {
          srcMat.map.colorSpace = THREE.SRGBColorSpace;
          srcMat.map.anisotropy = 4;
        }
        const mat = own(applySubsurfaceScattering(srcMat.clone(), '#b5e48c', 0.52, 0.28));
        mat.roughness = 0.82;
        mat.metalness = 0.02;
        mat.side = THREE.DoubleSide;

        const inst = new THREE.InstancedMesh(geo, mat, matrices.length);
        inst.frustumCulled = false;
        inst.castShadow = true;
        inst.receiveShadow = true;
        matrices.forEach((m, idx) => inst.setMatrixAt(idx, m));
        inst.instanceMatrix.needsUpdate = true;
        parent.add(inst);
      };

      mountInstancedPalm('Environment_PalmTree_3', palmTransformsA);
      mountInstancedPalm('Environment_PalmTree_1', palmTransformsB);
    })
    .catch(() => {
      // Gracefully skip if palm GLB unavailable
    });

  return { palmPositions, setPlanarReflectionsEnabled, updateCaustics };
}

function buildRoadsideDetails(
  parent: THREE.Group,
  curve: THREE.CatmullRomCurve3,
  getTrackLimitsAt: MapSceneryContext['getTrackLimitsAt'],
  own: <T extends { dispose: () => void }>(r: T) => T
) {
  const up = new THREE.Vector3(0, 1, 0);
  const poleMat = own(new THREE.MeshStandardMaterial({ color: '#27272a', roughness: 0.45, metalness: 0.6 }));

  const makeFeatherFlagMat = (primaryHex: string, stripeHex: string) => {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 128, 256);

    ctx.beginPath();
    ctx.moveTo(8, 248);
    ctx.lineTo(8, 12);
    ctx.quadraticCurveTo(92, 6, 118, 64);
    ctx.quadraticCurveTo(116, 172, 72, 232);
    ctx.lineTo(8, 248);
    ctx.closePath();
    ctx.clip();

    ctx.fillStyle = primaryHex;
    ctx.fillRect(0, 0, 128, 256);

    ctx.fillStyle = stripeHex;
    ctx.beginPath();
    ctx.moveTo(0, 145);
    ctx.lineTo(128, 95);
    ctx.lineTo(128, 132);
    ctx.lineTo(0, 182);
    ctx.closePath();
    ctx.fill();

    const shade = ctx.createLinearGradient(0, 0, 128, 0);
    shade.addColorStop(0, 'rgba(0,0,0,0.22)');
    shade.addColorStop(0.5, 'rgba(255,255,255,0.08)');
    shade.addColorStop(1, 'rgba(0,0,0,0.16)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, 128, 256);

    const tex = own(new THREE.CanvasTexture(c));
    tex.colorSpace = THREE.SRGBColorSpace;
    return own(applySubsurfaceScattering(
      new THREE.MeshStandardMaterial({
        map: tex,
        alphaTest: 0.4,
        side: THREE.DoubleSide,
        roughness: 0.72,
      }),
      '#ffb74d',
      0.55,
      0.24
    ));
  };

  const flagOrange = makeFeatherFlagMat('#ea580c', '#fef3c7');
  const flagCrimson = makeFeatherFlagMat('#b91c1c', '#f59e0b');

  const flagGeo = own(new THREE.PlaneGeometry(1.05, 2.75, 4, 6));
  const posAttr = flagGeo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i) + 0.525;
    const y = posAttr.getY(i);
    const waveZ = Math.sin(x * 3.8 + y * 1.4) * 0.14 * x;
    posAttr.setXYZ(i, x, y, waveZ);
  }
  flagGeo.computeVertexNormals();

  const count = 32;
  const poleGeo = own(new THREE.CylinderGeometry(0.035, 0.065, 4.3, 6));
  const poleInst = new THREE.InstancedMesh(poleGeo, poleMat, count);
  poleInst.frustumCulled = false;
  const orangeMats: THREE.Matrix4[] = [];
  const crimsonMats: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();

  for (let i = 0; i < count; i++) {
    const t = i / count;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const side = i % 2 === 0 ? 1 : -1;
    const limits = getTrackLimitsAt(t);
    const fPos = pt.clone().addScaledVector(right, side * (limits.offTrackRadius + 0.8));

    dummy.position.set(fPos.x, fPos.y + 2.1, fPos.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    poleInst.setMatrixAt(i, dummy.matrix);

    dummy.position.set(fPos.x, fPos.y + 2.85, fPos.z);
    dummy.lookAt(fPos.x + right.x * side * 10, fPos.y + 2.85, fPos.z + right.z * side * 10);
    dummy.updateMatrix();
    if (i % 2 === 0) orangeMats.push(dummy.matrix.clone());
    else crimsonMats.push(dummy.matrix.clone());
  }
  poleInst.instanceMatrix.needsUpdate = true;
  parent.add(poleInst);

  const oInst = new THREE.InstancedMesh(flagGeo, flagOrange, orangeMats.length);
  oInst.frustumCulled = false;
  orangeMats.forEach((m, idx) => oInst.setMatrixAt(idx, m));
  oInst.instanceMatrix.needsUpdate = true;

  const cInst = new THREE.InstancedMesh(flagGeo, flagCrimson, crimsonMats.length);
  cInst.frustumCulled = false;
  crimsonMats.forEach((m, idx) => cInst.setMatrixAt(idx, m));
  cInst.instanceMatrix.needsUpdate = true;
  parent.add(oInst, cInst);
}

function buildCornerChevrons(
  parent: THREE.Group,
  curve: THREE.CatmullRomCurve3,
  getTrackLimitsAt: MapSceneryContext['getTrackLimitsAt'],
  pushBarrierClear: (x: number, z: number, halfWidth: number) => { x: number; z: number },
  rockMat: THREE.Material,
  addBoxCollider: MapSceneryContext['addBoxCollider'],
  own: <T extends { dispose: () => void }>(r: T) => T
) {
  const up = new THREE.Vector3(0, 1, 0);
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#18181b';
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = '#f59e0b';
  for (let i = 0; i < 3; i++) {
    const x = 38 + i * 74;
    ctx.beginPath();
    ctx.moveTo(x, 18);
    ctx.lineTo(x + 34, 18);
    ctx.lineTo(x + 62, 64);
    ctx.lineTo(x + 34, 110);
    ctx.lineTo(x, 110);
    ctx.lineTo(x + 28, 64);
    ctx.closePath();
    ctx.fill();
  }
  const chevTex = own(new THREE.CanvasTexture(canvas));
  chevTex.colorSpace = THREE.SRGBColorSpace;
  const boardMat = own(new THREE.MeshStandardMaterial({ map: chevTex, roughness: 0.45 }));
  const postMat = own(new THREE.MeshStandardMaterial({ color: '#52525b', roughness: 0.6, metalness: 0.5 }));

  const panelMats: THREE.Matrix4[] = [];
  const postMats: THREE.Matrix4[] = [];
  const barrierMats: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();
  const postLocalL = new THREE.Vector3(-0.9, 0.7, 0);
  const postLocalR = new THREE.Vector3(0.9, 0.7, 0);

  const samples = 110;
  for (let i = 0; i < samples; i++) {
    const t = i / samples;
    const tNext = (t + 0.02) % 1;
    const tanNow = curve.getTangentAt(t).normalize();
    const tanNext = curve.getTangentAt(tNext).normalize();
    const crossY = new THREE.Vector3().crossVectors(tanNow, tanNext).y;
    if (Math.abs(crossY) < 0.075) continue;

    const outsideSign = crossY > 0 ? 1 : -1;
    const pt = curve.getPointAt(t);
    const right = new THREE.Vector3().crossVectors(tanNow, up).normalize();
    const limits = getTrackLimitsAt(t);
    const bPos = pt.clone().addScaledVector(right, outsideSign * (limits.offTrackRadius + 0.9));

    dummy.position.set(bPos.x, bPos.y + 1.65, bPos.z);
    dummy.lookAt(pt.x - tanNow.x * 14, bPos.y + 1.65, pt.z - tanNow.z * 14);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    panelMats.push(dummy.matrix.clone());

    const baseMatrix = new THREE.Matrix4().compose(
      bPos,
      dummy.quaternion,
      new THREE.Vector3(1, 1, 1)
    );
    postMats.push(baseMatrix.clone().multiply(new THREE.Matrix4().makeTranslation(postLocalL.x, postLocalL.y, 0)));
    postMats.push(baseMatrix.clone().multiply(new THREE.Matrix4().makeTranslation(postLocalR.x, postLocalR.y, 0)));

    if (Math.abs(crossY) >= 0.115) {
      const barrierHalfWidth = 0.72;
      const barrierCenterOffset = limits.rockClearanceRadius + barrierHalfWidth + 0.35;
      const rawBarPos = pt.clone().addScaledVector(right, outsideSign * barrierCenterOffset);
      const safeBar = pushBarrierClear(rawBarPos.x, rawBarPos.z, barrierHalfWidth);
      const barPos = new THREE.Vector3(safeBar.x, rawBarPos.y, safeBar.z);
      const yaw = Math.atan2(tanNow.x, tanNow.z);
      const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);
      barrierMats.push(
        new THREE.Matrix4().compose(
          new THREE.Vector3(barPos.x, barPos.y + 0.52, barPos.z),
          q,
          new THREE.Vector3(1, 1, 1)
        )
      );
      addBoxCollider(barPos.x, barPos.y + 0.55, barPos.z, barrierHalfWidth, 0.58, 2.35, yaw, 'rock');
    }
  }

  if (panelMats.length > 0) {
    const pGeo = own(new THREE.BoxGeometry(2.8, 1.25, 0.14));
    const pInst = new THREE.InstancedMesh(pGeo, boardMat, panelMats.length);
    pInst.frustumCulled = false;
    pInst.castShadow = true;
    panelMats.forEach((m, idx) => pInst.setMatrixAt(idx, m));
    pInst.instanceMatrix.needsUpdate = true;

    const postGeo = own(new THREE.CylinderGeometry(0.06, 0.06, 1.4, 6));
    const postInst = new THREE.InstancedMesh(postGeo, postMat, postMats.length);
    postInst.frustumCulled = false;
    postMats.forEach((m, idx) => postInst.setMatrixAt(idx, m));
    postInst.instanceMatrix.needsUpdate = true;
    parent.add(pInst, postInst);
  }

  if (barrierMats.length > 0) {
    const barGeo = own(new THREE.BoxGeometry(1.35, 1.05, 4.6));
    displaceRockGeometry(barGeo, 0.08, 777);
    const barInst = new THREE.InstancedMesh(barGeo, rockMat, barrierMats.length);
    barInst.frustumCulled = false;
    barInst.castShadow = true;
    barInst.receiveShadow = true;
    barrierMats.forEach((m, idx) => barInst.setMatrixAt(idx, m));
    barInst.instanceMatrix.needsUpdate = true;
    parent.add(barInst);
  }
}

function mulberry32(seed: number) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
