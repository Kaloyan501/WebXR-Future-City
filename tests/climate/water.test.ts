import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isWaterStorage, lakeFill, lakeShape } from '../../src/climate/water.ts';

test('lakes fill with the available water', () => {
  assert.equal(lakeFill(0), 0);
  assert.equal(lakeFill(100), 1);
  assert.ok(lakeFill(70) > lakeFill(20));
  assert.ok(lakeFill(50) > 0.4 && lakeFill(50) < 0.6);
});

test('a full lake keeps its modelled size; a drying lake gets shallower and smaller; a dry one is hidden', () => {
  assert.deepEqual(lakeShape(1), { depth: 1, width: 1, visible: true });
  const half = lakeShape(0.5);
  assert.ok(half.depth < 1 && half.width < 1 && half.width > half.depth);
  assert.equal(lakeShape(0).visible, false);
});

test('water storage is what the model marks as a lake or reservoir, nothing else', () => {
  assert.equal(isWaterStorage('Lake', {}), true);
  assert.equal(isWaterStorage('Reservoir.001', {}), true);
  assert.equal(isWaterStorage('Езеро', {}), true);
  assert.equal(isWaterStorage('Cube.007', { water: 'lake' }), true);
  assert.equal(isWaterStorage('Circle', {}), false, 'cooling tower');
  assert.equal(isWaterStorage('Plane', {}), false);
});
