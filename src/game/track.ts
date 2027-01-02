import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { JoltPhysicsWorld } from './physics';
import {
  createAlpineBoostPadTexture,
  createAlpineCheckeredBannerTexture,
  createAlpineCheckpointBannerTexture,
  createBoostPadTexture,
  createCheckeredBannerTexture,
  createCheckpointBannerTexture,
} from './textures';
import { loadKTX2Texture } from './ktx2';
import { ensureAOChannel } from './shaders';
import {
  DESERT_MAP_CONFIG,
  DESERT_TRACK_LIMITS,
  type MapConfig,
  type ObstacleCollider,
  type SurfaceZone,
  type TrackLimitMetrics,
  type TrackLimitsConfig,
} from './maps';
import type { MinimapPoint } from './types';

export { DESERT_TRACK_LIMITS as TRACK_LIMITS_CONFIG };
export type { ObstacleCollider, SurfaceZone, TrackLimitMetrics, TrackLimitsConfig };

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

export interface DesertTrack {
  mapConfig: MapConfig;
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
  getSurfaceAt: (x: number, z: number) => { gripMultiplier: number; extraDrag: number; type: SurfaceZone['type'] | 'road' };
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
  setPlanarReflectionsEnabled: (enabled: boolean) => void;
  toggleDebugOverlay: () => boolean;
  updateShaders: (timeSec: number, cameraPos?: THREE.Vector3) => void;
  dispose: (scene: THREE.Scene, world: JoltPhysicsWorld) => void;
}

/**
 * Generic data-driven Track & World Builder:
 * Builds terrain mesh, road ribbon, wide rally gates, boost pads, Jolt colliders,
 * map-specific scenery, debug overlay, and a complete dispose() handle from any MapConfig.
 */
export function buildTrack(
  scene: THREE.Scene,
  world: JoltPhysicsWorld,
  mapConfig: MapConfig
): DesertTrack {
  const trackGroup = new THREE.Group();
  trackGroup.name = `map-${mapConfig.id}`;
  scene.add(trackGroup);

  const disposables: { dispose: () => void }[] = [];
  const staticBodyIds: number[] = [];
  const trackDisposable = <T extends { dispose: () => void }>(r: T): T => {
    disposables.push(r);
    return r;
  };

  const {
    controlPoints: rawControlPoints,
    roadWidth,
    checkpointCount,
    boostPadTs,
    terrainSize,
    terrainSegs,
    terrainCenter,
    limits: limitsConfig,
    surfaceZones,
  } = mapConfig.track;

  const controlPoints = rawControlPoints.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const curve = new THREE.CatmullRomCurve3(controlPoints, true, 'catmullrom', 0.48);

  const sampleCount = 360;
  const curveSamples: {
    point: THREE.Vector3;
    tangent: THREE.Vector3;
    t: number;
    limits: TrackLimitMetrics;
  }[] = [];

  const roadHalfWidth = roadWidth * 0.5;
  const baseShoulder = limitsConfig.shoulderCarWidths * limitsConfig.carWidthMeters;
  const extraCornerShoulder = limitsConfig.sharpCornerExtraCarWidths * limitsConfig.carWidthMeters;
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
      limitsConfig.cornerCurvatureStart,
      limitsConfig.cornerCurvatureFull
    );
    const shoulderWidth = baseShoulder + extraCornerShoulder * cornerFactor;
    const offTrackRadius = roadHalfWidth + shoulderWidth;
    const rockClearanceRadius = offTrackRadius + limitsConfig.rockClearanceBufferMeters;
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
    return mapConfig.track.sampleGroundHeight(x, z, sample.point.y, dist, roadWidth);
  };

  // 1. Terrain Mesh & Jolt Trimesh Collider
  const terrainGeo = trackDisposable(new THREE.PlaneGeometry(terrainSize, terrainSize, terrainSegs, terrainSegs));
  terrainGeo.rotateX(-Math.PI / 2);

  const [centerX, centerZ] = terrainCenter;
  const posAttr = terrainGeo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i) + centerX;
    const vz = posAttr.getZ(i) + centerZ;
    const vy = sampleGroundHeight(vx, vz);
    posAttr.setXYZ(i, vx, vy, vz);
  }
  terrainGeo.computeVertexNormals();
  ensureAOChannel(terrainGeo);

  const terrainMatBundle = mapConfig.ground.createTerrainMaterial();
  trackDisposable(terrainMatBundle);

  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMatBundle.material);
  terrainMesh.receiveShadow = true;
  trackGroup.add(terrainMesh);

  const vertices = new Float32Array(posAttr.array);
  const indices = new Uint32Array(terrainGeo.index!.array);
  staticBodyIds.push(
    world.addStaticTrimesh(
      vertices,
      indices,
      mapConfig.ground.terrainFriction,
      mapConfig.ground.terrainRestitution
    )
  );

  // 2. Road Ribbon Mesh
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

  const roadGeo = trackDisposable(new THREE.BufferGeometry());
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadVerts, 3));
  roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(roadUVs, 2));
  roadGeo.setIndex(roadIndices);
  roadGeo.computeVertexNormals();
  ensureAOChannel(roadGeo);

  const roadMatBundle = mapConfig.ground.createRoadMaterial();
  trackDisposable(roadMatBundle);
  const roadMesh = new THREE.Mesh(roadGeo, roadMatBundle.material);
  roadMesh.receiveShadow = true;
  roadMesh.renderOrder = 0;
  trackGroup.add(roadMesh);

  // Static primitive Jolt colliders + AI obstacle list + toggleable debug wireframe group
  const obstacles: ObstacleCollider[] = [];
  const debugGroup = new THREE.Group();
  debugGroup.visible = false;
  trackGroup.add(debugGroup);

  const debugMatGate = trackDisposable(new THREE.MeshBasicMaterial({ color: '#38bdf8', wireframe: true }));
  const debugMatPalm = trackDisposable(new THREE.MeshBasicMaterial({ color: '#22c55e', wireframe: true }));
  const debugMatMesa = trackDisposable(new THREE.MeshBasicMaterial({ color: '#f59e0b', wireframe: true }));

  const addCylinderCollider = (
    x: number,
    y: number,
    z: number,
    halfHeight: number,
    radius: number,
    kind: ObstacleCollider['kind']
  ): number => {
    const id = world.addStaticCylinder(x, y, z, halfHeight, radius, 0.45, 0.22);
    staticBodyIds.push(id);
    obstacles.push({ x, y, z, radius, halfHeight, kind });

    const mat = kind === 'palm' || kind === 'tree' ? debugMatPalm : kind === 'gate' ? debugMatGate : debugMatMesa;
    const dbgGeo = trackDisposable(new THREE.CylinderGeometry(radius, radius, halfHeight * 2, 10));
    const dbg = new THREE.Mesh(dbgGeo, mat);
    dbg.position.set(x, y, z);
    debugGroup.add(dbg);
    return id;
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
  ): number => {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad);
    const id = world.addStaticBox(x, y, z, hx, hy, hz, yawRad, 0.45, 0.25);
    staticBodyIds.push(id);
    obstacles.push({ x, y, z, radius: hx, halfHeight: hy, kind });

    const dbgGeo = trackDisposable(new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2));
    const dbg = new THREE.Mesh(dbgGeo, debugMatGate);
    dbg.position.set(x, y, z);
    dbg.quaternion.copy(q);
    debugGroup.add(dbg);
    return id;
  };

  const isAlpine = mapConfig.track.gateTheme === 'alpine';

  // 3. Start / Finish Gantry Arch + Pillar Colliders (wider than road + full shoulder)
  const startPos = curve.getPointAt(0);
  const startTan = curve.getTangentAt(0).normalize();
  const startLimits = getTrackLimitsAt(0);
  const startPostHalfW = 0.55;
  const startGateHalfW = startLimits.offTrackRadius + startPostHalfW + 0.95;
  buildStartGantry(trackGroup, startPos, startTan, startGateHalfW, isAlpine, trackDisposable);
  {
    const right = new THREE.Vector3().crossVectors(startTan, up).normalize();
    const yaw = Math.atan2(startTan.x, startTan.z);
    for (const side of [-1, 1]) {
      const p = startPos.clone().addScaledVector(right, side * startGateHalfW);
      addBoxCollider(p.x, p.y + 4.5, p.z, startPostHalfW, 4.5, startPostHalfW, yaw, 'gate');
    }
  }

  // 4. Motorsport Rally Checkpoint Gates + Wide Post Colliders
  const checkpoints: CheckpointData[] = [];
  for (let i = 0; i < checkpointCount; i++) {
    const t = i / checkpointCount;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const cpLimits = getTrackLimitsAt(t);
    const postHalfW = 0.62;
    const gateHalfW = cpLimits.offTrackRadius + postHalfW + 0.95;
    const { gateMesh, ringMat } = buildCheckpointGate(pt, tan, gateHalfW, i, isAlpine, trackDisposable);
    trackGroup.add(gateMesh);
    if (i !== 0) {
      const right = new THREE.Vector3().crossVectors(tan, up).normalize();
      const yaw = Math.atan2(tan.x, tan.z);
      for (const side of [-1, 1]) {
        const p = pt.clone().addScaledVector(right, side * gateHalfW);
        addBoxCollider(p.x, p.y + 3.6, p.z, postHalfW, 3.6, 0.82, yaw, 'gate');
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

  const activeRingHex = isAlpine ? '#38bdf8' : '#fbbf24';
  const inactiveRingHex = isAlpine ? '#334155' : '#57534e';
  const setActiveCheckpoint = (idx: number) => {
    for (const cp of checkpoints) {
      if (cp.index === idx) {
        cp.ringMat.color.set(activeRingHex).multiplyScalar(1.35);
        cp.ringMat.opacity = 0.92;
        cp.gateMesh.visible = true;
      } else {
        cp.ringMat.color.set(inactiveRingHex);
        cp.ringMat.opacity = 0.25;
        cp.gateMesh.visible = cp.index !== 0;
      }
    }
  };
  setActiveCheckpoint(1);

  // 5. Emissive Boost Pads
  const boostPads: BoostPadData[] = [];
  const boostTex = trackDisposable(isAlpine ? createAlpineBoostPadTexture() : createBoostPadTexture());
  const boostMat = trackDisposable(new THREE.MeshStandardMaterial({
    map: boostTex,
    emissive: new THREE.Color(isAlpine ? '#7dd3fc' : '#ffb347'),
    emissiveMap: boostTex,
    emissiveIntensity: 2.1,
    roughness: 0.3,
  }));
  const boostGeo = trackDisposable(new THREE.BoxGeometry(4.8, 0.12, 7.5));

  for (const bt of boostPadTs) {
    const pt = curve.getPointAt(bt);
    const tan = curve.getTangentAt(bt).normalize();
    const pad = new THREE.Mesh(boostGeo, boostMat);
    pad.position.set(pt.x, pt.y + 0.1, pt.z);
    pad.lookAt(pt.x + tan.x, pt.y + 0.1, pt.z + tan.z);
    trackGroup.add(pad);
    boostPads.push({ position: pt.clone(), direction: tan.clone(), radius: 4.5 });
  }

  // 6. Map-Specific Scenery (lazy-loaded & fully tracked for disposal)
  const sceneryResult = mapConfig.scenery.build({
    group: trackGroup,
    debugGroup,
    world,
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
  });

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

  const getSurfaceAt = (x: number, z: number) => {
    for (const zone of surfaceZones) {
      const dx = x - zone.x;
      const dz = z - zone.z;
      if (dx * dx + dz * dz <= zone.radius * zone.radius) {
        return {
          gripMultiplier: zone.gripMultiplier,
          extraDrag: zone.extraDrag,
          type: zone.type,
        };
      }
    }
    return {
      gripMultiplier: mapConfig.grip.roadGripMultiplier,
      extraDrag: 0,
      type: 'road' as const,
    };
  };

  const setLightShaftsSunDirection = (sunDir: THREE.Vector3) => {
    const upAxis = new THREE.Vector3(0, 1, 0);
    const dir = sunDir.clone().normalize();
    for (const shaft of sceneryResult.lightShafts) {
      shaft.quaternion.setFromUnitVectors(upAxis, dir);
    }
  };

  const setLightShaftsVisible = (visible: boolean) => {
    const show = visible && mapConfig.lighting.enableLightShafts;
    for (const shaft of sceneryResult.lightShafts) {
      shaft.visible = show;
    }
  };

  const setPlanarReflectionsEnabled = (enabled: boolean) => {
    sceneryResult.setPlanarReflectionsEnabled?.(enabled);
  };

  // Automatic runtime clearance audit
  for (const obs of obstacles) {
    if (obs.kind === 'gate') continue;
    const { sample, dist } = getClosestSample(obs.x, obs.z);
    const minSafeEdge = sample.limits.rockClearanceRadius;
    if (dist - obs.radius < minSafeEdge - 0.05) {
      console.warn('[Track Clearance Warning]', mapConfig.id, obs.kind, {
        x: obs.x.toFixed(1),
        z: obs.z.toFixed(1),
        dist: dist.toFixed(2),
        radius: obs.radius.toFixed(2),
        clearance: (dist - obs.radius).toFixed(2),
        required: minSafeEdge.toFixed(2),
      });
    }
  }

  // Debug track limit lines (yellow road edge, red off-track, orange rock clearance)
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
    const geo = trackDisposable(new THREE.BufferGeometry().setFromPoints(pts));
    const mat = trackDisposable(new THREE.LineBasicMaterial({ color: colorHex }));
    debugGroup.add(new THREE.Line(geo, mat));
  };
  for (const side of [-1, 1]) {
    addTrackLimitLine((l) => side * l.roadHalfWidth, '#facc15');
    addTrackLimitLine((l) => side * l.offTrackRadius, '#ef4444');
    addTrackLimitLine((l) => side * l.rockClearanceRadius, '#f97316');
  }

  const toggleDebugOverlay = () => {
    debugGroup.visible = !debugGroup.visible;
    return debugGroup.visible;
  };

  const updateShaders = (timeSec: number, cameraPos?: THREE.Vector3) => {
    sceneryResult.updateShaders?.(timeSec, cameraPos);
  };

  const dispose = (targetScene: THREE.Scene, targetWorld: JoltPhysicsWorld) => {
    sceneryResult.dispose();
    targetScene.remove(trackGroup);
    for (const r of disposables) {
      r.dispose();
    }
    disposables.length = 0;
    targetWorld.removeStaticBodies(staticBodyIds);
    staticBodyIds.length = 0;
  };

  return {
    mapConfig,
    curve,
    roadWidth,
    limitsConfig,
    checkpoints,
    boostPads,
    obstacles,
    minimapPoints,
    startPosition: startPos.clone(),
    startTangent: startTan.clone(),
    sampleGroundHeight,
    getTrackLimitsAt,
    getSurfaceAt,
    getClosestTrackT,
    setActiveCheckpoint,
    setLightShaftsSunDirection,
    setLightShaftsVisible,
    setPlanarReflectionsEnabled,
    toggleDebugOverlay,
    updateShaders,
    dispose,
  };
}

/** Backwards-compatible helper for building the default Mojave Desert track */
export function buildDesertTrack(scene: THREE.Scene, world: JoltPhysicsWorld): DesertTrack {
  return buildTrack(scene, world, DESERT_MAP_CONFIG);
}

function buildStartGantry(
  parent: THREE.Group,
  pos: THREE.Vector3,
  tan: THREE.Vector3,
  halfW: number,
  isAlpine: boolean,
  own: <T extends { dispose: () => void }>(r: T) => T
) {
  const group = new THREE.Group();
  const pillarMat = own(new THREE.MeshStandardMaterial({
    color: isAlpine ? '#593d2b' : '#27272a',
    metalness: isAlpine ? 0.08 : 0.6,
    roughness: isAlpine ? 0.84 : 0.35,
  }));
  const accentMat = own(new THREE.MeshStandardMaterial({
    color: isAlpine ? '#38bdf8' : '#f59e0b',
    emissive: isAlpine ? '#0ea5e9' : '#ff9900',
    emissiveIntensity: 2.2,
    roughness: 0.25,
  }));

  if (isAlpine) {
    // Realistic Alpine timber log columns on photoscanned KTX2 granite plinths with diagonal knee braces
    const stoneMat = own(new THREE.MeshStandardMaterial({
      roughness: 1.0,
      normalScale: new THREE.Vector2(1.2, 1.2),
      aoMapIntensity: 0.9,
      metalness: 0.04,
    }));
    const hDiff = own(loadKTX2Texture('/assets/textures/snow/rock_face_03_diff_1k.ktx2', '/assets/textures/snow/rock_face_03_diff_1k.jpg', { isColor: true, repeatX: 1, repeatY: 1 }, (t) => { stoneMat.map = t; stoneMat.needsUpdate = true; }));
    const hNor = own(loadKTX2Texture('/assets/textures/snow/rock_face_03_nor_1k.ktx2', '/assets/textures/snow/rock_face_03_nor_1k.jpg', { isColor: false, isNormal: true }, (t) => { stoneMat.normalMap = t; stoneMat.needsUpdate = true; }));
    const hRough = own(loadKTX2Texture('/assets/textures/snow/rock_face_03_rough_1k.ktx2', '/assets/textures/snow/rock_face_03_rough_1k.jpg', { isColor: false }, (t) => { stoneMat.roughnessMap = t; stoneMat.needsUpdate = true; }));
    const hAo = own(loadKTX2Texture('/assets/textures/snow/rock_face_03_ao_1k.ktx2', '/assets/textures/snow/rock_face_03_ao_1k.jpg', { isColor: false }, (t) => { stoneMat.aoMap = t; stoneMat.needsUpdate = true; }));
    stoneMat.map = hDiff.placeholder;
    stoneMat.normalMap = hNor.placeholder;
    stoneMat.roughnessMap = hRough.placeholder;
    stoneMat.aoMap = hAo.placeholder;

    const plinthGeo = own(new THREE.CylinderGeometry(0.68, 0.88, 1.8, 8));
    ensureAOChannel(plinthGeo);
    const logGeo = own(new THREE.CylinderGeometry(0.32, 0.38, 8.2, 8));
    const braceGeo = own(new THREE.CylinderGeometry(0.16, 0.16, 2.8, 6));
    const steelCollarMat = own(new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.4, metalness: 0.78 }));
    const collarGeo = own(new THREE.CylinderGeometry(0.42, 0.42, 0.28, 8));

    for (const side of [-1, 1]) {
      const xPos = side * halfW;
      const plinth = new THREE.Mesh(plinthGeo, stoneMat);
      plinth.position.set(xPos, 0.9, 0);
      plinth.castShadow = true;
      plinth.receiveShadow = true;

      const log = new THREE.Mesh(logGeo, pillarMat);
      log.position.set(xPos, 5.6, 0);
      log.castShadow = true;

      const collar = new THREE.Mesh(collarGeo, steelCollarMat);
      collar.position.set(xPos, 1.85, 0);

      const brace = new THREE.Mesh(braceGeo, pillarMat);
      brace.position.set(xPos - side * 0.95, 7.1, 0);
      brace.rotation.z = side * 0.68;
      brace.castShadow = true;

      group.add(plinth, log, collar, brace);
    }
  } else {
    const pillarGeo = own(new THREE.BoxGeometry(0.9, 9.5, 0.9));
    const leftPillar = new THREE.Mesh(pillarGeo, pillarMat);
    leftPillar.position.set(-halfW, 4.75, 0);
    leftPillar.castShadow = true;
    const rightPillar = new THREE.Mesh(pillarGeo, pillarMat);
    rightPillar.position.set(halfW, 4.75, 0);
    rightPillar.castShadow = true;
    group.add(leftPillar, rightPillar);
  }

  const bannerTex = own(isAlpine ? createAlpineCheckeredBannerTexture() : createCheckeredBannerTexture());
  const bannerGeo = own(new THREE.BoxGeometry(halfW * 2 + 1.4, 2.2, 0.6));
  const bannerMat = own(new THREE.MeshStandardMaterial({
    map: bannerTex,
    emissive: new THREE.Color('#ffffff'),
    emissiveMap: bannerTex,
    emissiveIntensity: 0.14,
    roughness: 0.4,
  }));
  const banner = new THREE.Mesh(bannerGeo, bannerMat);
  banner.position.set(0, 8.6, 0);
  banner.castShadow = true;

  const topBarGeo = own(new THREE.BoxGeometry(halfW * 2 + 1.8, 0.35, 0.8));
  const topBar = new THREE.Mesh(topBarGeo, accentMat);
  topBar.position.set(0, 9.8, 0);

  if (isAlpine) {
    // Snow-capped timber gable trim on the alpine start gantry
    const snowCapMat = own(new THREE.MeshStandardMaterial({ color: '#e2f1fc', roughness: 0.88 }));
    const snowCapGeo = own(new THREE.BoxGeometry(halfW * 2 + 2.0, 0.28, 0.95));
    const snowCap = new THREE.Mesh(snowCapGeo, snowCapMat);
    snowCap.position.set(0, 10.05, 0);
    group.add(snowCap);
  }

  group.add(banner, topBar);
  group.position.copy(pos);
  group.lookAt(pos.clone().add(tan));
  parent.add(group);
}

function buildCheckpointGate(
  pos: THREE.Vector3,
  tan: THREE.Vector3,
  halfW: number,
  index: number,
  isAlpine: boolean,
  own: <T extends { dispose: () => void }>(r: T) => T
) {
  const gateMesh = new THREE.Group();

  const trussMat = own(new THREE.MeshStandardMaterial({
    color: isAlpine ? '#5c4033' : '#d4d4d8',
    roughness: isAlpine ? 0.82 : 0.35,
    metalness: isAlpine ? 0.1 : 0.72,
  }));
  const baseMat = own(new THREE.MeshStandardMaterial({
    color: isAlpine ? '#1e3a5f' : '#b91c1c',
    roughness: 0.55,
    metalness: 0.2,
  }));
  const ringMat = own(new THREE.MeshBasicMaterial({
    color: isAlpine ? '#38bdf8' : '#f59e0b',
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
  }));

  if (index !== 0) {
    const pillarH = 7.4;
    const strutGeo = new THREE.CylinderGeometry(isAlpine ? 0.16 : 0.11, isAlpine ? 0.20 : 0.11, pillarH, 8);
    const braceGeo = new THREE.BoxGeometry(0.12, 0.12, 1.05);
    const baseGeo = isAlpine
      ? new THREE.CylinderGeometry(0.58, 0.74, 1.15, 8)
      : new THREE.BoxGeometry(1.15, 0.95, 1.55);

    const baseParts: THREE.BufferGeometry[] = [];
    const trussParts: THREE.BufferGeometry[] = [];

    for (const side of [-1, 1]) {
      const xPos = side * halfW;
      const b = baseGeo.clone();
      b.translate(xPos, isAlpine ? 0.56 : 0.47, 0);
      baseParts.push(b);

      const fp = strutGeo.clone();
      fp.translate(xPos, pillarH * 0.5, 0.42);
      trussParts.push(fp);

      const bp = strutGeo.clone();
      bp.translate(xPos, pillarH * 0.5, -0.42);
      trussParts.push(bp);

      for (let h = 1.6; h <= 6.4; h += 1.6) {
        const br = braceGeo.clone();
        br.translate(xPos, h, 0);
        trussParts.push(br);
      }
    }
    strutGeo.dispose();
    braceGeo.dispose();
    baseGeo.dispose();

    const mergedBase = mergeGeometries(baseParts, false);
    for (const g of baseParts) g.dispose();
    if (mergedBase) {
      own(mergedBase);
      const baseMesh = new THREE.Mesh(mergedBase, baseMat);
      baseMesh.castShadow = false;
      baseMesh.receiveShadow = true;
      gateMesh.add(baseMesh);
    }

    const mergedTruss = mergeGeometries(trussParts, false);
    for (const g of trussParts) g.dispose();
    if (mergedTruss) {
      own(mergedTruss);
      const trussMesh = new THREE.Mesh(mergedTruss, trussMat);
      trussMesh.castShadow = false;
      gateMesh.add(trussMesh);
    }

    const bannerTex = own(
      isAlpine ? createAlpineCheckpointBannerTexture(index) : createCheckpointBannerTexture(index)
    );
    const bannerMat = own(new THREE.MeshStandardMaterial({
      map: bannerTex,
      emissive: new THREE.Color('#ffffff'),
      emissiveMap: bannerTex,
      emissiveIntensity: 0.14,
      roughness: 0.42,
      metalness: 0.15,
    }));
    const headerGeo = own(new THREE.BoxGeometry(halfW * 2 + 1.2, 1.45, 0.65));
    const header = new THREE.Mesh(headerGeo, bannerMat);
    header.position.set(0, pillarH + 0.25, 0);
    header.castShadow = false;
    gateMesh.add(header);

    const ledGeo = own(new THREE.BoxGeometry(halfW * 2 + 0.8, 0.22, 0.72));
    const ledBar = new THREE.Mesh(ledGeo, ringMat);
    ledBar.position.set(0, pillarH - 0.58, 0);
    gateMesh.add(ledBar);
  }

  gateMesh.position.copy(pos);
  gateMesh.lookAt(pos.clone().add(tan));
  return { gateMesh, ringMat };
}
