import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { getTriCount } from './geometry.js';
import { evaluateModifierStack } from './modifiers.js';

test('modifier stacks preserve the source and can be disabled without losing it', () => {
  const source = new THREE.BoxGeometry(1, 1, 1);
  const sourceTriangles = getTriCount(source);
  const stack = [{ type: 'subdivision', enabled: true, levels: 1 }];

  const modified = evaluateModifierStack(source, stack);
  assert.equal(getTriCount(source), sourceTriangles);
  assert.equal(getTriCount(modified), sourceTriangles * 4);

  const disabled = evaluateModifierStack(source, [{ ...stack[0], enabled: false }]);
  assert.equal(getTriCount(disabled), sourceTriangles);
  source.dispose();
  modified.dispose();
  disabled.dispose();
});

test('smooth modifiers operate on indexed meshes and modifier settings survive geometry serialization', () => {
  const source = new THREE.BoxGeometry(1, 1, 1);
  const sourcePositions = new Float32Array(source.attributes.position.array);
  const stack = [{ type: 'smooth', enabled: true, factor: 0.4 }];
  const evaluated = evaluateModifierStack(source, stack);
  assert.notDeepEqual(evaluated.attributes.position.array, sourcePositions);
  assert.deepEqual(source.attributes.position.array, sourcePositions);

  const serializableBase = new THREE.BufferGeometry().copy(source);
  const restoredBase = new THREE.BufferGeometryLoader().parse(serializableBase.toJSON());
  const restoredEvaluation = evaluateModifierStack(restoredBase, stack);
  assert.deepEqual(restoredEvaluation.attributes.position.array, evaluated.attributes.position.array);

  source.dispose();
  serializableBase.dispose();
  evaluated.dispose();
  restoredBase.dispose();
  restoredEvaluation.dispose();
});

test('mirror modifier reflects positions around its offset plane and reverses face winding', () => {
  const source = new THREE.BufferGeometry();
  source.setAttribute('position', new THREE.Float32BufferAttribute([
    2, 0, 0, 3, 0, 0, 2, 1, 0,
  ], 3));
  source.computeVertexNormals();

  const mirrored = evaluateModifierStack(source, [
    { type: 'mirror', enabled: true, axis: 'x', offset: 1 },
  ]);
  const positions = mirrored.attributes.position;
  assert.equal(getTriCount(mirrored), 2);
  assert.equal(positions.getX(3), 0);
  assert.equal(positions.getX(4), 0);
  assert.equal(positions.getX(5), -1);

  source.dispose();
  mirrored.dispose();
});

test('decimate modifier reduces a static mesh and rejects skinned geometry', () => {
  const source = new THREE.IcosahedronGeometry(1, 2);
  const reduced = evaluateModifierStack(source, [
    { type: 'decimate', enabled: true, keepRatio: 0.5 },
  ]);
  assert.ok(getTriCount(reduced) > 0);
  assert.ok(getTriCount(reduced) < getTriCount(source));

  const skinned = source.clone();
  skinned.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(skinned.attributes.position.count * 4), 4));
  assert.throws(
    () => evaluateModifierStack(skinned, [{ type: 'decimate', enabled: true, keepRatio: 0.5 }]),
    /does not support skinned meshes/,
  );

  source.dispose();
  reduced.dispose();
  skinned.dispose();
});
