import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  applyLocalLaplacian,
  buildExtrudedShapeGeometry,
  computeCapsuleSkinWeights,
  getTriCount,
  repairMissingSkinWeights,
  smoothWeldedNormals,
  subdivideGeometry1x,
} from './geometry.js';

test('extruded outline shapes create a real 3D filled mesh', () => {
  const geometry = buildExtrudedShapeGeometry([
    { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 1 },
    { x: 1, y: 0, z: 0, nx: 0, ny: 0, nz: 1 },
    { x: 1, y: 1, z: 0, nx: 0, ny: 0, nz: 1 },
    { x: 0, y: 1, z: 0, nx: 0, ny: 0, nz: 1 },
  ], { depth: 0.35, bevel: 0.02 });

  assert.ok(geometry);
  assert.ok(getTriCount(geometry) > 2);
  assert.ok(geometry.attributes.normal);
  const box = geometry.boundingBox || geometry.computeBoundingBox();
  assert.ok(geometry.boundingBox.max.z - geometry.boundingBox.min.z >= 0.34);
  geometry.dispose();
});

test('local smoothing changes only vertices inside the brush radius', () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0, 0, 2, 0, 0, 0, 2, 0,
  ], 3));

  applyLocalLaplacian(geometry, new THREE.Vector3(0, 0, 0), 0.75, 0.5, 'smooth');
  const pos = geometry.attributes.position;
  assert.ok(pos.getX(0) > 0);
  assert.equal(pos.getX(1), 2);
  assert.equal(pos.getY(2), 2);
  geometry.dispose();
});

test('welded normals avoid visible face seams on copied triangle vertices', () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0, 0, 1, 0, 0, 0, 1, 0,
    0, 0, 0, 0, 1, 0, -1, 0, 0,
  ], 3));
  smoothWeldedNormals(geometry);
  const normal = geometry.attributes.normal;
  assert.ok(normal);
  const first = [normal.getX(0), normal.getY(0), normal.getZ(0)];
  const weldedCopy = [normal.getX(3), normal.getY(3), normal.getZ(3)];
  assert.ok(Math.abs(first[0] - weldedCopy[0]) < 1e-6);
  assert.ok(Math.abs(first[1] - weldedCopy[1]) < 1e-6);
  assert.ok(Math.abs(first[2] - weldedCopy[2]) < 1e-6);
  geometry.dispose();
});

test('subdivision respects the triangle safety cap', () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(100001 * 9), 3));

  assert.equal(subdivideGeometry1x(geometry), null);
  assert.equal(getTriCount(geometry), 100001);
  geometry.dispose();
});

test('subdivision interpolates and normalizes skin influences', () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0, 0, 1, 0, 0, 0, 1, 0,
  ], 3));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([
    0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  ], 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([
    1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
  ], 4));

  const subdivided = subdivideGeometry1x(geometry);
  assert.equal(getTriCount(subdivided), 4);

  const pos = subdivided.attributes.position;
  const indices = subdivided.attributes.skinIndex;
  const weights = subdivided.attributes.skinWeight;
  const midpoint = Array.from({ length: pos.count }, (_, i) => i)
    .find((i) => Math.abs(pos.getX(i) - 0.5) < 1e-6 && Math.abs(pos.getY(i)) < 1e-6);
  assert.notEqual(midpoint, undefined);
  assert.equal(indices.getX(midpoint), 0);
  assert.equal(indices.getY(midpoint), 1);
  assert.equal(weights.getX(midpoint), 0.5);
  assert.equal(weights.getY(midpoint), 0.5);
  assert.ok(Math.abs(weights.getX(midpoint) + weights.getY(midpoint) + weights.getZ(midpoint) + weights.getW(midpoint) - 1) < 1e-6);

  subdivided.dispose();
  geometry.dispose();
});

test('side masking follows translated and rotated mesh axes', () => {
  const boneRoot = new THREE.Group();
  boneRoot.position.set(8, 0, 3);
  boneRoot.rotation.z = Math.PI / 2;
  const left = new THREE.Bone();
  left.name = 'L_Arm';
  left.position.set(0.7, 0, 0);
  const leftEnd = new THREE.Bone();
  leftEnd.position.set(0.2, 0, 0);
  left.add(leftEnd);
  const right = new THREE.Bone();
  right.name = 'R_Arm';
  right.position.set(-0.7, 0, 0);
  const rightEnd = new THREE.Bone();
  rightEnd.position.set(-0.2, 0, 0);
  right.add(rightEnd);
  boneRoot.add(left, right);
  boneRoot.updateMatrixWorld(true);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    1, 0, 0, -1, 0, 0,
  ], 3));
  computeCapsuleSkinWeights(geometry, boneRoot.matrixWorld, [left, right]);

  const indices = geometry.attributes.skinIndex;
  const weights = geometry.attributes.skinWeight;
  assert.equal(indices.getX(0), 0);
  assert.equal(indices.getX(1), 1);
  for (let i = 0; i < 2; i++) {
    const sum = weights.getX(i) + weights.getY(i) + weights.getZ(i) + weights.getW(i);
    assert.ok(Math.abs(sum - 1) < 1e-6);
  }

  geometry.dispose();
});

test('ObjectLoader restores skinned meshes with bones stored in a sibling rig group', async () => {
  const scene = new THREE.Scene();
  const rigGroup = new THREE.Group();
  rigGroup.userData.kind = 'rigBones';
  const rootBone = new THREE.Bone();
  rootBone.userData.boneId = 'root';
  const childBone = new THREE.Bone();
  childBone.position.y = 1;
  rootBone.add(childBone);
  const marker = new THREE.Mesh(new THREE.OctahedronGeometry(), new THREE.MeshBasicMaterial());
  marker.userData.kind = 'boneGizmo';
  rootBone.add(marker);
  rigGroup.add(rootBone);
  scene.add(rigGroup);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(12).fill(0), 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial());
  mesh.userData.id = 'model';
  const skeleton = new THREE.Skeleton([rootBone, childBone]);
  skeleton.calculateInverses();
  mesh.bind(skeleton, mesh.matrixWorld);
  scene.add(mesh);

  const data = scene.toJSON();
  data.object.children = data.object.children.filter((object) => object.userData?.id || object.userData?.kind === 'rigBones');
  const removeGizmos = (object) => {
    if (!Array.isArray(object.children)) return;
    object.children = object.children.filter((child) => child.userData?.kind !== 'boneGizmo');
    object.children.forEach(removeGizmos);
  };
  data.object.children.forEach(removeGizmos);
  const restored = await new THREE.ObjectLoader().parseAsync(data);
  let restoredMesh;
  let restoredBone;
  let restoredGizmo = false;
  restored.traverse((object) => {
    if (object.isSkinnedMesh) restoredMesh = object;
    if (object.userData?.boneId === 'root') restoredBone = object;
    if (object.userData?.kind === 'boneGizmo') restoredGizmo = true;
  });

  assert.ok(restoredMesh?.skeleton);
  assert.equal(restoredMesh.skeleton.bones.length, 2);
  assert.equal(restoredMesh.skeleton.bones[0], restoredBone);
  assert.equal(restoredMesh.userData.id, 'model');
  assert.equal(restoredGizmo, false);
  geometry.dispose();
  mesh.material.dispose();
  marker.geometry.dispose();
  marker.material.dispose();
});

test('missing weights on serialized parametric geometry are reconstructed', async () => {
  const scene = new THREE.Scene();
  const rigGroup = new THREE.Group();
  rigGroup.userData.kind = 'rigBones';
  const bone = new THREE.Bone();
  bone.userData.boneId = 'root';
  rigGroup.add(bone);
  scene.add(rigGroup);

  const geometry = new THREE.SphereGeometry(1, 8, 6);
  const vertexCount = geometry.attributes.position.count;
  const skinIndices = new Uint16Array(vertexCount * 4);
  const skinWeights = new Float32Array(vertexCount * 4);
  for (let i = 0; i < vertexCount; i++) skinWeights[i * 4] = 1;
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial());
  mesh.userData.id = 'sphere';
  const skeleton = new THREE.Skeleton([bone]);
  skeleton.calculateInverses();
  mesh.bind(skeleton, mesh.matrixWorld);
  scene.add(mesh);

  const restored = await new THREE.ObjectLoader().parseAsync(scene.toJSON());
  let restoredMesh;
  restored.traverse((object) => {
    if (object.isSkinnedMesh) restoredMesh = object;
  });
  assert.ok(restoredMesh);
  assert.equal(restoredMesh.geometry.attributes.skinIndex, undefined);
  assert.equal(repairMissingSkinWeights(restoredMesh), true);
  assert.equal(restoredMesh.geometry.type, 'BufferGeometry');
  assert.ok(restoredMesh.geometry.attributes.skinIndex);
  assert.ok(restoredMesh.geometry.attributes.skinWeight);
  for (let i = 0; i < restoredMesh.geometry.attributes.position.count; i++) {
    assert.equal(restoredMesh.geometry.attributes.skinWeight.getX(i), 1);
  }
  const roundTripped = await new THREE.ObjectLoader().parseAsync(restored.toJSON());
  let roundTrippedMesh;
  roundTripped.traverse((object) => {
    if (object.isSkinnedMesh) roundTrippedMesh = object;
  });
  assert.ok(roundTrippedMesh.geometry.attributes.skinIndex);
  assert.ok(roundTrippedMesh.geometry.attributes.skinWeight);

  geometry.dispose();
  mesh.material.dispose();
});
