import { DESERT_MAP_CONFIG } from './desert';
import { SNOW_MAP_CONFIG } from './snow';
import { CITY_MAP_CONFIG } from './city';
import { RURAL_MAP_CONFIG } from './rural';
import type { MapConfig, MapId } from './types';
import type { VehicleId } from '../types';

export * from './types';
export { DESERT_MAP_CONFIG, DESERT_TRACK_LIMITS } from './desert';
export { SNOW_MAP_CONFIG, SNOW_TRACK_LIMITS } from './snow';
export { CITY_MAP_CONFIG, CITY_TRACK_LIMITS } from './city';
export { RURAL_MAP_CONFIG, RURAL_TRACK_LIMITS } from './rural';

export const DEFAULT_MAP_ID: MapId = 'desert';

export interface MapCatalogEntry {
  id: MapId;
  name: string;
  subtitle: string;
  surfaceTag: string;
  vehicleClassLabel: string;
  accentColor: string;
  available: boolean;
}

export const MAP_CONFIGS: Record<MapId, MapConfig> = {
  desert: DESERT_MAP_CONFIG,
  snow: SNOW_MAP_CONFIG,
  city: CITY_MAP_CONFIG,
  rural: RURAL_MAP_CONFIG,
};

export const MAP_CATALOG: MapCatalogEntry[] = [
  {
    id: 'desert',
    name: 'Mojave Canyon',
    subtitle: 'Sun-Baked Red-Rock Rally',
    surfaceTag: 'Sand & Dunes',
    vehicleClassLabel: 'Desert Raid & Trophy Trucks',
    accentColor: '#f59e0b',
    available: Boolean(MAP_CONFIGS.desert),
  },
  {
    id: 'snow',
    name: 'Alpine Frost',
    subtitle: 'Mountain Pass & Ice Patches',
    surfaceTag: 'Snow & Ice',
    vehicleClassLabel: 'Rally Cars & Snow Trucks',
    accentColor: '#38bdf8',
    available: Boolean(MAP_CONFIGS.snow),
  },
  {
    id: 'city',
    name: 'Neon Harbor',
    subtitle: 'Midnight Wet Street Circuit',
    surfaceTag: 'Wet Asphalt',
    vehicleClassLabel: 'Sports & Muscle Cars',
    accentColor: '#c084fc',
    available: Boolean(MAP_CONFIGS.city),
  },
  {
    id: 'rural',
    name: 'Redwood Valley',
    subtitle: 'Countryside Dirt & Mud',
    surfaceTag: 'Dirt & Mud',
    vehicleClassLabel: 'Pickups & Hatchbacks',
    accentColor: '#4ade80',
    available: Boolean(MAP_CONFIGS.rural),
  },
];

export function getMapConfig(id: MapId = DEFAULT_MAP_ID): MapConfig {
  return MAP_CONFIGS[id] ?? DESERT_MAP_CONFIG;
}

export function getMapVehicles(id: MapId = DEFAULT_MAP_ID): {
  allowedVehicleIds: VehicleId[];
  defaultVehicleId: VehicleId;
} {
  const cfg = getMapConfig(id);
  return cfg.cars;
}
