import * as THREE from 'three';
import type { JoltPhysicsWorld } from '../physics';
import type { VehicleId } from '../types';

export type MapId = 'desert' | 'snow' | 'city' | 'rural';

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
  /** Stronger slowdown drag beyond the allowed shoulder in deep sand/snow/mud (1/s) */
  offTrackDrag: number;
  /** Countdown seconds before resetting when beyond the allowed shoulder */
  offTrackResetSeconds: number;
  /** Extra buffer (meters) beyond the allowed shoulder kept completely clear of rocks/barriers */
  rockClearanceBufferMeters: number;
}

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

export interface ObstacleCollider {
  x: number;
  y: number;
  z: number;
  radius: number;
  halfHeight: number;
  kind: 'rock' | 'mesa' | 'gate' | 'palm' | 'arch' | 'tree' | 'building' | 'barrier' | 'fence';
}

export interface SurfaceZone {
  type: 'ice' | 'mud' | 'wet';
  x: number;
  z: number;
  radius: number;
  /** Lateral/longitudinal grip multiplier (e.g. 0.42 on ice, 0.72 on mud) */
  gripMultiplier: number;
  /** Extra slowdown drag (1/s, e.g. 0.85 in deep mud, 0 on ice) */
  extraDrag: number;
}

export interface AIRivalConfig {
  id: string;
  name: string;
  vehicleId: VehicleId;
  t: number;
  lane: number;
  speed: number;
}

export interface MapSceneryContext {
  group: THREE.Group;
  debugGroup: THREE.Group;
  world: JoltPhysicsWorld;
  curve: THREE.CatmullRomCurve3;
  roadWidth: number;
  terrainCenter: [number, number];
  limitsConfig: TrackLimitsConfig;
  maxShoulder: number;
  getTrackLimitsAt: (t: number) => TrackLimitMetrics;
  getClosestSample: (x: number, z: number) => {
    sample: { point: THREE.Vector3; tangent: THREE.Vector3; t: number; limits: TrackLimitMetrics };
    dist: number;
  };
  sampleGroundHeight: (x: number, z: number) => number;
  addCylinderCollider: (
    x: number,
    y: number,
    z: number,
    halfHeight: number,
    radius: number,
    kind: ObstacleCollider['kind']
  ) => number;
  addBoxCollider: (
    x: number,
    y: number,
    z: number,
    hx: number,
    hy: number,
    hz: number,
    yawRad: number,
    kind: ObstacleCollider['kind']
  ) => number;
  trackDisposable: (resource: { dispose: () => void }) => void;
}

export interface MapSceneryResult {
  lightShafts: THREE.Mesh[];
  setPlanarReflectionsEnabled?: (enabled: boolean) => void;
  updateShaders?: (timeSec: number, cameraPos?: THREE.Vector3) => void;
  dispose: () => void;
}

export interface MapConfig {
  id: MapId;
  name: string;
  subtitle: string;
  badge: string;
  accentColor: string;
  available: boolean;
  track: {
    controlPoints: [number, number, number][];
    roadWidth: number;
    checkpointCount: number;
    boostPadTs: number[];
    gateTheme?: 'default' | 'alpine';
    terrainSize: number;
    terrainSegs: number;
    terrainCenter: [number, number];
    limits: TrackLimitsConfig;
    aiRivals: AIRivalConfig[];
    sampleGroundHeight: (
      x: number,
      z: number,
      roadY: number,
      distFromCenter: number,
      roadWidth: number
    ) => number;
    surfaceZones: SurfaceZone[];
  };
  sky: {
    hdriUrl: string | null;
    backgroundIntensity: number;
    fogColor: string;
    fogDensity: number;
    envIntensity: { low: number; medium: number; high: number };
  };
  lighting: {
    hemiSky: string;
    hemiGround: string;
    hemiIntensity: number;
    sunColor: string;
    sunIntensity: number;
    exposure: number;
    enableLightShafts: boolean;
    colorGrade: {
      exposure: number;
      contrast: number;
      saturation: number;
      vignette: number;
      heatStrength: { low: number; medium: number; high: number };
      shadowTint?: [number, number, number];
      highlightTint?: [number, number, number];
    };
  };
  ground: {
    terrainFriction: number;
    terrainRestitution: number;
    createTerrainMaterial: () => { material: THREE.Material; dispose: () => void };
    createRoadMaterial: () => { material: THREE.Material; dispose: () => void };
    tireTrackColor: string;
  };
  scenery: {
    build: (ctx: MapSceneryContext) => MapSceneryResult;
  };
  weather: {
    dustColor: string;
    driftColor: string;
    ambientMoteColor: string;
    ambientMoteMode: 'wind' | 'snow' | 'rain' | 'none';
  };
  grip: {
    roadGripMultiplier: number;
  };
  sounds: {
    surfaceType: 'sand' | 'snow' | 'asphalt' | 'mud';
    skidBaseFreq: number;
    skidQ: number;
  };
  cars: {
    allowedVehicleIds: VehicleId[];
    defaultVehicleId: VehicleId;
  };
}
