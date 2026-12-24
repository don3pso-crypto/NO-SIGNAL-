/**
 * ВАРИАНТ А — единственный свет мира «ПОТОК».
 * Утренний туман над холодным хвойным лесом: низкое солнце пробивается сквозь облака,
 * прохладное мягкое небо в тенях, тёплый земляной отражённый свет внизу.
 */
export type EnvId = "mist";
export interface Env {
  id: EnvId; name: string; note: string;
  sun: [number, number, number];
  disc: [number, number, number, number];
  fog: [number, number, number, number]; // ground density, scale height, haze, base y
  fogSun: number; hg: number; tint: [number, number, number];
  wet: number; wind: number; amb: number; key: number;
  sat: number; pow: number; lift: number; sh: [number, number, number]; hi: [number, number, number];
}

// Sun direction is derived from the real sky HDRI cloud break (24 deg elevation) rotated into a
// side-front direction so conifer shadows fall diagonally across the asphalt and moss.
const SUN_ELEV = (23.5 * Math.PI) / 180;
const SUN_AZ = Math.atan2(-0.58, 0.815); // ahead-right of road travel (-Z)
export const SUN_VEC: [number, number, number] = [
  Math.cos(SUN_ELEV) * Math.cos(SUN_AZ),
  Math.sin(SUN_ELEV),
  Math.cos(SUN_ELEV) * Math.sin(SUN_AZ),
];

export const VARIANT_A: Env = {
  id: "mist",
  name: "Туман",
  note: "утро, солнце пробивается сквозь дымку",
  // Direct sunlight irradiance multiplier (warm morning light breaking through mist)
  sun: [6.6, 5.85, 4.65],
  // Soft disc halo for the misty HDRI sky
  disc: [1.0, 0.95, 0.85, 1.6],
  // Height fog: ground density, scale height (m), far haze extinction, fog bottom height
  fog: [0.0062, 58, 0.0005, 8],
  fogSun: 0.055,
  hg: 0.66,
  tint: [0.96, 0.98, 1.0],
  wet: 0.85,
  wind: 0.68,
  amb: 1.0,
  // Exposure target key for metered average luminance
  key: 0.19,
  // Filmic saturation / contrast exponent / black lift (no milky lift!)
  sat: 1.07,
  pow: 1.08,
  lift: 0.0,
  // Shadow tint (cool sky, tiny) and highlight tint (slightly warm)
  sh: [-0.003, -0.001, 0.004],
  hi: [0.006, 0.002, -0.005],
};

export const ENVS: Env[] = [VARIANT_A];
export const envById = (_id: string): Env => VARIANT_A;
