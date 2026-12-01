// Water storage rules for the 3D city (pure, tested): how full the lakes are, what shape that gives,
// and which parts of a model count as lakes or reservoirs.

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** How full the lakes and reservoirs are (0 dry … 1 full) for the available water (0–100 %). */
export function lakeFill(water: number): number {
  return clamp(water / 100, 0, 1);
}

/**
 * Scale of a lake's water against its modelled size: it gets shallower faster than it shrinks, and
 * disappears when dry.
 */
export function lakeShape(fill: number): { depth: number; width: number; visible: boolean } {
  const f = clamp(fill, 0, 1);
  return { depth: Math.max(f, 0.02), width: 0.5 + 0.5 * Math.sqrt(f), visible: f > 0.01 };
}

const STORAGE_NAME = /^(lake|reservoir|water_?storage|езеро|язовир)/i;

/**
 * A part of a model is water storage when its name starts with Lake, Reservoir, WaterStorage, Езеро
 * or Язовир, or when it has the custom property `water` = "lake" (Blender: Object Properties →
 * Custom Properties; exported to glTF as extras).
 */
export function isWaterStorage(name: string, userData: Record<string, unknown>): boolean {
  return userData.water === 'lake' || STORAGE_NAME.test(name);
}
