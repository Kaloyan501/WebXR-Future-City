
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { Placement } from '../content';
import {
  CELL,
  GRID,
  PLACE_HALF,
  cellToWorld,
  tileKey,
  tileToWorld,
} from './city';

// GLBs exported with gltf-transform and meshopt compression.
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

// One download and parse per file, regardless of how many times it is placed.
const cache = new Map<string, Promise<THREE.Object3D>>();

function load(path: string): Promise<THREE.Object3D> {
  let promise = cache.get(path);

  if (!promise) {
    promise = loader
    .loadAsync(
      `${import.meta.env.BASE_URL}${path.replace(/^\/+/, '')}`
    )
    .then((gltf) => gltf.scene)
    .catch((error: unknown) => {
      cache.delete(path);

      throw new Error(
        `could not load or parse public/${path}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    });

    cache.set(path, promise);
  }

  return promise;
}

const spanOf = (placement: Placement): [number, number] =>
placement.span ?? [1, 1];

/**
 * Read the original Blender tile-center Z coordinate.
 *
 * The Blender exporter stores this as:
 * tile_world_center_z
 *
 * GLTFLoader exposes glTF node extras through userData.
 */
function getTileWorldCenterZ(
  root: THREE.Object3D
): number | undefined {
  let result: number | undefined;

  root.traverse((object) => {
    const value = object.userData.tile_world_center_z;

    if (
      typeof value === 'number' &&
      Number.isFinite(value)
    ) {
      result = value;
    }
  });

  return result;
}

/**
 * Keys of every tile covered by the placements.
 * The city generator uses this to avoid generating buildings
 * on top of manually placed models.
 */
export function occupiedTiles(
  placements: Placement[]
): Set<string> {
  const tiles = new Set<string>();

  for (const placement of placements) {
    const [cx, cz] = placement.tile;
    const [width, depth] = spanOf(placement);

    const [x0, z0] = cellToWorld(cx, cz);

    const minX = x0 - CELL / 2;
    const minZ = z0 - CELL / 2;

    for (let col = 0; col < GRID; col++) {
      for (let row = 0; row < GRID; row++) {
        const [tx, tz] = tileToWorld(col, row);

        if (
          tx > minX &&
          tx < minX + width * CELL &&
          tz > minZ &&
          tz < minZ + depth * CELL
        ) {
          tiles.add(tileKey(col, row));
        }
      }
    }
  }

  return tiles;
}

interface PreparedPlacement {
  placement: Placement;
  holder: THREE.Group;
  box: THREE.Box3;
  center: THREE.Vector3;
  fit: number;
  sourceWorldZ?: number;
}

/**
 * Prepare a model:
 *
 * - Clone the cached GLB.
 * - Preserve its materials.
 * - Apply the requested rotation.
 * - Calculate its bounding box.
 * - Calculate its footprint-fitting scale.
 *
 * Actual positioning is performed later, once all tile
 * elevation metadata has been collected.
 */
async function preparePlacement(
  placement: Placement
): Promise<PreparedPlacement> {
  const [cx, cz] = placement.tile;
  const [width, depth] = spanOf(placement);

  if (
    cx < -PLACE_HALF ||
    cz < -PLACE_HALF ||
    cx + width - 1 > PLACE_HALF ||
    cz + depth - 1 > PLACE_HALF
  ) {
    throw new Error(
      `cell [${cx}, ${cz}] with span [${width}, ${depth}] ` +
      `is outside the placement grid (${-PLACE_HALF}..${PLACE_HALF})`
    );
  }

  const template = await load(placement.model);
  const inner = template.clone(true);

  // Read the original Blender-space elevation.
  const sourceWorldZ = getTileWorldCenterZ(inner);

  if (
    sourceWorldZ === undefined &&
    placement.model.includes('tile_')
  ) {
    console.warn(
      `[models] Missing tile_world_center_z metadata: ${placement.model}`
    );
  }

  // Held models can be rotated to arbitrary angles.
  // Use double-sided materials without modifying cached GLTF materials.
  inner.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;

    const makeDoubleSided = (
      material: THREE.Material
    ): THREE.Material => {
      const copy = material.clone();
      copy.side = THREE.DoubleSide;
      return copy;
    };

    object.material = Array.isArray(object.material)
    ? object.material.map(makeDoubleSided)
    : makeDoubleSided(object.material);
  });

  // Apply the placement rotation before calculating the footprint.
  inner.rotation.y = THREE.MathUtils.degToRad(
    placement.rotation ?? 0
  );

  const holder = new THREE.Group();
  holder.name = placement.model;
  holder.userData.pinId = placement.pin;
  holder.userData.holdable = true;

  holder.add(inner);
  holder.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(holder);

  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());

  // Fit the model inside its placement footprint while
  // maintaining its proportions.
  const fitX = size.x > 1e-6
  ? (width * CELL) / size.x
  : Infinity;

  const fitZ = size.z > 1e-6
  ? (depth * CELL) / size.z
  : Infinity;

  const fitBase = Math.min(fitX, fitZ);

  const fit = (
    Number.isFinite(fitBase) ? fitBase : 1
  ) * (placement.scale ?? 1);

  return {
    placement,
    holder,
    box,
    center,
    fit,
    sourceWorldZ,
  };
}

/**
 * Position a prepared model.
 *
 * Tile GLBs:
 *   Restore their original relative vertical positions using
 *   their Blender metadata and one shared elevation reference.
 *
 * Ordinary GLBs:
 *   Continue using the original ground-placement behavior.
 */
function finishPlacement(
  prepared: PreparedPlacement,
  lowestTileBottom: number
): THREE.Object3D {
  const {
    placement,
    holder,
    box,
    center,
    fit,
    sourceWorldZ,
  } = prepared;

  const [cx, cz] = placement.tile;
  const [width, depth] = spanOf(placement);

  // Existing application ground reference.
  const ground = 1;

  let positionY: number;

  if (sourceWorldZ !== undefined) {
    // Tile terrain starts at local Y=0.
    // The VR world itself is already positioned at plinth height.
    positionY =
    sourceWorldZ * fit -
    lowestTileBottom +
    (placement.offsetY ?? 0);
  } else {
    /*
     * Backward-compatible positioning for GLBs without
     * tile metadata.
     */
    positionY =
    ground +
    (placement.offsetY ?? 0) -
    box.min.y * fit;
  }

  const [x0, z0] = cellToWorld(cx, cz);

  holder.scale.setScalar(fit);

  holder.position.set(
    x0 + ((width - 1) / 2) * CELL - center.x * fit,

                      positionY,

                      z0 + ((depth - 1) / 2) * CELL - center.z * fit
  );

  return holder;
}

/**
 * Load and place every model.
 *
 * First prepare all models to obtain their elevation metadata.
 * Then calculate one shared vertical reference.
 * Finally position the models and add them to the placement group.
 */
export async function loadPlacements(
  placements: Placement[]
): Promise<THREE.Group> {
  const group = new THREE.Group();
  group.name = 'placements';

  // Prepare all models.
  const results = await Promise.allSettled(
    placements.map((placement) =>
    preparePlacement(placement)
    )
  );

  const prepared: PreparedPlacement[] = [];

  results.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      prepared.push(result.value);
    } else {
      console.warn(
        `[models] could not prepare "${placements[index].model}":`,
        result.reason
      );
    }
  });

  // Calculate the lowest original Blender-space vertex
  // across all tile models, after their individual fit scales.
  const tileBottoms = prepared
  .filter(
    (item) => item.sourceWorldZ !== undefined
  )
  .map(
    (item) =>
    (item.sourceWorldZ! + item.box.min.y) * item.fit
  );

  const lowestTileBottom = tileBottoms.reduce(
    (lowest, value) => Math.min(lowest, value),
                                              Infinity
  );

  const elevationReference = Number.isFinite(lowestTileBottom)
  ? lowestTileBottom
  : 0;

  console.info(
    '[models] Prepared models:',
    prepared.length
  );

  console.info(
    '[models] Tile models:',
    tileBottoms.length
  );

  console.info(
    '[models] Shared elevation reference:',
    elevationReference
  );

  // Position all successfully prepared models.
  for (const item of prepared) {
    try {
      const model = finishPlacement(
        item,
        elevationReference
      );

      group.add(model);
    } catch (error) {
      console.warn(
        `[models] could not position "${item.placement.model}":`,
        error
      );
    }
  }

  console.info(
    '[models] Successfully placed:',
    group.children.length
  );

  return group;
}
