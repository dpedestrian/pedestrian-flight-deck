'use strict';

// Draws a 3D model from above into a flat picture, on a thread of its own, so that the deck does not
// stand still meanwhile. models.js sends one model, hears now and then how far it is, gets one picture
// and ends the thread, which gives all its memory back.
//
// A plain program on the processor does the drawing: no 3D engine and nothing on the graphics card,
// which the game needs. Each triangle is drawn once into a picture twice as large as asked, with the
// depth of each point, and that is then made smaller for smooth edges.
//
// The file may be damaged or made to do harm. So everything it claims is checked against the limits
// below and against the data that is really there, and models.js ends a drawing that takes too long.

const MAX_TRIANGLES = 10_000_000;
const MAX_VERTICES = 15_000_000;
const MAX_NODE_VISITS = 10_000;
const MAX_PARTS = 20_000;
const MAX_UNPACKED_BYTES = 1024 ** 3; // all of a meshopt model's data once unpacked
const MAX_TEXTURE_SIDE = 8192;
const MAX_TEXTURE_PIXELS = 400_000_000; // all textures the picture needs, together
const MAX_DRAWN_POINTS = 1_000_000_000; // points of faces, hidden ones too: the largest real models have some 12 million
const MAX_JSON_BYTES = 16 * 1024 * 1024; // the description in a GLB, without the data
const OVERSAMPLE = 2;
const MARGIN = 0.96; // how much of the picture the model fills

const DAMAGED = 'the file is damaged or cut off. Export it again';
const UNREADABLE = "the model has data the deck can't read: export it again";
const grouped = (n) => n.toLocaleString('en');
const tooDetailed = (n) => new Error(`too detailed: ${grouped(n)} triangles, the most is ${grouped(MAX_TRIANGLES)}. Use a lighter version, or reduce it with Blender's Decimate modifier`);
const TOO_MANY_VERTICES = `too detailed: more than ${grouped(MAX_VERTICES)} points. Use a lighter version, or reduce it with Blender's Decimate modifier`;

/** Which model axis points at the viewer, and the screen's right and up axes for it. models.js has their names. */
const VIEW_AXES = [
  { toward: [0, 1, 0], right: [1, 0, 0], up: [0, 0, -1] },
  { toward: [0, -1, 0], right: [1, 0, 0], up: [0, 0, 1] },
  { toward: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] },
  { toward: [0, 0, -1], right: [-1, 0, 0], up: [0, 1, 0] },
  { toward: [1, 0, 0], right: [0, 0, -1], up: [0, 1, 0] },
  { toward: [-1, 0, 0], right: [0, 0, 1], up: [0, 1, 0] },
];

// ---- Telling how far it is, and resting

const TELL_MS = 300;
const LONG = 100_000; // triangles, points or bytes in one go that may take a while: said before they start
const progress = { all: 0, done: 0, again: false, told: -Infinity };
/** Tells models.js the step (MODEL_STEPS there) and the share of the triangles drawn, a few times a second at most, and before anything long. */
function tell(step, size = 0, triangles = 0) {
  const now = performance.now();
  if (size < LONG && now - progress.told < TELL_MS) return;
  progress.told = now;
  postMessage({ progress: { step, share: progress.all ? Math.min(1, progress.done / progress.all) : null, again: progress.again, triangles } });
}

// The game needs the processor more than a picture does. So a model that takes long is drawn with rests
// in between, as planner.js does. Most are done before the first one. Draco has no place to rest in.
const FREE_MS = 1000;
const WORK_MS = 12;
const REST_MS = 12; // Windows may make it a little longer.
/** Something to wait on: a thread can only rest on shared memory, which a page like this one gets in no other way. */
const resting = (() => {
  try {
    return new Int32Array(new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer);
  } catch {
    return null; // Works all the same, without the rests.
  }
})();
let since = 0; // the end of the last rest. The first comes FREE_MS after the start.
function rest() {
  if (performance.now() - since < WORK_MS) return;
  if (resting) Atomics.wait(resting, 0, 0, REST_MS);
  since = performance.now();
}

addEventListener('message', async ({ data }) => {
  since = performance.now() + FREE_MS;
  try {
    postMessage({ done: await drawModel(data) });
  } catch (error) {
    // A RangeError here is an array that could not be made.
    const full = error instanceof RangeError || /memory|allocation/i.test(error?.message ?? '');
    postMessage({ failed: full ? 'not enough memory to draw it. Use a lighter version of the model' : String(error?.message ?? error) });
  }
});

/**
 * Draws a model's bytes. `plain` leaves out its own colours. Returns `{ blob, triangles, own, plain,
 * textures, missing }`: whether the model has colours of its own, whether it is in the deck's colour,
 * and how many of its textures were wanted and could not be read.
 */
async function drawModel({ bytes, type, view, turn, plain, size }) {
  tell('reading');
  const model = readModel(bytes, type);
  if (!model.parts.length) throw new Error('no triangles found in the model');
  const axes = turnedAxes(VIEW_AXES[view] ?? VIEW_AXES[0], turn);
  if (plain && model.coloured) return { ...await paintModel(model, axes, size, false), own: true, plain: true };
  if (!model.coloured) return { ...await paintModel(model, axes, size, false), own: false, plain: true, missing: model.noTexture.size, textures: model.noTexture.size };
  const drawn = await paintModel(model, axes, size, true);
  // Colours that were promised but are not there: no texture could be read, or all points are one grey.
  progress.again = drawn.colourless;
  if (drawn.colourless) return { ...await paintModel(model, axes, size, false), own: false, plain: true, missing: drawn.missing, textures: drawn.textures };
  return { ...drawn, own: true, plain: false };
}

/** The view's axes after `turn` quarter turns of the picture to the right. */
function turnedAxes({ toward, right, up }, turn) {
  let [x, y] = [right, up];
  for (let t = 0; t < turn; t++) [x, y] = [y, x.map((n) => -n)];
  return { toward, right: x, up: y };
}

// ---- Drawing

async function paintModel(model, axes, size, coloured) {
  let box = await framed(model, axes);
  for (let attempt = 0; ; attempt++) {
    const picture = makeCanvas(box, axes, size * OVERSAMPLE);
    const result = await paintParts(model, picture, coloured);
    // The frame comes from the sizes the file states. If the shape turns out smaller, larger or
    // elsewhere, it is drawn once more with the frame it really has.
    const seen = picture.seen();
    if (attempt === 0 && !picture.fits(seen)) {
      box = seen;
      checkBox(box);
      progress.again = true;
      continue;
    }
    tell('finishing', LONG);
    return { ...result, blob: await picture.finish() };
  }
}

/** The model's box on the screen: [left, right, bottom, top], from the stated sizes of its parts. */
async function framed(model, axes) {
  const box = [Infinity, -Infinity, Infinity, -Infinity];
  for (const part of model.parts) {
    const { min, max } = await part.bounds();
    for (const world of part.worlds) {
      for (let corner = 0; corner < 8; corner++) {
        const p = transform(world, corner & 1 ? max[0] : min[0], corner & 2 ? max[1] : min[1], corner & 4 ? max[2] : min[2]);
        const [x, y] = [dot(axes.right, p), dot(axes.up, p)];
        box[0] = Math.min(box[0], x); box[1] = Math.max(box[1], x);
        box[2] = Math.min(box[2], y); box[3] = Math.max(box[3], y);
      }
    }
  }
  checkBox(box);
  return box;
}
function checkBox([left, right, bottom, top]) {
  const span = Math.max(right - left, top - bottom);
  if (!(span > 0) || !Number.isFinite(span)) throw new Error('the model has no size seen from this side');
}

/** The picture being drawn: `longest` points on its longer side, with a colour and a depth for each point. */
function makeCanvas([left, right, bottom, top], axes, longest) {
  const span = Math.max(right - left, top - bottom);
  const scale = (longest * MARGIN) / span;
  const border = (longest * (1 - MARGIN)) / 2;
  const even = (n) => Math.min(longest, Math.max(OVERSAMPLE, Math.ceil((n * scale + 2 * border) / OVERSAMPLE) * OVERSAMPLE));
  const [w, h] = [even(right - left), even(top - bottom)];
  const [midX, midY] = [(left + right) / 2, (bottom + top) / 2];
  const colours = new Uint32Array(w * h); // as the bytes red, green, blue, alpha
  const depths = new Float32Array(w * h).fill(-Infinity);
  const seen = [Infinity, -Infinity, Infinity, -Infinity]; // in points of this picture
  return {
    w, h, scale, colours, depths, seenPoints: seen, drawn: 0,
    /** From the model's axes to this picture: x to the right, y down, z toward the viewer, all in points. */
    matrix: [axes.right, axes.up.map((n) => -n), axes.toward].map((axis, row) => [...axis.map((n) => n * scale), [w / 2 - midX * scale, h / 2 + midY * scale, 0][row]]),
    /** The model's box as it was really drawn. */
    seen: () => [midX + (seen[0] - w / 2) / scale, midX + (seen[1] - w / 2) / scale, midY - (seen[3] - h / 2) / scale, midY - (seen[2] - h / 2) / scale],
    fits: (box) => {
      const slack = span * 0.015;
      const real = Math.max(box[1] - box[0], box[3] - box[2]);
      return box[0] >= left - slack && box[1] <= right + slack && box[2] >= bottom - slack && box[3] <= top + slack && real >= span * 0.97;
    },
    finish: () => shrunk(colours, w, h),
  };
}

/** The finished picture: each point is the middle of the points drawn for it. */
async function shrunk(colours, w, h) {
  const [sw, sh] = [w / OVERSAMPLE, h / OVERSAMPLE];
  const image = new ImageData(sw, sh);
  const out = image.data;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      let [r, g, b, a] = [0, 0, 0, 0];
      for (let dy = 0; dy < OVERSAMPLE; dy++) {
        for (let dx = 0; dx < OVERSAMPLE; dx++) {
          const c = colours[(y * OVERSAMPLE + dy) * w + x * OVERSAMPLE + dx];
          const alpha = c >>> 24;
          r += (c & 255) * alpha; g += ((c >>> 8) & 255) * alpha; b += ((c >>> 16) & 255) * alpha; a += alpha;
        }
      }
      if (!a) continue;
      const at = (y * sw + x) * 4;
      out[at] = r / a; out[at + 1] = g / a; out[at + 2] = b / a; out[at + 3] = a / (OVERSAMPLE * OVERSAMPLE);
    }
  }
  const canvas = new OffscreenCanvas(sw, sh);
  canvas.getContext('2d').putImageData(image, 0, 0);
  return canvas.convertToBlob({ type: 'image/webp', quality: 0.92 });
}

// Light from above the viewer's shoulder, upper left, in the picture's own directions (y is down).
const LIGHT = normalize([-0.35, -0.45, 0.8]);
// How bright a face is, away from the light and straight in it: as the deck shades its own colour, and
// softer for a model's own colours, which mostly have shadows painted in already.
const DECK_SHADE = [0.28, 0.72];
const OWN_SHADE = [0.45, 0.65];
const DECK_COLOUR = [150, 160, 228];
// Even a black hull throws some light back. Without this its shape would not show at all.
const SHEEN = 32;
// From here a see-through colour counts as solid, and below the other as nothing.
const SOLID = 242;
const NOTHING = 4;
// Markings often lie flat on the hull. They count as this much nearer, in points of the picture.
const MARKING_LIFT = 0.15;

/**
 * Draws all parts. The solid points come first, with their depth. See-through ones then go over what
 * is behind them, the farthest part first, so glass and worn markings show the hull through them.
 */
async function paintParts(model, picture, coloured) {
  const textures = coloured ? textureStore(model) : null;
  const later = [];
  let triangles = 0;
  let varied = false;
  // See-through parts are drawn twice, so they count twice.
  const twice = (part) => coloured && part.material.mode === 'BLEND';
  progress.done = 0;
  progress.all = model.parts.reduce((sum, part) => sum + part.triangles * part.worlds.length * (twice(part) ? 2 : 1), 0);
  const paintAll = (paint, ...deck) => {
    const before = progress.done; // which paintTriangles counts up from as it goes
    rest();
    paintTriangles(picture, paint, ...deck);
    progress.done = before + paint.shape.count / 3;
  };
  for (const part of model.parts) {
    const shape = await part.load(coloured);
    for (const world of part.worlds) {
      const points = projected(shape.positions, world, picture);
      triangles += shape.count / 3;
      const paint = { points, shape, pass: 'all' };
      if (!coloured) {
        paintAll(paint, DECK_COLOUR, DECK_SHADE);
        continue;
      }
      const { material } = part;
      Object.assign(paint, {
        colour: material.colour,
        glow: material.glow,
        alpha: material.alpha,
        cut: material.mode === 'MASK' ? material.cut * 255 : 0,
        pass: material.mode === 'BLEND' ? 'solid' : 'all',
      });
      const wanted = shape.uvs || shape.glowUvs ? wantedDetail(points, shape) : 1;
      paint.texture = shape.uvs ? await textures.get(material.texture, wanted) : null;
      paint.glowTexture = shape.glowUvs ? await textures.get(material.glowTexture, wanted) : null;
      varied ||= Boolean(paint.texture ?? paint.glowTexture) || shape.varied;
      paintAll(paint);
      if (twice(part)) later.push(paint);
    }
    textures?.done(part.material);
  }
  for (const paint of later) paint.far = meanDepth(paint);
  later.sort((a, b) => a.far - b.far);
  for (const paint of later) {
    paint.pass = 'see-through';
    paintAll(paint);
  }
  return { triangles, textures: textures?.wanted ?? 0, missing: textures?.missing ?? 0, colourless: coloured && !varied && !model.tinted };
}
const meanDepth = ({ points }) => {
  let [sum, n] = [0, 0];
  for (let i = 2; i < points.length; i += 3 * 16) { sum += points[i]; n += 1; }
  return n ? sum / n : 0;
};

/** A shape's points in the picture: x, y, depth for each. */
function projected({ data, step, first, count, scale }, world, picture) {
  const m = picture.matrix.map((row) => [0, 1, 2, 3].map((c) => row[0] * world[c * 4] + row[1] * world[c * 4 + 1] + row[2] * world[c * 4 + 2] + (c === 3 ? row[3] : 0)));
  const [[a, b, c, d], [e, f, g, h], [i, j, k, l]] = m;
  const out = new Float32Array(count * 3);
  for (let p = 0, at = first, to = 0; p < count; p++, at += step, to += 3) {
    const [x, y, z] = [data[at] * scale, data[at + 1] * scale, data[at + 2] * scale];
    out[to] = a * x + b * y + c * z + d;
    out[to + 1] = e * x + f * y + g * z + h;
    out[to + 2] = i * x + j * y + k * z + l;
  }
  return out;
}

/** How many texture widths there are to a point of the picture: how small the texture may be read. */
function wantedDetail(points, { indices, count, uvs: own, glowUvs }) {
  const uvs = own ?? glowUvs;
  let [flat, onScreen] = [0, 0];
  // A few thousand triangles say enough.
  const stride = Math.max(1, Math.floor(count / 3 / 20_000)) * 3;
  for (let t = 0; t + 2 < count; t += stride) {
    const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
    onScreen += Math.abs((points[b * 3] - points[a * 3]) * (points[c * 3 + 1] - points[a * 3 + 1]) - (points[c * 3] - points[a * 3]) * (points[b * 3 + 1] - points[a * 3 + 1]));
    flat += Math.abs((uvs[b * 2] - uvs[a * 2]) * (uvs[c * 2 + 1] - uvs[a * 2 + 1]) - (uvs[c * 2] - uvs[a * 2]) * (uvs[b * 2 + 1] - uvs[a * 2 + 1]));
  }
  return onScreen > 0 && flat > 0 ? Math.sqrt(flat / onScreen) : 1;
}

// How much is drawn before it looks at the clock: well under WORK_MS of work.
const PAUSE_TRIANGLES = 10_000;
const PAUSE_POINTS = 200_000;

/** Fills the triangles, nearest points on top. With `deck` in that colour only, else as `paint` says. */
function paintTriangles(picture, { points, shape, pass, colour, glow, alpha, cut, texture, glowTexture }, deck, [dark, lit] = OWN_SHADE) {
  const { w, h, colours, depths, seenPoints: seen } = picture;
  const { indices, count, uvs, glowUvs, tints } = shape;
  const [lx, ly, lz] = LIGHT;
  const seeThrough = pass === 'see-through';
  const solidOnly = pass === 'solid';
  const lift = pass === 'all' ? 0 : MARKING_LIFT;
  const flat = deck || (!texture && !tints && !glowTexture);
  const total = points.length / 3;
  const [cr, cg, cb] = deck ?? colour;
  const [gr, gg, gb] = deck ? [0, 0, 0] : glow;
  const flatAlpha = deck ? 255 : alpha * 255;
  const sheen = deck ? 0 : SHEEN;
  const matt = 1 - sheen / 255;
  if (flat && (flatAlpha <= NOTHING || flatAlpha < (cut ?? 0) || (solidOnly && flatAlpha < SOLID) || (seeThrough && flatAlpha >= SOLID))) {
    // Nothing to draw here in this pass, but the points still have to be real ones.
    for (let t = 0; t < count; t++) if (indices[t] >= total) throw new Error(DAMAGED);
    return;
  }
  const texel = [0, 0, 0, 255];
  // A point right on the edge of two triangles belongs to both, so that no gap shows, but for
  // see-through ones to the right one only: drawn twice, it would show as a line.
  const last = seeThrough ? (x) => Math.ceil(x) - 1 : Math.floor;
  const before = progress.done;
  tell('drawing', count / 3);
  let [pauseAt, pauseDrawn] = [PAUSE_TRIANGLES * 3, picture.drawn + PAUSE_POINTS];
  for (let t = 0; t + 2 < count; t += 3) {
    if (t >= pauseAt || picture.drawn >= pauseDrawn) {
      [pauseAt, pauseDrawn] = [t + PAUSE_TRIANGLES * 3, picture.drawn + PAUSE_POINTS];
      progress.done = before + t / 3;
      tell('drawing');
      rest();
    }
    const [ia, ib, ic] = [indices[t], indices[t + 1], indices[t + 2]];
    if (ia >= total || ib >= total || ic >= total) throw new Error(DAMAGED);
    const x0 = points[ia * 3], y0 = points[ia * 3 + 1], z0 = points[ia * 3 + 2];
    const x1 = points[ib * 3], y1 = points[ib * 3 + 1], z1 = points[ib * 3 + 2];
    const x2 = points[ic * 3], y2 = points[ic * 3 + 1], z2 = points[ic * 3 + 2];
    const minX = Math.min(x0, x1, x2), maxX = Math.max(x0, x1, x2);
    const minY = Math.min(y0, y1, y2), maxY = Math.max(y0, y1, y2);
    if (!(maxX - minX < Infinity && maxY - minY < Infinity)) continue; // not a number, or endless
    if (minX < seen[0]) seen[0] = minX;
    if (maxX > seen[1]) seen[1] = maxX;
    if (minY < seen[2]) seen[2] = minY;
    if (maxY > seen[3]) seen[3] = maxY;
    // The points whose middle lies in the triangle. Most triangles of a detailed model have none.
    const firstX = Math.max(0, Math.ceil(minX - 0.5)), lastX = Math.min(w - 1, Math.floor(maxX - 0.5));
    const firstY = Math.max(0, Math.ceil(minY - 0.5)), lastY = Math.min(h - 1, Math.floor(maxY - 0.5));
    if (firstX > lastX || firstY > lastY) continue;
    const dx1 = x1 - x0, dy1 = y1 - y0, dz1 = z1 - z0;
    const dx2 = x2 - x0, dy2 = y2 - y0, dz2 = z2 - z0;
    const area = dx1 * dy2 - dx2 * dy1;
    if (area === 0) continue;
    // Where the triangle is in each row of points, from its three edges.
    const s = area > 0 ? 1 : -1;
    const a0 = -dy1 * s, b0 = dx1 * s, c0 = -(a0 * x0 + b0 * y0);
    const a1 = -(y2 - y1) * s, b1 = (x2 - x1) * s, c1 = -(a1 * x1 + b1 * y1);
    const a2 = dy2 * s, b2 = -dx2 * s, c2 = -(a2 * x2 + b2 * y2);
    const zx = (dz1 * dy2 - dz2 * dy1) / area, zy = (dz2 * dx1 - dz1 * dx2) / area;
    // The face's direction, taken toward the viewer: models often have faces wound both ways.
    let shade = -1;
    let ready = 0;
    for (let y = firstY; y <= lastY; y++) {
      const cy = y + 0.5;
      let from = firstX, to = lastX;
      const e0 = b0 * cy + c0, e1 = b1 * cy + c1, e2 = b2 * cy + c2;
      if (a0 > 0) from = Math.max(from, Math.ceil(-e0 / a0 - 0.5)); else if (a0 < 0) to = Math.min(to, last(-e0 / a0 - 0.5)); else if (e0 < 0 || (e0 === 0 && seeThrough && b0 < 0)) continue;
      if (a1 > 0) from = Math.max(from, Math.ceil(-e1 / a1 - 0.5)); else if (a1 < 0) to = Math.min(to, last(-e1 / a1 - 0.5)); else if (e1 < 0 || (e1 === 0 && seeThrough && b1 < 0)) continue;
      if (a2 > 0) from = Math.max(from, Math.ceil(-e2 / a2 - 0.5)); else if (a2 < 0) to = Math.min(to, last(-e2 / a2 - 0.5)); else if (e2 < 0 || (e2 === 0 && seeThrough && b2 < 0)) continue;
      if (from > to) continue;
      picture.drawn += to - from + 1;
      let z = z0 + (from + 0.5 - x0) * zx + (cy - y0) * zy + lift;
      for (let x = from, at = y * w + from; x <= to; x++, at++, z += zx) {
        if (!(z >= depths[at])) continue;
        if (shade < 0) {
          // The slopes of the depth are the face's direction already: (-zx, -zy, 1).
          shade = dark + lit * Math.max(0, (lz - zx * lx - zy * ly) / Math.sqrt(zx * zx + zy * zy + 1));
          if (flat) ready = pack((cr * matt + sheen) * shade + gr, (cg * matt + sheen) * shade + gg, (cb * matt + sheen) * shade + gb);
        }
        if (flat) {
          if (seeThrough) colours[at] = over(ready, flatAlpha, colours[at]);
          else { colours[at] = ready | 0xff000000; depths[at] = z; }
          continue;
        }
        const px = x + 0.5 - x0, py = cy - y0;
        const kb = (px * dy2 - py * dx2) / area, kc = (py * dx1 - px * dy1) / area, ka = 1 - kb - kc;
        let r = cr, g = cg, b = cb, a = flatAlpha;
        if (texture) {
          sample(texture, uvs[ia * 2] * ka + uvs[ib * 2] * kb + uvs[ic * 2] * kc, uvs[ia * 2 + 1] * ka + uvs[ib * 2 + 1] * kb + uvs[ic * 2 + 1] * kc, texel);
          r *= texel[0] / 255; g *= texel[1] / 255; b *= texel[2] / 255; a *= texel[3] / 255;
        }
        if (tints) {
          r *= (tints[ia * 4] * ka + tints[ib * 4] * kb + tints[ic * 4] * kc) / 255;
          g *= (tints[ia * 4 + 1] * ka + tints[ib * 4 + 1] * kb + tints[ic * 4 + 1] * kc) / 255;
          b *= (tints[ia * 4 + 2] * ka + tints[ib * 4 + 2] * kb + tints[ic * 4 + 2] * kc) / 255;
          a *= (tints[ia * 4 + 3] * ka + tints[ib * 4 + 3] * kb + tints[ic * 4 + 3] * kc) / 255;
        }
        if (cut !== undefined && cut > 0) {
          if (a < cut) continue;
        } else if (pass !== 'all') {
          if (a <= NOTHING || (solidOnly ? a < SOLID : a >= SOLID)) continue;
        }
        r = (r * matt + sheen) * shade; g = (g * matt + sheen) * shade; b = (b * matt + sheen) * shade;
        if (glowTexture) {
          sample(glowTexture, glowUvs[ia * 2] * ka + glowUvs[ib * 2] * kb + glowUvs[ic * 2] * kc, glowUvs[ia * 2 + 1] * ka + glowUvs[ib * 2 + 1] * kb + glowUvs[ic * 2 + 1] * kc, texel);
          r += (gr * texel[0]) / 255; g += (gg * texel[1]) / 255; b += (gb * texel[2]) / 255;
        } else {
          r += gr; g += gg; b += gb;
        }
        if (seeThrough) colours[at] = over(pack(r, g, b), a, colours[at]);
        else { colours[at] = pack(r, g, b) | 0xff000000; depths[at] = z; }
      }
    }
    if (picture.drawn > MAX_DRAWN_POINTS) throw new Error('too many large faces on top of each other. Use a simpler version of the model');
  }
}
const pack = (r, g, b) => (r > 255 ? 255 : r) | ((g > 255 ? 255 : g) << 8) | ((b > 255 ? 255 : b) << 16);
/** A see-through colour over the colour behind it, which may be see-through or nothing itself. */
function over(top, topAlpha, behind) {
  const a = topAlpha / 255;
  const rest = ((behind >>> 24) / 255) * (1 - a);
  const sum = a + rest;
  const mix = (shift) => (((top >>> shift) & 255) * a + ((behind >>> shift) & 255) * rest) / sum;
  return (pack(mix(0), mix(8), mix(16)) | (Math.round(sum * 255) << 24)) >>> 0;
}

// ---- Textures

const WRAP_CLAMP = 33071;
const WRAP_MIRROR = 33648;

/** A texture's colour at a place, between its four nearest points. See-through points count for less. */
function sample({ data, w, h, wrapU, wrapV, see }, u, v, out) {
  u = wrapped(u, wrapU) * w - 0.5;
  v = wrapped(v, wrapV) * h - 0.5;
  let x = Math.floor(u), y = Math.floor(v);
  const fx = u - x, fy = v - y;
  let x1 = x + 1, y1 = y + 1;
  if (x < 0) x = wrapU === WRAP_CLAMP ? 0 : w - 1;
  if (y < 0) y = wrapV === WRAP_CLAMP ? 0 : h - 1;
  if (x1 >= w) x1 = wrapU === WRAP_CLAMP ? w - 1 : 0;
  if (y1 >= h) y1 = wrapV === WRAP_CLAMP ? h - 1 : 0;
  const a = data[y * w + x], b = data[y * w + x1], c = data[y1 * w + x], d = data[y1 * w + x1];
  let ka = (1 - fx) * (1 - fy), kb = fx * (1 - fy), kc = (1 - fx) * fy, kd = fx * fy;
  if (see) {
    ka *= a >>> 24; kb *= b >>> 24; kc *= c >>> 24; kd *= d >>> 24;
    const sum = ka + kb + kc + kd;
    out[3] = sum;
    if (!(sum > 0)) { out[3] = 0; return; }
    ka /= sum; kb /= sum; kc /= sum; kd /= sum;
  } else {
    out[3] = 255;
  }
  out[0] = (a & 255) * ka + (b & 255) * kb + (c & 255) * kc + (d & 255) * kd;
  out[1] = ((a >>> 8) & 255) * ka + ((b >>> 8) & 255) * kb + ((c >>> 8) & 255) * kc + ((d >>> 8) & 255) * kd;
  out[2] = ((a >>> 16) & 255) * ka + ((b >>> 16) & 255) * kb + ((c >>> 16) & 255) * kc + ((d >>> 16) & 255) * kd;
}
function wrapped(n, wrap) {
  if (!(n > -1e6 && n < 1e6)) return 0;
  if (wrap === WRAP_CLAMP) return n < 0 ? 0 : n > 1 ? 1 : n;
  const part = n - Math.floor(n);
  return wrap === WRAP_MIRROR && Math.floor(n) & 1 ? 1 - part : part;
}

/**
 * Reads textures when a part needs them, no larger than the picture can show, and lets each go after
 * the last part that uses it. One that is missing or can't be read gives null: that part keeps its
 * material's plain colour.
 */
function textureStore(model) {
  const uses = new Map(); // image -> parts still to come that use it
  const each = (material) => [material.texture, material.glowTexture].filter(Boolean).map((t) => t.image);
  for (const part of model.parts) for (const image of each(part.material)) uses.set(image, (uses.get(image) ?? 0) + 1);
  const kept = new Map(); // image -> { side, promise }
  const failed = new Set();
  const store = {
    get wanted() { return uses.size + model.noTexture.size; },
    get missing() { return failed.size + model.noTexture.size; },
    async get(texture, widthsPerPoint) {
      if (!texture || failed.has(texture.image)) return null;
      const { width, height, see } = texture.image;
      // Halves only, and at most the first at or above one texture point to a point of the picture.
      let half = 1;
      while (half < 64 && Math.sqrt(width * height) * widthsPerPoint >= half * 2) half *= 2;
      const had = kept.get(texture.image);
      if (!had || had.half > half) {
        kept.set(texture.image, { half, pixels: await texturePixels(texture.image, Math.max(1, Math.round(width / half)), Math.max(1, Math.round(height / half)), texture.see).catch(() => null) });
      }
      const { pixels } = kept.get(texture.image);
      if (!pixels) {
        failed.add(texture.image);
        return null;
      }
      return { ...pixels, wrapU: texture.wrapU, wrapV: texture.wrapV, see: see && texture.see };
    },
    done(material) {
      for (const image of each(material)) {
        uses.set(image, uses.get(image) - 1);
        if (uses.get(image) <= 0) kept.delete(image);
      }
    },
  };
  return store;
}

async function texturePixels({ bytes, mime, see }, w, h, seen) {
  tell('textures', bytes.length);
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }), { resizeWidth: w, resizeHeight: h, resizeQuality: 'medium', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  // A canvas loses the colour of see-through points. A solid material shows those points all the same.
  if (see && !seen && self.VideoFrame) {
    const data = await rawPixels(bitmap, w, h);
    if (data) return { data, w, h };
  }
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { data: new Uint32Array(g.getImageData(0, 0, w, h).data.buffer), w, h };
}

/** A bitmap's points with their colours as they are in the file, or null if it can't give them. */
async function rawPixels(bitmap, w, h) {
  const frame = new VideoFrame(bitmap, { timestamp: 0 });
  try {
    const { format } = frame;
    if (!/^(RGB|BGR)[AX]$/.test(format)) return null;
    const data = new Uint32Array(w * h);
    await frame.copyTo(data, { layout: [{ offset: 0, stride: w * 4 }] });
    if (format[0] === 'B') for (let i = 0; i < data.length; i++) data[i] = (data[i] & 0xff00ff00) | ((data[i] & 255) << 16) | ((data[i] >>> 16) & 255);
    return data;
  } finally {
    frame.close();
  }
}

// ---- Reading. Each reader gives { parts, coloured, tinted, noTexture }. A part is one shape in one
// material, at one or more places (`worlds`). Its data is read only when it is drawn, and then let go.

function readModel(bytes, type) {
  if (type === 'glb') return readGltf(...glbChunks(bytes));
  if (type === 'gltf') return readGltf(parseJson(new TextDecoder().decode(bytes)), null);
  if (type === 'obj') return oneShape(readObj(new TextDecoder().decode(bytes)));
  if (type === 'stl') return oneShape(readStl(bytes));
  throw new Error(`not a model type the deck reads: ${type}`);
}

function parseJson(text) {
  let json = null;
  try {
    json = JSON.parse(text);
  } catch { /* said below */ }
  if (json === null || typeof json !== 'object') throw new Error('not a valid glTF file: export it again');
  return json;
}

/** The two parts of a GLB: its description, and the data as bytes. */
function glbChunks(buffer) {
  const data = new DataView(buffer);
  if (buffer.byteLength < 20 || data.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB file: export it again as binary glTF (.glb)');
  if (data.getUint32(4, true) !== 2) throw new Error('an old GLB version: export it again as glTF 2.0');
  let json = null;
  let bin = null;
  for (let at = 12; at + 8 <= buffer.byteLength;) {
    const length = data.getUint32(at, true);
    const kind = data.getUint32(at + 4, true);
    if (at + 8 + length > buffer.byteLength) throw new Error(DAMAGED);
    const body = new Uint8Array(buffer, at + 8, length);
    if (kind === 0x4e4f534a && !json) {
      if (length > MAX_JSON_BYTES) throw new Error(UNREADABLE);
      json = parseJson(new TextDecoder().decode(body));
    } else if (kind === 0x004e4942 && !bin) bin = body;
    at += 8 + length;
  }
  if (!json) throw new Error('not a valid GLB file: export it again');
  return [json, bin];
}

/** An OBJ or STL model: one shape without a material, with a colour at each point if it has them. */
function oneShape({ positions, indices, tints = null }) {
  if (!indices.length) throw new Error('no triangles found in the model');
  const shape = { positions: { data: positions, step: 3, first: 0, count: positions.length / 3, scale: 1 }, indices, count: indices.length, uvs: null, glowUvs: null, tints, varied: Boolean(tints) && differ(tints) };
  const part = { worlds: [IDENTITY], triangles: indices.length / 3, material: materialFrom(undefined), bounds: () => boundsOf(shape.positions), load: () => shape };
  return { parts: [part], coloured: shape.varied, tinted: false, noTexture: new Set() };
}
/** Whether the points' colours are more than one grey for all. */
function differ(tints) {
  if (tints[0] !== tints[1] || tints[1] !== tints[2]) return true;
  for (let i = 4; i < tints.length; i += 4) if (tints[i] !== tints[0] || tints[i + 1] !== tints[1] || tints[i + 2] !== tints[2]) return true;
  return false;
}
function boundsOf({ data, step, first, count, scale }) {
  const [min, max] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  for (let p = 0, at = first; p < count; p++, at += step) {
    for (let k = 0; k < 3; k++) {
      const n = data[at + k] * scale;
      if (n < min[k]) min[k] = n;
      if (n > max[k]) max[k] = n;
    }
  }
  return { min, max };
}

const GLTF_ARRAYS = { 5120: [Int8Array, 127], 5121: [Uint8Array, 255], 5122: [Int16Array, 32767], 5123: [Uint16Array, 65535], 5125: [Uint32Array, 4294967295], 5126: [Float32Array, 1] };
const GLTF_SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const isCount = (n, most) => Number.isInteger(n) && n >= 0 && n <= most;
const list = (value) => (Array.isArray(value) ? value : []);
const numbers = (value, length, otherwise) => (Array.isArray(value) && value.length === length && value.every(Number.isFinite) ? value : otherwise);

function readGltf(json, bin) {
  const unknown = list(json.extensionsRequired).find((e) => /draco|meshopt|compress/i.test(e) && !['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_meshopt_compression'].includes(e));
  if (unknown) throw new Error(`the deck can't read this kind of compression (${unknown}): export it again without compression`);
  const buffers = list(json.buffers).map((b, index) => {
    if (b?.uri === undefined) return index === 0 ? bin : null;
    const data = /^data:[^,]{0,200};base64,/.exec(b.uri);
    if (!data) throw new Error('the model uses separate files: export it as one .glb file');
    return fromBase64(b.uri.slice(data[0].length));
  });
  // A stretch of the file's data, checked against what is there.
  const stretch = (buffer, from = 0, length = 0) => {
    const bytes = buffers[buffer];
    if (!bytes || !isCount(from, bytes.length) || !isCount(length, bytes.length - from)) throw new Error(DAMAGED);
    return bytes.subarray(from, from + length);
  };

  // Meshopt packs whole stretches, which several parts can share: each is kept until its last part.
  const unpacked = new Map();
  const lastUse = new Map(); // bufferView -> the last part that reads it
  const sizes = new Map();
  let unpackedBytes = 0;
  const meshopt = (view) => view?.extensions?.EXT_meshopt_compression ?? view?.extensions?.KHR_meshopt_compression;
  const viewBytes = (index) => {
    const view = json.bufferViews?.[index];
    const packed = meshopt(view);
    if (!packed) return stretch(view?.buffer, view?.byteOffset, view?.byteLength);
    if (!unpacked.has(index)) {
      const { count, byteStride, mode, filter = 'NONE' } = packed;
      if (!isCount(count, MAX_TRIANGLES * 3) || !isCount(byteStride, 256) || !byteStride || (mode === 'ATTRIBUTES' && byteStride % 4)) throw new Error(DAMAGED);
      if (!sizes.has(index)) {
        sizes.set(index, count * byteStride);
        unpackedBytes += count * byteStride;
        if (unpackedBytes > MAX_UNPACKED_BYTES) throw new Error('too detailed: it gets too large once unpacked. Use a lighter version of the model');
      }
      unpacked.set(index, unpackMeshopt(stretch(packed.buffer, packed.byteOffset, packed.byteLength), count, byteStride, mode, filter));
    }
    return unpacked.get(index);
  };

  const accessorOf = (index, sizesAllowed, most) => {
    const a = json.accessors?.[index];
    const size = GLTF_SIZES[a?.type];
    if (!a || a.sparse || !GLTF_ARRAYS[a.componentType] || !sizesAllowed.includes(size)) throw new Error(UNREADABLE);
    if (!isCount(a.count, Infinity)) throw new Error(DAMAGED);
    if (a.count > most) throw new Error(most === MAX_VERTICES ? TOO_MANY_VERTICES : tooDetailed(Math.floor(a.count / 3)).message);
    return { a, size };
  };
  /** An accessor's numbers where they lie: number k of point p is data[first + p * step + k] * scale. */
  const read = (index, sizesAllowed, most = MAX_VERTICES) => {
    const { a, size } = accessorOf(index, sizesAllowed, most);
    if (a.bufferView === undefined) throw new Error(UNREADABLE);
    const [Kind, top] = GLTF_ARRAYS[a.componentType];
    const each = Kind.BYTES_PER_ELEMENT;
    const view = json.bufferViews?.[a.bufferView];
    const bytes = viewBytes(a.bufferView);
    const packed = meshopt(view);
    const stride = view.byteStride || (packed?.mode === 'ATTRIBUTES' ? packed.byteStride : each * size);
    const start = a.byteOffset ?? 0;
    const fits = isCount(start, bytes.length) && isCount(stride, 4096) && stride >= each * size
      && (a.count === 0 || start + (a.count - 1) * stride + each * size <= bytes.length);
    if (!fits) throw new Error(DAMAGED);
    const scale = a.normalized && Kind !== Float32Array ? 1 / top : 1;
    const from = bytes.byteOffset + start;
    if (from % each === 0 && stride % each === 0) {
      const length = a.count ? ((a.count - 1) * stride) / each + size : 0;
      return { data: new Kind(bytes.buffer, from, length), step: stride / each, first: 0, count: a.count, size, scale };
    }
    // Not laid out as glTF asks: moved into place first.
    const copy = new Uint8Array(a.count * size * each);
    for (let p = 0; p < a.count; p++) copy.set(bytes.subarray(start + p * stride, start + p * stride + size * each), p * size * each);
    return { data: new Kind(copy.buffer), step: size, first: 0, count: a.count, size, scale };
  };

  const looks = materialReader(json, viewBytes);
  const parts = new Map(); // mesh/primitive -> part
  // Nodes can share children, so a small file could make the walk below go on for ever: it stops
  // after MAX_NODE_VISITS nodes.
  let [visits, places, triangles, vertices] = [0, 0, 0, 0];
  const visit = (index, parent, depth) => {
    const node = json.nodes?.[index];
    if (!node || depth > 64) return;
    visits += 1;
    if (visits > MAX_NODE_VISITS) throw new Error(`too many parts: more than ${grouped(MAX_NODE_VISITS)} in the scene. Export it again with fewer`);
    const world = multiply(parent, nodeMatrix(node));
    list(json.meshes?.[node.mesh]?.primitives).forEach((primitive, at) => {
      if ((primitive?.mode ?? 4) !== 4 || primitive.attributes?.POSITION === undefined) return;
      const points = accessorOf(primitive.attributes.POSITION, [3], MAX_VERTICES).a.count;
      const corners = primitive.indices === undefined ? points : accessorOf(primitive.indices, [1], Infinity).a.count;
      if (corners < 3) return;
      places += 1;
      triangles += Math.floor(corners / 3);
      vertices += points;
      if (places > MAX_PARTS) throw new Error(`too many parts: more than ${grouped(MAX_PARTS)}. Export it again with fewer`);
      if (triangles > MAX_TRIANGLES) throw tooDetailed(triangles);
      if (vertices > MAX_VERTICES) throw new Error(TOO_MANY_VERTICES);
      const key = `${node.mesh}/${at}`;
      if (!parts.has(key)) parts.set(key, { primitive, worlds: [], triangles: Math.floor(corners / 3), material: looks.material(primitive.material) });
      parts.get(key).worlds.push(world);
    });
    for (const child of list(node.children)) visit(child, world, depth + 1);
  };
  const children = new Set(list(json.nodes).flatMap((n) => list(n?.children)));
  const roots = list(json.scenes?.[json.scene ?? 0]?.nodes ?? list(json.nodes).map((_, i) => i).filter((i) => !children.has(i)));
  for (const root of roots) visit(root, IDENTITY, 0);

  // Parts with the same texture follow each other, so that few textures are open at a time.
  const all = [...parts.values()].sort((a, b) => (a.material.texture?.image.order ?? -1) - (b.material.texture?.image.order ?? -1));
  const readsOf = ({ primitive }) => [primitive.indices, ...Object.values(primitive.attributes)].map((i) => json.accessors?.[i]?.bufferView).filter((v) => v !== undefined);
  all.forEach((part, at) => { for (const view of readsOf(part)) lastUse.set(view, at); });
  all.forEach((part, at) => {
    const { primitive } = part;
    part.load = async (coloured) => {
      const raw = await readPrimitive(primitive, coloured && part.material, { accessorOf, read, viewBytes });
      for (const view of readsOf(part)) if (lastUse.get(view) === at) unpacked.delete(view);
      return raw;
    };
    part.bounds = async () => {
      const { a } = accessorOf(primitive.attributes.POSITION, [3], MAX_VERTICES);
      const [min, max] = [numbers(a.min, 3), numbers(a.max, 3)];
      if (!min || !max) return boundsOf((await part.load(false)).positions);
      const scale = a.normalized ? 1 / GLTF_ARRAYS[a.componentType][1] : 1;
      return { min: min.map((n) => n * scale), max: max.map((n) => n * scale) };
    };
  });
  const tinted = looks.tinted(all.map((part) => part.material));
  const pointColours = all.some((part) => part.primitive.attributes.COLOR_0 !== undefined);
  return { parts: all, coloured: tinted || pointColours || all.some((part) => part.material.texture || part.material.glowTexture), tinted, noTexture: looks.noTexture };
}

/** One primitive's data, ready to draw. Without a `material` only its shape is read. */
async function readPrimitive(primitive, material, file) {
  const { attributes } = primitive;
  const wanted = { POSITION: attributes.POSITION };
  const uvName = (texture) => (texture && attributes[`TEXCOORD_${texture.set}`] !== undefined ? `TEXCOORD_${texture.set}` : null);
  const [uvs, glowUvs] = [uvName(material?.texture), uvName(material?.glowTexture)];
  for (const name of [uvs, glowUvs, material && attributes.COLOR_0 !== undefined ? 'COLOR_0' : null]) if (name) wanted[name] = attributes[name];
  const draco = primitive.extensions?.KHR_draco_mesh_compression;
  const got = draco ? await unpackDraco(draco, wanted, primitive.indices, file) : readPlain(wanted, primitive.indices, file);
  const count = got.POSITION.count;
  if (Object.keys(wanted).some((name) => got[name].count !== count)) throw new Error(DAMAGED);
  const tints = wanted.COLOR_0 === undefined ? null : pointTints(got.COLOR_0);
  const placed = uvs && placedUvs(got[uvs], material.texture.place);
  const same = glowUvs && glowUvs === uvs && String(material.texture.place) === String(material.glowTexture.place);
  return {
    positions: got.POSITION,
    indices: got.indices,
    count: got.indices.length - (got.indices.length % 3),
    uvs: placed,
    glowUvs: glowUvs && (same ? placed : placedUvs(got[glowUvs], material.glowTexture.place)),
    tints,
    varied: Boolean(tints) && differ(tints),
  };
}
const ATTRIBUTE_SIZES = { P: [3], T: [2], C: [3, 4] }; // by the name's first letter
function readPlain(wanted, indices, { read }) {
  const got = {};
  for (const [name, index] of Object.entries(wanted)) got[name] = read(index, ATTRIBUTE_SIZES[name[0]]);
  if (indices === undefined) {
    got.indices = inOrder(got.POSITION.count);
  } else {
    const order = read(indices, [1], MAX_TRIANGLES * 3);
    if (order.step !== 1 || !/^Uint/.test(order.data.constructor.name)) throw new Error(UNREADABLE);
    got.indices = order.data;
  }
  return got;
}
/** Texture places after the material's own shift, turn and size (KHR_texture_transform). */
function placedUvs({ data, step, first, count, scale }, [a, b, c, d, e, f]) {
  const out = new Float32Array(count * 2);
  for (let p = 0, at = first; p < count; p++, at += step) {
    const [u, v] = [data[at] * scale, data[at + 1] * scale];
    out[p * 2] = a * u + b * v + c;
    out[p * 2 + 1] = d * u + e * v + f;
  }
  return out;
}
/** The points' colours as four bytes each, as a screen shows them. */
function pointTints({ data, step, first, count, scale, size }) {
  const out = new Uint8Array(count * 4);
  for (let p = 0, at = first; p < count; p++, at += step) {
    for (let k = 0; k < 3; k++) out[p * 4 + k] = shown(data[at + k] * scale);
    out[p * 4 + 3] = size === 4 ? Math.max(0, Math.min(1, data[at + 3] * scale)) * 255 : 255;
  }
  return out;
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** A glTF node's matrix, column-major: its own, or made from translation, rotation and scale. */
function nodeMatrix(node) {
  const own = numbers(node.matrix, 16);
  if (own) return own;
  const [tx, ty, tz] = numbers(node.translation, 3, [0, 0, 0]);
  const [x, y, z, w] = numbers(node.rotation, 4, [0, 0, 0, 1]);
  const [sx, sy, sz] = numbers(node.scale, 3, [1, 1, 1]);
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
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function normalize(a) {
  const length = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
}

function fromBase64(text) {
  let binary;
  try {
    binary = atob(text);
  } catch {
    throw new Error(DAMAGED);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// ---- Materials

/** A linear colour value, 0 to 1, as a screen shows it, 0 to 255. */
const shown = (c) => 255 * (c <= 0 ? 0 : c >= 1 ? 1 : c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

const materialFrom = (m, textureOf = () => null) => {
  const base = m?.pbrMetallicRoughness ?? {};
  const old = m?.extensions?.KHR_materials_pbrSpecularGlossiness; // how some older models give colour
  const factor = numbers(base.baseColorFactor ?? old?.diffuseFactor, 4, [1, 1, 1, 1]);
  const strength = m?.extensions?.KHR_materials_emissive_strength?.emissiveStrength;
  const mode = ['MASK', 'BLEND'].includes(m?.alphaMode) ? m.alphaMode : 'OPAQUE';
  const glow = numbers(m?.emissiveFactor, 3, [0, 0, 0]).map((c) => shown(c * (Number.isFinite(strength) ? strength : 1)));
  return {
    mode,
    cut: Number.isFinite(m?.alphaCutoff) ? m.alphaCutoff : 0.5,
    colour: factor.slice(0, 3).map(shown),
    alpha: mode === 'OPAQUE' ? 1 : Math.max(0, Math.min(1, factor[3])),
    glow,
    texture: textureOf(base.baseColorTexture ?? old?.diffuseTexture, mode !== 'OPAQUE'),
    glowTexture: glow.some((c) => c > 0) ? textureOf(m?.emissiveTexture, false) : null,
  };
};

function materialReader(json, viewBytes) {
  const made = new Map();
  const images = new Map();
  const noTexture = new Set(); // textures a used material names but the deck can't read
  let pixels = 0;
  const imageOf = (index) => {
    if (!images.has(index)) images.set(index, readImage(index));
    return images.get(index);
  };
  const readImage = (index) => {
    const image = json.images?.[index];
    if (!image) return null;
    let bytes;
    try {
      if (image.bufferView !== undefined) {
        bytes = viewBytes(image.bufferView);
      } else {
        const data = /^data:[^,]{0,200};base64,/.exec(image.uri);
        if (!data) return null; // a file of its own, which the deck doesn't have
        bytes = fromBase64(image.uri.slice(data[0].length));
      }
    } catch {
      return null;
    }
    const head = imageHeader(bytes);
    if (!head || !(head.width > 0 && head.height > 0) || Math.max(head.width, head.height) > MAX_TEXTURE_SIDE) return null;
    pixels += head.width * head.height;
    return pixels > MAX_TEXTURE_PIXELS ? null : { bytes, order: images.size, ...head };
  };
  const textureOf = (use, see) => {
    if (!use) return null;
    const texture = json.textures?.[use.index];
    const image = imageOf(texture?.extensions?.EXT_texture_webp?.source) ?? imageOf(texture?.source);
    if (!image) {
      noTexture.add(use.index);
      return null;
    }
    const move = use.extensions?.KHR_texture_transform;
    const [ox, oy] = numbers(move?.offset, 2, [0, 0]);
    const [sx, sy] = numbers(move?.scale, 2, [1, 1]);
    const angle = Number.isFinite(move?.rotation) ? move.rotation : 0;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const sampler = json.samplers?.[texture.sampler];
    return {
      image, see, set: move?.texCoord ?? use.texCoord ?? 0, wrapU: sampler?.wrapS, wrapV: sampler?.wrapT,
      place: [cos * sx, sin * sy, ox, -sin * sx, cos * sy, oy],
    };
  };
  return {
    noTexture,
    material: (index) => {
      if (!made.has(index)) made.set(index, materialFrom(json.materials?.[index], textureOf));
      return made.get(index);
    },
    /** Whether the materials' plain colours say something: one that is not grey, or different greys. Glass over a grey hull does not. */
    tinted: (used) => {
      const solid = used.filter((m) => m.mode !== 'BLEND');
      const plain = new Set((solid.length ? solid : used).map((m) => [...m.colour, ...m.glow].map(Math.round).join()));
      return plain.size > 1 || [...plain].some((c) => { const [r, g, b, x, y, z] = c.split(','); return r !== g || g !== b || x !== y || y !== z; });
    },
  };
}

/** What an image's first bytes say: its type, size, and whether it may be see-through. Null if it is no PNG, JPG or WebP. */
function imageHeader(bytes) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (at, length) => String.fromCharCode(...bytes.subarray(at, at + length));
  if (bytes.length < 30) return null;
  if (text(1, 3) === 'PNG') return { mime: 'image/png', width: data.getUint32(16), height: data.getUint32(20), see: bytes[25] !== 0 && bytes[25] !== 2 };
  if (text(0, 4) === 'RIFF' && text(8, 4) === 'WEBP') {
    const kind = text(12, 4);
    const three = (at) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
    if (kind === 'VP8X') return { mime: 'image/webp', width: 1 + three(24), height: 1 + three(27), see: Boolean(bytes[20] & 16) };
    if (kind === 'VP8 ') return { mime: 'image/webp', width: data.getUint16(26, true) & 0x3fff, height: data.getUint16(28, true) & 0x3fff, see: false };
    if (kind !== 'VP8L') return null;
    const bits = data.getUint32(21, true);
    return { mime: 'image/webp', width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff), see: Boolean((bits >>> 28) & 1) };
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const kind = bytes[at + 1];
    if (kind === 0xff) { at += 1; continue; }
    if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) return { mime: 'image/jpeg', width: data.getUint16(at + 7), height: data.getUint16(at + 5), see: false };
    at += 2 + data.getUint16(at + 2);
  }
  return null;
}

// ---- Unpacking. The decoders load only for a model that needs them.

function unpackMeshopt(source, count, stride, mode, filter) {
  if (!self.MeshoptDecoder) importScripts('vendor/meshopt_decoder.js');
  tell('unpacking', count);
  rest();
  const out = new Uint8Array(count * stride);
  try {
    MeshoptDecoder.decodeGltfBuffer(out, count, stride, source, mode, filter);
  } catch (error) {
    if (error instanceof RangeError) throw error;
    throw new Error(DAMAGED);
  }
  return out;
}

let draco = null;
// Draco's own memory grows in steps, each with a full copy. Asked for at once, it needs half as much
// at the peak. This is about what it takes for each triangle and each point.
const DRACO_BYTES = 120;
const DRACO_KEEP = 128 * 1024 * 1024; // a larger memory is let go after use
async function unpackDraco({ bufferView, attributes }, wanted, indices, { accessorOf, viewBytes }) {
  if (!self.DracoDecoderModule) importScripts('vendor/draco_decoder_gltf.js');
  const source = viewBytes(bufferView);
  const corners = indices === undefined ? null : accessorOf(indices, [1], MAX_TRIANGLES * 3).a.count;
  const points = accessorOf(wanted.POSITION, [3], MAX_VERTICES).a.count;
  tell('unpacking', source.length, (corners ?? 0) / 3);
  rest();
  draco ??= await DracoDecoderModule({ print() {}, printErr() {} });
  const d = draco;
  const got = {};
  try {
    const room = d._malloc(Math.min(2_000_000_000, ((corners ?? 0) / 3 + points) * DRACO_BYTES));
    if (room) d._free(room);
    const mesh = new d.Mesh();
    const decoder = new d.Decoder();
    decoder.SkipAttributeTransform(d.NORMAL); // the deck lights faces by their shape
    if (source.length < 8 || decoder.GetEncodedGeometryType(source) !== d.TRIANGULAR_MESH) throw new Error(DAMAGED);
    const status = decoder.DecodeArrayToMesh(new Int8Array(source.buffer, source.byteOffset, source.length), source.length, mesh);
    if (!status.ok() || !mesh.ptr) throw new Error(DAMAGED);
    const [faces, count] = [mesh.num_faces(), mesh.num_points()];
    if (count !== points || (corners !== null && faces * 3 !== corners)) throw new Error(DAMAGED);
    const taken = {};
    for (const name of Object.keys(wanted)) taken[name] = decoder.GetAttributeByUniqueId(mesh, attributes?.[name] ?? -1);
    const out = (bytes, fill) => {
      const at = d._malloc(bytes);
      if (!at) throw new RangeError('no memory');
      fill(at);
      const copy = d.HEAPU8.buffer.slice(at, at + bytes);
      d._free(at);
      return copy;
    };
    const kinds = { 5120: d.DT_INT8, 5121: d.DT_UINT8, 5122: d.DT_INT16, 5123: d.DT_UINT16, 5125: d.DT_UINT32, 5126: d.DT_FLOAT32 };
    for (const [name, index] of Object.entries(wanted)) {
      const { a, size } = accessorOf(index, ATTRIBUTE_SIZES[name[0]], MAX_VERTICES);
      const attribute = taken[name];
      if (!attribute?.ptr || attribute.num_components() !== size) throw new Error(DAMAGED);
      const [Kind, top] = GLTF_ARRAYS[a.componentType];
      const bytes = count * size * Kind.BYTES_PER_ELEMENT;
      const data = new Kind(out(bytes, (at) => decoder.GetAttributeDataArrayForAllPoints(mesh, attribute, kinds[a.componentType], bytes, at)));
      got[name] = { data, step: size, first: 0, count, size, scale: a.normalized && Kind !== Float32Array ? 1 / top : 1 };
    }
    // The decoder's own workings are the larger part of its memory, so they go before the faces come out.
    d.destroy(decoder);
    const reader = new d.Decoder();
    got.indices = new Uint32Array(out(faces * 12, (at) => reader.GetTrianglesUInt32Array(mesh, faces * 12, at)));
    d.destroy(reader);
    d.destroy(mesh);
  } catch (error) {
    draco = null; // after a failure its memory can't be trusted
    if (error instanceof Error && error.message === DAMAGED) throw error;
    if (error instanceof RangeError || d.HEAPU8.length > 1_500_000_000) throw new RangeError('no memory');
    throw new Error(DAMAGED);
  }
  if (d.HEAPU8.length > DRACO_KEEP) draco = null;
  return got;
}

// ---- OBJ and STL

/** A list of numbers that grows, without the weight of an ordinary array. */
function growing(Kind, length = 3 * 4096) {
  let data = new Kind(length);
  let n = 0;
  return {
    add(value) {
      if (n === data.length) {
        const larger = new Kind(data.length * 2);
        larger.set(data);
        data = larger;
      }
      data[n++] = value;
    },
    get length() { return n; },
    done: () => data.slice(0, n),
  };
}

function readObj(text) {
  const positions = growing(Float32Array);
  const indices = growing(Uint32Array);
  const tints = growing(Uint8Array); // "v x y z r g b", as some programs write a colour for each point
  for (let at = 0; at < text.length;) {
    let end = text.indexOf('\n', at);
    if (end < 0) end = text.length;
    const line = text.slice(at, end).trim();
    at = end + 1;
    if (!/^[vf]\s/.test(line)) continue;
    const parts = line.split(/\s+/);
    if (parts[0] === 'v') {
      for (const n of [parts[1], parts[2], parts[3]]) {
        if (!Number.isFinite(Number(n ?? NaN))) throw new Error('not a valid OBJ file: a vertex is not a number');
        positions.add(Number(n));
      }
      if (positions.length > MAX_VERTICES * 3) throw new Error(TOO_MANY_VERTICES);
      if (parts.length >= 7) {
        for (let k = 4; k < 7; k++) tints.add(Math.max(0, Math.min(1, Number(parts[k]) || 0)) * 255);
        tints.add(255);
      }
    } else {
      const count = positions.length / 3;
      const corners = parts.slice(1).map((p) => {
        const i = parseInt(p, 10);
        return i < 0 ? count + i : i - 1;
      });
      if (corners.some((i) => !(i >= 0 && i < count))) throw new Error('not a valid OBJ file: a face points at a missing vertex');
      for (let k = 1; k + 1 < corners.length; k++) {
        indices.add(corners[0]); indices.add(corners[k]); indices.add(corners[k + 1]);
      }
      if (indices.length / 3 > MAX_TRIANGLES) throw tooDetailed(indices.length / 3);
    }
  }
  const all = tints.length / 4 === positions.length / 3 && tints.length;
  return { positions: positions.done(), indices: indices.done(), tints: all ? tints.done() : null };
}

function readStl(buffer) {
  const data = new DataView(buffer);
  const count = buffer.byteLength >= 84 ? data.getUint32(80, true) : -1;
  if (count >= 0 && buffer.byteLength === 84 + count * 50) {
    if (count > MAX_TRIANGLES) throw tooDetailed(count);
    const positions = new Float32Array(count * 9);
    for (let t = 0; t < count; t++) {
      for (let k = 0; k < 9; k++) positions[t * 9 + k] = data.getFloat32(84 + t * 50 + 12 + k * 4, true);
    }
    return { positions, indices: inOrder(count * 3) };
  }
  const positions = growing(Float32Array);
  for (const [, x, y, z] of new TextDecoder().decode(buffer).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) {
    for (const n of [x, y, z]) {
      if (!Number.isFinite(Number(n))) throw new Error('not a valid STL file: export it again');
      positions.add(Number(n));
    }
    if (positions.length > MAX_TRIANGLES * 9) throw tooDetailed(positions.length / 9);
  }
  if (!positions.length || positions.length % 9) throw new Error('not a valid STL file: export it again');
  return { positions: positions.done(), indices: inOrder(positions.length / 3) };
}
const inOrder = (length) => {
  const out = new Uint32Array(length);
  for (let i = 0; i < length; i++) out[i] = i;
  return out;
};
