export type MapId = 'desert' | 'snow' | 'city' | 'rural';

export type VehicleId = 'dune-viper' | 'baja-titan' | 'mirage-gt';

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
  cameraMode: CameraMode;
  quality: QualityPreset;
  motionBlurEnabled: boolean;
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
