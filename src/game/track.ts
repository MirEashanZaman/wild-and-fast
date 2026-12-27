import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import {
  createBoostPadTexture,
  createCheckeredBannerTexture,
  createRallyRoadTextures,
  createSandstoneTextures,
} from './textures';
import {
  applySubsurfaceScattering,
  createBlendedDesertTerrainMaterial,
  createPlanarReflector,
  createVolumetricShaftMaterial,
  createWaterCausticsMaterial,
  DESERT_SUN_DIR,
  ensureAOChannel,
} from './shaders';
import type { MinimapPoint } from './types';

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
  curve: THREE.CatmullRomCurve3;
  roadWidth: number;
  checkpoints: CheckpointData[];
  boostPads: BoostPadData[];
  minimapPoints: MinimapPoint[];
  startPosition: THREE.Vector3;
  startTangent: THREE.Vector3;
  sampleGroundHeight: (x: number, z: number) => number;
  getClosestTrackT: (pos: THREE.Vector3) => {
    t: number;
    distance: number;
    tangent: THREE.Vector3;
    point: THREE.Vector3;
  };
  setActiveCheckpoint: (idx: number) => void;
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
  const curveSamples: { point: THREE.Vector3; tangent: THREE.Vector3; t: number }[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const t = i / sampleCount;
    curveSamples.push({
      point: curve.getPointAt(t),
      tangent: curve.getTangentAt(t).normalize(),
      t,
    });
  }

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
  const terrainSegs = 152;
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
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: roadPBR.roughnessMap,
    roughness: 1.0,
    aoMap: roadPBR.aoMap,
    aoMapIntensity: 0.78,
    metalness: 0.03,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.receiveShadow = true;
  scene.add(roadMesh);

  // 3. Start / Finish Gantry Arch (Emissive accent bar triggers Bloom!)
  const startPos = curve.getPointAt(0);
  const startTan = curve.getTangentAt(0).normalize();
  buildStartGantry(scene, startPos, startTan, roadWidth);

  // 4. Checkpoints (12 around the loop)
  const totalCheckpoints = 12;
  const checkpoints: CheckpointData[] = [];
  for (let i = 0; i < totalCheckpoints; i++) {
    const t = i / totalCheckpoints;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const { gateMesh, ringMat } = buildCheckpointGate(pt, tan, roadWidth, i === 0);
    scene.add(gateMesh);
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
        cp.ringMat.color.set('#fbbf24').multiplyScalar(1.65); // HDR emissive for Bloom
        cp.ringMat.opacity = 0.82;
        cp.gateMesh.visible = true;
      } else {
        cp.ringMat.color.set('#78716c');
        cp.ringMat.opacity = 0.14;
        cp.gateMesh.visible = cp.index !== 0;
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

  // 6. Red-Rock Sandstone Cliffs, Canyon Arches + Volumetric Fog Sun Shafts
  const sandstonePBR = createSandstoneTextures();
  const rockMat = new THREE.MeshStandardMaterial({
    map: sandstonePBR.map,
    normalMap: sandstonePBR.normalMap,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughnessMap: sandstonePBR.roughnessMap,
    roughness: 1.0,
    aoMap: sandstonePBR.aoMap,
    aoMapIntensity: 0.85,
    metalness: 0.04,
  });

  const volumetricMat = createVolumetricShaftMaterial();
  const shaftGeo = new THREE.CylinderGeometry(3.5, 11.5, 52, 16, 1, true);

  for (const archT of [0.22, 0.44, 0.76]) {
    const pt = curve.getPointAt(archT);
    const tan = curve.getTangentAt(archT).normalize();
    buildCanyonArch(scene, pt, tan, roadWidth + 5, rockMat);

    // Volumetric Sun Light Shaft angled along DESERT_SUN_DIR streaming through each Canyon Arch!
    const shaft = new THREE.Mesh(shaftGeo, volumetricMat);
    shaft.position.set(pt.x, pt.y + 18, pt.z);
    shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), DESERT_SUN_DIR);
    scene.add(shaft);
  }

  // Additional atmospheric sunbeams near Start/Finish & Oasis
  for (const [sx, sz] of [
    [12, -32],
    [148, 62],
  ]) {
    const sy = sampleGroundHeight(sx, sz);
    const shaft = new THREE.Mesh(shaftGeo, volumetricMat);
    shaft.position.set(sx, sy + 20, sz);
    shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), DESERT_SUN_DIR);
    scene.add(shaft);
  }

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
  for (const [mx, mz, radius, height] of mesaPositions) {
    const my = sampleGroundHeight(mx, mz);
    const mesa = createMesa(radius, height, rockMat);
    mesa.position.set(mx, my - 2, mz);
    scene.add(mesa);
  }

  // 7. Desert Oasis with Planar Reflections + Animated Water Caustics + Fresnel + SSS Palm Fronds!
  const causticsMat = createWaterCausticsMaterial();
  buildDesertOasis(scene, 148, 62, sampleGroundHeight(148, 62), causticsMat);

  // Roadside Rally Pennant Flags with Subsurface Scattering fabric translucency
  buildRoadsideDetails(scene, curve, roadWidth);

  // Saguaro Cacti (with Subsurface Scattering!) & Normal-mapped Boulders
  const cactusMat = applySubsurfaceScattering(
    new THREE.MeshStandardMaterial({ color: '#3b6e38', roughness: 0.82 }),
    '#9be85a',
    0.52,
    2.8
  );
  const boulderMat = rockMat;
  const seededRand = mulberry32(42026);

  for (let i = 0; i < 115; i++) {
    const rx = centerX + (seededRand() - 0.5) * 520;
    const rz = centerZ + (seededRand() - 0.5) * 480;
    const { dist } = getClosestSample(rx, rz);
    if (dist < roadWidth * 0.85 + 6) continue;

    const ry = sampleGroundHeight(rx, rz);
    if (seededRand() < 0.62) {
      const cactus = createSaguaroCactus(cactusMat, 0.8 + seededRand() * 0.9, seededRand);
      cactus.position.set(rx, ry - 0.2, rz);
      cactus.rotation.y = seededRand() * Math.PI * 2;
      scene.add(cactus);
    } else {
      const s = 1.2 + seededRand() * 3.4;
      const bGeo = new THREE.DodecahedronGeometry(s, 0);
      ensureAOChannel(bGeo);
      const boulder = new THREE.Mesh(bGeo, boulderMat);
      boulder.scale.set(1.2, 0.65 + seededRand() * 0.4, 1.0);
      boulder.position.set(rx, ry + s * 0.25, rz);
      boulder.rotation.set(seededRand(), seededRand(), seededRand());
      boulder.castShadow = true;
      boulder.receiveShadow = true;
      scene.add(boulder);
    }
  }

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
    };
  };

  const updateShaders = (timeSec: number) => {
    causticsMat.uniforms.uTime.value = timeSec;
    volumetricMat.uniforms.uTime.value = timeSec;
  };

  return {
    curve,
    roadWidth,
    checkpoints,
    boostPads,
    minimapPoints,
    startPosition: startPos.clone(),
    startTangent: startTan.clone(),
    sampleGroundHeight,
    getClosestTrackT,
    setActiveCheckpoint,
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

function buildCheckpointGate(
  pos: THREE.Vector3,
  tan: THREE.Vector3,
  roadWidth: number,
  isStart: boolean
) {
  const gateMesh = new THREE.Group();
  const halfW = roadWidth * 0.56;

  const postMat = new THREE.MeshStandardMaterial({ color: '#292524', roughness: 0.5, metalness: 0.4 });
  const ringMat = new THREE.MeshBasicMaterial({
    color: '#f59e0b',
    transparent: true,
    opacity: 0.65,
    side: THREE.DoubleSide,
  });

  if (!isStart) {
    const postGeo = new THREE.CylinderGeometry(0.22, 0.28, 6.2, 8);
    const lp = new THREE.Mesh(postGeo, postMat);
    lp.position.set(-halfW, 3.1, 0);
    const rp = new THREE.Mesh(postGeo, postMat);
    rp.position.set(halfW, 3.1, 0);

    const beam = new THREE.Mesh(new THREE.BoxGeometry(halfW * 2, 0.55, 0.18), ringMat);
    beam.position.set(0, 5.8, 0);

    const sideLeft = new THREE.Mesh(new THREE.BoxGeometry(0.2, 5.6, 0.2), ringMat);
    sideLeft.position.set(-halfW + 0.35, 2.8, 0);
    const sideRight = new THREE.Mesh(new THREE.BoxGeometry(0.2, 5.6, 0.2), ringMat);
    sideRight.position.set(halfW - 0.35, 2.8, 0);

    gateMesh.add(lp, rp, beam, sideLeft, sideRight);
  }

  gateMesh.position.copy(pos);
  gateMesh.lookAt(pos.clone().add(tan));
  return { gateMesh, ringMat };
}

function buildCanyonArch(
  scene: THREE.Scene,
  pos: THREE.Vector3,
  tan: THREE.Vector3,
  span: number,
  mat: THREE.Material
) {
  const group = new THREE.Group();
  const half = span * 0.55;

  const leftGeo = new THREE.CylinderGeometry(3.2, 5.5, 16, 7);
  ensureAOChannel(leftGeo);
  const leftBase = new THREE.Mesh(leftGeo, mat);
  leftBase.position.set(-half, 7.5, 0);
  leftBase.rotation.z = -0.12;
  leftBase.castShadow = true;
  leftBase.receiveShadow = true;

  const rightGeo = new THREE.CylinderGeometry(3.4, 5.8, 16, 7);
  ensureAOChannel(rightGeo);
  const rightBase = new THREE.Mesh(rightGeo, mat);
  rightBase.position.set(half, 7.5, 0);
  rightBase.rotation.z = 0.12;
  rightBase.castShadow = true;
  rightBase.receiveShadow = true;

  const bridgeGeo = new THREE.BoxGeometry(span + 7, 4.2, 6.5);
  ensureAOChannel(bridgeGeo);
  const bridge = new THREE.Mesh(bridgeGeo, mat);
  bridge.position.set(0, 15.2, 0);
  bridge.castShadow = true;
  bridge.receiveShadow = true;

  group.add(leftBase, rightBase, bridge);
  group.position.copy(pos);
  group.lookAt(pos.clone().add(tan));
  scene.add(group);
}

function createMesa(radius: number, height: number, mat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const baseGeo = new THREE.CylinderGeometry(radius * 0.68, radius, height * 0.65, 9);
  ensureAOChannel(baseGeo);
  const base = new THREE.Mesh(baseGeo, mat);
  base.position.y = height * 0.325;
  base.castShadow = true;
  base.receiveShadow = true;

  const topGeo = new THREE.CylinderGeometry(radius * 0.52, radius * 0.66, height * 0.38, 9);
  ensureAOChannel(topGeo);
  const top = new THREE.Mesh(topGeo, mat);
  top.position.y = height * 0.81;
  top.castShadow = true;
  top.receiveShadow = true;

  g.add(base, top);
  return g;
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

function buildDesertOasis(
  scene: THREE.Scene,
  x: number,
  z: number,
  y: number,
  causticsMat: THREE.ShaderMaterial
) {
  // 1. Planar Reflection Mirror Surface (real-time reflections of sky, palms, mesas & cars!)
  const reflector = createPlanarReflector(15.2);
  reflector.position.set(x, y + 0.14, z);
  scene.add(reflector);

  // 2. Animated Water Caustics + Fresnel translucent shimmer overlay
  const causticsGeo = new THREE.CircleGeometry(15.5, 32);
  causticsGeo.rotateX(-Math.PI / 2);
  const causticsMesh = new THREE.Mesh(causticsGeo, causticsMat);
  causticsMesh.position.set(x, y + 0.2, z);
  scene.add(causticsMesh);

  // 3. Palm Trees with Subsurface Scattering (SSS) glowing green fronds!
  const trunkMat = new THREE.MeshStandardMaterial({ color: '#78502d', roughness: 0.9 });
  const leafMat = applySubsurfaceScattering(
    new THREE.MeshStandardMaterial({
      color: '#2f7a3e',
      roughness: 0.68,
      side: THREE.DoubleSide,
    }),
    '#a3e635',
    0.78,
    2.6
  );

  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2 + 0.3;
    const dist = 15.8 + (i % 3) * 2.5;
    const px = x + Math.cos(angle) * dist;
    const pz = z + Math.sin(angle) * dist;

    const palm = new THREE.Group();
    const h = 7.5 + (i % 3) * 1.8;
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.42, h, 7), trunkMat);
    trunk.position.y = h * 0.5;
    trunk.rotation.z = 0.08 * (i % 2 === 0 ? 1 : -1);
    trunk.castShadow = true;
    palm.add(trunk);

    for (let f = 0; f < 6; f++) {
      const frond = new THREE.Mesh(new THREE.ConeGeometry(0.85, 4.2, 4), leafMat);
      frond.position.set(0, h, 0);
      frond.rotation.y = (f / 6) * Math.PI * 2;
      frond.rotation.x = 1.15;
      frond.translateY(1.8);
      frond.castShadow = true;
      palm.add(frond);
    }

    palm.position.set(px, y - 0.3, pz);
    scene.add(palm);
  }
}

function buildRoadsideDetails(scene: THREE.Scene, curve: THREE.CatmullRomCurve3, roadWidth: number) {
  const up = new THREE.Vector3(0, 1, 0);
  const poleMat = new THREE.MeshStandardMaterial({ color: '#e4e4e7', roughness: 0.4 });
  const flagOrange = applySubsurfaceScattering(
    new THREE.MeshStandardMaterial({ color: '#f97316', side: THREE.DoubleSide, roughness: 0.58 }),
    '#fdba74',
    0.72,
    2.4
  );
  const flagAmber = applySubsurfaceScattering(
    new THREE.MeshStandardMaterial({ color: '#facc15', side: THREE.DoubleSide, roughness: 0.58 }),
    '#fef08a',
    0.72,
    2.4
  );

  const count = 44;
  for (let i = 0; i < count; i++) {
    const t = i / count;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const side = i % 2 === 0 ? 1 : -1;
    const fPos = pt.clone().addScaledVector(right, side * (roadWidth * 0.5 + 2.2));

    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 3.8, 6), poleMat);
    pole.position.set(fPos.x, fPos.y + 1.9, fPos.z);
    scene.add(pole);

    const flag = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.75), i % 3 === 0 ? flagAmber : flagOrange);
    flag.position.set(fPos.x + right.x * side * 0.7, fPos.y + 3.2, fPos.z + right.z * side * 0.7);
    flag.lookAt(fPos.x + tan.x, fPos.y + 3.2, fPos.z + tan.z);
    scene.add(flag);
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
