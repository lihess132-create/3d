import * as THREE from 'three';
import { SimplifyModifier } from 'three/examples/jsm/modifiers/SimplifyModifier.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { applyGentleLaplacian, ensureNonIndexed, getTriCount, smoothWeldedNormals, subdivideGeometry1x } from './geometry.js';

function mirrorGeometry(geometry, axis, offset = 0) {
  if (Object.keys(geometry.morphAttributes).length) {
    throw new Error('Mirror modifier does not support shape keys.');
  }

  const source = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  const position = source.getAttribute('position');
  const component = { x: 0, y: 1, z: 2 }[axis];
  if (!position || component === undefined) {
    source.dispose();
    throw new Error('Mirror modifier requires a valid axis and mesh positions.');
  }

  const result = new THREE.BufferGeometry();
  const vertexCount = position.count;
  for (const [name, attribute] of Object.entries(source.attributes)) {
    const values = new attribute.array.constructor(attribute.array.length * 2);
    values.set(attribute.array);
    let cursor = attribute.array.length;
    for (let triangle = 0; triangle < vertexCount; triangle += 3) {
      for (const vertex of [triangle, triangle + 2, triangle + 1]) {
        for (let item = 0; item < attribute.itemSize; item++) {
          let value = attribute.array[vertex * attribute.itemSize + item];
          if (name === 'position' && item === component) value = 2 * offset - value;
          if (name === 'normal' && item === component) value = -value;
          values[cursor++] = value;
        }
      }
    }
    result.setAttribute(name, new THREE.BufferAttribute(values, attribute.itemSize, attribute.normalized));
  }

  source.groups.forEach((group) => {
    result.addGroup(group.start, group.count, group.materialIndex);
    result.addGroup(group.start + vertexCount, group.count, group.materialIndex);
  });
  source.dispose();
  result.computeBoundingBox();
  result.computeBoundingSphere();
  result.computeVertexNormals();
  return result;
}

export function evaluateModifierStack(baseGeometry, modifiers = []) {
  let geometry = baseGeometry.clone();
  try {
    for (const modifier of modifiers) {
      if (!modifier.enabled) continue;
      if (modifier.type === 'subdivision') {
        const levels = Math.max(1, Math.min(2, Math.floor(modifier.levels || 1)));
        for (let level = 0; level < levels; level++) {
          const subdivided = subdivideGeometry1x(geometry, 0);
          if (!subdivided) throw new Error('Subdivision exceeds the mesh triangle safety limit.');
          geometry.dispose();
          geometry = subdivided;
        }
      } else if (modifier.type === 'mirror') {
        const mirrored = mirrorGeometry(geometry, modifier.axis || 'x', Number(modifier.offset) || 0);
        geometry.dispose();
        geometry = mirrored;
      } else if (modifier.type === 'smooth') {
        const smoothed = ensureNonIndexed(geometry);
        applyGentleLaplacian(smoothed, Math.max(0, Math.min(0.75, Number(modifier.factor) || 0)));
        geometry.dispose();
        geometry = smoothed;
      } else if (modifier.type === 'decimate') {
        if (geometry.attributes.skinIndex || geometry.attributes.skinWeight || Object.keys(geometry.morphAttributes).length) {
          throw new Error('Decimate modifier does not support skinned meshes or shape keys.');
        }
        const keepRatio = Math.max(0.1, Math.min(1, Number(modifier.keepRatio) || 1));
        const merged = mergeVertices(geometry);
        const uniqueVertexCount = merged.attributes.position.count;
        merged.dispose();
        const removals = Math.min(
          Math.max(0, uniqueVertexCount - 4),
          Math.floor(uniqueVertexCount * (1 - keepRatio)),
        );
        if (removals > 0) {
          const simplified = new SimplifyModifier().modify(geometry, removals);
          if (getTriCount(simplified) === 0) {
            simplified.dispose();
            throw new Error('Decimate could not preserve any faces at this target density.');
          }
          geometry.dispose();
          geometry = simplified;
        }
      } else {
        throw new Error(`Unsupported modifier type: ${modifier.type}`);
      }
    }
    smoothWeldedNormals(geometry);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  } catch (error) {
    geometry.dispose();
    throw error;
  }
}
