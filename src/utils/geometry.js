import * as THREE from 'three';
import { HARD_TRI_CAP, clamp } from '../data/constants.js';

// ============================================================================

export function disposeMeshResources(obj) {
  if (!obj) return;
  obj.traverse?.((child) => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      mats.forEach((m) => {
        if (m.map) m.map.dispose();
        if (m.normalMap) m.normalMap.dispose();
        if (m.roughnessMap) m.roughnessMap.dispose();
        m.dispose();
      });
    }
  });
}

export function ensureNonIndexed(geo) {
  return geo.index ? geo.toNonIndexed() : geo.clone();
}

export function getTriCount(geo) {
  if (!geo?.attributes?.position) return 0;
  return geo.index ? Math.floor(geo.index.count / 3) : Math.floor(geo.attributes.position.count / 3);
}

// Welded spatial hash so non-indexed/UV-seam meshes sculpt with ZERO cracks
export function buildWeldedVertexHash(geo) {
  const pos = geo.attributes.position;
  const map = new Map();
  for (let i = 0; i < pos.count; i++) {
    const key = `${Math.round(pos.getX(i) * 1e4)}_${Math.round(pos.getY(i) * 1e4)}_${Math.round(pos.getZ(i) * 1e4)}`;
    let list = map.get(key);
    if (!list) { list = []; map.set(key, list); }
    list.push(i);
  }
  return map;
}

// Smooth falloff curves
export function evalFalloff(d, r, type = 'smooth') {
  const t = clamp(1 - d / Math.max(0.0001, r), 0, 1);
  if (type === 'linear') return t;
  if (type === 'sharp') return t * t * t;
  if (type === 'dome') return Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
  return t * t * (3 - 2 * t); // smoothstep
}

// Safe triangle deletion keeping ALL attributes synchronized
export function safeDeleteTriangles(geo, faceIndices) {
  if (!faceIndices.length) return geo;
  const delSet = new Set(faceIndices);
  const src = ensureNonIndexed(geo);
  const triCount = Math.floor(src.attributes.position.count / 3);
  const attrNames = Object.keys(src.attributes);
  const newArrays = {};
  attrNames.forEach((name) => { newArrays[name] = []; });

  for (let fi = 0; fi < triCount; fi++) {
    if (delSet.has(fi)) continue;
    const vStart = fi * 3;
    for (const name of attrNames) {
      const attr = src.attributes[name];
      const itemSize = attr.itemSize;
      for (let v = 0; v < 3; v++) {
        for (let k = 0; k < itemSize; k++) {
          newArrays[name].push(attr.array[(vStart + v) * itemSize + k]);
        }
      }
    }
  }
  src.dispose();
  const next = new THREE.BufferGeometry();
  for (const name of attrNames) {
    const itemSize = geo.attributes[name].itemSize;
    if (name === 'skinIndex') next.setAttribute(name, new THREE.Uint16BufferAttribute(newArrays[name], itemSize));
    else next.setAttribute(name, new THREE.Float32BufferAttribute(newArrays[name], itemSize));
  }
  next.computeVertexNormals();
  next.computeBoundingBox();
  next.computeBoundingSphere();
  return next;
}

// Midpoint 1-to-4 subdivision preserving position, uv, color, skinIndex/skinWeight
export function subdivideGeometry1x(geo, smoothFactor = 0.0) {
  const src = ensureNonIndexed(geo);
  const triCount = Math.floor(src.attributes.position.count / 3);
  if (triCount * 4 > HARD_TRI_CAP) {
    src.dispose();
    return null;
  }
  const hasUV = !!src.attributes.uv;
  const hasCol = !!src.attributes.color;
  const hasSkin = !!src.attributes.skinIndex && !!src.attributes.skinWeight;
  const pos = src.attributes.position.array;
  const uv = hasUV ? src.attributes.uv.array : null;
  const col = hasCol ? src.attributes.color.array : null;
  const si = hasSkin ? src.attributes.skinIndex.array : null;
  const sw = hasSkin ? src.attributes.skinWeight.array : null;

  const oPos = [], oUV = [], oCol = [], oSI = [], oSW = [];
  const emitInterp = (iA, iB) => {
    for (let k = 0; k < 3; k++) oPos.push((pos[iA * 3 + k] + pos[iB * 3 + k]) * 0.5);
    if (hasUV) for (let k = 0; k < 2; k++) oUV.push((uv[iA * 2 + k] + uv[iB * 2 + k]) * 0.5);
    if (hasCol) for (let k = 0; k < 3; k++) oCol.push((col[iA * 3 + k] + col[iB * 3 + k]) * 0.5);
    if (hasSkin) {
      const influences = new Map();
      for (const idx of [iA, iB]) {
        for (let k = 0; k < 4; k++) {
          const boneIndex = si[idx * 4 + k];
          influences.set(boneIndex, (influences.get(boneIndex) || 0) + sw[idx * 4 + k] * 0.5);
        }
      }
      const top = [...influences.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
      const sum = top.reduce((total, [, weight]) => total + weight, 0);
      for (let k = 0; k < 4; k++) {
        oSI.push(top[k]?.[0] ?? 0);
        oSW.push(sum > 1e-6 && top[k] ? top[k][1] / sum : (k === 0 ? 1 : 0));
      }
    }
  };
  const emitOrig = (idx) => {
    for (let k = 0; k < 3; k++) oPos.push(pos[idx * 3 + k]);
    if (hasUV) for (let k = 0; k < 2; k++) oUV.push(uv[idx * 2 + k]);
    if (hasCol) for (let k = 0; k < 3; k++) oCol.push(col[idx * 3 + k]);
    if (hasSkin) {
      for (let k = 0; k < 4; k++) oSI.push(si[idx * 4 + k]);
      for (let k = 0; k < 4; k++) oSW.push(sw[idx * 4 + k]);
    }
  };
  for (let t = 0; t < triCount; t++) {
    const a = t * 3, b = a + 1, c = a + 2;
    // 4 child triangles
    emitOrig(a); emitInterp(a, b); emitInterp(c, a);
    emitInterp(a, b); emitOrig(b); emitInterp(b, c);
    emitInterp(c, a); emitInterp(b, c); emitOrig(c);
    emitInterp(a, b); emitInterp(b, c); emitInterp(c, a);
  }
  src.dispose();
  const next = new THREE.BufferGeometry();
  next.setAttribute('position', new THREE.Float32BufferAttribute(oPos, 3));
  if (hasUV) next.setAttribute('uv', new THREE.Float32BufferAttribute(oUV, 2));
  if (hasCol) next.setAttribute('color', new THREE.Float32BufferAttribute(oCol, 3));
  if (hasSkin) {
    next.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(oSI, 4));
    next.setAttribute('skinWeight', new THREE.Float32BufferAttribute(oSW, 4));
  }
  if (smoothFactor > 0.001) applyGentleLaplacian(next, smoothFactor);
  next.computeVertexNormals();
  next.computeBoundingBox();
  next.computeBoundingSphere();
  return next;
}

export function applyGentleLaplacian(geo, factor = 0.25) {
  const pos = geo.attributes.position;
  const hash = buildWeldedVertexHash(geo);
  const accum = new Float32Array(pos.count * 3);
  const counts = new Uint32Array(pos.count);
  const triCount = Math.floor(pos.count / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3, i1 = i0 + 1, i2 = i0 + 2;
    const pairs = [[i0, i1], [i1, i2], [i2, i0]];
    for (const [a, b] of pairs) {
      accum[a * 3] += pos.getX(b); accum[a * 3 + 1] += pos.getY(b); accum[a * 3 + 2] += pos.getZ(b); counts[a]++;
      accum[b * 3] += pos.getX(a); accum[b * 3 + 1] += pos.getY(a); accum[b * 3 + 2] += pos.getZ(a); counts[b]++;
    }
  }
  const nextPos = new Float32Array(pos.array);
  hash.forEach((indices) => {
    let sx = 0, sy = 0, sz = 0, sc = 0;
    for (const idx of indices) { sx += accum[idx * 3]; sy += accum[idx * 3 + 1]; sz += accum[idx * 3 + 2]; sc += counts[idx]; }
    if (sc > 0) {
      const avgX = sx / sc, avgY = sy / sc, avgZ = sz / sc;
      for (const idx of indices) {
        nextPos[idx * 3] = pos.getX(idx) * (1 - factor) + avgX * factor;
        nextPos[idx * 3 + 1] = pos.getY(idx) * (1 - factor) + avgY * factor;
        nextPos[idx * 3 + 2] = pos.getZ(idx) * (1 - factor) + avgZ * factor;
      }
    }
  });
  pos.array.set(nextPos);
  pos.needsUpdate = true;
}

export function applyLocalLaplacian(geo, center, radius, factor = 0.25, falloff = 'smooth') {
  const pos = geo.attributes.position;
  if (!pos || !center) return;
  const hash = buildWeldedVertexHash(geo);
  const nextPos = new Float32Array(pos.array);
  const neighborSums = new Float32Array(pos.count * 3);
  const neighborCounts = new Uint32Array(pos.count);

  const index = geo.index;
  const triangleCount = Math.floor((index?.count ?? pos.count) / 3);
  for (let t = 0; t < triangleCount; t++) {
    const offset = t * 3;
    const i0 = index ? index.getX(offset) : offset;
    const i1 = index ? index.getX(offset + 1) : offset + 1;
    const i2 = index ? index.getX(offset + 2) : offset + 2;
    for (const [a, b] of [[i0, i1], [i1, i2], [i2, i0]]) {
      neighborSums[a * 3] += pos.getX(b);
      neighborSums[a * 3 + 1] += pos.getY(b);
      neighborSums[a * 3 + 2] += pos.getZ(b);
      neighborCounts[a]++;
      neighborSums[b * 3] += pos.getX(a);
      neighborSums[b * 3 + 1] += pos.getY(a);
      neighborSums[b * 3 + 2] += pos.getZ(a);
      neighborCounts[b]++;
    }
  }

  hash.forEach((indices) => {
    const idx = indices[0];
    const v = new THREE.Vector3(pos.getX(idx), pos.getY(idx), pos.getZ(idx));
    const d = v.distanceTo(center);
    if (d >= radius) return;
    let sx = 0, sy = 0, sz = 0, sc = 0;
    for (const i of indices) {
      sx += neighborSums[i * 3]; sy += neighborSums[i * 3 + 1]; sz += neighborSums[i * 3 + 2]; sc += neighborCounts[i];
    }
    if (!sc) return;
    const w = evalFalloff(d, radius, falloff) * clamp(factor, 0.05, 0.75);
    const vx = v.x * (1 - w) + (sx / sc) * w;
    const vy = v.y * (1 - w) + (sy / sc) * w;
    const vz = v.z * (1 - w) + (sz / sc) * w;
    for (const i of indices) {
      nextPos[i * 3] = vx;
      nextPos[i * 3 + 1] = vy;
      nextPos[i * 3 + 2] = vz;
    }
  });
  pos.array.set(nextPos);
  pos.needsUpdate = true;
  smoothWeldedNormals(geo);
}

export function smoothWeldedNormals(geo) {
  geo.computeVertexNormals();
  if (!geo.attributes.normal) return;
  const pos = geo.attributes.position;
  const normal = geo.attributes.normal;
  const hash = buildWeldedVertexHash(geo);
  hash.forEach((indices) => {
    if (indices.length < 2) return;
    const n = new THREE.Vector3();
    for (const i of indices) n.add(new THREE.Vector3(normal.getX(i), normal.getY(i), normal.getZ(i)));
    if (n.lengthSq() < 1e-12) return;
    n.normalize();
    for (const i of indices) normal.setXYZ(i, n.x, n.y, n.z);
  });
  normal.needsUpdate = true;
  pos.needsUpdate = true;
}

// ============================================================================
// 4. PARALLEL-TRANSPORT 3D STROKE BUILDER
// ============================================================================

export function buildStrokeGeometry(rawPts, opts) {
  if (!rawPts || rawPts.length < 2) {
    const g = new THREE.SphereGeometry(Math.max(0.015, opts.radius || 0.05), 8, 8);
    if (rawPts?.[0]) g.translate(rawPts[0].x, rawPts[0].y, rawPts[0].z);
    return g;
  }
  const vecs = rawPts.map((p) => new THREE.Vector3(p.x, p.y, p.z));
  const curve = new THREE.CatmullRomCurve3(vecs, false, 'centripetal', 0.5);
  const len = Math.max(0.001, curve.getLength());
  const segs = clamp(Math.ceil(len / 0.045), 6, 160);
  const pts = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const v = curve.getPointAt(t);
    const si = t * (rawPts.length - 1);
    const i0 = Math.floor(si), i1 = Math.min(rawPts.length - 1, i0 + 1), f = si - i0;
    const p = (rawPts[i0].p ?? 0.8) * (1 - f) + (rawPts[i1].p ?? 0.8) * f;
    pts.push({ x: v.x, y: v.y, z: v.z, p, nx: rawPts[i0].nx || 0, ny: rawPts[i0].ny || 1, nz: rawPts[i0].nz || 0 });
  }
  const tangents = [], normals = [], binormals = [];
  const tmp = new THREE.Vector3();
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const t = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z);
    if (t.lengthSq() < 1e-8) t.set(0, 1, 0);
    tangents.push(t.normalize());
  }
  let n0 = new THREE.Vector3(pts[0].nx || 0, pts[0].ny || 1, pts[0].nz || 0);
  if (n0.lengthSq() < 0.01 || Math.abs(n0.clone().normalize().dot(tangents[0])) > 0.95) {
    const ref = Math.abs(tangents[0].y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    n0.crossVectors(tangents[0], ref).normalize();
  } else {
    n0.normalize().sub(tmp.copy(tangents[0]).multiplyScalar(n0.dot(tangents[0]))).normalize();
  }
  normals.push(n0);
  binormals.push(new THREE.Vector3().crossVectors(tangents[0], n0).normalize());
  for (let i = 1; i < pts.length; i++) {
    const axis = new THREE.Vector3().crossVectors(tangents[i - 1], tangents[i]);
    const cn = normals[i - 1].clone();
    if (axis.lengthSq() > 1e-10) {
      axis.normalize();
      cn.applyAxisAngle(axis, Math.acos(clamp(tangents[i - 1].dot(tangents[i]), -1, 1)));
    }
    cn.sub(tmp.copy(tangents[i]).multiplyScalar(cn.dot(tangents[i]))).normalize();
    normals.push(cn);
    binormals.push(new THREE.Vector3().crossVectors(tangents[i], cn).normalize());
  }
  const shape = opts.crossSection || 'round';
  const radSeg = shape === 'square' ? 4 : shape === 'sharp' ? 3 : clamp(opts.subdivisions || 8, 4, 18);
  const ring = radSeg + 1;
  const flatY = shape === 'ribbon' ? 0.14 : shape === 'ellipse' ? 0.55 : clamp(opts.depth || 1, 0.12, 2.0);
  const positions = [], indices = [];
  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i], t = i / (pts.length - 1);
    let taper = 1;
    if (opts.taperStart > 0 && t < opts.taperStart) taper = Math.min(taper, Math.sin((t / opts.taperStart) * Math.PI * 0.5));
    if (opts.taperEnd > 0 && t > 1 - opts.taperEnd) taper = Math.min(taper, Math.sin(((1 - t) / opts.taperEnd) * Math.PI * 0.5));
    const r = Math.max(0.004, (opts.radius || 0.06) * Math.max(0.08, taper) * clamp(pt.p ?? 0.85, 0.3, 1));
    const N = normals[i], B = binormals[i];
    for (let j = 0; j < ring; j++) {
      const a = (j / radSeg) * Math.PI * 2 + (shape === 'square' ? Math.PI * 0.25 : 0);
      const lx = Math.cos(a) * r;
      const ly = Math.sin(a) * r * flatY;
      positions.push(pt.x + B.x * lx + N.x * ly, pt.y + B.y * lx + N.y * ly, pt.z + B.z * lx + N.z * ly);
    }
  }
  for (let i = 0; i < pts.length - 1; i++) {
    for (let j = 0; j < radSeg; j++) {
      const a = i * ring + j, b = (i + 1) * ring + j, c = (i + 1) * ring + (j + 1), d = i * ring + (j + 1);
      indices.push(a, b, d, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

export function buildExtrudedShapeGeometry(rawPts, opts = {}) {
  if (!Array.isArray(rawPts) || rawPts.length < 3) return null;

  const points = rawPts.map((p) => new THREE.Vector3(p.x, p.y, p.z));
  const anchor = points[0].clone();
  const normal = new THREE.Vector3(
    rawPts[0].nx || 0,
    rawPts[0].ny || 1,
    rawPts[0].nz || 0,
  ).normalize();
  if (!Number.isFinite(normal.x) || normal.lengthSq() < 1e-8) normal.set(0, 1, 0);

  const ref = Math.abs(normal.y) < 0.9
    ? new THREE.Vector3(0, 1, 0)
    : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(normal, ref).normalize();
  const v = new THREE.Vector3().crossVectors(normal, u).normalize();
  const shapePoints = points.map((p) => new THREE.Vector2(p.clone().sub(anchor).dot(u), p.clone().sub(anchor).dot(v)));

  let signedArea = 0;
  for (let i = 0; i < shapePoints.length; i++) {
    const a = shapePoints[i];
    const b = shapePoints[(i + 1) % shapePoints.length];
    signedArea += a.x * b.y - b.x * a.y;
  }
  if (signedArea < 0) shapePoints.reverse();

  const shape = new THREE.Shape(shapePoints);
  const depth = clamp(opts.depth ?? 0.35, 0.02, 2.5);
  const bevel = clamp(opts.bevel ?? 0.02, 0, 0.2);
  const extrude = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0.001,
    bevelSegments: bevel > 0.001 ? 2 : 1,
    steps: 1,
    bevelSize: bevel,
    bevelThickness: Math.min(bevel, depth * 0.25),
  });

  const pos = extrude.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const world = anchor.clone()
      .addScaledVector(u, x)
      .addScaledVector(v, y)
      .addScaledVector(normal, z);
    pos.setXYZ(i, world.x, world.y, world.z);
  }
  extrude.attributes.position.needsUpdate = true;
  extrude.computeVertexNormals();
  extrude.computeBoundingBox();
  extrude.computeBoundingSphere();
  return extrude;
}

// ============================================================================
// 5. SILHOUETTE-ADAPTIVE AUTO-RIG & CAPSULE-DISTANCE SKINNING
// ============================================================================

export function distanceToSegmentSq(p, a, b) {
  const abX = b.x - a.x, abY = b.y - a.y, abZ = b.z - a.z;
  const apX = p.x - a.x, apY = p.y - a.y, apZ = p.z - a.z;
  const lenSq = abX * abX + abY * abY + abZ * abZ;
  if (lenSq < 1e-8) return apX * apX + apY * apY + apZ * apZ;
  const t = clamp((apX * abX + apY * abY + apZ * abZ) / lenSq, 0, 1);
  const dx = apX - abX * t, dy = apY - abY * t, dz = apZ - abZ * t;
  return dx * dx + dy * dy + dz * dz;
}

export function generateAutoRigBones(mesh, template = 'humanoid') {
  mesh.updateWorldMatrix(true, false);
  const box = new THREE.Box3().setFromObject(mesh);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const h = Math.max(0.5, size.y);
  const w = Math.max(0.3, size.x);
  const minY = box.min.y;
  const specs = [];

  if (template === 'humanoid') {
    const cx = center.x, cz = center.z;
    specs.push(
      { name: 'Hips', parent: null, pos: [cx, minY + h * 0.50, cz] },
      { name: 'Spine', parent: 'Hips', pos: [cx, minY + h * 0.62, cz] },
      { name: 'Chest', parent: 'Spine', pos: [cx, minY + h * 0.74, cz] },
      { name: 'Neck', parent: 'Chest', pos: [cx, minY + h * 0.84, cz] },
      { name: 'Head', parent: 'Neck', pos: [cx, minY + h * 0.94, cz] },
      { name: 'L_Shoulder', parent: 'Chest', pos: [cx + w * 0.08, minY + h * 0.80, cz] },
      { name: 'L_UpperArm', parent: 'L_Shoulder', pos: [cx + w * 0.19, minY + h * 0.78, cz] },
      { name: 'L_LowerArm', parent: 'L_UpperArm', pos: [cx + w * 0.34, minY + h * 0.66, cz] },
      { name: 'L_Hand', parent: 'L_LowerArm', pos: [cx + w * 0.44, minY + h * 0.52, cz] },
      { name: 'R_Shoulder', parent: 'Chest', pos: [cx - w * 0.08, minY + h * 0.80, cz] },
      { name: 'R_UpperArm', parent: 'R_Shoulder', pos: [cx - w * 0.19, minY + h * 0.78, cz] },
      { name: 'R_LowerArm', parent: 'R_UpperArm', pos: [cx - w * 0.34, minY + h * 0.66, cz] },
      { name: 'R_Hand', parent: 'R_LowerArm', pos: [cx - w * 0.44, minY + h * 0.52, cz] },
      { name: 'L_UpperLeg', parent: 'Hips', pos: [cx + w * 0.11, minY + h * 0.46, cz] },
      { name: 'L_LowerLeg', parent: 'L_UpperLeg', pos: [cx + w * 0.11, minY + h * 0.25, cz] },
      { name: 'L_Foot', parent: 'L_LowerLeg', pos: [cx + w * 0.11, minY + h * 0.04, cz + size.z * 0.08] },
      { name: 'R_UpperLeg', parent: 'Hips', pos: [cx - w * 0.11, minY + h * 0.46, cz] },
      { name: 'R_LowerLeg', parent: 'R_UpperLeg', pos: [cx - w * 0.11, minY + h * 0.25, cz] },
      { name: 'R_Foot', parent: 'R_LowerLeg', pos: [cx - w * 0.11, minY + h * 0.04, cz + size.z * 0.08] },
    );
  } else if (template === 'quadruped') {
    const cx = center.x, cz = center.z;
    specs.push(
      { name: 'Body', parent: null, pos: [cx, minY + h * 0.58, cz] },
      { name: 'Chest', parent: 'Body', pos: [cx, minY + h * 0.62, cz + size.z * 0.22] },
      { name: 'Neck', parent: 'Chest', pos: [cx, minY + h * 0.78, cz + size.z * 0.34] },
      { name: 'Head', parent: 'Neck', pos: [cx, minY + h * 0.88, cz + size.z * 0.44] },
      { name: 'Tail', parent: 'Body', pos: [cx, minY + h * 0.62, cz - size.z * 0.35] },
      { name: 'FL_Leg', parent: 'Chest', pos: [cx + w * 0.22, minY + h * 0.32, cz + size.z * 0.24] },
      { name: 'FR_Leg', parent: 'Chest', pos: [cx - w * 0.22, minY + h * 0.32, cz + size.z * 0.24] },
      { name: 'BL_Leg', parent: 'Body', pos: [cx + w * 0.22, minY + h * 0.32, cz - size.z * 0.24] },
      { name: 'BR_Leg', parent: 'Body', pos: [cx - w * 0.22, minY + h * 0.32, cz - size.z * 0.24] },
    );
  } else if (template === 'chain') {
    for (let i = 0; i < 6; i++) {
      specs.push({
        name: `Link_${i + 1}`,
        parent: i === 0 ? null : `Link_${i}`,
        pos: [center.x, minY + h * ((i + 0.5) / 6), center.z],
      });
    }
  } else {
    specs.push({ name: 'Root', parent: null, pos: [center.x, center.y, center.z] });
  }
  return specs;
}

// Strict capsule-distance weighting with top-4 influence normalization (sum === 1.0)
export function computeCapsuleSkinWeights(geo, meshMatrixWorld, boneList, sharpness = 2.5, sideMask = true) {
  if (!boneList.length) throw new Error('Cannot compute skin weights without bones.');
  const pos = geo.attributes.position;
  const vCount = pos.count;
  const skinIndices = new Uint16Array(vCount * 4);
  const skinWeights = new Float32Array(vCount * 4);
  const worldPos = new THREE.Vector3();
  const sideAxis = new THREE.Vector3().setFromMatrixColumn(meshMatrixWorld, 0).normalize();

  const segments = boneList.map((b) => {
    const start = new THREE.Vector3();
    b.getWorldPosition(start);
    const childBone = b.children.find((c) => c.isBone);
    const end = childBone ? new THREE.Vector3() : start.clone().add(new THREE.Vector3(0, 0.2, 0));
    if (childBone) childBone.getWorldPosition(end);
    return { start, end, side: b.name.startsWith('L_') || b.name.startsWith('FL_') || b.name.startsWith('BL_') ? 1 : b.name.startsWith('R_') || b.name.startsWith('FR_') || b.name.startsWith('BR_') ? -1 : 0 };
  });
  const leftBones = segments.filter((segment) => segment.side === 1);
  const rightBones = segments.filter((segment) => segment.side === -1);
  const sideCenter = leftBones.length && rightBones.length
    ? (leftBones.reduce((sum, segment) => sum + segment.start.dot(sideAxis), 0) / leftBones.length
      + rightBones.reduce((sum, segment) => sum + segment.start.dot(sideAxis), 0) / rightBones.length) * 0.5
    : new THREE.Vector3().setFromMatrixPosition(meshMatrixWorld).dot(sideAxis);
  const topIndices = [-1, -1, -1, -1];
  const topWeights = [0, 0, 0, 0];

  for (let i = 0; i < vCount; i++) {
    worldPos.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(meshMatrixWorld);
    const side = sideMask ? worldPos.dot(sideAxis) - sideCenter : 0;
    topIndices.fill(-1);
    topWeights.fill(0);
    for (let idx = 0; idx < segments.length; idx++) {
      const seg = segments[idx];
      let d2 = Math.max(1e-5, distanceToSegmentSq(worldPos, seg.start, seg.end));
      if (sideMask) {
        if (seg.side === 1 && side < -0.05) d2 *= 16.0;
        if (seg.side === -1 && side > 0.05) d2 *= 16.0;
      }
      const weight = 1.0 / Math.pow(d2, sharpness * 0.5);
      for (let k = 0; k < 4; k++) {
        if (weight > topWeights[k]) {
          for (let j = 3; j > k; j--) {
            topWeights[j] = topWeights[j - 1];
            topIndices[j] = topIndices[j - 1];
          }
          topWeights[k] = weight;
          topIndices[k] = idx;
          break;
        }
      }
    }
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += topWeights[k];
    if (sum < 1e-6) {
      skinIndices[i * 4] = 0;
      skinWeights[i * 4] = 1.0;
    } else {
      for (let k = 0; k < 4; k++) {
        if (topIndices[k] >= 0) {
          skinIndices[i * 4 + k] = topIndices[k];
          skinWeights[i * 4 + k] = topWeights[k] / sum;
        } else {
          skinIndices[i * 4 + k] = 0;
          skinWeights[i * 4 + k] = 0;
        }
      }
    }
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
}

export function repairMissingSkinWeights(mesh, sharpness = 2.5, sideMask = true) {
  if (!mesh?.isSkinnedMesh || !mesh.skeleton?.bones?.length || !mesh.geometry?.attributes?.position) return false;
  if (mesh.geometry.attributes.skinIndex && mesh.geometry.attributes.skinWeight) return false;
  if (mesh.geometry.type !== 'BufferGeometry') {
    const geometry = new THREE.BufferGeometry().copy(mesh.geometry);
    mesh.geometry.dispose();
    mesh.geometry = geometry;
  }
  mesh.updateWorldMatrix(true, false);
  computeCapsuleSkinWeights(mesh.geometry, mesh.matrixWorld, mesh.skeleton.bones, sharpness, sideMask);
  return true;
}
