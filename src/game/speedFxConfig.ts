/**
 * Unified tunable configuration for Camera Lens Rain Drops & Sense-of-Speed FX.
 * Tweak any value here to adjust feel without touching shader or camera math.
 */
export const SPEED_AND_LENS_CONFIG = {
  // --- A) Rain on the Camera Lens (single full-screen post shader, 0 extra passes) ---
  lensRain: {
    /** Overall intensity multiplier on rainy maps (0..1) */
    baseStrength: 0.90,
    /** UV refraction offset inside transparent water droplets */
    refraction: 0.024,
    /** Thin one-sided rim highlight brightness on water droplets */
    highlight: 0.42,
    /** Inner screen radius kept completely clear so drops stay near screen edges */
    centerClearRadius: 0.44,
  },

  // --- B) Sense of Speed (Camera FOV, position lag, light shake, rain stretch, edge speed lines) ---
  speed: {
    /** Reference top speed (km/h) where speedNorm reaches 1.0 */
    topSpeedRefKmh: 215,
    /** Dynamic camera FOV when slow (degrees) */
    fovSlow: 60,
    /** Dynamic camera FOV at top speed (degrees) */
    fovTopSpeed: 78,
    /** Extra short FOV kick on NOS ignition burst (degrees) */
    nosFovBurstKick: 5.0,
    /** Extra sustained FOV boost while NOS is held (degrees) */
    nosFovSustain: 3.0,
    /** Exponential FOV smoothing speed */
    fovSmoothRate: 5.5,
    /** How much lower (meters) the chase camera sits at top speed */
    cameraHeightDropMax: 0.42,
    /** How much farther behind (meters) the chase camera lags at top speed */
    cameraLagPullbackMax: 0.95,
    /** Speed threshold (km/h) where very light speed shake begins */
    shakeStartKmh: 100,
    /** Max speed-shake amplitude (meters) at top speed */
    shakeMaxAmplitude: 0.042,
    /** Speed-shake frequency (rad/s) */
    shakeFreq: 38,
    /** How much 3D rain streaks elongate along relative car velocity (seconds of trail) */
    rainStretchFactor: 0.024,
    /** Normalized speed (0..1) where faint outer-edge speed lines begin */
    speedLinesStartNorm: 0.78,
    /** Faint edge speed-line max opacity at top speed */
    speedLinesMaxOpacity: 0.13,
    /** Extra edge speed-line opacity during NOS */
    speedLinesNosBonus: 0.09,
  },
} as const;
