'use strict';

// 3D models from the player's art folder (GLB, glTF, OBJ, STL), drawn once from above into a flat
// picture when the art loads. No 3D engine runs while the deck is open: after this, a model is just
// an image, like a PNG picture. Colours and textures are left out; the shape is shaded with the
// deck's own colour, lit from the upper left.

const MODEL_MAX_TRIANGLES = 300_000;
const MODEL_MAX_NODE_VISITS = 10_000;
const MODEL_PICTURE_SIZE = 640;
const MODEL_SHADES = 24;

/** Which model axis points at the viewer, and the screen's right and up axes for it. */
const MODEL_VIEWS = [
  { name: '+Y', toward: [0, 1, 0], right: [1, 0, 0], up: [0, 0, -1] },
  { name: '-Y', toward: [0, -1, 0], right: [1, 0, 0], up: [0, 0, 1] },
  { name: '+Z', toward: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] },
  { name: '-Z', toward: [0, 0, -1], right: [-1, 0, 0], up: [0, 1, 0] },
  { name: '+X', toward: [1, 0, 0], right: [0, 0, -1], up: [0, 1, 0] },
  { name: '-X', toward: [-1, 0, 0], right: [0, 0, 1], up: [0, 1, 0] },
];

/**
 * How a model is first shown. glTF is Y-up with the nose along +Z, so it is seen from +Y and turned
 * nose up. OBJ is usually Y-up too; STL usually Z-up. The player can change both in Settings > Art.
 */
const modelDefault = (type) => (type === 'stl' ? { view: 2, turn: 0 } : { view: 0, turn: type === 'obj' ? 0 : 2 });

/** Draws a model's bytes into a PNG data URL. Throws an Error with a message for the player. */
function drawModel(buffer, type, { view, turn }) {
  const { positions, indices } = readModel(buffer, type);
  const triangles = indices.length / 3;
  if (!triangles) throw new Error('no triangles found in the model');
  if (triangles > MODEL_MAX_TRIANGLES) {
    throw new Error(`too detailed: ${triangles.toLocaleString('en')} triangles, the most is ${MODEL_MAX_TRIANGLES.toLocaleString('en')}. Reduce it, for example with Blender's Decimate modifier`);
  }
  const { toward, right, up } = MODEL_VIEWS[view] ?? MODEL_VIEWS[0];
  const dot = (a, i) => a[0] * positions[i] + a[1] * positions[i + 1] + a[2] * positions[i + 2];
  const count = positions.length / 3;
  const u = new Float32Array(count);
  const v = new Float32Array(count);
  const depth = new Float32Array(count);
  for (let p = 0; p < count; p++) {
    let [x, y] = [dot(right, p * 3), dot(up, p * 3)];
    for (let t = 0; t < turn; t++) [x, y] = [y, -x]; // a quarter turn to the right each time
    [u[p], v[p], depth[p]] = [x, y, dot(toward, p * 3)];
  }
  let [minU, maxU, minV, maxV] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const i of indices) {
    minU = Math.min(minU, u[i]); maxU = Math.max(maxU, u[i]);
    minV = Math.min(minV, v[i]); maxV = Math.max(maxV, v[i]);
  }
  const span = Math.max(maxU - minU, maxV - minV);
  if (!(span > 0) || !Number.isFinite(span)) throw new Error('the model has no size seen from this side');
  const size = MODEL_PICTURE_SIZE;
  const scale = (size * 0.96) / span;
  const [midU, midV] = [(minU + maxU) / 2, (minV + maxV) / 2];
  const sx = (i) => size / 2 + (u[i] - midU) * scale;
  const sy = (i) => size / 2 - (v[i] - midV) * scale;

  // Light from above the viewer's shoulder, upper left. Faces get the same light from either side,
  // since models often have faces wound both ways.
  const light = normalize([0, 0, 0].map((_, k) => 0.8 * toward[k] + 0.45 * up[k] - 0.35 * right[k]));
  const order = new Uint32Array(triangles);
  const far = new Float32Array(triangles);
  const shade = new Uint8Array(triangles);
  for (let t = 0; t < triangles; t++) {
    const [a, b, c] = [indices[t * 3] * 3, indices[t * 3 + 1] * 3, indices[t * 3 + 2] * 3];
    const e1 = [positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]];
    const e2 = [positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]];
    const n = normalize([e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]);
    const lit = Math.abs(n[0] * light[0] + n[1] * light[1] + n[2] * light[2]);
    shade[t] = Math.min(MODEL_SHADES - 1, Math.floor(lit * MODEL_SHADES));
    far[t] = depth[indices[t * 3]] + depth[indices[t * 3 + 1]] + depth[indices[t * 3 + 2]];
    order[t] = t;
  }
  order.sort((a, b) => far[a] - far[b]); // the farthest first, so nearer faces cover them

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d');
  g.lineJoin = 'round';
  g.lineWidth = 0.6; // closes the hairline gaps between neighbouring faces
  const colour = (s) => {
    const k = 0.28 + 0.72 * (s / (MODEL_SHADES - 1));
    return `rgb(${Math.round(150 * k)} ${Math.round(160 * k)} ${Math.round(228 * k)})`;
  };
  let current = -1;
  const flush = () => {
    if (current < 0) return;
    g.fillStyle = g.strokeStyle = colour(current);
    g.fill();
    g.stroke();
  };
  for (const t of order) {
    if (shade[t] !== current) {
      flush();
      current = shade[t];
      g.beginPath();
    }
    const [a, b, c] = [indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]];
    g.moveTo(sx(a), sy(a));
    g.lineTo(sx(b), sy(b));
    g.lineTo(sx(c), sy(c));
    g.closePath();
  }
  flush();
  return { url: canvas.toDataURL('image/png'), triangles, view: (MODEL_VIEWS[view] ?? MODEL_VIEWS[0]).name };
}

function normalize(a) {
  const length = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
}

/** The model's triangles: positions (x, y, z, ...) and three indices for each triangle. */
function readModel(buffer, type) {
  if (type === 'glb') return readGltf(...glbChunks(buffer));
  if (type === 'gltf') return readGltf(parseJson(new TextDecoder().decode(buffer)), null);
  if (type === 'obj') return readObj(new TextDecoder().decode(buffer));
  if (type === 'stl') return readStl(buffer);
  throw new Error(`not a model type the deck reads: ${type}`);
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('not a valid glTF file: export it again');
  }
}

function glbChunks(buffer) {
  const data = new DataView(buffer);
  if (buffer.byteLength < 20 || data.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB file: export it again as binary glTF (.glb)');
  if (data.getUint32(4, true) !== 2) throw new Error('an old GLB version: export it again as glTF 2.0');
  let json = null;
  let bin = null;
  for (let at = 12; at + 8 <= buffer.byteLength;) {
    const length = data.getUint32(at, true);
    const kind = data.getUint32(at + 4, true);
    const body = buffer.slice(at + 8, at + 8 + length);
    if (kind === 0x4e4f534a) json = parseJson(new TextDecoder().decode(body));
    else if (kind === 0x004e4942) bin = body;
    at += 8 + length;
  }
  if (!json) throw new Error('not a valid GLB file: export it again');
  return [json, bin];
}

const GLTF_COMPONENTS = {
  5120: [1, 'getInt8', 127], 5121: [1, 'getUint8', 255], 5122: [2, 'getInt16', 32767],
  5123: [2, 'getUint16', 65535], 5125: [4, 'getUint32', 4294967295], 5126: [4, 'getFloat32', 1],
};
const GLTF_SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function readGltf(json, bin) {
  const compressed = (json.extensionsRequired ?? []).find((e) => /draco|meshopt/i.test(e));
  if (compressed) throw new Error(`compressed models aren't supported (${compressed}): export it again without compression`);
  const buffers = (json.buffers ?? []).map((b, index) => {
    if (b.uri === undefined) return index === 0 ? bin : null;
    const data = /^data:[^,]*;base64,(.*)$/s.exec(b.uri);
    if (!data) throw new Error('the model uses separate files: export it as one .glb file');
    return Uint8Array.from(atob(data[1]), (c) => c.charCodeAt(0)).buffer;
  });
  const accessor = (index) => {
    const a = json.accessors?.[index];
    if (!a || a.sparse || a.bufferView === undefined) throw new Error('the model has data the deck can\'t read: export it again');
    const view = json.bufferViews?.[a.bufferView];
    const buffer = buffers[view?.buffer];
    const [bytes, read, max] = GLTF_COMPONENTS[a.componentType] ?? [];
    const size = GLTF_SIZES[a.type];
    if (!buffer || !read || !size) throw new Error('the model has data the deck can\'t read: export it again');
    const data = new DataView(buffer);
    const stride = view.byteStride || bytes * size;
    const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
    // A count or offset past the end of the data would read out of range, or ask for a huge array.
    const fits = Number.isInteger(a.count) && a.count >= 0 && Number.isInteger(start) && start >= 0
      && (a.count === 0 || start + (a.count - 1) * stride + size * bytes <= buffer.byteLength);
    if (!fits) throw new Error('not a valid glTF file: its data runs past the end. Export it again');
    const out = new Float64Array(a.count * size);
    for (let i = 0; i < a.count; i++) {
      for (let k = 0; k < size; k++) {
        const value = data[read](start + i * stride + k * bytes, true);
        out[i * size + k] = a.normalized ? Math.max(value / max, -1) : value;
      }
    }
    return out;
  };
  const positions = [];
  const indices = [];
  const meshes = new Map();
  // Nodes can share children, so a small file could make the walk below go on for ever: it stops
  // after MODEL_MAX_NODE_VISITS nodes.
  let visits = 0;
  const visit = (index, parent, depth) => {
    const node = json.nodes?.[index];
    if (!node || depth > 64) return;
    visits += 1;
    if (visits > MODEL_MAX_NODE_VISITS) throw new Error(`too many parts: more than ${MODEL_MAX_NODE_VISITS.toLocaleString('en')} in the scene. Export it again with fewer`);
    const world = multiply(parent, nodeMatrix(node));
    if (node.mesh !== undefined) {
      for (const primitive of json.meshes?.[node.mesh]?.primitives ?? []) {
        if ((primitive.mode ?? 4) !== 4 || primitive.attributes?.POSITION === undefined) continue;
        const key = `${node.mesh}/${primitive.attributes.POSITION}`;
        const points = meshes.get(key) ?? accessor(primitive.attributes.POSITION);
        meshes.set(key, points);
        const first = positions.length / 3;
        for (let p = 0; p < points.length; p += 3) positions.push(...transform(world, points[p], points[p + 1], points[p + 2]));
        const order = primitive.indices === undefined ? points.map((_, i) => i).slice(0, points.length / 3) : accessor(primitive.indices);
        for (const i of order) indices.push(first + i);
        if (indices.length / 3 > MODEL_MAX_TRIANGLES) throw new Error(`too detailed: more than ${MODEL_MAX_TRIANGLES.toLocaleString('en')} triangles. Reduce it, for example with Blender's Decimate modifier`);
      }
    }
    for (const child of node.children ?? []) visit(child, world, depth + 1);
  };
  const children = new Set((json.nodes ?? []).flatMap((n) => n.children ?? []));
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? (json.nodes ?? []).map((_, i) => i).filter((i) => !children.has(i));
  for (const root of roots) visit(root, IDENTITY, 0);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** A glTF node's matrix, column-major: its own, or made from translation, rotation and scale. */
function nodeMatrix(node) {
  if (node.matrix) return node.matrix;
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}
function multiply(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}
const transform = (m, x, y, z) => [
  m[0] * x + m[4] * y + m[8] * z + m[12],
  m[1] * x + m[5] * y + m[9] * z + m[13],
  m[2] * x + m[6] * y + m[10] * z + m[14],
];

function readObj(text) {
  const positions = [];
  const indices = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === 'v') {
      positions.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
    } else if (parts[0] === 'f') {
      const count = positions.length / 3;
      const corners = parts.slice(1).map((p) => {
        const i = parseInt(p, 10);
        return i < 0 ? count + i : i - 1;
      });
      if (corners.some((i) => !(i >= 0 && i < count))) throw new Error('not a valid OBJ file: a face points at a missing vertex');
      for (let k = 1; k + 1 < corners.length; k++) indices.push(corners[0], corners[k], corners[k + 1]);
      if (indices.length / 3 > MODEL_MAX_TRIANGLES) throw new Error(`too detailed: more than ${MODEL_MAX_TRIANGLES.toLocaleString('en')} triangles. Reduce it, for example with Blender's Decimate modifier`);
    }
  }
  if (positions.some((n) => !Number.isFinite(n))) throw new Error('not a valid OBJ file: a vertex is not a number');
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

function readStl(buffer) {
  const data = new DataView(buffer);
  const count = buffer.byteLength >= 84 ? data.getUint32(80, true) : -1;
  if (count >= 0 && buffer.byteLength === 84 + count * 50) {
    if (count > MODEL_MAX_TRIANGLES) throw new Error(`too detailed: ${count.toLocaleString('en')} triangles, the most is ${MODEL_MAX_TRIANGLES.toLocaleString('en')}. Reduce it, for example with Blender's Decimate modifier`);
    const positions = new Float32Array(count * 9);
    for (let t = 0; t < count; t++) {
      for (let k = 0; k < 9; k++) positions[t * 9 + k] = data.getFloat32(84 + t * 50 + 12 + k * 4, true);
    }
    return { positions, indices: Uint32Array.from({ length: count * 3 }, (_, i) => i) };
  }
  const numbers = [...new TextDecoder().decode(buffer).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].flatMap((m) => m.slice(1).map(Number));
  if (!numbers.length || numbers.some((n) => !Number.isFinite(n)) || numbers.length % 9) throw new Error('not a valid STL file: export it again');
  return { positions: Float32Array.from(numbers), indices: Uint32Array.from({ length: numbers.length / 3 }, (_, i) => i) };
}
