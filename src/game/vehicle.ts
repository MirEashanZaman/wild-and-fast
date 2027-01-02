import * as THREE from 'three';
import { createGLTFLoader } from './ktx2';
import type JoltTypes from 'jolt-physics';
import { LAYER_MOVING, LAYER_WHEEL_CAST, type JoltPhysicsWorld } from './physics';
import { VEHICLE_SPECS, type VehicleId, type VehicleSpec } from './types';
import type { DesertTrack } from './track';
import { applyFresnelEffect, createNitroFlameMaterial } from './shaders';
import { createContactAOTexture } from './textures';

const OFFROAD_4X4_GLB_URL = '/assets/cars/off_road_4x4_racer_with_4_different_skins.glb';

const VEHICLE_GLB_URLS: Record<VehicleId, string> = {
  'dune-viper': '/assets/cars/willys_buggy.glb',
  'baja-titan': OFFROAD_4X4_GLB_URL,
  'mirage-gt': '/assets/cars/rally_car.glb',
  'frost-rally': '/assets/cars/yaris_wrc.glb',
  'glacier-truck': '/assets/cars/lifted_4x4.glb',
  'polar-subie': '/assets/cars/i20_wrc.glb',
  'apex-v10': '/assets/cars/centenario.glb',
  'hemi-challenger': '/assets/cars/hoonicorn.glb',
  'tokyo-drift': '/assets/cars/skyline_r34.glb',
  'ranch-pickup': '/assets/cars/chevy_c10.glb',
  'retro-hatch': '/assets/cars/civic_98.glb',
  'turbo-hatch': '/assets/cars/golf_mk1.glb',
};

const PLAYER_LIVERY_TINTS: Record<VehicleId, string> = {
  'dune-viper': '#f59e0b', // Mojave Gold
  'baja-titan': '#dc2626', // Baja Crimson
  'mirage-gt': '#06b6d4',  // Dakar Cyan
  'frost-rally': '#0284c7', // Alpine WRC Blue
  'glacier-truck': '#f97316', // Arctic Rescue Orange
  'polar-subie': '#2563eb', // Nordic Cobalt
  'apex-v10': '#a855f7', // Neon Violet
  'hemi-challenger': '#e11d48', // Muscle Crimson
  'tokyo-drift': '#06b6d4', // Street Cyan
  'ranch-pickup': '#15803d', // Ranch Forest Green
  'retro-hatch': '#eab308', // Vintage Mustard
  'turbo-hatch': '#dc2626', // Classic GTI Red
};

const ALL_AI_LIVERY_TINTS = ['#22c55e', '#3b82f6', '#a855f7', '#f97316', '#dc2626', '#f59e0b'];

export function getDistinctAILiveryColors(playerVehicleId: VehicleId): string[] {
  const playerTint = PLAYER_LIVERY_TINTS[playerVehicleId].toLowerCase();
  return ALL_AI_LIVERY_TINTS.filter((c) => c.toLowerCase() !== playerTint);
}

const gltfLoader = createGLTFLoader();
const glbCache = new Map<string, Promise<THREE.Group>>();

/**
 * Bakes any SkinnedMesh inside a loaded car GLB (e.g. yaris_wrc.glb, i20_wrc.glb) into a
 * regular static THREE.Mesh once at cache time.
 * Fixes invisible car bodies caused by Object3D.clone(true) detaching skeleton bone references,
 * allows clean 4-wheel extraction & spinning/steering, and eliminates per-frame GPU skinning cost.
 */
function bakeSkinnedMeshesToStatic(root: THREE.Group): void {
  root.updateMatrixWorld(true);
  const skinnedMeshes: THREE.SkinnedMesh[] = [];
  root.traverse((obj) => {
    if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
      skinnedMeshes.push(obj as THREE.SkinnedMesh);
    }
  });
  if (skinnedMeshes.length === 0) return;

  const v = new THREE.Vector3();
  for (const sm of skinnedMeshes) {
    sm.skeleton.update();
    const srcGeo = sm.geometry;
    const bakedGeo = srcGeo.clone();
    const posAttr = bakedGeo.attributes.position;
    if (posAttr && bakedGeo.attributes.skinIndex && bakedGeo.attributes.skinWeight) {
      // Always write into a fresh Float32Array so KHR_mesh_quantization Int16 normalized buffers never overflow [-1, 1]
      const outPos = new Float32Array(posAttr.count * 3);
      for (let i = 0; i < posAttr.count; i++) {
        v.fromBufferAttribute(posAttr, i);
        sm.applyBoneTransform(i, v);
        outPos[i * 3] = v.x;
        outPos[i * 3 + 1] = v.y;
        outPos[i * 3 + 2] = v.z;
      }
      bakedGeo.setAttribute('position', new THREE.BufferAttribute(outPos, 3));

      const norAttr = bakedGeo.attributes.normal;
      if (norAttr && (norAttr.normalized || !(norAttr.array instanceof Float32Array))) {
        const outNor = new Float32Array(norAttr.count * 3);
        for (let i = 0; i < norAttr.count; i++) {
          v.fromBufferAttribute(norAttr, i).normalize();
          outNor[i * 3] = v.x;
          outNor[i * 3 + 1] = v.y;
          outNor[i * 3 + 2] = v.z;
        }
        bakedGeo.setAttribute('normal', new THREE.BufferAttribute(outNor, 3));
      }

      bakedGeo.deleteAttribute('skinIndex');
      bakedGeo.deleteAttribute('skinWeight');
      bakedGeo.computeBoundingBox();
      bakedGeo.computeBoundingSphere();
    }

    const staticMesh = new THREE.Mesh(bakedGeo, sm.material);
    staticMesh.name = sm.name;
    staticMesh.position.copy(sm.position);
    staticMesh.quaternion.copy(sm.quaternion);
    staticMesh.scale.copy(sm.scale);
    staticMesh.visible = sm.visible;
    staticMesh.castShadow = sm.castShadow;
    staticMesh.receiveShadow = sm.receiveShadow;

    const parent = sm.parent;
    if (parent) {
      parent.add(staticMesh);
      parent.remove(sm);
    }
    srcGeo.dispose();
  }
  root.updateMatrixWorld(true);
}

function loadCarGLB(url: string): Promise<THREE.Group> {
  let cached = glbCache.get(url);
  if (!cached) {
    cached = gltfLoader
      .loadAsync(url)
      .then((gltf) => {
        bakeSkinnedMeshesToStatic(gltf.scene);
        return gltf.scene;
      })
      .catch((err) => {
        glbCache.delete(url);
        console.error('[Vehicle GLB Load Error]', url, err);
        throw err;
      });
    glbCache.set(url, cached);
  }
  return cached.then((scene) => scene.clone(true));
}

let sharedContactAOTex: THREE.CanvasTexture | null = null;
function getContactAOTexture(): THREE.CanvasTexture {
  if (!sharedContactAOTex) {
    sharedContactAOTex = createContactAOTexture();
  }
  return sharedContactAOTex;
}

let sharedWarmGlowTex: THREE.CanvasTexture | null = null;
function getWarmGlowTexture(): THREE.CanvasTexture {
  if (!sharedWarmGlowTex) {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    grad.addColorStop(0.0, 'rgba(255, 220, 140, 0.95)');
    grad.addColorStop(0.35, 'rgba(255, 130, 35, 0.65)');
    grad.addColorStop(0.7, 'rgba(235, 72, 12, 0.22)');
    grad.addColorStop(1.0, 'rgba(200, 45, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    sharedWarmGlowTex = new THREE.CanvasTexture(canvas);
    sharedWarmGlowTex.colorSpace = THREE.SRGBColorSpace;
  }
  return sharedWarmGlowTex;
}

/** Builds a realistic 3D helical coilover spring geometry (shared across all cars for 60 FPS) */
let sharedHelixSpringGeo: THREE.TubeGeometry | null = null;
function getHelixSpringGeometry(): THREE.TubeGeometry {
  if (!sharedHelixSpringGeo) {
    const pts: THREE.Vector3[] = [];
    const turns = 5;
    const steps = 48;
    const radius = 0.072;
    const height = 0.42;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const angle = t * turns * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(angle) * radius, -t * height, Math.sin(angle) * radius));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    sharedHelixSpringGeo = new THREE.TubeGeometry(curve, 44, 0.016, 6, false);
  }
  return sharedHelixSpringGeo;
}

export interface SteeringConfig {
  /** Keyboard steer ramp-in speed (0 -> 1 per second) */
  steerRampRate: number;
  /** Keyboard steer return-to-center speed when released (1 -> 0 per second) */
  steerReturnRate: number;
  /** Multiplier when counter-steering across center for crisp drift catches */
  counterSteerMultiplier: number;
  /** Speed (km/h) where high-speed steering lock reduction begins */
  highSpeedStartKmh: number;
  /** Speed (km/h) where minimum high-speed steering ratio is reached */
  highSpeedFullKmh: number;
  /** Minimum steering lock ratio at top speed (e.g. 0.50 = 50% of max angle) */
  minHighSpeedSteerRatio: number;
  /** Exponential smoothing rate for wheel steering actuator (1/s, frame-rate independent) */
  wheelSteerSmoothRate: number;
  /** Front tire lateral grip peak (higher than rear for crisp turn-in without understeer) */
  frontLateralGripPeak: number;
  /** Rear tire lateral grip peak (balanced for planted cornering & smooth power-slides) */
  rearLateralGripPeak: number;
  /** Lateral tire grip at high slip angles (keeps drifting smooth & controllable) */
  tireLateralGripSlide: number;
  /** Slip angle (degrees) for peak lateral grip (wider = smoother turn-in) */
  tirePeakSlipAngleDeg: number;
  /** Smooth yaw-turn assist strength so steering feels responsive at all speeds */
  turnYawAssist: number;
  /** Smooth drift yaw authority when handbrake-drifting */
  driftYawRate: number;
  /** Maximum drift slip angle (radians) before gentle stabilization prevents spinouts */
  driftMaxSlipRad: number;
  /** Frame-rate independent chase camera position follow rate (1/s) */
  cameraPosSmoothRate: number;
  /** Frame-rate independent chase camera look-target follow rate (1/s) */
  cameraTargetSmoothRate: number;
  /** Frame-rate independent chase camera heading follow rate (1/s) */
  cameraHeadingSmoothRate: number;
}

/** Single tunable configuration for steering feel, smooth drift, tire grip & chase camera */
export const STEERING_CONFIG: SteeringConfig = {
  steerRampRate: 4.8,
  steerReturnRate: 6.2,
  counterSteerMultiplier: 1.75,
  highSpeedStartKmh: 75,
  highSpeedFullKmh: 230,
  minHighSpeedSteerRatio: 0.50,
  wheelSteerSmoothRate: 13.5,
  frontLateralGripPeak: 2.55,
  rearLateralGripPeak: 1.95,
  tireLateralGripSlide: 1.38,
  tirePeakSlipAngleDeg: 6.0,
  turnYawAssist: 1.65,
  driftYawRate: 2.35,
  driftMaxSlipRad: 0.48,
  cameraPosSmoothRate: 6.2,
  cameraTargetSmoothRate: 10.5,
  cameraHeadingSmoothRate: 5.0,
};

export interface VehicleInput {
  throttle: number; // 0..1
  brake: number;    // 0..1
  steer: number;    // -1 (right) .. +1 (left)
  handbrake: boolean;
  boost: boolean;
}

export interface SuspensionVisual {
  strutPivot: THREE.Group;
  coilSpring: THREE.Mesh;
  lowerArm: THREE.Mesh;
  upperArm: THREE.Mesh;
  chassisAnchor: THREE.Vector3;
}

export interface WheelVisual {
  pivot: THREE.Group;
  spinGroup: THREE.Group;
  suspension: SuspensionVisual;
  /** Exact wheel-arch center in vehicle root space when extracted from GLB */
  nativeOffset?: THREE.Vector3;
}

export interface CarMeshBundle {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  contactShadow: THREE.Mesh;
  neonUnderglow: THREE.Mesh;
  wheels: WheelVisual[];
  brakeLights: THREE.MeshStandardMaterial;
  headlightBeams: THREE.Group;
  nitroFlames: THREE.Group[];
  nitroFlameMats: THREE.ShaderMaterial[];
  nitroLight: THREE.PointLight;
  nitroGroundGlow: THREE.Mesh;
  exhaustOffsets: THREE.Vector3[];
  dispose: () => void;
}

/**
 * Builds a detailed AAA Off-Road 4x4 Rally Racer using the Sketchfab CC-BY GLB
 * ("Off Road 4X4 racer with 4 different skins" by Duane's Mind), upgraded with
 * distinct per-racer glossy clearcoat paint, matte black tires, metallic trim,
 * spinning/steering extracted GLB wheels, and real animated helical coilover suspension.
 * (+Z is forward, +Y is up, +X is left).
 */
export function buildCarMesh(
  spec: VehicleSpec,
  liveryTintHex?: string,
  withSpotlight = false
): CarMeshBundle {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const isTruck = spec.mass >= 1450;
  const targetLength = isTruck ? 4.68 : spec.mass <= 1130 ? 4.24 : 4.42;
  const paintTint = new THREE.Color(liveryTintHex ?? PLAYER_LIVERY_TINTS[spec.id]);

  let isDisposed = false;
  const ownedGeometries = new Set<THREE.BufferGeometry>();
  const ownedMaterials = new Set<THREE.Material>();
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    ownedGeometries.add(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    ownedMaterials.add(m);
    return m;
  };

  // Shared high-craft PBR materials for accessories & suspension
  const headlightMat = trackMat(new THREE.MeshStandardMaterial({
    color: '#fef9c3',
    emissive: '#fef08a',
    emissiveIntensity: 2.4,
    roughness: 0.18,
  }));
  const brakeLights = trackMat(new THREE.MeshStandardMaterial({
    color: '#991b1b',
    emissive: '#ff2a2a',
    emissiveIntensity: 0.75,
    roughness: 0.28,
  }));
  const armMetalMat = trackMat(new THREE.MeshStandardMaterial({
    color: '#3f3f46',
    roughness: 0.35,
    metalness: 0.85,
  }));
  const chromeMat = trackMat(new THREE.MeshStandardMaterial({
    color: '#e4e4e7',
    roughness: 0.15,
    metalness: 0.95,
  }));
  const springMat = trackMat(new THREE.MeshStandardMaterial({
    color: paintTint,
    roughness: 0.28,
    metalness: 0.55,
  }));

  // Grounded Soft Contact Shadow plane hugging the sand/road directly under the car
  const aoGeo = trackGeo(new THREE.PlaneGeometry(3.2, 5.5));
  aoGeo.rotateX(-Math.PI / 2);
  const aoMat = trackMat(new THREE.MeshBasicMaterial({
    map: getContactAOTexture(),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
    opacity: 0.9,
  }));
  const contactShadow = new THREE.Mesh(aoGeo, aoMat);
  contactShadow.position.set(0, -0.48, 0);
  contactShadow.renderOrder = 1;
  root.add(contactShadow);

  // Subtle under-chassis LED bounce on wet asphalt (low non-bloom intensity, tucked under rocker panels)
  const underglowGeo = trackGeo(new THREE.PlaneGeometry(2.6, 4.7));
  underglowGeo.rotateX(-Math.PI / 2);
  const underglowMat = trackMat(new THREE.MeshBasicMaterial({
    map: getWarmGlowTexture(),
    color: new THREE.Color(spec.accentColor).multiplyScalar(0.55),
    transparent: true,
    opacity: 0.16,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  }));
  const neonUnderglow = new THREE.Mesh(underglowGeo, underglowMat);
  neonUnderglow.position.set(0, -0.45, 0);
  neonUnderglow.renderOrder = 2;
  neonUnderglow.visible = false;
  root.add(neonUnderglow);

  // Sleek recessed LED headlight & taillight lenses (shaped cleanly to the car, not floating blocks)
  const halfLen = targetLength * 0.48;
  const hlGeo = trackGeo(new THREE.BoxGeometry(0.18, 0.06, 0.04));
  const hlL = new THREE.Mesh(hlGeo, headlightMat);
  hlL.position.set(0.64, 0.60, halfLen * 0.97);
  const hlR = hlL.clone();
  hlR.position.x = -0.64;
  bodyGroup.add(hlL, hlR);

  const headlightBeams = new THREE.Group();

  // Real non-shadow-casting SpotLight illuminating the wet road ahead (player car only for 60 FPS)
  if (withSpotlight) {
    const spot = new THREE.SpotLight('#eef6ff', 44.0, 62, Math.PI * 0.29, 0.80, 1.30);
    spot.castShadow = false;
    spot.position.set(0, 0.76, halfLen + 0.14);
    spot.target.position.set(0, -0.50, halfLen + 19.0);
    headlightBeams.add(spot);
    headlightBeams.add(spot.target);
  }

  // Very faint, soft-edged volumetric rain-mist beam (Fresnel edge dissolve + smooth longitudinal fade, zero solid cone edge)
  const beamGeo = trackGeo(new THREE.CylinderGeometry(0.16, 1.35, 9.5, 16, 1, true));
  beamGeo.rotateX(-Math.PI / 2);
  beamGeo.translate(0, 0, 4.75);
  const beamMat = trackMat(new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color('#dceeff') },
      uIntensity: { value: 0.048 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      void main() {
        // vUv.y = 1 near lens, 0 at far tip (CylinderGeometry top->bottom)
        float distT = 1.0 - vUv.y;
        float lengthFade = smoothstep(0.0, 0.14, distT) * pow(clamp(1.0 - distT, 0.0, 1.0), 2.4);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float edgeSoft = pow(abs(dot(normalize(vNormalW), V)), 2.8);
        float alpha = lengthFade * edgeSoft * uIntensity;
        if (alpha <= 0.001) discard;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  }));
  for (const side of [-0.68, 0.68]) {
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.set(side, 0.56, halfLen + 0.05);
    beam.rotation.x = 0.065; // Slight downward aim onto wet road
    beam.renderOrder = 3;
    headlightBeams.add(beam);
  }
  headlightBeams.visible = false;
  bodyGroup.add(headlightBeams);

  const blGeo = trackGeo(new THREE.BoxGeometry(0.22, 0.05, 0.04));
  const blL = new THREE.Mesh(blGeo, brakeLights);
  blL.position.set(0.64, 0.64, -halfLen * 0.96);
  const blR = blL.clone();
  blR.position.x = -0.64;
  bodyGroup.add(blL, blR);

  // Twin chrome exhausts & procedural flickering nitro flames (blue-white core + orange tips, additive blending)
  const nitroFlames: THREE.Group[] = [];
  const nitroFlameMats: THREE.ShaderMaterial[] = [];
  const exhaustOffsets: THREE.Vector3[] = [];

  const outerFlameMat = trackMat(createNitroFlameMaterial(false));
  const innerCoreMat = trackMat(createNitroFlameMaterial(true));
  nitroFlameMats.push(outerFlameMat, innerCoreMat);

  // Open tapered flame shells oriented along -Z with uv.y = 0 at pipe exit -> 1 at tip
  const makeFlameShellGeo = (baseR: number, tipR: number, length: number, radSegs: number, heightSegs: number) => {
    const g = new THREE.CylinderGeometry(tipR, baseR, length, radSegs, heightSegs, true);
    // CylinderGeometry has +Y as top (uv.y=1) and -Y as bottom (uv.y=0); rotate so +Y points along -Z
    g.rotateX(-Math.PI / 2);
    g.translate(0, 0, -length * 0.5);
    return trackGeo(g);
  };
  const outerGeo = makeFlameShellGeo(0.115, 0.018, 1.38, 14, 8);
  const innerGeo = makeFlameShellGeo(0.068, 0.012, 0.68, 12, 5);

  const pipeGeo = trackGeo(new THREE.CylinderGeometry(0.075, 0.075, 0.34, 8));
  for (const side of [-0.46, 0.46]) {
    const pipe = new THREE.Mesh(pipeGeo, chromeMat);
    pipe.rotation.x = Math.PI / 2;
    pipe.position.set(side, 0.36, -halfLen - 0.05);
    bodyGroup.add(pipe);

    const exitPos = new THREE.Vector3(side, 0.36, -halfLen - 0.21);
    exhaustOffsets.push(exitPos.clone());

    const flameGroup = new THREE.Group();
    flameGroup.position.copy(exitPos);
    const outerMesh = new THREE.Mesh(outerGeo, outerFlameMat);
    const innerMesh = new THREE.Mesh(innerGeo, innerCoreMat);
    outerMesh.renderOrder = 5;
    innerMesh.renderOrder = 6;
    flameGroup.add(outerMesh, innerMesh);
    flameGroup.visible = false;
    bodyGroup.add(flameGroup);
    nitroFlames.push(flameGroup);
  }

  // Warm orange-amber exhaust glow light illuminating rear bodywork and ground beneath car
  const nitroLight = new THREE.PointLight('#ff8a34', 0, 14, 1.8);
  nitroLight.position.set(0, 0.46, -halfLen - 0.55);
  bodyGroup.add(nitroLight);

  // Additive warm ground glow decal beneath exhaust pipes (visible on all quality presets at zero light cost)
  const glowGeo = trackGeo(new THREE.PlaneGeometry(3.4, 3.8));
  glowGeo.rotateX(-Math.PI / 2);
  const glowMat = trackMat(new THREE.MeshBasicMaterial({
    map: getWarmGlowTexture(),
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  }));
  const nitroGroundGlow = new THREE.Mesh(glowGeo, glowMat);
  nitroGroundGlow.position.set(0, -0.44, -halfLen - 0.75);
  nitroGroundGlow.renderOrder = 2;
  nitroGroundGlow.visible = false;
  root.add(nitroGroundGlow);

  // 4 Detached Wheel Visuals + Visible Animated Coilover & A-Arm Suspension
  const wheels: WheelVisual[] = [];
  const fallbackTireMat = trackMat(new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.9 }));
  const fallbackRimMat = trackMat(new THREE.MeshStandardMaterial({ color: '#d4d4d8', roughness: 0.25, metalness: 0.85 }));
  const fallbackTireGeo = trackGeo(new THREE.CylinderGeometry(spec.wheelRadius, spec.wheelRadius, spec.wheelWidth, 16));
  const fallbackRimGeo = trackGeo(new THREE.CylinderGeometry(spec.wheelRadius * 0.56, spec.wheelRadius * 0.56, spec.wheelWidth + 0.03, 10));
  const pistonRodGeo = trackGeo(new THREE.CylinderGeometry(0.028, 0.028, 0.64, 8));
  const shockBodyGeo = trackGeo(new THREE.CylinderGeometry(0.044, 0.044, 0.24, 8));
  const lowerArmGeo = trackGeo(new THREE.BoxGeometry(0.72, 0.055, 0.14));
  const upperArmGeo = trackGeo(new THREE.BoxGeometry(0.68, 0.045, 0.1));

  // Wheel offsets matching the 4x4 Racer's proportions
  const trackHalf = isTruck ? 1.08 : 1.01;
  const frontZ = isTruck ? 1.54 : 1.44;
  const rearZ = isTruck ? -1.46 : -1.36;
  const anchors = [
    new THREE.Vector3(trackHalf * 0.42, 0.34, frontZ),
    new THREE.Vector3(-trackHalf * 0.42, 0.34, frontZ),
    new THREE.Vector3(trackHalf * 0.42, 0.34, rearZ),
    new THREE.Vector3(-trackHalf * 0.42, 0.34, rearZ),
  ];

  for (let i = 0; i < 4; i++) {
    const pivot = new THREE.Group();
    const spinGroup = new THREE.Group();

    const fallbackGroup = new THREE.Group();
    fallbackGroup.name = 'fallback-wheel';
    const tire = new THREE.Mesh(fallbackTireGeo, fallbackTireMat);
    tire.rotation.z = Math.PI / 2;
    tire.castShadow = true;
    const rim = new THREE.Mesh(fallbackRimGeo, fallbackRimMat);
    rim.rotation.z = Math.PI / 2;
    fallbackGroup.add(tire, rim);
    spinGroup.add(fallbackGroup);
    pivot.add(spinGroup);
    root.add(pivot);

    // Visible Suspension Assembly: Real 3D Helical Coilover Shock + Upper & Lower A-arms
    const strutPivot = new THREE.Group();
    const pistonRod = new THREE.Mesh(pistonRodGeo, chromeMat);
    pistonRod.position.y = -0.32;
    const shockBody = new THREE.Mesh(shockBodyGeo, armMetalMat);
    shockBody.position.y = -0.14;
    const coilSpring = new THREE.Mesh(getHelixSpringGeometry(), springMat);
    coilSpring.position.y = -0.06;
    strutPivot.add(pistonRod, shockBody, coilSpring);

    const lowerArm = new THREE.Mesh(lowerArmGeo, armMetalMat);
    const upperArm = new THREE.Mesh(upperArmGeo, armMetalMat);

    root.add(strutPivot, lowerArm, upperArm);

    wheels.push({
      pivot,
      spinGroup,
      suspension: {
        strutPivot,
        coilSpring,
        lowerArm,
        upperArm,
        chassisAnchor: anchors[i],
      },
    });
  }

  // Load each vehicle's dedicated realistic Sketchfab GLB, auto-orient along +Z, auto-fit to targetLength,
  // and cleanly mount either extracted 4x4 wheels or the GLB's native realistic wheels!
  const carGlbUrl = VEHICLE_GLB_URLS[spec.id] ?? OFFROAD_4X4_GLB_URL;
  const isOriginal4x4 = carGlbUrl === OFFROAD_4X4_GLB_URL;

  loadCarGLB(carGlbUrl)
    .then((glbScene) => {
      // Guard against async race if the car was disposed before GLB resolved
      if (isDisposed) return;

      // Auto-orient sideways models (where X is longer than Z) so every car faces along +/-Z
      glbScene.updateMatrixWorld(true);
      let rawBox = new THREE.Box3().setFromObject(glbScene);
      let rawSize = rawBox.getSize(new THREE.Vector3());
      if (rawSize.x > rawSize.z * 1.15) {
        glbScene.rotation.y = Math.PI / 2;
        glbScene.updateMatrixWorld(true);
        rawBox = new THREE.Box3().setFromObject(glbScene);
        rawSize = rawBox.getSize(new THREE.Vector3());
      }
      const rawCenter = rawBox.getCenter(new THREE.Vector3());
      const scaleFactor = targetLength / Math.max(0.1, rawSize.z);

      glbScene.scale.setScalar(scaleFactor);
      glbScene.position.set(
        -rawCenter.x * scaleFactor,
        -rawBox.min.y * scaleFactor - 0.54,
        -rawCenter.z * scaleFactor
      );
      glbScene.updateMatrixWorld(true);

      // Upgrade materials for realistic PBR reflections & crisp sRGB textures
      glbScene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.castShadow = true;
          mesh.receiveShadow = true;

          const srcMat = mesh.material as THREE.MeshStandardMaterial;
          if (!srcMat || !srcMat.isMeshStandardMaterial) return;
          const mName = (srcMat.name || '').toLowerCase();

          if (srcMat.map) {
            srcMat.map.colorSpace = THREE.SRGBColorSpace;
            srcMat.map.anisotropy = 4;
          }

          if (isOriginal4x4) {
            if (mName.includes('exterior') || mName.includes('door_fender')) {
              mesh.material = trackMat(applyFresnelEffect(
                new THREE.MeshPhysicalMaterial({
                  map: srcMat.map,
                  normalMap: srcMat.normalMap,
                  roughnessMap: srcMat.roughnessMap,
                  metalnessMap: srcMat.metalnessMap,
                  color: paintTint,
                  roughness: 0.26,
                  metalness: 0.22,
                  clearcoat: 0.92,
                  clearcoatRoughness: 0.12,
                  envMapIntensity: 0.95,
                }),
                '#ffd9a0',
                4.2,
                0.16
              ));
            } else if (mName.includes('tyre') || mName.includes('tire')) {
              mesh.material = trackMat(new THREE.MeshStandardMaterial({
                map: srcMat.map,
                normalMap: srcMat.normalMap,
                color: '#222226',
                roughness: 0.9,
                metalness: 0.08,
                envMapIntensity: 0.35,
              }));
            } else if (mName.includes('rim') || mName.includes('suspension') || mName.includes('engine')) {
              mesh.material = trackMat(new THREE.MeshStandardMaterial({
                map: srcMat.map,
                normalMap: srcMat.normalMap,
                color: '#d4d4d8',
                roughness: 0.32,
                metalness: 0.82,
                envMapIntensity: 1.0,
              }));
            } else if (mName.includes('glass')) {
              mesh.material = trackMat(new THREE.MeshPhysicalMaterial({
                color: '#0a1422',
                roughness: 0.06,
                metalness: 0.15,
                clearcoat: 1.0,
                envMapIntensity: 1.3,
                transparent: true,
                opacity: 0.82,
              }));
            } else {
              srcMat.envMapIntensity = 0.65;
            }
          } else {
            // Preserve each realistic car GLB's original PBR paint, decals, chrome & glass,
            // with brighter IBL reflections & subtle silver rim sheen so dark paint pops at night
            const clonedMat = trackMat(srcMat.clone());
            const isTireOrMatte = /tire|tyre|rubber|interior|seat|dash/i.test(mName);
            clonedMat.envMapIntensity = isTireOrMatte
              ? Math.max(clonedMat.envMapIntensity ?? 0.5, 0.55)
              : Math.max(clonedMat.envMapIntensity ?? 1.0, 1.55);
            if (!isTireOrMatte && !clonedMat.transparent) {
              applyFresnelEffect(clonedMat, '#cbd5e1', 3.4, 0.34);
            }
            mesh.material = clonedMat;
          }
        }
      });

      // Realistic GLB car models already have sculpted headlights & taillights — remove generic boxes so nothing floats!
      hlL.visible = false;
      hlR.visible = false;
      blL.visible = false;
      blR.visible = false;

      // Universal 4-wheel extraction for every GLB that has 4 separate wheel nodes
      // (baja-titan / off_road_4x4, mirage-gt / rally_car, frost-rally / evo_rally, polar-subie / subaru_impreza).
      // Each wheel is detached preserving its exact world transform, re-centered around its own
      // geometric bounding-box center so it spins with zero wobble and steers around its kingpin axis.
      const extracted = extractFourWheelsFromGLB(glbScene);
      bodyGroup.add(glbScene);

      if (extracted) {
        for (let idx = 0; idx < 4; idx++) {
          const { centeredGroup, center } = extracted[idx];
          const wVis = wheels[idx];
          const fb = wVis.spinGroup.getObjectByName('fallback-wheel');
          if (fb) wVis.spinGroup.remove(fb);
          wVis.spinGroup.add(centeredGroup);
          wVis.nativeOffset = center.clone();
          wVis.pivot.position.copy(center);
          updateSuspensionVisual(wVis.suspension, center, spec.suspensionRestLength);
        }
      } else {
        // Model has wheels merged into body mesh — keep native body intact & hide fallback cylinders
        for (let idx = 0; idx < 4; idx++) {
          const fb = wheels[idx].spinGroup.getObjectByName('fallback-wheel');
          if (fb) fb.visible = false;
        }
      }
    })
    .catch((err) => {
      console.error('[Vehicle Build Error]', spec.id, carGlbUrl, err);
      // Fallback wheels remain visible if GLB fails
    });

  // Initial static placement of suspension arms
  for (let i = 0; i < 4; i++) {
    const sideSign = i % 2 === 0 ? 1 : -1;
    const zPos = i < 2 ? frontZ : rearZ;
    updateSuspensionVisual(
      wheels[i].suspension,
      new THREE.Vector3(sideSign * trackHalf, -0.18, zPos),
      spec.suspensionRestLength
    );
  }

  const dispose = () => {
    isDisposed = true;
    for (const geo of ownedGeometries) {
      geo.dispose();
    }
    ownedGeometries.clear();
    for (const mat of ownedMaterials) {
      mat.dispose();
    }
    ownedMaterials.clear();
  };

  return {
    root,
    bodyGroup,
    contactShadow,
    neonUnderglow,
    wheels,
    brakeLights,
    headlightBeams,
    nitroFlames,
    nitroFlameMats,
    nitroLight,
    nitroGroundGlow,
    exhaustOffsets,
    dispose,
  };
}

interface ExtractedWheel {
  centeredGroup: THREE.Group;
  center: THREE.Vector3;
}

const WHEEL_INCLUDE_RE = /(?:^|[._:\-\s<])(wheel|tire|tyre|roue|rueda)/i;
const WHEEL_EXCLUDE_RE =
  /spare|caliper|disc|disk|brake|axle|shock|spring|damper|mch-|def-|frame|arch|seat|trim|steering|interior/i;

/**
 * Finds and detaches 4 separate corner wheel nodes (FL, FR, RL, RR) from any oriented & scaled
 * car GLB scene, re-centering each wheel around its own geometric bounding-box center so it spins
 * cleanly without wobble and front wheels steer around their own center.
 * Returns null if the GLB has wheels merged into the body or fewer than 4 distinct corner wheels.
 */
function extractFourWheelsFromGLB(glbScene: THREE.Group): ExtractedWheel[] | null {
  glbScene.updateMatrixWorld(true);

  const candidates: THREE.Object3D[] = [];
  const candidateSet = new Set<THREE.Object3D>();

  const hasSelectedAncestor = (obj: THREE.Object3D): boolean => {
    let p = obj.parent;
    while (p) {
      if (candidateSet.has(p)) return true;
      p = p.parent;
    }
    return false;
  };

  glbScene.traverse((obj) => {
    if (obj === glbScene || !obj.name) return;
    if (hasSelectedAncestor(obj)) return;
    if (!WHEEL_INCLUDE_RE.test(obj.name) || WHEEL_EXCLUDE_RE.test(obj.name)) return;

    // Must contain at least one renderable mesh
    let hasMesh = false;
    obj.traverse((c) => {
      if ((c as THREE.Mesh).isMesh) hasMesh = true;
    });
    if (!hasMesh) return;

    candidates.push(obj);
    candidateSet.add(obj);
  });

  if (candidates.length < 4) return null;

  interface ScoredCandidate {
    node: THREE.Object3D;
    center: THREE.Vector3;
    size: THREE.Vector3;
    score: number;
  }

  // Slots: 0 = FL (+X,+Z), 1 = FR (-X,+Z), 2 = RL (+X,-Z), 3 = RR (-X,-Z)
  const slots: (ScoredCandidate | null)[] = [null, null, null, null];

  for (const node of candidates) {
    const box = new THREE.Box3().setFromObject(node);
    if (box.isEmpty()) continue;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    const minDim = Math.min(size.x, size.y, size.z);

    // Reject full-car/merged-axle meshes, tiny bolts, centerline spares, and roof-mounted spares
    if (maxDim < 0.28 || maxDim > 1.38 || minDim < 0.08) continue;
    if (Math.abs(center.x) < 0.35 || Math.abs(center.z) < 0.45) continue;
    if (center.y > 0.35) continue;

    const slotIdx =
      center.z >= 0 ? (center.x >= 0 ? 0 : 1) : (center.x >= 0 ? 2 : 3);
    // Prefer outermost, well-proportioned wheel meshes
    const score = Math.abs(center.x) + maxDim * 0.5;
    if (!slots[slotIdx] || score > slots[slotIdx]!.score) {
      slots[slotIdx] = { node, center, size, score };
    }
  }

  if (!slots[0] || !slots[1] || !slots[2] || !slots[3]) {
    return null;
  }

  const results: ExtractedWheel[] = [];
  for (let i = 0; i < 4; i++) {
    const { node, center } = slots[i]!;
    node.updateMatrixWorld(true);
    const worldMat = node.matrixWorld.clone();

    node.parent?.remove(node);
    worldMat.decompose(node.position, node.quaternion, node.scale);
    node.position.sub(center);
    node.updateMatrixWorld(true);

    const centeredGroup = new THREE.Group();
    centeredGroup.name = `extracted-wheel-${i}`;
    centeredGroup.add(node);
    results.push({ centeredGroup, center });
  }

  return results;
}

/** Updates visible coilover shock compression & A-arm angle between chassis anchor and wheel hub */
function updateSuspensionVisual(
  susp: SuspensionVisual,
  wheelLocalPos: THREE.Vector3,
  restLength: number
) {
  const anchor = susp.chassisAnchor;
  const hub = wheelLocalPos;

  // 1. Strut & coilover spring spans from upper chassis mount down to wheel hub
  const topMount = new THREE.Vector3(anchor.x * 1.15, anchor.y + 0.24, anchor.z);
  const strutVec = new THREE.Vector3().subVectors(hub, topMount);
  const strutLen = Math.max(0.25, strutVec.length());

  susp.strutPivot.position.copy(topMount);
  const downDir = new THREE.Vector3(0, -1, 0);
  susp.strutPivot.quaternion.setFromUnitVectors(downDir, strutVec.clone().normalize());

  // Compress/stretch coil spring visually with suspension travel
  const compressionRatio = THREE.MathUtils.clamp(strutLen / Math.max(0.35, restLength + 0.34), 0.55, 1.35);
  susp.coilSpring.scale.set(1 + (1 - compressionRatio) * 0.25, compressionRatio, 1 + (1 - compressionRatio) * 0.25);

  // 2. Lower A-arm connects lower chassis rail to wheel hub
  const lowerAnchor = new THREE.Vector3(anchor.x, anchor.y - 0.14, anchor.z);
  const lowerMid = new THREE.Vector3().addVectors(lowerAnchor, hub).multiplyScalar(0.5);
  const lowerDiff = new THREE.Vector3().subVectors(hub, lowerAnchor);
  susp.lowerArm.position.copy(lowerMid);
  susp.lowerArm.scale.x = Math.max(0.4, lowerDiff.length() / 0.72);
  susp.lowerArm.rotation.z = Math.atan2(lowerDiff.y, Math.abs(lowerDiff.x)) * (hub.x >= 0 ? 1 : -1);

  // 3. Upper A-arm connects upper chassis rail to top of wheel knuckle
  const upperAnchor = new THREE.Vector3(anchor.x, anchor.y + 0.08, anchor.z);
  const upperHub = new THREE.Vector3(hub.x, hub.y + 0.18, hub.z);
  const upperMid = new THREE.Vector3().addVectors(upperAnchor, upperHub).multiplyScalar(0.5);
  const upperDiff = new THREE.Vector3().subVectors(upperHub, upperAnchor);
  susp.upperArm.position.copy(upperMid);
  susp.upperArm.scale.x = Math.max(0.4, upperDiff.length() / 0.68);
  susp.upperArm.rotation.z = Math.atan2(upperDiff.y, Math.abs(upperDiff.x)) * (hub.x >= 0 ? 1 : -1);
}

/**
 * Player vehicle powered by JoltPhysics's real WheeledVehicleController + VehicleConstraint:
 * - Authentic engine torque curve, 6-speed automatic transmission, 4WD limited-slip differentials
 * - Spring-damper off-road suspension, front/rear anti-roll bars & swept-cylinder wheel casts
 * - Offset lower center of mass + LinearCast CCD (zero tunneling at nitro speed)
 */
export class PlayerVehicle {
  public spec: VehicleSpec;
  public body: JoltTypes.Body;
  public bodyId: JoltTypes.BodyID;
  public constraint: JoltTypes.VehicleConstraint;
  public controller: JoltTypes.WheeledVehicleController;
  public meshBundle: CarMeshBundle;

  public speedKmh = 0;
  public forwardSpeedMs = 0;
  public lateralSpeedMs = 0;
  public rpm = 0.15;
  public gear = 1;
  public boost = 100;
  public isBoosting = false;
  /** Smoothly animated nitro visual envelope (0 = off, ~1 = steady, up to ~1.45 on ignition burst) */
  public nitroVisual = 0;
  /** Short ignition burst envelope (1 -> 0 over ~0.22s when nitro engages) */
  public nitroBurst = 0;
  public isDrifting = false;
  public groundedWheels = 0;
  public currentSteer = 0;

  private world: JoltPhysicsWorld;
  private stepListener: JoltTypes.VehicleConstraintStepListener;
  private isDisposed = false;
  private wasBoosting = false;
  private nitroTime = 0;
  private steerAxis = 0;
  private driftBlend = 0;
  private prevForwardSpeedMs = 0;
  private bodyPitch = 0;
  private bodyRoll = 0;
  private wheelSpinAngles = [0, 0, 0, 0];
  private wheelOffsets: THREE.Vector3[];

  constructor(
    scene: THREE.Scene,
    world: JoltPhysicsWorld,
    vehicleId: VehicleId,
    spawnPos: THREE.Vector3,
    spawnTangent: THREE.Vector3
  ) {
    this.world = world;
    this.spec = VEHICLE_SPECS[vehicleId];
    this.meshBundle = buildCarMesh(this.spec, undefined, true);
    scene.add(this.meshBundle.root);

    const j = world.jolt;
    const flatTan = new THREE.Vector3(spawnTangent.x, 0, spawnTangent.z).normalize();
    const yaw = Math.atan2(flatTan.x, flatTan.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);

    const isTruck = this.spec.mass >= 1450;
    const halfW = isTruck ? 1.0 : 0.92;
    const halfH = 0.36;
    const halfL = isTruck ? 2.2 : 2.02;

    // Lower center of mass by -0.35m for authentic desert rally cornering stability
    const boxHalf = new j.Vec3(halfW, halfH, halfL);
    const boxShapeSettings = new j.BoxShapeSettings(boxHalf, 0.05);
    const comOffset = new j.Vec3(0, -0.32, 0);
    const offsetSettings = new j.OffsetCenterOfMassShapeSettings(comOffset, boxShapeSettings);
    const chassisShape = offsetSettings.Create().Get();

    const pos = new j.RVec3(spawnPos.x, spawnPos.y + 1.1, spawnPos.z);
    const rot = new j.Quat(q.x, q.y, q.z, q.w);
    const bodySettings = new j.BodyCreationSettings(
      chassisShape,
      pos,
      rot,
      j.EMotionType_Dynamic,
      LAYER_MOVING
    );
    bodySettings.mOverrideMassProperties = j.EOverrideMassProperties_CalculateInertia;
    bodySettings.mMassPropertiesOverride.mMass = this.spec.mass;
    bodySettings.mLinearDamping = 0.06;
    bodySettings.mAngularDamping = 0.45;
    bodySettings.mFriction = 0.30;
    bodySettings.mRestitution = 0.03;
    bodySettings.mMotionQuality = j.EMotionQuality_LinearCast; // CCD prevents tunneling at nitro speed!
    bodySettings.mEnhancedInternalEdgeRemoval = true;
    bodySettings.mAllowSleeping = false;

    this.body = world.bodyInterface.CreateBody(bodySettings);
    this.bodyId = this.body.GetID();
    world.bodyInterface.AddBody(this.bodyId, j.EActivation_Activate);

    j.destroy(bodySettings);
    j.destroy(pos);
    j.destroy(rot);
    // OffsetCenterOfMassShapeSettings owns a Ref to boxShapeSettings, so destroying offsetSettings releases both
    j.destroy(offsetSettings);
    j.destroy(comOffset);
    j.destroy(boxHalf);

    // Configure Jolt VehicleConstraint + WheeledVehicleController
    const trackHalf = isTruck ? 1.08 : 1.01;
    const frontZ = isTruck ? 1.54 : 1.44;
    const rearZ = isTruck ? -1.46 : -1.36;
    const attachY = 0.24;

    this.wheelOffsets = [
      new THREE.Vector3(trackHalf, attachY, frontZ),
      new THREE.Vector3(-trackHalf, attachY, frontZ),
      new THREE.Vector3(trackHalf, attachY, rearZ),
      new THREE.Vector3(-trackHalf, attachY, rearZ),
    ];

    const vehicleSettings = new j.VehicleConstraintSettings();
    vehicleSettings.mMaxPitchRollAngle = 1.1; // ~63 deg max pitch/roll

    const controllerSettings = new j.WheeledVehicleControllerSettings();
    // Real engine torque scaled directly from each car's engineForce & mass so every car feels distinct
    const engine = controllerSettings.mEngine;
    engine.mMaxTorque = Math.round(this.spec.engineForce * 0.22);
    engine.mMinRPM = 1000;
    engine.mMaxRPM = 7400;
    engine.mInertia = 0.42;
    engine.mAngularDamping = 0.2;

    // Real 6-speed automatic rally transmission (crisp shifts without clutch slip)
    const trans = controllerSettings.mTransmission;
    trans.mMode = j.ETransmissionMode_Auto;
    trans.mGearRatios.clear();
    for (const r of [2.9, 2.1, 1.6, 1.25, 0.98, 0.78]) {
      trans.mGearRatios.push_back(r);
    }
    trans.mReverseGearRatios.clear();
    trans.mReverseGearRatios.push_back(-3.0);
    trans.mSwitchTime = 0.08;
    trans.mClutchReleaseTime = 0.08;
    trans.mSwitchLatency = 0.18;
    trans.mShiftUpRPM = 6200;
    trans.mShiftDownRPM = 2400;
    trans.mClutchStrength = 28.0;

    // 4WD Limited-Slip Differentials (45% front / 55% rear rally bias)
    controllerSettings.mDifferentials.clear();
    const frontDiff = new j.VehicleDifferentialSettings();
    frontDiff.mLeftWheel = 0;
    frontDiff.mRightWheel = 1;
    frontDiff.mDifferentialRatio = 3.4;
    frontDiff.mEngineTorqueRatio = 0.45;
    frontDiff.mLimitedSlipRatio = 1.4;
    controllerSettings.mDifferentials.push_back(frontDiff);

    const rearDiff = new j.VehicleDifferentialSettings();
    rearDiff.mLeftWheel = 2;
    rearDiff.mRightWheel = 3;
    rearDiff.mDifferentialRatio = 3.4;
    rearDiff.mEngineTorqueRatio = 0.55;
    rearDiff.mLimitedSlipRatio = 1.4;
    controllerSettings.mDifferentials.push_back(rearDiff);
    controllerSettings.mDifferentialLimitedSlipRatio = 1.4;

    vehicleSettings.mController = controllerSettings;

    // 4 Off-Road Rally Wheels with Spring-Damper Suspension & Desert Tire Friction Curves
    vehicleSettings.mWheels.clear();
    const suspFreq = isTruck ? 1.95 : 2.15;
    const suspDamp = 0.65;
    for (let i = 0; i < 4; i++) {
      const p = this.wheelOffsets[i];
      const w = new j.WheelSettingsWV();
      w.mPosition = new j.Vec3(p.x, p.y, p.z);
      w.mSuspensionDirection = new j.Vec3(0, -1, 0);
      w.mSteeringAxis = new j.Vec3(0, 1, 0);
      w.mWheelUp = new j.Vec3(0, 1, 0);
      w.mWheelForward = new j.Vec3(0, 0, 1);
      w.mSuspensionMinLength = 0.14;
      w.mSuspensionMaxLength = this.spec.suspensionRestLength + 0.18;
      w.mSuspensionPreloadLength = 0.04;
      w.mSuspensionSpring.mFrequency = suspFreq;
      w.mSuspensionSpring.mDamping = suspDamp;
      w.mRadius = this.spec.wheelRadius;
      w.mWidth = this.spec.wheelWidth;
      w.mInertia = 1.4;
      w.mAngularDamping = 0.18;
      w.mMaxSteerAngle = i < 2 ? Math.min(0.72, this.spec.maxSteerAngle * 1.32) : 0;
      w.mMaxBrakeTorque = i < 2 ? 2600 : 1900;
      // Light rear handbrake torque so Space initiates a smooth slide instead of locking up like a full brake
      w.mMaxHandBrakeTorque = i < 2 ? 0 : 420;

      // Off-road knobby tire grip curves: higher front bite eliminates understeer; progressive rear allows smooth drifts
      w.mLongitudinalFriction.Clear();
      w.mLongitudinalFriction.AddPoint(0.0, 0.0);
      w.mLongitudinalFriction.AddPoint(0.06, 2.25);
      w.mLongitudinalFriction.AddPoint(0.25, 1.9);

      const peakLat = i < 2 ? STEERING_CONFIG.frontLateralGripPeak : STEERING_CONFIG.rearLateralGripPeak;
      w.mLateralFriction.Clear();
      w.mLateralFriction.AddPoint(0.0, 0.0);
      w.mLateralFriction.AddPoint(STEERING_CONFIG.tirePeakSlipAngleDeg, peakLat);
      w.mLateralFriction.AddPoint(14.0, peakLat * 0.94);
      w.mLateralFriction.AddPoint(28.0, STEERING_CONFIG.tireLateralGripSlide);

      vehicleSettings.mWheels.push_back(w);
    }

    // Front & Rear Anti-Roll Bars keep off-road cornering flat and responsive
    vehicleSettings.mAntiRollBars.clear();
    const frontBar = new j.VehicleAntiRollBar();
    frontBar.mLeftWheel = 0;
    frontBar.mRightWheel = 1;
    frontBar.mStiffness = 1500;
    vehicleSettings.mAntiRollBars.push_back(frontBar);

    const rearBar = new j.VehicleAntiRollBar();
    rearBar.mLeftWheel = 2;
    rearBar.mRightWheel = 3;
    rearBar.mStiffness = 1400;
    vehicleSettings.mAntiRollBars.push_back(rearBar);

    this.constraint = new j.VehicleConstraint(this.body, vehicleSettings);
    // Use LAYER_WHEEL_CAST so wheel suspension casts ONLY hit terrain/road, NEVER props, gates, or cars!
    const collisionTester = new j.VehicleCollisionTesterCastCylinder(LAYER_WHEEL_CAST, 0.05);
    this.constraint.SetVehicleCollisionTester(collisionTester);
    this.controller = j.castObject(this.constraint.GetController(), j.WheeledVehicleController);

    world.physicsSystem.AddConstraint(this.constraint);
    this.stepListener = new j.VehicleConstraintStepListener(this.constraint);
    world.physicsSystem.AddStepListener(this.stepListener);

    j.destroy(vehicleSettings);
    this.syncVisuals(0.016);
  }

  public setHeadlightsEnabled(enabled: boolean) {
    this.meshBundle.headlightBeams.visible = enabled;
    this.meshBundle.neonUnderglow.visible = enabled;
  }

  public setCastShadow(enabled: boolean) {
    this.meshBundle.root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        (obj as THREE.Mesh).castShadow = enabled;
      }
    });
  }

  public resetTo(pos: THREE.Vector3, tangent: THREE.Vector3) {
    const j = this.world.jolt;
    const flatTan = new THREE.Vector3(tangent.x, 0, tangent.z).normalize();
    const q = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      Math.atan2(flatTan.x, flatTan.z)
    );

    const jPos = new j.RVec3(pos.x, pos.y + 1.1, pos.z);
    const jRot = new j.Quat(q.x, q.y, q.z, q.w);
    const zero = new j.Vec3(0, 0, 0);
    this.world.bodyInterface.SetPositionRotationAndVelocity(this.bodyId, jPos, jRot, zero, zero);
    this.world.bodyInterface.ActivateBody(this.bodyId);
    j.destroy(jPos);
    j.destroy(jRot);
    j.destroy(zero);

    this.controller.SetDriverInput(0, 0, 1, 0);
    this.steerAxis = 0;
    this.driftBlend = 0;
    this.currentSteer = 0;
    this.speedKmh = 0;
    this.forwardSpeedMs = 0;
    this.syncVisuals(0.016);
  }

  public applyPadBoost() {
    this.boost = Math.min(100, this.boost + 32);
    const j = this.world.jolt;
    const forward = this.getForwardVector();
    const imp = new j.Vec3(
      forward.x * this.spec.mass * 10.5,
      0,
      forward.z * this.spec.mass * 10.5
    );
    this.world.bodyInterface.AddImpulse(this.bodyId, imp);
    j.destroy(imp);
  }

  public stepPhysics(
    input: VehicleInput,
    dt: number,
    allowDrive: boolean,
    sandDrag = 0,
    surfaceGrip = 1.0
  ) {
    const j = this.world.jolt;
    const bi = this.world.bodyInterface;

    const rot = this.body.GetRotation();
    const q = new THREE.Quaternion(rot.GetX(), rot.GetY(), rot.GetZ(), rot.GetW());
    const linvel = this.body.GetLinearVelocity();
    const velVec = new THREE.Vector3(linvel.GetX(), linvel.GetY(), linvel.GetZ());

    const forwardVec = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    const rightVec = new THREE.Vector3(-1, 0, 0).applyQuaternion(q);
    const upVec = new THREE.Vector3(0, 1, 0).applyQuaternion(q);

    this.forwardSpeedMs = velVec.dot(forwardVec);
    this.lateralSpeedMs = velVec.dot(rightVec);
    this.speedKmh = Math.abs(this.forwardSpeedMs) * 3.6;

    // Frame-rate independent keyboard steering ramp-in & gradual return-to-center
    const rawSteer = allowDrive ? THREE.MathUtils.clamp(input.steer, -1, 1) : 0;
    if (Math.abs(rawSteer) > 0.01) {
      const isCounterSteering =
        Math.sign(rawSteer) !== Math.sign(this.steerAxis) && Math.abs(this.steerAxis) > 0.05;
      const rate =
        STEERING_CONFIG.steerRampRate * (isCounterSteering ? STEERING_CONFIG.counterSteerMultiplier : 1.0);
      const step = rate * dt;
      if (this.steerAxis < rawSteer) {
        this.steerAxis = Math.min(rawSteer, this.steerAxis + step);
      } else {
        this.steerAxis = Math.max(rawSteer, this.steerAxis - step);
      }
    } else {
      const returnStep = STEERING_CONFIG.steerReturnRate * dt;
      if (Math.abs(this.steerAxis) <= returnStep) {
        this.steerAxis = 0;
      } else {
        this.steerAxis -= Math.sign(this.steerAxis) * returnStep;
      }
    }

    // Smooth high-speed steering lock reduction + frame-rate independent exponential smoothing
    const speedT = THREE.MathUtils.smoothstep(
      this.speedKmh,
      STEERING_CONFIG.highSpeedStartKmh,
      STEERING_CONFIG.highSpeedFullKmh
    );
    const speedSteerScale = THREE.MathUtils.lerp(1.0, STEERING_CONFIG.minHighSpeedSteerRatio, speedT);
    const targetSteer = this.steerAxis * speedSteerScale;
    const steerAlpha = 1 - Math.exp(-STEERING_CONFIG.wheelSteerSmoothRate * dt);
    this.currentSteer = THREE.MathUtils.lerp(this.currentSteer, targetSteer, steerAlpha);

    const wantsBoost = allowDrive && input.boost && this.boost > 1 && input.throttle > 0.1;
    if (wantsBoost && !this.wasBoosting) {
      this.nitroBurst = 1.0; // Trigger short ignition burst on nitro start
    }
    this.wasBoosting = wantsBoost;
    this.isBoosting = wantsBoost;
    if (wantsBoost) {
      this.boost = Math.max(0, this.boost - dt * 28);
    } else {
      const regen = this.isDrifting ? 18 : 5.5;
      this.boost = Math.min(100, this.boost + dt * regen);
    }

    // Smooth ignition burst spike & quick fade-out envelope on release
    this.nitroBurst = Math.max(0, this.nitroBurst - dt * 4.8);
    const targetVisual = wantsBoost ? 1.0 + this.nitroBurst * 0.48 : 0.0;
    const rampSpeed = wantsBoost ? 18.0 : 8.5;
    this.nitroVisual = THREE.MathUtils.lerp(this.nitroVisual, targetVisual, Math.min(1, dt * rampSpeed));
    if (!wantsBoost && this.nitroVisual < 0.01) this.nitroVisual = 0;

    const maxSpeed = this.isBoosting ? this.spec.maxSpeedKmh * 1.24 : this.spec.maxSpeedKmh;
    const wantsDrift =
      allowDrive &&
      input.handbrake &&
      this.groundedWheels >= 2 &&
      this.forwardSpeedMs > 6.5;

    // Smooth drift engagement/release envelope (no abrupt brake-lock or snap!)
    const driftAlpha = 1 - Math.exp(-(wantsDrift ? 8.5 : 6.0) * dt);
    this.driftBlend = THREE.MathUtils.lerp(this.driftBlend, wantsDrift ? 1 : 0, driftAlpha);
    if (!wantsDrift && this.driftBlend < 0.01) this.driftBlend = 0;

    let forwardInput = 0;
    let brakeInput = 0;
    // Only use full handbrake when nearly stopped/reversing; during a moving drift NEVER brake-lock the wheels!
    const handbrakeInput = allowDrive && input.handbrake ? (wantsDrift ? 0 : 1.0) : 0;

    if (!allowDrive) {
      brakeInput = 1.0;
    } else if (input.throttle > 0.05) {
      if (this.forwardSpeedMs < -1.5) {
        brakeInput = 1.0;
      } else if (this.speedKmh < maxSpeed) {
        forwardInput = input.throttle;
      }
    } else if (input.brake > 0.05) {
      if (this.forwardSpeedMs > 1.5) {
        brakeInput = input.brake;
      } else if (this.speedKmh < 55) {
        forwardInput = -input.brake * 0.65;
      }
    } else if (!wantsDrift) {
      brakeInput = 0.05;
    }

    bi.ActivateBody(this.bodyId);
    // Jolt convention: +inRight turns right, so pass -this.currentSteer (+1 left -> -1 right)
    this.controller.SetDriverInput(forwardInput, -this.currentSteer, brakeInput, handbrakeInput);

    // Smooth responsive steering yaw-assist + controlled rally power-slide + low-grip ice/mud surface response
    if (allowDrive && this.groundedWheels >= 2 && Math.abs(this.forwardSpeedMs) > 2.5) {
      const dirSign = this.forwardSpeedMs >= 0 ? 1 : -1;
      const curAng = this.body.GetAngularVelocity();
      const speedTurnScale = THREE.MathUtils.clamp(Math.abs(this.forwardSpeedMs) / 14, 0.25, 1.0);
      // Scale turn authority by each car's handling stat and current surface grip (ice = slippery!)
      const handlingScale = THREE.MathUtils.clamp(this.spec.stats.handling / 88, 0.82, 1.12);
      const gripFactor = THREE.MathUtils.clamp(surfaceGrip, 0.35, 1.15);
      const steerAuth = this.currentSteer * dirSign * speedTurnScale * handlingScale;

      const normalYawTarget = steerAuth * STEERING_CONFIG.turnYawAssist * (0.55 + 0.45 * gripFactor);
      const driftYawTarget = steerAuth * STEERING_CONFIG.driftYawRate;
      const targetYawRate = THREE.MathUtils.lerp(normalYawTarget, driftYawTarget, this.driftBlend);

      const yawSmooth = 1 - Math.exp(-(this.driftBlend > 0.1 ? 6.5 : 8.5 * gripFactor) * dt);
      const nextYawRate = THREE.MathUtils.lerp(curAng.GetY(), targetYawRate, yawSmooth);

      const newAng = new j.Vec3(curAng.GetX(), nextYawRate, curAng.GetZ());
      bi.SetAngularVelocity(this.bodyId, newAng);
      j.destroy(newAng);

      // Low-grip ice patch slide: reduces lateral velocity damping so car visibly glides on ice
      if (gripFactor < 0.65 && Math.abs(this.currentSteer) > 0.08 && this.forwardSpeedMs > 7.0) {
        const iceSlide = (1.0 - gripFactor) * 0.45;
        const horizSpeed = Math.hypot(velVec.x, velVec.z);
        const iceSlip = THREE.MathUtils.clamp(this.currentSteer * 0.44 * iceSlide, -0.38, 0.38);
        const cI = Math.cos(iceSlip);
        const sI = Math.sin(iceSlip);
        const ix = forwardVec.x * cI + rightVec.x * sI;
        const iz = forwardVec.z * cI + rightVec.z * sI;
        const iceAlpha = 1 - Math.exp(-3.2 * dt);
        const iceVel = new j.Vec3(
          THREE.MathUtils.lerp(velVec.x, ix * horizSpeed, iceAlpha),
          velVec.y,
          THREE.MathUtils.lerp(velVec.z, iz * horizSpeed, iceAlpha)
        );
        bi.SetLinearVelocity(this.bodyId, iceVel);
        j.destroy(iceVel);
      }

      // Smooth rally drift slide: preserve speed through the slide & blend controlled sideways slip
      if (this.driftBlend > 0.05 && this.forwardSpeedMs > 6.0) {
        const horizSpeed = Math.hypot(velVec.x, velVec.z);
        // Gentle lateral slip angle up to driftMaxSlipRad: turning left (+steer) kicks tail right (+rightVec travel lag)
        const desiredSlip = THREE.MathUtils.clamp(
          this.currentSteer * STEERING_CONFIG.driftMaxSlipRad * this.driftBlend,
          -STEERING_CONFIG.driftMaxSlipRad,
          STEERING_CONFIG.driftMaxSlipRad
        );
        const cosS = Math.cos(desiredSlip);
        const sinS = Math.sin(desiredSlip);
        // Travel direction rotated slightly outward from car's nose = authentic rally tail-out slide!
        const slideDirX = forwardVec.x * cosS + rightVec.x * sinS;
        const slideDirZ = forwardVec.z * cosS + rightVec.z * sinS;
        // Preserve full momentum through a powered drift (zero brake feel!)
        const driftRetain = input.throttle > 0.1 ? 1.0 : 1 - 0.45 * dt;
        const targetSpeed = horizSpeed * driftRetain;
        const velAlpha = 1 - Math.exp(-5.8 * dt);
        const nvx = THREE.MathUtils.lerp(velVec.x, slideDirX * targetSpeed, velAlpha);
        const nvz = THREE.MathUtils.lerp(velVec.z, slideDirZ * targetSpeed, velAlpha);
        const driftVel = new j.Vec3(nvx, velVec.y, nvz);
        bi.SetLinearVelocity(this.bodyId, driftVel);
        j.destroy(driftVel);
      }
    }

    // Extra desert rally nitro thrust impulse along forward vector
    if (this.isBoosting && this.groundedWheels >= 2 && this.speedKmh < maxSpeed) {
      const thrust = this.spec.boostForce * 1.35 * dt;
      const imp = new j.Vec3(forwardVec.x * thrust, 0, forwardVec.z * thrust);
      bi.AddImpulse(this.bodyId, imp);
      j.destroy(imp);
    }

    // Soft sandy shoulder resistance slows off-road cutting smoothly
    if (sandDrag > 0 && this.groundedWheels >= 2) {
      const dragFactor = Math.max(0, 1 - sandDrag * dt);
      const slowed = new j.Vec3(velVec.x * dragFactor, velVec.y, velVec.z * dragFactor);
      bi.SetLinearVelocity(this.bodyId, slowed);
      j.destroy(slowed);
    }

    // High-speed aerodynamic downforce keeps tires planted over dune crests
    if (this.speedKmh > 45 && this.groundedWheels >= 2) {
      const downforce = -this.spec.mass * 0.065 * (this.speedKmh / 100) * dt;
      const df = new j.Vec3(0, downforce, 0);
      bi.AddImpulse(this.bodyId, df);
      j.destroy(df);
    }

    // Gentle self-righting assist if car tilts beyond ~42 degrees
    if (upVec.y < 0.74) {
      const worldUp = new THREE.Vector3(0, 1, 0);
      const axis = new THREE.Vector3().crossVectors(upVec, worldUp);
      const strength = this.spec.mass * 3.8 * dt;
      const torque = new j.Vec3(axis.x * strength, axis.y * strength, axis.z * strength);
      bi.AddAngularImpulse(this.bodyId, torque);
      j.destroy(torque);
    }

    // Prevent collisions or bumps from EVER launching the car upward (deflect sideways only!)
    const postVel = this.body.GetLinearVelocity();
    const maxUpVel = this.groundedWheels >= 2 ? 0.65 : 1.65;
    if (postVel.GetY() > maxUpVel) {
      const clampedV = new j.Vec3(postVel.GetX(), maxUpVel, postVel.GetZ());
      bi.SetLinearVelocity(this.bodyId, clampedV);
      j.destroy(clampedV);
    }
    const postAng = this.body.GetAngularVelocity();
    const maxPitchRoll = 1.15;
    if (Math.abs(postAng.GetX()) > maxPitchRoll || Math.abs(postAng.GetZ()) > maxPitchRoll) {
      const clampedA = new j.Vec3(
        THREE.MathUtils.clamp(postAng.GetX(), -maxPitchRoll, maxPitchRoll),
        THREE.MathUtils.clamp(postAng.GetY(), -3.2, 3.2),
        THREE.MathUtils.clamp(postAng.GetZ(), -maxPitchRoll, maxPitchRoll)
      );
      bi.SetAngularVelocity(this.bodyId, clampedA);
      j.destroy(clampedA);
    }

    // Grounded wheel count & genuine drift state
    let grounded = 0;
    for (let i = 0; i < 4; i++) {
      if (this.constraint.GetWheel(i).HasContact()) grounded++;
    }
    this.groundedWheels = grounded;
    const absLat = Math.abs(this.lateralSpeedMs);
    const absFwd = Math.abs(this.forwardSpeedMs);
    const slipRatio = absLat / Math.max(1, absFwd);
    this.isDrifting =
      allowDrive &&
      grounded >= 2 &&
      this.forwardSpeedMs > 6.5 &&
      ((absLat > 2.6 && slipRatio > 0.14) || (this.driftBlend > 0.25 && absLat > 1.8));

    // Live RPM & gear directly from Jolt's simulated engine & 6-speed transmission!
    const engine = this.controller.GetEngine();
    const transmission = this.controller.GetTransmission();
    const rawRpm = engine.GetCurrentRPM();
    const normRpm = THREE.MathUtils.clamp(
      (rawRpm - engine.mMinRPM) / Math.max(100, engine.mMaxRPM - engine.mMinRPM),
      0.12,
      0.99
    );
    this.rpm = THREE.MathUtils.lerp(this.rpm, normRpm, Math.min(1, dt * 12));
    const joltGear = transmission.GetCurrentGear();
    this.gear = joltGear < 0 ? -1 : Math.max(1, joltGear);

    // Dynamic weight-transfer suspension pitch (squat on throttle/nitro, dive on brake) & cornering roll
    const accelMs2 = (this.forwardSpeedMs - this.prevForwardSpeedMs) / Math.max(0.004, dt);
    this.prevForwardSpeedMs = this.forwardSpeedMs;
    const targetPitch = THREE.MathUtils.clamp(
      -accelMs2 * 0.0042 - this.nitroVisual * 0.032 + (input.brake > 0.1 ? 0.038 : 0),
      -0.075,
      0.075
    );
    const targetRoll = THREE.MathUtils.clamp(
      -this.lateralSpeedMs * 0.0085 - this.currentSteer * Math.min(1, this.speedKmh / 140) * 0.045,
      -0.095,
      0.095
    );
    const bodyAlpha = 1 - Math.exp(-9.5 * dt);
    this.bodyPitch = THREE.MathUtils.lerp(this.bodyPitch, targetPitch, bodyAlpha);
    this.bodyRoll = THREE.MathUtils.lerp(this.bodyRoll, targetRoll, bodyAlpha);
    this.meshBundle.bodyGroup.rotation.x = this.bodyPitch;
    this.meshBundle.bodyGroup.rotation.z = this.bodyRoll;

    // Update brake lights, procedural flickering nitro flames & warm car/ground glow
    this.meshBundle.brakeLights.emissiveIntensity = input.brake > 0.1 || input.handbrake ? 2.8 : 0.55;
    this.nitroTime += dt;
    const nv = this.nitroVisual;
    const flameVisible = nv > 0.015;
    for (const mat of this.meshBundle.nitroFlameMats) {
      mat.uniforms.uTime.value = this.nitroTime;
      mat.uniforms.uIntensity.value = nv;
    }
    for (let i = 0; i < this.meshBundle.nitroFlames.length; i++) {
      const flame = this.meshBundle.nitroFlames[i];
      flame.visible = flameVisible;
      if (flameVisible) {
        const flicker = 0.88 + Math.sin(this.nitroTime * 62 + i * 2.1) * 0.1 + Math.random() * 0.14;
        const lenScale = (0.45 + nv * 0.72) * flicker;
        const radScale = (0.78 + nv * 0.24 + this.nitroBurst * 0.18) * (0.94 + Math.random() * 0.12);
        flame.scale.set(radScale, radScale, lenScale);
      }
    }
    const lightFlicker = 0.88 + Math.sin(this.nitroTime * 58) * 0.12 + Math.random() * 0.14;
    this.meshBundle.nitroLight.intensity = flameVisible ? nv * 6.2 * lightFlicker : 0;
    this.meshBundle.nitroGroundGlow.visible = flameVisible;
    if (flameVisible) {
      const glowMat = this.meshBundle.nitroGroundGlow.material as THREE.MeshBasicMaterial;
      glowMat.opacity = Math.min(0.85, nv * 0.52 * lightFlicker);
      const glowScale = 0.85 + nv * 0.35;
      this.meshBundle.nitroGroundGlow.scale.set(glowScale, 1, glowScale);
    }
  }

  public syncVisuals(dt: number) {
    const pos = this.body.GetPosition();
    const rot = this.body.GetRotation();

    this.meshBundle.root.position.set(pos.GetX(), pos.GetY(), pos.GetZ());
    this.meshBundle.root.quaternion.set(rot.GetX(), rot.GetY(), rot.GetZ(), rot.GetW());

    let avgSusp = 0;
    for (let i = 0; i < 4; i++) {
      const wVis = this.meshBundle.wheels[i];
      const conn = this.wheelOffsets[i];
      const wheel = this.constraint.GetWheel(i);
      const suspLen = wheel.GetSuspensionLength();
      const steer = wheel.GetSteerAngle();
      avgSusp += suspLen;

      const suspDelta = this.spec.suspensionRestLength - suspLen;
      const wheelLocalPos = wVis.nativeOffset
        ? new THREE.Vector3(wVis.nativeOffset.x, wVis.nativeOffset.y + suspDelta * 0.65, wVis.nativeOffset.z)
        : new THREE.Vector3(conn.x, conn.y - suspLen, conn.z);
      wVis.pivot.position.copy(wheelLocalPos);
      wVis.pivot.rotation.y = steer;

      // Spin wheels smoothly proportional to linear speed around each wheel's own center
      this.wheelSpinAngles[i] += (this.forwardSpeedMs / this.spec.wheelRadius) * dt;
      wVis.spinGroup.rotation.x = this.wheelSpinAngles[i];

      // Animate visible coilover shocks & A-arm control arms in real time!
      updateSuspensionVisual(wVis.suspension, wheelLocalPos, this.spec.suspensionRestLength);
    }

    // Keep soft contact shadow & nitro ground glow hugging the ground plane directly beneath the tires
    avgSusp *= 0.25;
    const groundLocalY = 0.24 - avgSusp - this.spec.wheelRadius + 0.06;
    this.meshBundle.contactShadow.position.y = groundLocalY;
    this.meshBundle.neonUnderglow.position.y = groundLocalY + 0.02;
    this.meshBundle.nitroGroundGlow.position.y = groundLocalY + 0.03;
    const shadowMat = this.meshBundle.contactShadow.material as THREE.MeshBasicMaterial;
    shadowMat.opacity = this.groundedWheels > 0 ? 0.9 : 0.38;
  }

  public getPosition(): THREE.Vector3 {
    const p = this.body.GetPosition();
    return new THREE.Vector3(p.GetX(), p.GetY(), p.GetZ());
  }

  public getVerticalVelocity(): number {
    return this.body.GetLinearVelocity().GetY();
  }

  public getLinearVelocity(): THREE.Vector3 {
    const v = this.body.GetLinearVelocity();
    return new THREE.Vector3(v.GetX(), v.GetY(), v.GetZ());
  }

  public getForwardVector(): THREE.Vector3 {
    const r = this.body.GetRotation();
    return new THREE.Vector3(0, 0, 1).applyQuaternion(
      new THREE.Quaternion(r.GetX(), r.GetY(), r.GetZ(), r.GetW())
    );
  }

  public getHeading(): number {
    const f = this.getForwardVector();
    return Math.atan2(f.x, f.z);
  }

  /** Returns world-space positions of the twin exhaust pipe exits */
  public getExhaustWorldPositions(): THREE.Vector3[] {
    const p = this.body.GetPosition();
    const r = this.body.GetRotation();
    const q = new THREE.Quaternion(r.GetX(), r.GetY(), r.GetZ(), r.GetW());
    const origin = new THREE.Vector3(p.GetX(), p.GetY(), p.GetZ());
    return this.meshBundle.exhaustOffsets.map((off) => off.clone().applyQuaternion(q).add(origin));
  }

  /** Returns exact world-space ground contact point and grounded flag for wheel i (0..3) */
  public getWheelContactWorld(i: number): { grounded: boolean; pos: THREE.Vector3 } {
    const wheel = this.constraint.GetWheel(i);
    const grounded = wheel.HasContact();
    if (grounded) {
      const cp = wheel.GetContactPosition();
      return { grounded: true, pos: new THREE.Vector3(cp.GetX(), cp.GetY(), cp.GetZ()) };
    }
    const p = this.body.GetPosition();
    const r = this.body.GetRotation();
    const q = new THREE.Quaternion(r.GetX(), r.GetY(), r.GetZ(), r.GetW());
    const conn = this.wheelOffsets[i];
    const suspLen = wheel.GetSuspensionLength();
    const localContact = new THREE.Vector3(conn.x, conn.y - suspLen - this.spec.wheelRadius * 0.92, conn.z);
    const worldPos = localContact.applyQuaternion(q).add(new THREE.Vector3(p.GetX(), p.GetY(), p.GetZ()));
    return { grounded: false, pos: worldPos };
  }

  public dispose(scene: THREE.Scene) {
    if (this.isDisposed) return;
    this.isDisposed = true;
    scene.remove(this.meshBundle.root);
    this.meshBundle.dispose();
    const j = this.world.jolt;
    this.world.physicsSystem.RemoveStepListener(this.stepListener);
    j.destroy(this.stepListener);
    // RemoveConstraint releases Jolt's Ref<Constraint>, which frees the constraint and its collisionTester
    this.world.physicsSystem.RemoveConstraint(this.constraint);
    if (this.world.bodyInterface.IsAdded(this.bodyId)) {
      this.world.bodyInterface.RemoveBody(this.bodyId);
    }
    this.world.bodyInterface.DestroyBody(this.bodyId);
  }
}

/**
 * Physics-backed Competitive AI Desert Rally Opponent powered by JoltPhysics:
 * Uses a real Jolt Dynamic Body with LinearCast CCD, real mass, restitution, and yaw-only DOFs
 * so Player-vs-AI and AI-vs-AI collisions resolve naturally with momentum transfer,
 * small bounce, zero tunneling at nitro speed, and zero flipping/launching.
 */
export class AIRacer {
  public id: string;
  public name: string;
  public color: string;
  public spec: VehicleSpec;
  public body: JoltTypes.Body;
  public bodyId: JoltTypes.BodyID;
  public meshBundle: CarMeshBundle;
  public position = new THREE.Vector3();
  public heading = 0;
  public speedMs = 0;
  public lap = 1;
  public splineT = 0;
  public finished = false;
  public finishTimeMs: number | null = null;

  private world: JoltPhysicsWorld;
  private isDisposed = false;
  private laneOffset: number;
  private baseMaxSpeed: number;
  private wheelSpin = 0;
  private visualSteer = 0;
  private hasPassedHalfway = false;
  private stuckTimer = 0;
  private track: DesertTrack;
  private totalLaps: number;

  constructor(
    scene: THREE.Scene,
    world: JoltPhysicsWorld,
    track: DesertTrack,
    id: string,
    name: string,
    vehicleId: VehicleId,
    color: string,
    startT: number,
    laneOffset: number,
    baseMaxSpeed: number,
    totalLaps: number,
    liveryTintHex?: string
  ) {
    this.world = world;
    this.id = id;
    this.name = name;
    this.color = color;
    this.track = track;
    this.splineT = startT;
    this.laneOffset = laneOffset;
    this.baseMaxSpeed = baseMaxSpeed;
    this.totalLaps = totalLaps;

    this.spec = VEHICLE_SPECS[vehicleId];
    this.meshBundle = buildCarMesh(this.spec, liveryTintHex ?? color);
    scene.add(this.meshBundle.root);

    const isTruck = this.spec.mass >= 1450;
    const trackHalf = isTruck ? 1.08 : 1.01;
    const frontZ = isTruck ? 1.54 : 1.44;
    const rearZ = isTruck ? -1.46 : -1.36;
    const offsets = [
      new THREE.Vector3(trackHalf, -0.16, frontZ),
      new THREE.Vector3(-trackHalf, -0.16, frontZ),
      new THREE.Vector3(trackHalf, -0.16, rearZ),
      new THREE.Vector3(-trackHalf, -0.16, rearZ),
    ];
    for (let i = 0; i < 4; i++) {
      this.meshBundle.wheels[i].pivot.position.copy(offsets[i]);
      updateSuspensionVisual(this.meshBundle.wheels[i].suspension, offsets[i], this.spec.suspensionRestLength);
    }

    // Spawn real Jolt Dynamic Body with LinearCast CCD & yaw-only rotation (no flipping/launching!)
    const j = world.jolt;
    const wrappedT = ((startT % 1) + 1) % 1;
    const pt = this.track.curve.getPointAt(wrappedT);
    const tan = this.track.curve.getTangentAt(wrappedT).normalize();
    const right = new THREE.Vector3().crossVectors(tan, new THREE.Vector3(0, 1, 0)).normalize();
    const spawnPos = pt.clone().addScaledVector(right, laneOffset);
    spawnPos.y = this.track.sampleGroundHeight(spawnPos.x, spawnPos.z) + 0.62;

    const yaw = Math.atan2(tan.x, tan.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);

    const halfW = isTruck ? 1.02 : 0.94;
    const halfH = 0.45;
    const halfL = isTruck ? 2.22 : 2.06;
    const halfExt = new j.Vec3(halfW, halfH, halfL);
    const shape = new j.BoxShape(halfExt, 0.05);
    const jPos = new j.RVec3(spawnPos.x, spawnPos.y, spawnPos.z);
    const jRot = new j.Quat(q.x, q.y, q.z, q.w);

    const bodySettings = new j.BodyCreationSettings(
      shape,
      jPos,
      jRot,
      j.EMotionType_Dynamic,
      LAYER_MOVING
    );
    bodySettings.mOverrideMassProperties = j.EOverrideMassProperties_CalculateInertia;
    bodySettings.mMassPropertiesOverride.mMass = this.spec.mass;
    bodySettings.mLinearDamping = 0.35;
    bodySettings.mAngularDamping = 3.5;
    bodySettings.mFriction = 0.28;
    bodySettings.mRestitution = 0.26;
    bodySettings.mMotionQuality = j.EMotionQuality_LinearCast;
    bodySettings.mEnhancedInternalEdgeRemoval = true;
    bodySettings.mAllowSleeping = false;
    bodySettings.mAllowedDOFs =
      j.EAllowedDOFs_TranslationX |
      j.EAllowedDOFs_TranslationY |
      j.EAllowedDOFs_TranslationZ |
      j.EAllowedDOFs_RotationY;

    this.body = world.bodyInterface.CreateBody(bodySettings);
    this.bodyId = this.body.GetID();
    world.bodyInterface.AddBody(this.bodyId, j.EActivation_Activate);

    j.destroy(bodySettings);
    j.destroy(jPos);
    j.destroy(jRot);
    j.destroy(halfExt);

    this.position.copy(spawnPos);
    this.heading = yaw;
    this.syncVisuals(0.016, 0);
  }

  public setHeadlightsEnabled(enabled: boolean) {
    this.meshBundle.headlightBeams.visible = enabled;
    this.meshBundle.neonUnderglow.visible = enabled;
  }

  public setCastShadow(enabled: boolean) {
    this.meshBundle.root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        (obj as THREE.Mesh).castShadow = enabled;
      }
    });
  }

  public getProgress(): number {
    const adjustedT =
      this.lap === 1 && !this.hasPassedHalfway && this.splineT > 0.85
        ? this.splineT - 1
        : this.splineT;
    return (this.lap - 1) + adjustedT;
  }

  /** Resets a stuck AI car cleanly back onto the track centerline facing forward */
  private resetToTrack(closest: { point: THREE.Vector3; tangent: THREE.Vector3 }) {
    const j = this.world.jolt;
    const right = new THREE.Vector3().crossVectors(closest.tangent, new THREE.Vector3(0, 1, 0)).normalize();
    const safeLane = THREE.MathUtils.clamp(this.laneOffset * 0.45, -2.0, 2.0);
    const resetPos = closest.point.clone().addScaledVector(right, safeLane);
    resetPos.y = this.track.sampleGroundHeight(resetPos.x, resetPos.z) + 0.68;

    const flatTan = new THREE.Vector3(closest.tangent.x, 0, closest.tangent.z).normalize();
    const yaw = Math.atan2(flatTan.x, flatTan.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);

    const jPos = new j.RVec3(resetPos.x, resetPos.y, resetPos.z);
    const jRot = new j.Quat(q.x, q.y, q.z, q.w);
    const initVel = new j.Vec3(flatTan.x * 10, 0, flatTan.z * 10);
    const zeroA = new j.Vec3(0, 0, 0);
    this.world.bodyInterface.SetPositionRotationAndVelocity(this.bodyId, jPos, jRot, initVel, zeroA);
    this.world.bodyInterface.ActivateBody(this.bodyId);
    j.destroy(jPos);
    j.destroy(jRot);
    j.destroy(initVel);
    j.destroy(zeroA);

    this.position.copy(resetPos);
    this.heading = yaw;
    this.stuckTimer = 0;
  }

  /** Applies physics-based steering, gate centering, post/car avoidance & 2s unstuck reset before world.step() */
  public stepPhysics(
    dt: number,
    allowDrive: boolean,
    playerProgress: number,
    raceTimeMs: number,
    otherRacers: { id: string; x: number; z: number }[] = []
  ) {
    const j = this.world.jolt;
    const bi = this.world.bodyInterface;

    const pos = this.body.GetPosition();
    this.position.set(pos.GetX(), pos.GetY(), pos.GetZ());

    // Clamp vertical bounce so high-speed car-to-car impacts never launch AI into the air
    const curVel = this.body.GetLinearVelocity();
    const curVx = curVel.GetX();
    const curVz = curVel.GetZ();
    const groundY = this.track.sampleGroundHeight(this.position.x, this.position.z) + 0.58;
    const heightErr = groundY - this.position.y;
    const clampedVy = THREE.MathUtils.clamp(heightErr * 9.0, -6.0, 3.5);

    if (!allowDrive) {
      const stopV = new j.Vec3(curVx * 0.8, clampedVy, curVz * 0.8);
      const zeroA = new j.Vec3(0, 0, 0);
      bi.SetLinearAndAngularVelocity(this.bodyId, stopV, zeroA);
      j.destroy(stopV);
      j.destroy(zeroA);
      this.speedMs = 0;
      this.stuckTimer = 0;
      return;
    }

    // Track current progress along spline from actual physics body position
    const closest = this.track.getClosestTrackT(this.position);
    const prevT = this.splineT;
    this.splineT = closest.t;

    // 2-second unstuck recovery: if AI is nearly stopped (< 2.2 m/s) for 2s, reset cleanly onto track
    const actualSpeed = Math.hypot(curVx, curVz);
    if (actualSpeed < 2.2) {
      this.stuckTimer += dt;
      if (this.stuckTimer >= 2.0) {
        this.resetToTrack(closest);
        return;
      }
    } else {
      this.stuckTimer = 0;
    }

    if (this.splineT > 0.42 && this.splineT < 0.62) {
      this.hasPassedHalfway = true;
    }
    if (this.hasPassedHalfway && prevT > 0.85 && this.splineT < 0.15) {
      this.hasPassedHalfway = false;
      this.lap++;
      if (this.lap > this.totalLaps && !this.finished) {
        this.finished = true;
        this.finishTimeMs = raceTimeMs;
      }
    }

    // Look ahead along the spline; use tighter look-ahead on sharp corners so AI doesn't cut inside/outside posts
    const tanNow = this.track.curve.getTangentAt(this.splineT).normalize();
    const farAheadT = (this.splineT + 0.05) % 1;
    const tanFar = this.track.curve.getTangentAt(farAheadT).normalize();
    const turnSharpness = 1 - Math.max(0, tanNow.dot(tanFar));
    const lookAheadDelta = THREE.MathUtils.lerp(0.026, 0.016, THREE.MathUtils.clamp(turnSharpness * 3.5, 0, 1));
    const lookAheadT = (this.splineT + lookAheadDelta) % 1;
    const targetPt = this.track.curve.getPointAt(lookAheadT);
    const tanLook = this.track.curve.getTangentAt(lookAheadT).normalize();
    const rightLook = new THREE.Vector3().crossVectors(tanLook, new THREE.Vector3(0, 1, 0)).normalize();

    // Aim through gate center area whenever approaching any checkpoint gate
    let nearGate = false;
    for (const cp of this.track.checkpoints) {
      const dtGate = (cp.t - this.splineT + 1) % 1;
      if (dtGate < 0.045 || dtGate > 0.985) {
        nearGate = true;
        break;
      }
    }
    const effectiveLane = nearGate
      ? THREE.MathUtils.clamp(this.laneOffset * 0.48, -2.0, 2.0)
      : this.laneOffset;
    targetPt.addScaledVector(rightLook, effectiveLane);

    const diff = playerProgress - this.getProgress();
    const rubberBand = THREE.MathUtils.clamp(diff * 8, -5, 7);
    const targetSpeed = Math.max(
      17,
      (this.baseMaxSpeed + rubberBand) * (1 - turnSharpness * 1.65)
    );

    const toTarget = new THREE.Vector3(targetPt.x - this.position.x, 0, targetPt.z - this.position.z);
    const distToTarget = Math.max(0.01, toTarget.length());
    toTarget.divideScalar(distToTarget);

    // Obstacle & gate post avoidance: steer smoothly away from any nearby post/rock in path
    const avoid = new THREE.Vector3();
    for (const obs of this.track.obstacles) {
      const ox = this.position.x - obs.x;
      const oz = this.position.z - obs.z;
      const safeDist = obs.radius + (obs.kind === 'gate' ? 4.2 : 3.2);
      const dSq = ox * ox + oz * oz;
      if (dSq < safeDist * safeDist && dSq > 0.0001) {
        const d = Math.sqrt(dSq);
        const weight = ((safeDist - d) / safeDist) * 1.45;
        avoid.x += (ox / d) * weight;
        avoid.z += (oz / d) * weight;
      }
    }

    // Car-to-car avoidance: maintain clean lateral space around player & sibling AI cars
    for (const other of otherRacers) {
      if (other.id === this.id) continue;
      const ox = this.position.x - other.x;
      const oz = this.position.z - other.z;
      const carSafe = 5.4;
      const dSq = ox * ox + oz * oz;
      if (dSq < carSafe * carSafe && dSq > 0.0001) {
        const d = Math.sqrt(dSq);
        const weight = ((carSafe - d) / carSafe) * 1.1;
        avoid.x += (ox / d) * weight;
        avoid.z += (oz / d) * weight;
      }
    }

    if (avoid.lengthSq() > 0.0001) {
      toTarget.add(avoid).normalize();
    }

    // Smoothly steer horizontal velocity via frame-rate independent exponential blend (preserving Jolt collisions!)
    const desiredVx = toTarget.x * targetSpeed;
    const desiredVz = toTarget.z * targetSpeed;
    const blend = 1 - Math.exp(-3.4 * dt);
    const nextVx = THREE.MathUtils.lerp(curVx, desiredVx, blend);
    const nextVz = THREE.MathUtils.lerp(curVz, desiredVz, blend);

    // Align AI yaw smoothly toward travel direction via angular velocity
    const rot = this.body.GetRotation();
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(
      new THREE.Quaternion(rot.GetX(), rot.GetY(), rot.GetZ(), rot.GetW())
    );
    const curYaw = Math.atan2(fwd.x, fwd.z);
    const desiredYaw = Math.atan2(toTarget.x, toTarget.z);
    let yawErr = desiredYaw - curYaw;
    while (yawErr > Math.PI) yawErr -= Math.PI * 2;
    while (yawErr < -Math.PI) yawErr += Math.PI * 2;

    const nextV = new j.Vec3(nextVx, clampedVy, nextVz);
    const nextA = new j.Vec3(0, THREE.MathUtils.clamp(yawErr * 5.5, -3.5, 3.5), 0);
    bi.ActivateBody(this.bodyId);
    bi.SetLinearAndAngularVelocity(this.bodyId, nextV, nextA);
    j.destroy(nextV);
    j.destroy(nextA);

    this.speedMs = Math.hypot(nextVx, nextVz);
    this.heading = curYaw;
  }

  public syncVisuals(dt: number, steerHint?: number) {
    const pos = this.body.GetPosition();
    const rot = this.body.GetRotation();
    this.position.set(pos.GetX(), pos.GetY(), pos.GetZ());

    this.meshBundle.root.position.set(this.position.x, this.position.y, this.position.z);
    this.meshBundle.root.quaternion.set(rot.GetX(), rot.GetY(), rot.GetZ(), rot.GetW());

    this.wheelSpin += (this.speedMs / Math.max(0.25, this.spec.wheelRadius)) * dt;
    const angY = this.body.GetAngularVelocity().GetY();
    const targetSteer = steerHint ?? THREE.MathUtils.clamp(angY * 0.22, -0.42, 0.42);
    this.visualSteer = THREE.MathUtils.lerp(this.visualSteer, targetSteer, 1 - Math.exp(-10 * dt));
    for (let i = 0; i < 4; i++) {
      const wVis = this.meshBundle.wheels[i];
      if (wVis.nativeOffset) {
        wVis.pivot.position.copy(wVis.nativeOffset);
      }
      wVis.spinGroup.rotation.x = this.wheelSpin;
      if (i < 2) wVis.pivot.rotation.y = this.visualSteer;
    }
  }

  public dispose(scene: THREE.Scene) {
    if (this.isDisposed) return;
    this.isDisposed = true;
    scene.remove(this.meshBundle.root);
    this.meshBundle.dispose();
    if (this.world.bodyInterface.IsAdded(this.bodyId)) {
      this.world.bodyInterface.RemoveBody(this.bodyId);
    }
    this.world.bodyInterface.DestroyBody(this.bodyId);
  }
}
