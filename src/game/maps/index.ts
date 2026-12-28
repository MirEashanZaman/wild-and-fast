import { DESERT_MAP_CONFIG } from './desert';
import type { MapConfig, MapId } from './types';

export * from './types';
export { DESERT_MAP_CONFIG, DESERT_TRACK_LIMITS } from './desert';

export const DEFAULT_MAP_ID: MapId = 'desert';

export const MAP_CONFIGS: Partial<Record<MapId, MapConfig>> = {
  desert: DESERT_MAP_CONFIG,
};

export function getMapConfig(id: MapId = DEFAULT_MAP_ID): MapConfig {
  return MAP_CONFIGS[id] ?? DESERT_MAP_CONFIG;
}
