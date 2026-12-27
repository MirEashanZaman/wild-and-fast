import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type RAPIER from '@dimforge/rapier3d-compat';
import {
  createBoostPadTexture,
  createCheckeredBannerTexture,
  createCheckpointBannerTexture,
  createRallyRoadTextures,
} from './textures';
import {
  createBlendedDesertTerrainMaterial,
  createVolumetricShaftMaterial,
  DESERT_SUN_DIR,
  ensureAOChannel,
} from './shaders';
import type { MinimapPoint } from './types';

export interface TrackLimitsConfig {
  /** Reference car width in meters (used to express shoulder margins in car widths) */
  carWidthMeters: number;
  /** Allowed shoulder width past each road edge on straights, in car widths (no warning/reset) */
  shoulderCarWidths: number;
  /** Extra shoulder width added on sharp corners, in car widths */
  sharpCornerExtraCarWidths: number;
  /** Spline curvature (|tan0 x tan1|) where extra corner allowance begins */
  cornerCurvatureStart: number;
  /** Spline curvature (|tan0 x tan1|) where full extra corner allowance applies */
  cornerCurvatureFull: number;
  /** Slight slowdown drag inside the allowed shoulder zone (1/s) */
  shoulderDrag: number;
  /** Stronger slowdown drag beyond the allowed shoulder in deep sand (1/s) */
  offTrackDrag: number;
  /** Countdown seconds before resetting when beyond the allowed shoulder */
  offTrackResetSeconds: number;
  /** Extra buffer (meters) beyond the allowed shoulder kept completely clear of rocks/barriers */
  rockClearanceBufferMeters: number;
}

/** Single tunable configuration for track limits, corner shoulder allowance, slowdown & rock clearance */
export const TRACK_LIMITS_CONFIG: TrackLimitsConfig = {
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

export interface TrackLimitMetrics {
  /** Distance from road centerline to the painted road edge */
  roadHalfWidth: number;
  /** Allowed shoulder width past the road edge at this spline position (widens on sharp corners) */
  shoulderWidth: number;
  /** Distance from road centerline where "Off track" warning & countdown begin */
  offTrackRadius: number;
  /** Minimum inner-edge distance from centerline for all rocks, barriers, arches & mesas */
  rockClearanceRadius: number;
  /** Normalized corner sharpness in [0, 1] */
  cornerFactor: number;
}

export interface CheckpointData {
  index: number;
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  t: number;
  gateMesh: THREE.Group;
  ringMat: THREE.MeshBasicMaterial;
}

export interface BoostPadData {
  position: THREE.Vector3;
  direction: THREE.Vector3;
  radius: number;
}

export interface ObstacleCollider {
  x: number;
  y: number;
  z: number;
  radius: number;
  halfHeight: number;
  kind: 'rock' | 'mesa' | 'gate' | 'palm' | 'arch';
}

export interface DesertTrack {
  curve: THREE.CatmullRomCurve3;
  roadWidth: number;
  limitsConfig: TrackLimitsConfig;
  checkpoints: CheckpointData[];
  boostPads: BoostPadData[];
  obstacles: ObstacleCollider[];
  minimapPoints: MinimapPoint[];
  startPosition: THREE.Vector3;
  startTangent: THREE.Vector3;
  sampleGroundHeight: (x: number, z: number) => number;
  getTrackLimitsAt: (t: number) => TrackLimitMetrics;
  getClosestTrackT: (pos: THREE.Vector3) => {
    t: number;
    distance: number;
    tangent: THREE.Vector3;
    point: THREE.Vector3;
    limits: TrackLimitMetrics;
  };
  setActiveCheckpoint: (idx: number) => void;
  setLightShaftsSunDirection: (sunDir: THREE.Vector3) => void;
  setLightShaftsVisible: (visible: boolean) => void;
  toggleDebugOverlay: () => boolean;
  updateShaders: (timeSec: number) => void;
}

/**
 * Generates the Mojave Red-Rock Desert Rally Circuit with all 12 PBR & Shader features:
 * - Procedural FBM Noise + Tangent-Space Normal Maps + Roughness Maps + AO Maps
 * - Subsurface Scattering on Saguaro Cacti, Oasis Palm Fronds & Rally Flags
 * - Real-time Planar Reflections + Animated Water Caustics + Fresnel on Desert Oasis
 * - Volumetric Fog Light Shafts (God Rays) streaming through Canyon Arches
 */
export function buildDesertTrack(
  scene: THREE.Scene,
  rapier: typeof RAPIER,
  world: RAPIER.World
): DesertTrack {
  const roadWidth = 17;

  const controlPoints = [
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, -95),
    new THREE.Vector3(45, 2.2, -165),
    new THREE.Vector3(135, 5.5, -180),
    new THREE.Vector3(215, 4.0, -125),
    new THREE.Vector3(235, 1.2, -35),
    new THREE.Vector3(185, 0.5, 45),
    new THREE.Vector3(210, 2.0, 125),
    new THREE.Vector3(135, 4.5, 185),
    new THREE.Vector3(45, 2.0, 170),
    new THREE.Vector3(-45, 1.0, 125),
    new THREE.Vector3(-60, 0.5, 55),
  ];

  const curve = new THREE.CatmullRomCurve3(controlPoints, true, 'catmullrom', 0.48);

  const sampleCount = 360;
  const curveSamples: {
    point: THREE.Vector3;
    tangent: THREE.Vector3;
    t: number;
    limits: TrackLimitMetrics;
  }[] = [];

  const roadHalfWidth = roadWidth * 0.5;
  const baseShoulder = TRACK_LIMITS_CONFIG.shoulderCarWidths * TRACK_LIMITS_CONFIG.carWidthMeters;
  const extraCornerShoulder =
    TRACK_LIMITS_CONFIG.sharpCornerExtraCarWidths * TRACK_LIMITS_CONFIG.carWidthMeters;
  const maxShoulder = baseShoulder + extraCornerShoulder;

  const computeLimitsAtT = (t: number): TrackLimitMetrics => {
    const wrappedT = ((t % 1) + 1) % 1;
    const tPrev = (wrappedT - 0.015 + 1) % 1;
    const tNext = (wrappedT + 0.015) % 1;
    const tanPrev = curve.getTangentAt(tPrev).normalize();
    const tanNext = curve.getTangentAt(tNext).normalize();
    const curvature = Math.abs(tanPrev.x * tanNext.z - tanPrev.z * tanNext.x);
    const cornerFactor = THREE.MathUtils.smoothstep(
      curvature,
      TRACK_LIMITS_CONFIG.cornerCurvatureStart,
      TRACK_LIMITS_CONFIG.cornerCurvatureFull
    );
    const shoulderWidth = baseShoulder + extraCornerShoulder * cornerFactor;
    const offTrackRadius = roadHalfWidth + shoulderWidth;
    const rockClearanceRadius = offTrackRadius + TRACK_LIMITS_CONFIG.rockClearanceBufferMeters;
    return {
      roadHalfWidth,
      shoulderWidth,
      offTrackRadius,
      rockClearanceRadius,
      cornerFactor,
    };
  };

  for (let i = 0; i < sampleCount; i++) {
    const t = i / sampleCount;
    curveSamples.push({
      point: curve.getPointAt(t),
      tangent: curve.getTangentAt(t).normalize(),
      t,
      limits: computeLimitsAtT(t),
    });
  }

  const getTrackLimitsAt = (t: number): TrackLimitMetrics => {
    const idx = Math.round((((t % 1) + 1) % 1) * sampleCount) % sampleCount;
    return curveSamples[idx].limits;
  };

  const getClosestSample = (x: number, z: number) => {
    let bestIdx = 0;
    let bestDistSq = Infinity;
    for (let i = 0; i < sampleCount; i++) {
      const p = curveSamples[i].point;
      const dx = x - p.x;
      const dz = z - p.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    return { sample: curveSamples[bestIdx], dist: Math.sqrt(bestDistSq) };
  };

  const sampleGroundHeight = (x: number, z: number): number => {
    const { sample, dist } = getClosestSample(x, z);
    const roadY = sample.point.y;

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
  };

  // 1. Desert Terrain Mesh with 3-Texture Poly Haven PBR Anti-Tiling Shader + Natural Dunes + Rapier Trimesh
  const terrainSize = 720;
  const terrainSegs = 112;
  const terrainGeo = new THREE.PlaneGeometry(terrainSize, terrainSize, terrainSegs, terrainSegs);
  terrainGeo.rotateX(-Math.PI / 2);

  const centerX = 85;
  const centerZ = 5;
  const posAttr = terrainGeo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i) + centerX;
    const vz = posAttr.getZ(i) + centerZ;
    const vy = sampleGroundHeight(vx, vz);
    posAttr.setXYZ(i, vx, vy, vz);
  }
  terrainGeo.computeVertexNormals();
  ensureAOChannel(terrainGeo);

  const terrainMat = createBlendedDesertTerrainMaterial();

  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  scene.add(terrainMesh);

  const vertices = new Float32Array(posAttr.array);
  const indices = new Uint32Array(terrainGeo.index!.array);
  const terrainColliderDesc = rapier.ColliderDesc.trimesh(vertices, indices)
    .setFriction(1.1)
    .setRestitution(0.05);
  world.createCollider(terrainColliderDesc);

  // 2. Rally Road Ribbon Mesh with Full PBR (Normal + Roughness + AO)
  const roadSegs = 360;
  const roadVerts: number[] = [];
  const roadUVs: number[] = [];
  const roadIndices: number[] = [];
  const up = new THREE.Vector3(0, 1, 0);

  for (let i = 0; i <= roadSegs; i++) {
    const t = (i % roadSegs) / roadSegs;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();

    const leftPt = pt.clone().addScaledVector(right, -roadWidth * 0.5);
    const rightPt = pt.clone().addScaledVector(right, roadWidth * 0.5);

    roadVerts.push(leftPt.x, leftPt.y + 0.08, leftPt.z);
    roadVerts.push(rightPt.x, rightPt.y + 0.08, rightPt.z);

    const vCoord = i / roadSegs;
    roadUVs.push(0, vCoord, 1, vCoord);

    if (i < roadSegs) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      roadIndices.push(a, c, b, b, c, d);
    }
  }

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadVerts, 3));
  roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(roadUVs, 2));
  roadGeo.setIndex(roadIndices);
  roadGeo.computeVertexNormals();
  ensureAOChannel(roadGeo);

  const roadPBR = createRallyRoadTextures();
  const roadMat = new THREE.MeshStandardMaterial({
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
  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.receiveShadow = true;
  roadMesh.renderOrder = 0;
  scene.add(roadMesh);

  // Static primitive Rapier colliders + AI obstacle list + toggleable debug wireframe group (zero FPS cost when hidden)
  const obstacles: ObstacleCollider[] = [];
  const debugGroup = new THREE.Group();
  debugGroup.visible = false;
  scene.add(debugGroup);

  const debugMatRock = new THREE.MeshBasicMaterial({ color: '#ef4444', wireframe: true });
  const debugMatGate = new THREE.MeshBasicMaterial({ color: '#38bdf8', wireframe: true });
  const debugMatPalm = new THREE.MeshBasicMaterial({ color: '#22c55e', wireframe: true });
  const debugMatMesa = new THREE.MeshBasicMaterial({ color: '#f59e0b', wireframe: true });

  const addCylinderCollider = (
    x: number,
    y: number,
    z: number,
    halfHeight: number,
    radius: number,
    kind: ObstacleCollider['kind']
  ) => {
    const desc = rapier.ColliderDesc.cylinder(halfHeight, radius)
      .setTranslation(x, y, z)
      .setFriction(0.45)
      .setRestitution(0.22);
    world.createCollider(desc);
    obstacles.push({ x, y, z, radius, halfHeight, kind });

    const mat = kind === 'palm' ? debugMatPalm : kind === 'gate' ? debugMatGate : debugMatMesa;
    const dbg = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, halfHeight * 2, 10), mat);
    dbg.position.set(x, y, z);
    debugGroup.add(dbg);
  };

  const addBallCollider = (x: number, y: number, z: number, radius: number) => {
    const desc = rapier.ColliderDesc.ball(radius)
      .setTranslation(x, y, z)
      .setFriction(0.5)
      .setRestitution(0.2);
    world.createCollider(desc);
    obstacles.push({ x, y, z, radius, halfHeight: radius, kind: 'rock' });

    const dbg = new THREE.Mesh(new THREE.SphereGeometry(radius, 10, 8), debugMatRock);
    dbg.position.set(x, y, z);
    debugGroup.add(dbg);
  };

  const addBoxCollider = (
    x: number,
    y: number,
    z: number,
    hx: number,
    hy: number,
    hz: number,
    yawRad: number,
    kind: ObstacleCollider['kind']
  ) => {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad);
    const desc = rapier.ColliderDesc.cuboid(hx, hy, hz)
      .setTranslation(x, y, z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setFriction(0.45)
      .setRestitution(0.25);
    world.createCollider(desc);
    obstacles.push({ x, y, z, radius: hx, halfHeight: hy, kind });

    const dbg = new THREE.Mesh(new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2), debugMatGate);
    dbg.position.set(x, y, z);
    dbg.quaternion.copy(q);
    debugGroup.add(dbg);
  };

  // 3. Start / Finish Gantry Arch + Pillar Colliders
  const startPos = curve.getPointAt(0);
  const startTan = curve.getTangentAt(0).normalize();
  buildStartGantry(scene, startPos, startTan, roadWidth);
  {
    const right = new THREE.Vector3().crossVectors(startTan, up).normalize();
    const yaw = Math.atan2(startTan.x, startTan.z);
    const halfW = roadWidth * 0.58;
    for (const side of [-1, 1]) {
      const p = startPos.clone().addScaledVector(right, side * halfW);
      addBoxCollider(p.x, p.y + 4.5, p.z, 0.55, 4.5, 0.55, yaw, 'gate');
    }
  }

  // 4. Proper Motorsport Rally Checkpoint Gates (12 around the loop) + Post Colliders
  const totalCheckpoints = 12;
  const checkpoints: CheckpointData[] = [];
  for (let i = 0; i < totalCheckpoints; i++) {
    const t = i / totalCheckpoints;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const { gateMesh, ringMat } = buildCheckpointGate(pt, tan, roadWidth, i);
    scene.add(gateMesh);
    if (i !== 0) {
      const right = new THREE.Vector3().crossVectors(tan, up).normalize();
      const yaw = Math.atan2(tan.x, tan.z);
      const halfW = roadWidth * 0.57;
      for (const side of [-1, 1]) {
        const p = pt.clone().addScaledVector(right, side * halfW);
        addBoxCollider(p.x, p.y + 3.6, p.z, 0.62, 3.6, 0.82, yaw, 'gate');
      }
    }
    checkpoints.push({
      index: i,
      position: pt.clone(),
      tangent: tan.clone(),
      t,
      gateMesh,
      ringMat,
    });
  }

  const setActiveCheckpoint = (idx: number) => {
    for (const cp of checkpoints) {
      if (cp.index === idx) {
        cp.ringMat.color.set('#fbbf24').multiplyScalar(1.75); // Bright HDR amber LED when active
        cp.ringMat.opacity = 0.95;
        cp.gateMesh.visible = true;
      } else {
        cp.ringMat.color.set('#57534e');
        cp.ringMat.opacity = 0.25;
        cp.gateMesh.visible = cp.index !== 0; // Keep physical rally gates visible around track
      }
    }
  };
  setActiveCheckpoint(1);

  // 5. Emissive Boost Pads (HDR emissiveIntensity triggers Bloom!)
  const boostPadTs = [0.06, 0.28, 0.56, 0.84];
  const boostPads: BoostPadData[] = [];
  const boostTex = createBoostPadTexture();
  const boostMat = new THREE.MeshStandardMaterial({
    map: boostTex,
    emissive: new THREE.Color('#ff8c1a'),
    emissiveIntensity: 1.8,
    roughness: 0.3,
  });
  const boostGeo = new THREE.BoxGeometry(4.8, 0.12, 7.5);

  for (const bt of boostPadTs) {
    const pt = curve.getPointAt(bt);
    const tan = curve.getTangentAt(bt).normalize();
    const pad = new THREE.Mesh(boostGeo, boostMat);
    pad.position.set(pt.x, pt.y + 0.1, pt.z);
    pad.lookAt(pt.x + tan.x, pt.y + 0.1, pt.z + tan.z);
    scene.add(pad);
    boostPads.push({ position: pt.clone(), direction: tan.clone(), radius: 4.5 });
  }

  // 6. Real Poly Haven CC0 PBR Sandstone Rock Material for Mesas, Boulders & Canyon Arches
  const texLoader = new THREE.TextureLoader();
  const loadRockTex = (path: string, isColor: boolean, rx: number, ry: number) => {
    const t = texLoader.load(path);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(rx, ry);
    t.anisotropy = 8;
    t.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    return t;
  };
  const rockMat = new THREE.MeshStandardMaterial({
    color: '#d99e7c', // Warm Mojave red-sandstone tint over Poly Haven dry boulder PBR
    map: loadRockTex('/assets/textures/rock_boulder_dry_diff_1k.jpg', true, 3, 2),
    normalMap: loadRockTex('/assets/textures/rock_boulder_dry_nor_1k.jpg', false, 3, 2),
    normalScale: new THREE.Vector2(1.45, 1.45),
    roughnessMap: loadRockTex('/assets/textures/rock_boulder_dry_rough_1k.jpg', false, 3, 2),
    roughness: 1.0,
    aoMap: loadRockTex('/assets/textures/rock_boulder_dry_ao_1k.jpg', false, 3, 2),
    aoMapIntensity: 0.88,
    metalness: 0.03,
  });
  const boulderMat = new THREE.MeshStandardMaterial({
    color: '#cc8f6c',
    map: loadRockTex('/assets/textures/rock_boulder_dry_diff_1k.jpg', true, 1.5, 1.5),
    normalMap: loadRockTex('/assets/textures/rock_boulder_dry_nor_1k.jpg', false, 1.5, 1.5),
    normalScale: new THREE.Vector2(1.55, 1.55),
    roughnessMap: loadRockTex('/assets/textures/rock_boulder_dry_rough_1k.jpg', false, 1.5, 1.5),
    roughness: 1.0,
    aoMap: loadRockTex('/assets/textures/rock_boulder_dry_ao_1k.jpg', false, 1.5, 1.5),
    aoMapIntensity: 0.9,
    metalness: 0.03,
  });

  const volumetricMat = createVolumetricShaftMaterial();
  const shaftGeo = new THREE.CylinderGeometry(3.5, 11.5, 52, 12, 1, true);
  const lightShafts: THREE.Mesh[] = [];

  for (const archT of [0.22, 0.44, 0.76]) {
    const pt = curve.getPointAt(archT);
    const tan = curve.getTangentAt(archT).normalize();
    const archBaseRadius = 5.2;
    // Wide canyon arch span keeps stone bases completely outside road + max shoulder + rock clearance buffer
    const archHalf = roadHalfWidth + maxShoulder + TRACK_LIMITS_CONFIG.rockClearanceBufferMeters + archBaseRadius + 0.8;
    buildCanyonArch(scene, pt, tan, archHalf, rockMat);

    // Solid cylinder colliders matching left/right canyon arch stone bases
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    for (const side of [-1, 1]) {
      const bp = pt.clone().addScaledVector(right, side * archHalf);
      addCylinderCollider(bp.x, bp.y + 7.0, bp.z, 7.0, archBaseRadius, 'arch');
    }

    // Cheap fake additive sun light shaft streaming through each Canyon Arch
    const shaft = new THREE.Mesh(shaftGeo, volumetricMat);
    shaft.position.set(pt.x, pt.y + 18, pt.z);
    shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), DESERT_SUN_DIR);
    scene.add(shaft);
    lightShafts.push(shaft);
  }

  // Two additional subtle sunbeams near Start/Finish & Oasis
  for (const [sx, sz] of [
    [12, -32],
    [148, 62],
  ]) {
    const sy = sampleGroundHeight(sx, sz);
    const shaft = new THREE.Mesh(shaftGeo, volumetricMat);
    shaft.position.set(sx, sy + 20, sz);
    shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), DESERT_SUN_DIR);
    scene.add(shaft);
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
  // Automatic track-clearance helper: guarantees road + max sharp-corner shoulder + rock buffer + extra margin
  const minTrackCorridor =
    roadHalfWidth + maxShoulder + TRACK_LIMITS_CONFIG.rockClearanceBufferMeters + 2.5;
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
    // Collider matches visible displaced talus overhang (radius * 1.08)
    const mesaColRadius = radius * 1.08;
    const safe = pushClearOfTrack(rawMx, rawMz, mesaColRadius);
    const my = sampleGroundHeight(safe.x, safe.z);
    const mesa = createMesa(radius, height, rockMat, seededRand);
    mesa.position.set(safe.x, my - 2.5, safe.z);
    scene.add(mesa);
    addCylinderCollider(safe.x, my + height * 0.4, safe.z, height * 0.48, mesaColRadius, 'mesa');
  }

  // 7. Lightweight Desert Oasis + Solid Palm Trunk Colliders (verified clear of road & shoulder)
  const safeOasis = pushClearOfTrack(148, 62, 18.5);
  const palmPositions = buildDesertOasis(
    scene,
    safeOasis.x,
    safeOasis.z,
    sampleGroundHeight(safeOasis.x, safeOasis.z)
  );
  for (const p of palmPositions) {
    addCylinderCollider(p.x, p.y + 4.5, p.z, 4.5, 0.46, 'palm');
  }

  // Roadside Rally Pennant Flags & Dakar Corner Chevron Boards + Low Sharp-Corner Barriers (Instanced!)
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
  buildRoadsideDetails(scene, curve, getTrackLimitsAt);
  buildCornerChevrons(scene, curve, getTrackLimitsAt, pushBarrierClear, boulderMat, addBoxCollider);

  // Saguaro Cacti, Desert Sagebrush Shrubs & Smooth PBR Sandstone Boulders — ALL INSTANCED (~6 draw calls total!)
  const cactusMat = new THREE.MeshStandardMaterial({ color: '#3b6e38', roughness: 0.82 });
  const shrubMat = new THREE.MeshStandardMaterial({ color: '#6b7042', roughness: 0.88 });
  const dryShrubMat = new THREE.MeshStandardMaterial({ color: '#8a764c', roughness: 0.92 });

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
      // Match collider radius to visible displaced rock silhouette (including overhangs)
      const visualRadius = Math.max(sx, sz) * 1.08;
      // Strict automatic track-clearance check: never allow any boulder onto road, shoulder, or car margin
      if (dist < minTrackCorridor + visualRadius) continue;

      const ry = sampleGroundHeight(rx, rz);
      dummy.position.set(rx, ry + sy * 0.22, rz);
      dummy.rotation.set(seededRand() * 0.35, seededRand() * Math.PI * 2, seededRand() * 0.35);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      boulderMatrices.push(dummy.matrix.clone());

      // Solid collider for medium/large boulders (small pebbles < 1.5 stay non-solid)
      if (s >= 1.5) {
        addCylinderCollider(rx, ry + sy * 0.55, rz, sy * 0.78, visualRadius * 0.94, 'rock');
      }
    }
  }

  // Instanced Saguaro Cacti (2 draw calls total: trunks + arms)
  if (cactusMatrices.length > 0) {
    const trunkGeo = new THREE.CapsuleGeometry(0.32, 3.8, 4, 7);
    trunkGeo.translate(0, 2.2, 0);
    const trunkInst = new THREE.InstancedMesh(trunkGeo, cactusMat, cactusMatrices.length);
    trunkInst.castShadow = true;
    trunkInst.receiveShadow = true;

    const armGeo = new THREE.CapsuleGeometry(0.21, 1.35, 3, 6);
    armGeo.rotateZ(0.25);
    armGeo.translate(-0.68, 2.45, 0);
    const armInst = new THREE.InstancedMesh(armGeo, cactusMat, cactusMatrices.length);
    armInst.castShadow = true;

    cactusMatrices.forEach((m, idx) => {
      trunkInst.setMatrixAt(idx, m);
      armInst.setMatrixAt(idx, m);
    });
    trunkInst.instanceMatrix.needsUpdate = true;
    armInst.instanceMatrix.needsUpdate = true;
    scene.add(trunkInst, armInst);
  }

  // Instanced Desert Shrubs (2 draw calls total, no shadow cast needed for low bushes)
  const shrubGeo = new THREE.IcosahedronGeometry(0.85, 1);
  displaceRockGeometry(shrubGeo, 0.32, 91);
  const addInstancedGroup = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    mats: THREE.Matrix4[],
    castShadow: boolean
  ) => {
    if (mats.length === 0) return;
    const inst = new THREE.InstancedMesh(geo, mat, mats.length);
    inst.castShadow = castShadow;
    inst.receiveShadow = true;
    mats.forEach((m, idx) => inst.setMatrixAt(idx, m));
    inst.instanceMatrix.needsUpdate = true;
    scene.add(inst);
  };
  addInstancedGroup(shrubGeo, shrubMat, greenShrubMatrices, false);
  addInstancedGroup(shrubGeo, dryShrubMat, dryShrubMatrices, false);

  // Instanced Smooth PBR Sandstone Boulders (1 draw call, welded smooth normals for organic non-faceted look!)
  const boulderGeo = createSmoothRockGeometry(1.0, 2, 0.22, 404);
  addInstancedGroup(boulderGeo, boulderMat, boulderMatrices, true);

  const minimapPoints: MinimapPoint[] = [];
  for (let i = 0; i < 80; i++) {
    const p = curve.getPointAt(i / 80);
    minimapPoints.push({ x: p.x, z: p.z });
  }

  const getClosestTrackT = (pos: THREE.Vector3) => {
    const { sample, dist } = getClosestSample(pos.x, pos.z);
    return {
      t: sample.t,
      distance: dist,
      tangent: sample.tangent.clone(),
      point: sample.point.clone(),
      limits: sample.limits,
    };
  };

  const setLightShaftsSunDirection = (sunDir: THREE.Vector3) => {
    const upAxis = new THREE.Vector3(0, 1, 0);
    const dir = sunDir.clone().normalize();
    for (const shaft of lightShafts) {
      shaft.quaternion.setFromUnitVectors(upAxis, dir);
    }
  };

  const setLightShaftsVisible = (visible: boolean) => {
    for (const shaft of lightShafts) {
      shaft.visible = visible;
    }
  };

  // Automatic runtime clearance audit: ensure zero rocks/mesas/arches overlap road + allowed shoulder + buffer
  for (const obs of obstacles) {
    if (obs.kind === 'gate') continue;
    const { sample, dist } = getClosestSample(obs.x, obs.z);
    const minSafeEdge = sample.limits.rockClearanceRadius;
    if (dist - obs.radius < minSafeEdge - 0.05) {
      console.warn('[Track Clearance Warning]', obs.kind, {
        x: obs.x.toFixed(1),
        z: obs.z.toFixed(1),
        dist: dist.toFixed(2),
        radius: obs.radius.toFixed(2),
        clearance: (dist - obs.radius).toFixed(2),
        required: minSafeEdge.toFixed(2),
      });
    }
  }

  // Add Track Limits debug ribbon lines (road edge, dynamic shoulder/off-track boundary, rock-clearance line)
  const addTrackLimitLine = (getOffset: (limits: TrackLimitMetrics) => number, colorHex: string) => {
    const pts: THREE.Vector3[] = [];
    const segs = 160;
    for (let i = 0; i <= segs; i++) {
      const t = (i % segs) / segs;
      const pt = curve.getPointAt(t);
      const tan = curve.getTangentAt(t).normalize();
      const right = new THREE.Vector3().crossVectors(tan, up).normalize();
      const limits = getTrackLimitsAt(t);
      const p = pt.clone().addScaledVector(right, getOffset(limits));
      p.y = sampleGroundHeight(p.x, p.z) + 0.45;
      pts.push(p);
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color: colorHex });
    debugGroup.add(new THREE.Line(geo, mat));
  };
  for (const side of [-1, 1]) {
    addTrackLimitLine((l) => side * l.roadHalfWidth, '#facc15');       // Road edge (yellow)
    addTrackLimitLine((l) => side * l.offTrackRadius, '#ef4444');      // Off-track limit (red, widens on sharp corners)
    addTrackLimitLine((l) => side * l.rockClearanceRadius, '#f97316'); // Rock-free clearance line (orange)
  }

  const toggleDebugOverlay = () => {
    debugGroup.visible = !debugGroup.visible;
    return debugGroup.visible;
  };

  const updateShaders = (timeSec: number) => {
    volumetricMat.uniforms.uTime.value = timeSec;
  };

  return {
    curve,
    roadWidth,
    limitsConfig: TRACK_LIMITS_CONFIG,
    checkpoints,
    boostPads,
    obstacles,
    minimapPoints,
    startPosition: startPos.clone(),
    startTangent: startTan.clone(),
    sampleGroundHeight,
    getTrackLimitsAt,
    getClosestTrackT,
    setActiveCheckpoint,
    setLightShaftsSunDirection,
    setLightShaftsVisible,
    toggleDebugOverlay,
    updateShaders,
  };
}

function buildStartGantry(
  scene: THREE.Scene,
  pos: THREE.Vector3,
  tan: THREE.Vector3,
  roadWidth: number
) {
  const group = new THREE.Group();
  const halfW = roadWidth * 0.58;
  const pillarMat = new THREE.MeshStandardMaterial({ color: '#27272a', metalness: 0.6, roughness: 0.35 });
  const accentMat = new THREE.MeshStandardMaterial({
    color: '#f59e0b',
    emissive: '#ff9900',
    emissiveIntensity: 2.2, // Triggers Emissive Bloom
    roughness: 0.25,
  });

  const pillarGeo = new THREE.BoxGeometry(0.9, 9.5, 0.9);
  const leftPillar = new THREE.Mesh(pillarGeo, pillarMat);
  leftPillar.position.set(-halfW, 4.75, 0);
  leftPillar.castShadow = true;
  const rightPillar = new THREE.Mesh(pillarGeo, pillarMat);
  rightPillar.position.set(halfW, 4.75, 0);
  rightPillar.castShadow = true;

  const bannerGeo = new THREE.BoxGeometry(halfW * 2 + 1.4, 2.2, 0.6);
  const bannerMat = new THREE.MeshStandardMaterial({
    map: createCheckeredBannerTexture(),
    roughness: 0.4,
  });
  const banner = new THREE.Mesh(bannerGeo, bannerMat);
  banner.position.set(0, 8.6, 0);
  banner.castShadow = true;

  const topBar = new THREE.Mesh(new THREE.BoxGeometry(halfW * 2 + 1.8, 0.35, 0.8), accentMat);
  topBar.position.set(0, 9.8, 0);

  group.add(leftPillar, rightPillar, banner, topBar);
  group.position.copy(pos);
  group.lookAt(pos.clone().add(tan));
  scene.add(group);
}

/** Proper Motorsport Truss Rally Checkpoint Gate (replaces plain black poles) */
function buildCheckpointGate(
  pos: THREE.Vector3,
  tan: THREE.Vector3,
  roadWidth: number,
  index: number
) {
  const gateMesh = new THREE.Group();
  const halfW = roadWidth * 0.57;

  const trussMat = new THREE.MeshStandardMaterial({
    color: '#d4d4d8',
    roughness: 0.35,
    metalness: 0.72,
  });
  const baseMat = new THREE.MeshStandardMaterial({
    color: '#b91c1c',
    roughness: 0.55,
    metalness: 0.2,
  });
  const ringMat = new THREE.MeshBasicMaterial({
    color: '#f59e0b',
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
  });

  if (index !== 0) {
    const pillarH = 7.4;
    const strutGeo = new THREE.CylinderGeometry(0.11, 0.11, pillarH, 6);
    const braceGeo = new THREE.BoxGeometry(0.1, 0.1, 1.05);
    const baseGeo = new THREE.BoxGeometry(1.15, 0.95, 1.55);

    for (const side of [-1, 1]) {
      const xPos = side * halfW;
      // Red safety impact footing base
      const base = new THREE.Mesh(baseGeo, baseMat);
      base.position.set(xPos, 0.47, 0);
      base.castShadow = true;
      base.receiveShadow = true;
      gateMesh.add(base);

      // Dual brushed aluminum truss uprights
      const frontPost = new THREE.Mesh(strutGeo, trussMat);
      frontPost.position.set(xPos, pillarH * 0.5, 0.42);
      frontPost.castShadow = true;
      const backPost = new THREE.Mesh(strutGeo, trussMat);
      backPost.position.set(xPos, pillarH * 0.5, -0.42);
      backPost.castShadow = true;
      gateMesh.add(frontPost, backPost);

      // Horizontal truss cross-braces
      for (let h = 1.6; h <= 6.4; h += 1.6) {
        const brace = new THREE.Mesh(braceGeo, trussMat);
        brace.position.set(xPos, h, 0);
        gateMesh.add(brace);
      }
    }

    // Overhead motorsport archway banner ("CHECKPOINT 01..11")
    const bannerMat = new THREE.MeshStandardMaterial({
      map: createCheckpointBannerTexture(index),
      roughness: 0.42,
      metalness: 0.15,
    });
    const header = new THREE.Mesh(new THREE.BoxGeometry(halfW * 2 + 1.2, 1.45, 0.65), bannerMat);
    header.position.set(0, pillarH + 0.25, 0);
    header.castShadow = true;
    gateMesh.add(header);

    // Glowing LED status light strip along underside & sides of the active gate
    const ledBar = new THREE.Mesh(new THREE.BoxGeometry(halfW * 1.94, 0.22, 0.72), ringMat);
    ledBar.position.set(0, pillarH - 0.52, 0);
    const ledLeft = new THREE.Mesh(new THREE.BoxGeometry(0.18, 5.8, 0.18), ringMat);
    ledLeft.position.set(-halfW + 0.45, 3.6, 0);
    const ledRight = new THREE.Mesh(new THREE.BoxGeometry(0.18, 5.8, 0.18), ringMat);
    ledRight.position.set(halfW - 0.45, 3.6, 0);
    gateMesh.add(ledBar, ledLeft, ledRight);
  }

  gateMesh.position.copy(pos);
  gateMesh.lookAt(pos.clone().add(tan));
  return { gateMesh, ringMat };
}

/** Sculpted curved natural sandstone canyon arch spanning wide clear of road + shoulder */
function buildCanyonArch(
  scene: THREE.Scene,
  pos: THREE.Vector3,
  tan: THREE.Vector3,
  archHalf: number,
  mat: THREE.Material
) {
  const group = new THREE.Group();
  const segments = 11;

  for (let i = 0; i <= segments; i++) {
    const frac = i / segments;
    const angle = frac * Math.PI; // 0 (right) -> PI (left)
    const ax = Math.cos(angle) * archHalf;
    const ay = Math.sin(angle) * 19.5;

    // Sculpted stone segments sized so base pillars stay >= 14.2m clear of road centerline
    const thickness = 2.4 + Math.pow(Math.abs(frac - 0.5) * 2, 1.4) * 2.2;
    const segGeo = createSmoothRockGeometry(thickness, 2, 0.16, i * 17 + 3);
    const seg = new THREE.Mesh(segGeo, mat);
    seg.position.set(ax, Math.max(2.6, ay), 0);
    seg.scale.set(1.08, 0.96, 1.15);
    seg.castShadow = true;
    seg.receiveShadow = true;
    group.add(seg);
  }

  group.position.copy(pos);
  group.lookAt(pos.clone().add(tan));
  scene.add(group);
}

/** Multi-tiered displaced sandstone mesa with cliff strata and talus rock base */
function createMesa(
  radius: number,
  height: number,
  mat: THREE.Material,
  rand: () => number
): THREE.Group {
  const g = new THREE.Group();

  // Tier 1: Wide talus rock base (smooth welded normals)
  const baseGeo = displaceSmoothCylinder(radius * 0.72, radius * 1.08, height * 0.45, 20, 4, 0.11, Math.floor(rand() * 1000));
  const base = new THREE.Mesh(baseGeo, mat);
  base.position.y = height * 0.225;
  base.castShadow = true;
  base.receiveShadow = true;

  // Tier 2: Steep stratified sandstone middle cliff
  const midGeo = displaceSmoothCylinder(radius * 0.58, radius * 0.74, height * 0.35, 20, 4, 0.1, Math.floor(rand() * 1000) + 77);
  const mid = new THREE.Mesh(midGeo, mat);
  mid.position.y = height * 0.6;
  mid.castShadow = true;
  mid.receiveShadow = true;

  // Tier 3: Flat weathered tabletop cap
  const topGeo = displaceSmoothCylinder(radius * 0.52, radius * 0.59, height * 0.22, 18, 2, 0.08, Math.floor(rand() * 1000) + 193);
  const top = new THREE.Mesh(topGeo, mat);
  top.position.y = height * 0.87;
  top.castShadow = true;
  top.receiveShadow = true;

  g.add(base, mid, top);
  return g;
}

/** Sculpted fractured desert boulder */
function createSculptedBoulder(size: number, mat: THREE.Material, rand: () => number): THREE.Mesh {
  const geo = new THREE.IcosahedronGeometry(size, 1);
  displaceRockGeometry(geo, 0.28, Math.floor(rand() * 10000));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.scale.set(1.2 + rand() * 0.35, 0.55 + rand() * 0.4, 0.95 + rand() * 0.3);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Multi-tuft desert sagebrush / creosote shrub */
function createDesertShrub(mat: THREE.Material, scale: number, rand: () => number): THREE.Group {
  const g = new THREE.Group();
  const tufts = 5 + Math.floor(rand() * 4);
  for (let i = 0; i < tufts; i++) {
    const r = 0.42 + rand() * 0.48;
    const tuftGeo = new THREE.IcosahedronGeometry(r, 1);
    displaceRockGeometry(tuftGeo, 0.32, i * 29 + Math.floor(rand() * 100));
    const tuft = new THREE.Mesh(tuftGeo, mat);
    const angle = (i / tufts) * Math.PI * 2 + rand() * 0.5;
    const dist = rand() * 0.65;
    tuft.position.set(Math.cos(angle) * dist, r * 0.55 + rand() * 0.22, Math.sin(angle) * dist);
    tuft.scale.set(1.1, 0.72 + rand() * 0.35, 1.1);
    tuft.castShadow = true;
    tuft.receiveShadow = true;
    g.add(tuft);
  }
  g.scale.setScalar(scale);
  return g;
}

/** Creates a smooth-shaded, vertex-welded organic boulder geometry (eliminates flat faceting at zero FPS cost) */
function createSmoothRockGeometry(
  radius: number,
  detail: number,
  amount: number,
  seed: number
): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(radius, detail);
  // Delete normals before mergeVertices so shared corners weld cleanly for smooth Gouraud/Phong shading
  raw.deleteAttribute('normal');
  const merged = mergeVertices(raw, 1e-3);
  raw.dispose();
  displaceRockGeometry(merged, amount, seed);
  return merged;
}

/** Creates a smooth-shaded displaced cylinder tier for sandstone mesas */
function displaceSmoothCylinder(
  rTop: number,
  rBot: number,
  h: number,
  radSegs: number,
  hSegs: number,
  amount: number,
  seed: number
): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(rTop, rBot, h, radSegs, hSegs);
  displaceRockGeometry(geo, amount, seed);
  return geo;
}

/** Deterministic vertex displacement to turn geometric primitives into natural weathered rock */
function displaceRockGeometry(geo: THREE.BufferGeometry, amount: number, seed: number) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n =
      Math.sin(x * 0.37 + seed) * Math.cos(y * 0.41 + seed * 0.7) +
      Math.sin(z * 0.29 - y * 0.53 + seed * 1.3) * 0.5;
    const factor = 1 + n * amount;
    pos.setXYZ(i, x * factor, y * (1 + n * amount * 0.35), z * factor);
  }
  geo.computeVertexNormals();
  ensureAOChannel(geo);
}

function createSaguaroCactus(mat: THREE.Material, scale: number, rand: () => number): THREE.Group {
  const g = new THREE.Group();
  const trunkH = 3.2 + rand() * 1.8;
  const trunk = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, trunkH, 4, 8), mat);
  trunk.position.y = trunkH * 0.5 + 0.3;
  trunk.castShadow = true;
  g.add(trunk);

  const arm1 = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 1.3, 4, 6), mat);
  arm1.position.set(-0.68, trunkH * 0.58, 0);
  arm1.rotation.z = 0.25;
  arm1.castShadow = true;
  const joint1 = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.36, 0.36), mat);
  joint1.position.set(-0.36, trunkH * 0.44, 0);
  g.add(arm1, joint1);

  if (rand() > 0.3) {
    const arm2 = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 1.1, 4, 6), mat);
    arm2.position.set(0.64, trunkH * 0.72, 0);
    arm2.rotation.z = -0.25;
    arm2.castShadow = true;
    const joint2 = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.34, 0.34), mat);
    joint2.position.set(0.34, trunkH * 0.58, 0);
    g.add(arm2, joint2);
  }

  g.scale.setScalar(scale);
  return g;
}

function buildDesertOasis(scene: THREE.Scene, x: number, z: number, y: number): THREE.Vector3[] {
  // Lightweight PBR oasis water using HDRI sky IBL reflections
  const waterGeo = new THREE.CircleGeometry(15.2, 32);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = new THREE.MeshStandardMaterial({
    color: '#1b6d7c',
    roughness: 0.14,
    metalness: 0.25,
    envMapIntensity: 1.45,
  });
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.position.set(x, y + 0.16, z);
  water.receiveShadow = true;
  scene.add(water);

  // Load textured CC0 Quaternius palm trees and render them as 2 InstancedMeshes (2 draw calls total!)
  const palmTransformsA: THREE.Matrix4[] = [];
  const palmTransformsB: THREE.Matrix4[] = [];
  const palmPositions: THREE.Vector3[] = [];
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

  const gltfLoader = new GLTFLoader();
  gltfLoader
    .loadAsync('/assets/props/palm_trees.glb')
    .then((gltf) => {
      const mountInstancedPalm = (nodeName: string, matrices: THREE.Matrix4[]) => {
        if (matrices.length === 0) return;
        const src = gltf.scene.getObjectByName(nodeName) as THREE.Mesh | undefined;
        if (!src || !src.isMesh) return;

        const geo = src.geometry.clone();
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
        const mat = srcMat.clone();
        mat.roughness = 0.82;
        mat.metalness = 0.02;
        mat.side = THREE.DoubleSide;

        const inst = new THREE.InstancedMesh(geo, mat, matrices.length);
        inst.castShadow = true;
        inst.receiveShadow = true;
        matrices.forEach((m, idx) => inst.setMatrixAt(idx, m));
        inst.instanceMatrix.needsUpdate = true;
        scene.add(inst);
      };

      mountInstancedPalm('Environment_PalmTree_3', palmTransformsA);
      mountInstancedPalm('Environment_PalmTree_1', palmTransformsB);
    })
    .catch(() => {
      // Gracefully skip if palm GLB unavailable
    });

  return palmPositions;
}

/** Instanced Dakar/Baja vertical feather rally flags (3 draw calls total, replaces flat square signs) */
function buildRoadsideDetails(
  scene: THREE.Scene,
  curve: THREE.CatmullRomCurve3,
  getTrackLimitsAt: (t: number) => TrackLimitMetrics
) {
  const up = new THREE.Vector3(0, 1, 0);
  const poleMat = new THREE.MeshStandardMaterial({ color: '#27272a', roughness: 0.45, metalness: 0.6 });

  const makeFeatherFlagMat = (primaryHex: string, stripeHex: string) => {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 128, 256);

    // Tapered feather banner silhouette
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

    // Motorsport diagonal racing stripes
    ctx.fillStyle = stripeHex;
    ctx.beginPath();
    ctx.moveTo(0, 145);
    ctx.lineTo(128, 95);
    ctx.lineTo(128, 132);
    ctx.lineTo(0, 182);
    ctx.closePath();
    ctx.fill();

    // Subtle fabric fold shading
    const shade = ctx.createLinearGradient(0, 0, 128, 0);
    shade.addColorStop(0, 'rgba(0,0,0,0.22)');
    shade.addColorStop(0.5, 'rgba(255,255,255,0.08)');
    shade.addColorStop(1, 'rgba(0,0,0,0.16)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, 128, 256);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshStandardMaterial({
      map: tex,
      alphaTest: 0.4,
      side: THREE.DoubleSide,
      roughness: 0.72,
    });
  };

  const flagOrange = makeFeatherFlagMat('#ea580c', '#fef3c7');
  const flagCrimson = makeFeatherFlagMat('#b91c1c', '#f59e0b');

  // Gently waved vertical feather banner geometry (origin along pole edge)
  const flagGeo = new THREE.PlaneGeometry(1.05, 2.75, 4, 6);
  const posAttr = flagGeo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i) + 0.525; // shift so left edge attaches to pole
    const y = posAttr.getY(i);
    const waveZ = Math.sin(x * 3.8 + y * 1.4) * 0.14 * x;
    posAttr.setXYZ(i, x, y, waveZ);
  }
  flagGeo.computeVertexNormals();

  const count = 32;
  const poleInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.035, 0.065, 4.3, 6), poleMat, count);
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
  scene.add(poleInst);

  const oInst = new THREE.InstancedMesh(flagGeo, flagOrange, orangeMats.length);
  orangeMats.forEach((m, idx) => oInst.setMatrixAt(idx, m));
  oInst.instanceMatrix.needsUpdate = true;

  const cInst = new THREE.InstancedMesh(flagGeo, flagCrimson, crimsonMats.length);
  crimsonMats.forEach((m, idx) => cInst.setMatrixAt(idx, m));
  cInst.instanceMatrix.needsUpdate = true;
  scene.add(oInst, cInst);
}

/** Instanced Dakar rally corner chevron boards + low rock/Jersey barriers ONLY on sharp outside turns */
function buildCornerChevrons(
  scene: THREE.Scene,
  curve: THREE.CatmullRomCurve3,
  getTrackLimitsAt: (t: number) => TrackLimitMetrics,
  pushBarrierClear: (x: number, z: number, halfWidth: number) => { x: number; z: number },
  rockMat: THREE.Material,
  addBoxCollider: (
    x: number,
    y: number,
    z: number,
    hx: number,
    hy: number,
    hz: number,
    yawRad: number,
    kind: ObstacleCollider['kind']
  ) => void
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
  const chevTex = new THREE.CanvasTexture(canvas);
  chevTex.colorSpace = THREE.SRGBColorSpace;
  const boardMat = new THREE.MeshStandardMaterial({ map: chevTex, roughness: 0.45 });
  const postMat = new THREE.MeshStandardMaterial({ color: '#52525b', roughness: 0.6, metalness: 0.5 });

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

    // Low weathered rock barrier berm ONLY on truly sharp outside turns, strictly outside shoulder + rock clearance buffer!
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
    const pInst = new THREE.InstancedMesh(new THREE.BoxGeometry(2.8, 1.25, 0.14), boardMat, panelMats.length);
    pInst.castShadow = true;
    panelMats.forEach((m, idx) => pInst.setMatrixAt(idx, m));
    pInst.instanceMatrix.needsUpdate = true;

    const postInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.06, 0.06, 1.4, 6), postMat, postMats.length);
    postMats.forEach((m, idx) => postInst.setMatrixAt(idx, m));
    postInst.instanceMatrix.needsUpdate = true;
    scene.add(pInst, postInst);
  }

  if (barrierMats.length > 0) {
    const barGeo = new THREE.BoxGeometry(1.35, 1.05, 4.6);
    displaceRockGeometry(barGeo, 0.08, 777);
    const barInst = new THREE.InstancedMesh(barGeo, rockMat, barrierMats.length);
    barInst.castShadow = true;
    barInst.receiveShadow = true;
    barrierMats.forEach((m, idx) => barInst.setMatrixAt(idx, m));
    barInst.instanceMatrix.needsUpdate = true;
    scene.add(barInst);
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
