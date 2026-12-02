// Water storage on the 3D city: lakes and reservoirs in the placed models fill up and dry out with
// "Налична вода", animated. Nothing is drawn here; only parts the model marks as water storage are
// changed (see isWaterStorage), so models without them are left exactly as they are.
import * as THREE from 'three';
import { isWaterStorage, lakeFill, lakeShape } from '../climate/water.ts';

export interface WaterSystem {
  /** Available water, 0–100 %. */
  setAvailability(water: number): void;
  update(dt: number): void;
}

/** `anchor` is any object in the scene; the scene is searched from its root. */
export function createWaterSystem(anchor: THREE.Object3D): WaterSystem {
  /** Each lake's modelled scale, so the fill is always applied to the original size. */
  const lakes = new Map<THREE.Object3D, THREE.Vector3>();
  let fillTarget = lakeFill(60);
  let fillNow = fillTarget;
  let searchClock = 1;

  const findLakes = () => {
    let root = anchor;
    while (root.parent) root = root.parent;
    const placements = root.getObjectByName('placements');
    if (!placements) return;
    placements.traverse((o) => {
      if (!lakes.has(o) && isWaterStorage(o.name, o.userData)) lakes.set(o, o.scale.clone());
    });
    for (const o of lakes.keys()) if (!o.parent) lakes.delete(o);
  };

  return {
    setAvailability(water) {
      fillTarget = lakeFill(water);
    },
    update(dt) {
      // Models load (and can be swapped) at any time, so look for lakes once a second.
      searchClock += dt;
      if (searchClock > 1) {
        searchClock = 0;
        findLakes();
      }
      // Fill and drain smoothly (a full change takes under two seconds).
      fillNow += Math.sign(fillTarget - fillNow) * Math.min(Math.abs(fillTarget - fillNow), dt * 0.6);
      const shape = lakeShape(fillNow);
      for (const [lake, base] of lakes) {
        lake.scale.set(base.x * shape.width, base.y * shape.depth, base.z * shape.width);
        lake.visible = shape.visible;
      }
    },
  };
}
