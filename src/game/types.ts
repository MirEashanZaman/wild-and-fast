export type MapId = 'desert' | 'snow' | 'city' | 'rural';

export type VehicleId =
  | 'dune-viper'
  | 'baja-titan'
  | 'mirage-gt'
  | 'frost-rally'
  | 'glacier-truck'
  | 'polar-subie'
  | 'apex-v10'
  | 'hemi-challenger'
  | 'tokyo-drift'
  | 'ranch-pickup'
  | 'retro-hatch'
  | 'turbo-hatch';

export type GamePhase = 'menu' | 'countdown' | 'racing' | 'paused' | 'finished';

export type CameraMode = 'chase' | 'far' | 'hood';

export type RaceMode = 'race' | 'time-trial';

export type QualityPreset = 'low' | 'medium' | 'high';

export interface VehicleSpec {
  id: VehicleId;
  name: string;
  subtitle: string;
  accentColor: string;
  bodyColor: string;
  secondaryColor: string;
  // Physics parameters for Rapier DynamicRayCastVehicleController
  mass: number;
  engineForce: number;
  brakeForce: number;
  maxSpeedKmh: number;
  maxSteerAngle: number;
  suspensionRestLength: number;
  suspensionStiffness: number;
  suspensionCompression: number;
  suspensionRelaxation: number;
  wheelRadius: number;
  wheelWidth: number;
  frictionSlip: number;
  boostForce: number;
  // Visual stats (0-100)
  stats: {
    topSpeed: number;
    acceleration: number;
    handling: number;
    offroad: number;
  };
}

export const VEHICLE_SPECS: Record<VehicleId, VehicleSpec> = {
  'dune-viper': {
    id: 'dune-viper',
    name: 'Dune Viper RS',
    subtitle: 'Balanced Rally Raid Buggy',
    accentColor: '#f59e0b',
    bodyColor: '#d97706',
    secondaryColor: '#1c1917',
    mass: 1150,
    engineForce: 4600,
    brakeForce: 95,
    maxSpeedKmh: 195,
    maxSteerAngle: 0.48,
    suspensionRestLength: 0.44,
    suspensionStiffness: 34,
    suspensionCompression: 4.4,
    suspensionRelaxation: 4.8,
    wheelRadius: 0.46,
    wheelWidth: 0.34,
    frictionSlip: 2.3,
    boostForce: 5400,
    stats: {
      topSpeed: 84,
      acceleration: 88,
      handling: 90,
      offroad: 92,
    },
  },
  'baja-titan': {
    id: 'baja-titan',
    name: 'Baja Titan V8',
    subtitle: 'Heavy Trophy Desert Truck',
    accentColor: '#ef4444',
    bodyColor: '#b91c1c',
    secondaryColor: '#292524',
    mass: 1500,
    engineForce: 5900,
    brakeForce: 115,
    maxSpeedKmh: 185,
    maxSteerAngle: 0.44,
    suspensionRestLength: 0.54,
    suspensionStiffness: 38,
    suspensionCompression: 4.8,
    suspensionRelaxation: 5.2,
    wheelRadius: 0.54,
    wheelWidth: 0.42,
    frictionSlip: 2.5,
    boostForce: 6800,
    stats: {
      topSpeed: 78,
      acceleration: 82,
      handling: 76,
      offroad: 98,
    },
  },
  'mirage-gt': {
    id: 'mirage-gt',
    name: 'Mirage GT-X',
    subtitle: 'High-Speed Dakar Coupe',
    accentColor: '#06b6d4',
    bodyColor: '#0e7490',
    secondaryColor: '#0f172a',
    mass: 1050,
    engineForce: 4900,
    brakeForce: 105,
    maxSpeedKmh: 215,
    maxSteerAngle: 0.46,
    suspensionRestLength: 0.38,
    suspensionStiffness: 40,
    suspensionCompression: 4.6,
    suspensionRelaxation: 5.0,
    wheelRadius: 0.43,
    wheelWidth: 0.34,
    frictionSlip: 2.2,
    boostForce: 5800,
    stats: {
      topSpeed: 98,
      acceleration: 94,
      handling: 85,
      offroad: 78,
    },
  },
  'frost-rally': {
    id: 'frost-rally',
    name: 'Alpine Evo WRC',
    subtitle: 'Studded AWD Snow Rally Car',
    accentColor: '#38bdf8',
    bodyColor: '#0284c7',
    secondaryColor: '#f8fafc',
    mass: 1220,
    engineForce: 5100,
    brakeForce: 108,
    maxSpeedKmh: 204,
    maxSteerAngle: 0.51,
    suspensionRestLength: 0.42,
    suspensionStiffness: 36,
    suspensionCompression: 4.5,
    suspensionRelaxation: 4.9,
    wheelRadius: 0.45,
    wheelWidth: 0.34,
    frictionSlip: 2.55,
    boostForce: 5800,
    stats: {
      topSpeed: 88,
      acceleration: 93,
      handling: 95,
      offroad: 94,
    },
  },
  'glacier-truck': {
    id: 'glacier-truck',
    name: 'Glacier 6x6 Hauler',
    subtitle: 'Heavy Arctic Expedition Truck',
    accentColor: '#f97316',
    bodyColor: '#ea580c',
    secondaryColor: '#e2e8f0',
    mass: 1780,
    engineForce: 6600,
    brakeForce: 122,
    maxSpeedKmh: 182,
    maxSteerAngle: 0.43,
    suspensionRestLength: 0.56,
    suspensionStiffness: 39,
    suspensionCompression: 5.0,
    suspensionRelaxation: 5.4,
    wheelRadius: 0.56,
    wheelWidth: 0.44,
    frictionSlip: 2.65,
    boostForce: 7200,
    stats: {
      topSpeed: 76,
      acceleration: 84,
      handling: 74,
      offroad: 99,
    },
  },
  'polar-subie': {
    id: 'polar-subie',
    name: 'Nordic Turbo STi',
    subtitle: 'Lightweight Ice Rally Coupe',
    accentColor: '#22d3ee',
    bodyColor: '#1d4ed8',
    secondaryColor: '#e0f2fe',
    mass: 1120,
    engineForce: 5000,
    brakeForce: 105,
    maxSpeedKmh: 212,
    maxSteerAngle: 0.50,
    suspensionRestLength: 0.40,
    suspensionStiffness: 38,
    suspensionCompression: 4.5,
    suspensionRelaxation: 4.9,
    wheelRadius: 0.44,
    wheelWidth: 0.34,
    frictionSlip: 2.35,
    boostForce: 6000,
    stats: {
      topSpeed: 94,
      acceleration: 91,
      handling: 92,
      offroad: 86,
    },
  },
  'apex-v10': {
    id: 'apex-v10',
    name: 'Apex V10 Spyder',
    subtitle: 'Lightweight Twin-Turbo Sports Car',
    accentColor: '#c084fc',
    bodyColor: '#9333ea',
    secondaryColor: '#0f172a',
    mass: 1060,
    engineForce: 5400,
    brakeForce: 118,
    maxSpeedKmh: 232,
    maxSteerAngle: 0.50,
    suspensionRestLength: 0.34,
    suspensionStiffness: 44,
    suspensionCompression: 4.8,
    suspensionRelaxation: 5.2,
    wheelRadius: 0.42,
    wheelWidth: 0.36,
    frictionSlip: 2.55,
    boostForce: 6400,
    stats: {
      topSpeed: 99,
      acceleration: 95,
      handling: 97,
      offroad: 62,
    },
  },
  'hemi-challenger': {
    id: 'hemi-challenger',
    name: 'V8 Hellcat Muscle',
    subtitle: 'Supercharged Street Muscle Car',
    accentColor: '#f43f5e',
    bodyColor: '#be123c',
    secondaryColor: '#18181b',
    mass: 1520,
    engineForce: 6800,
    brakeForce: 112,
    maxSpeedKmh: 222,
    maxSteerAngle: 0.46,
    suspensionRestLength: 0.38,
    suspensionStiffness: 40,
    suspensionCompression: 4.6,
    suspensionRelaxation: 5.0,
    wheelRadius: 0.44,
    wheelWidth: 0.38,
    frictionSlip: 2.25,
    boostForce: 7200,
    stats: {
      topSpeed: 95,
      acceleration: 98,
      handling: 82,
      offroad: 65,
    },
  },
  'tokyo-drift': {
    id: 'tokyo-drift',
    name: 'Kuro GT-R Twin',
    subtitle: 'Night Street Drift Sports Coupe',
    accentColor: '#22d3ee',
    bodyColor: '#0891b2',
    secondaryColor: '#111827',
    mass: 1240,
    engineForce: 5600,
    brakeForce: 115,
    maxSpeedKmh: 226,
    maxSteerAngle: 0.51,
    suspensionRestLength: 0.36,
    suspensionStiffness: 42,
    suspensionCompression: 4.7,
    suspensionRelaxation: 5.1,
    wheelRadius: 0.43,
    wheelWidth: 0.36,
    frictionSlip: 2.4,
    boostForce: 6600,
    stats: {
      topSpeed: 96,
      acceleration: 94,
      handling: 94,
      offroad: 68,
    },
  },
  'ranch-pickup': {
    id: 'ranch-pickup',
    name: 'Timberline 4x4 Pickup',
    subtitle: 'Heavy Farm Utility Pickup',
    accentColor: '#4ade80',
    bodyColor: '#15803d',
    secondaryColor: '#292524',
    mass: 1680,
    engineForce: 6300,
    brakeForce: 118,
    maxSpeedKmh: 186,
    maxSteerAngle: 0.45,
    suspensionRestLength: 0.54,
    suspensionStiffness: 38,
    suspensionCompression: 4.9,
    suspensionRelaxation: 5.3,
    wheelRadius: 0.54,
    wheelWidth: 0.42,
    frictionSlip: 2.6,
    boostForce: 6900,
    stats: {
      topSpeed: 78,
      acceleration: 85,
      handling: 77,
      offroad: 97,
    },
  },
  'retro-hatch': {
    id: 'retro-hatch',
    name: 'Civic 88 Rally Hatch',
    subtitle: 'Featherweight Old Hatchback',
    accentColor: '#eab308',
    bodyColor: '#ca8a04',
    secondaryColor: '#1c1917',
    mass: 920,
    engineForce: 4550,
    brakeForce: 102,
    maxSpeedKmh: 196,
    maxSteerAngle: 0.53,
    suspensionRestLength: 0.38,
    suspensionStiffness: 35,
    suspensionCompression: 4.3,
    suspensionRelaxation: 4.7,
    wheelRadius: 0.41,
    wheelWidth: 0.31,
    frictionSlip: 2.45,
    boostForce: 5400,
    stats: {
      topSpeed: 84,
      acceleration: 91,
      handling: 96,
      offroad: 84,
    },
  },
  'turbo-hatch': {
    id: 'turbo-hatch',
    name: 'Golf MK2 Dirt GTI',
    subtitle: 'Lightweight Vintage Hot Hatch',
    accentColor: '#f87171',
    bodyColor: '#b91c1c',
    secondaryColor: '#18181b',
    mass: 980,
    engineForce: 4850,
    brakeForce: 106,
    maxSpeedKmh: 202,
    maxSteerAngle: 0.52,
    suspensionRestLength: 0.39,
    suspensionStiffness: 36,
    suspensionCompression: 4.4,
    suspensionRelaxation: 4.8,
    wheelRadius: 0.42,
    wheelWidth: 0.32,
    frictionSlip: 2.5,
    boostForce: 5700,
    stats: {
      topSpeed: 87,
      acceleration: 93,
      handling: 94,
      offroad: 88,
    },
  },
};

export interface MinimapPoint {
  x: number;
  z: number;
}

export interface RacerMarker {
  id: string;
  name: string;
  x: number;
  z: number;
  heading: number;
  color: string;
  isPlayer: boolean;
  progress: number;
  finished: boolean;
  finishTimeMs: number | null;
}

export interface RaceConfig {
  mapId?: MapId;
  vehicleId: VehicleId;
  totalLaps: number;
  mode: RaceMode;
}

export interface TelemetrySnapshot {
  phase: GamePhase;
  countdown: number; // 3, 2, 1, 0 (GO)
  speedKmh: number;
  rpm: number; // 0..1 normalized
  gear: number; // -1 = R, 1..6
  boost: number; // 0..100
  isBoosting: boolean;
  isDrifting: boolean;
  driftScore: number;
  totalDriftScore: number;
  lap: number;
  totalLaps: number;
  checkpoint: number;
  totalCheckpoints: number;
  raceTimeMs: number;
  currentLapMs: number;
  lapTimesMs: number[];
  bestLapMs: number | null;
  position: number;
  totalRacers: number;
  wrongWay: boolean;
  onShoulder: boolean;
  offTrack: boolean;
  offTrackSeconds: number;
  surfaceHazard?: 'ice' | 'mud' | 'wet' | null;
  cameraMode: CameraMode;
  quality: QualityPreset;
  motionBlurEnabled: boolean;
  cameraShakeEnabled: boolean;
  lensDropsEnabled: boolean;
  fps: number;
  muted: boolean;
  racers: RacerMarker[];
  nextCheckpointPos: MinimapPoint;
  newRecord: boolean;
  lastEvent: { id: number; type: 'checkpoint' | 'lap' | 'boost' | 'drift'; text: string } | null;
}

export interface BestTimeEntry {
  mapId?: MapId;
  vehicleId: VehicleId;
  mode: RaceMode;
  totalLaps: number;
  totalTimeMs: number;
  bestLapMs: number;
  dateIso: string;
}
