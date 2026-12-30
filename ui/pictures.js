'use strict';

// Pictures drawn in a vector editor, saved in ui/pictures/. Each file replaces the drawing of the
// same name in art.js. A missing or broken file keeps the art.js drawing.
//
// The player's own art (Settings > Art, read by user_art.rs) goes through the same cleaning, on top:
// any of their files that can't be used keeps the deck's own picture or background. They can also
// use PNG, JPG or WebP images and 3D models (drawn once, see models.js), and pictures for one ship each.
const PICTURE_FILES = {
  onfoot: [FIGURES, 'OnFoot'],
  eva: [FIGURES, 'Eva'],
  spaceship: [VEHICLES, 'spaceship'],
  ground: [VEHICLES, 'ground'],
  gravlev: [VEHICLES, 'gravlev'],
  boat: [VEHICLES, 'boat'],
};
// Shapes count only on these layers; style.css shades each by its layer's name. Anything else in
// the file (a reference image, text, scripts, links, the editor's colours) is left out.
const PICTURE_LAYERS = ['far', 'near', 'glass', 'detail'];
const PICTURE_TAGS = new Set(['g', 'path', 'circle', 'ellipse', 'rect', 'polygon', 'polyline', 'line']);
const PICTURE_ATTRIBUTES = new Set(['d', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height',
  'points', 'x1', 'y1', 'x2', 'y2', 'transform']);
// More shapes than this would slow every redraw of the picture.
const PICTURE_MAX_SHAPES = 2000;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const INKSCAPE_NAMESPACE = 'http://www.inkscape.org/namespaces/inkscape';

/** A layer is a group whose Inkscape label, id or class is one of the layer names. */
const pictureLayer = (group) => [group.getAttributeNS(INKSCAPE_NAMESPACE, 'label'), group.id, ...group.classList]
  .find((name) => PICTURE_LAYERS.includes(name));

/** Returns the file's shapes as markup for the deck, centred on the middle of its viewBox. */
function cleanPicture(text) {
  const root = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
  if (root.getElementsByTagName('parsererror').length || root.localName === 'parsererror') {
    throw new Error('not valid SVG: save it again from your drawing program, as plain or Inkscape SVG');
  }
  if (root.namespaceURI !== SVG_NAMESPACE || root.localName !== 'svg') throw new Error('not an SVG file');
  let count = 0;
  const copy = (node, layer) => [...node.children].map((child) => {
    if (child.namespaceURI !== SVG_NAMESPACE || !PICTURE_TAGS.has(child.localName)) return '';
    const own = child.localName === 'g' ? pictureLayer(child) ?? layer : layer;
    const inner = child.localName === 'g' ? copy(child, own) : '';
    if (!own || (child.localName === 'g' && !inner)) return '';
    const attributes = [...child.attributes]
      .filter((a) => !a.namespaceURI && PICTURE_ATTRIBUTES.has(a.name))
      .map((a) => ` ${a.name}="${a.value.replace(/[&<"]/g, (c) => `&#${c.charCodeAt(0)};`)}"`)
      .join('');
    if (child.localName === 'g') return `<g${attributes}>${inner}</g>`;
    count += 1;
    return `<${child.localName} class="${own}"${attributes}/>`;
  }).join('');
  const shapes = copy(root, undefined);
  if (!count) throw new Error(`no shapes on the layers ${PICTURE_LAYERS.join(', ')}`);
  if (count > PICTURE_MAX_SHAPES) throw new Error(`too detailed: ${count} shapes, the most is ${PICTURE_MAX_SHAPES}`);
  const box = (root.getAttribute('viewBox') ?? `0 0 ${parseFloat(root.getAttribute('width'))} ${parseFloat(root.getAttribute('height'))}`)
    .trim().split(/[\s,]+/).map(Number);
  if (box.length !== 4 || box.some((n) => !Number.isFinite(n))) throw new Error('no viewBox: the page size is missing');
  cleanPicture.count = count;
  return `<g transform="translate(${-(box[0] + box[2] / 2)} ${-(box[1] + box[3] / 2)})">${shapes}</g>`;
}

const picturesLoaded = Promise.all(Object.entries(PICTURE_FILES).map(async ([name, [set, key]]) => {
  try {
    const response = await fetch(`pictures/${name}.svg`);
    // A missing file can come back as the start page, so only an SVG answer counts.
    if (!response.ok || !response.headers.get('content-type')?.includes('svg')) return;
    set[key] = cleanPicture(await response.text());
  } catch (error) {
    console.warn(`pictures/${name}.svg is not used: ${error.message}`);
  }
}));

// The player's own art. Each load starts again from the deck's own pictures and backgrounds, so a
// file that was removed or broke since the last load falls back too.
const builtInPictures = picturesLoaded.then(() => Object.fromEntries(
  Object.entries(PICTURE_FILES).map(([name, [set, key]]) => [name, set[key]])));
// Each background is a CSS variable that style.css falls back from to the deck's own scene.
const backgroundProperty = (name) => `--scene-${name}`;
const USER_BACKGROUNDS = ['flight', 'onfoot', 'eva', 'mining'];

// ---- Backgrounds in the theme's colours. The deck's own scenes were drawn in the blue theme's
// colours; each theme's --scene-hue, --scene-chroma and --scene-light (style.css) turn every colour
// of a scene in OKLCH, so the scene keeps its light and its shapes. Only drawings can follow: the
// #rgb and #rrggbb colours in their fills, strokes and gradient stops change. The player's own
// drawings follow only if Settings > General asks; their PNG, JPG and WebP images never do.
const BUILT_IN_SCENES = Object.fromEntries(USER_BACKGROUNDS.map((name) => [name,
  fetch(`scenes/${name}.svg`).then((response) => (response.ok ? response.text() : null)).catch(() => null)]));
const userScenes = new Map(); // name -> { url, svg }: the player's background, svg its text if a drawing
const tintedScenes = new Map(); // "own|name|tint" -> the tinted drawing as a data URL
let sceneTint = null; // "hue chroma light", or null for the colours as drawn
let tintOwnScenes = false;

const linear = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const gamma = (c) => Math.round(255 * Math.min(1, Math.max(0, c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)));
/** One colour, "#rrggbb" or "#rgb", turned by the tint: [hue in degrees, chroma and light factors]. */
function tintColour(hex, [hue, chroma, light]) {
  const h = hex.length === 4 ? [...hex.slice(1)].map((d) => d + d).join('') : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => linear(parseInt(h.slice(i, i + 2), 16)));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = (0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s) * light;
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const C = Math.hypot(A, B) * chroma;
  const angle = Math.atan2(B, A) + (hue * Math.PI) / 180;
  const [a, bb] = [C * Math.cos(angle), C * Math.sin(angle)];
  const l2 = (L + 0.3963377774 * a + 0.2158037573 * bb) ** 3;
  const m2 = (L - 0.1055613458 * a - 0.0638541728 * bb) ** 3;
  const s2 = (L - 0.0894841775 * a - 1.2914855480 * bb) ** 3;
  return `#${[4.0767416621 * l2 - 3.3077115913 * m2 + 0.2309699292 * s2,
    -1.2684380046 * l2 + 2.6097574011 * m2 - 0.3413193965 * s2,
    -0.0041960863 * l2 - 0.7034186147 * m2 + 1.7076127010 * s2].map((c) => gamma(c).toString(16).padStart(2, '0')).join('')}`;
}
// A colour in a paint attribute or style: fill="#123456", stop-color:#abc. Ids (url(#a)) are left alone.
const PAINT_COLOUR = /((?:fill|stroke|stop-color|flood-color|lighting-color|color)\s*[=:]\s*["']?\s*)(#[0-9a-f]{6}|#[0-9a-f]{3})(?![0-9a-z])/gi;
function tintedScene(key, svg) {
  const cacheKey = `${key}|${sceneTint}`;
  if (!tintedScenes.has(cacheKey)) {
    const tint = sceneTint.split(' ').map(Number);
    const colours = new Map();
    const text = svg.replace(PAINT_COLOUR, (_, before, hex) => {
      if (!colours.has(hex)) colours.set(hex, tintColour(hex, tint));
      return before + colours.get(hex);
    });
    tintedScenes.set(cacheKey, `url("data:image/svg+xml,${encodeURIComponent(text)}")`);
  }
  return tintedScenes.get(cacheKey);
}
/** Sets each background: the player's own (tinted if asked and a drawing), and the deck's own tinted. */
function drawScenes() {
  const style = document.body.style;
  for (const name of USER_BACKGROUNDS) {
    const own = userScenes.get(name);
    if (!own) style.removeProperty(backgroundProperty(name));
    else style.setProperty(backgroundProperty(name), own.svg && tintOwnScenes && sceneTint ? tintedScene(`own|${name}`, own.svg) : `url("${own.url}")`);
    const tint = sceneTint;
    BUILT_IN_SCENES[name].then((svg) => {
      if (tint !== sceneTint) return; // the theme changed again while the file loaded
      if (svg && tint) style.setProperty(`--tinted-${name}`, tintedScene(`deck|${name}`, svg));
      else style.removeProperty(`--tinted-${name}`);
    });
  }
}
/** Called when the theme or Settings change: reads the theme's tint from style.css. */
function tintScenes(own) {
  const css = getComputedStyle(document.documentElement);
  const tint = ['--scene-hue', '--scene-chroma', '--scene-light'].map((property) => parseFloat(css.getPropertyValue(property)));
  const next = tint.some(Number.isNaN) || (tint[0] === 0 && tint[1] === 1 && tint[2] === 1) ? null : tint.join(' ');
  if (next === sceneTint && own === tintOwnScenes) return;
  sceneTint = next;
  tintOwnScenes = own;
  drawScenes();
}
/** A data URL's text, for the player's drawings, which user_art.rs sends as base64. */
function dataUrlText(url) {
  const comma = url.indexOf(',');
  const body = url.slice(comma + 1);
  if (!/;base64$/.test(url.slice(0, comma))) return decodeURIComponent(body);
  return new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)));
}

/** The image's size if the browser can draw it, or null. Some damage only shows when decoding. */
function decodes(url) {
  const image = new Image();
  image.src = url;
  return image.decode().then(() => `${image.naturalWidth} × ${image.naturalHeight}`, () => null);
}

// Each picture's place in the drawing: an image fills the same 200-unit square, centred, as an SVG
// picture's viewBox. The picture's glow (style.css) follows the image's see-through edge, so its
// health colour and hit flash still show.
const imagePicture = (url) => `<image class="image" href="${url}" x="-100" y="-100" width="200" height="200" preserveAspectRatio="xMidYMid meet"/>`;

/** A name loosened for matching, as user_art.rs does: "RSI-Apollo Medivac" is "rsi_apollo_medivac". */
const artKey = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

// Ship pictures (art/ships) load only when the player is in a matching ship: listing them costs
// little, so a folder of hundreds of ships doesn't slow the deck. Each file loads once per art load.
const SHIP_FILES = new Map(); // loosened name -> its files' list lines, in the order to try them
const shipChosen = new Map(); // "class|name" -> the picture's markup, or null while loading or if none works
const fileLoaded = new Map(); // file -> markup, or null if it failed
let artGeneration = 0; // a new art load makes ship loads still running from the last one stale
/** Called after a ship picture loads, so Settings > Art can show its new state. */
let onArtChange = null;

// Models being drawn now, for Settings > Art and the ship view: where the picture will appear (a name
// from PICTURE_FILES, or "class|name" of a ship) -> { file, text, since, at, failed }. A model whose
// finished picture is kept never gets here. One that failed stays until the art loads again.
const modelsUnderWay = new Map();
/** Called with one of those at each step of a drawing, a few times a second at most, and when it fails. */
let onModelStep = null;
/** What to say in the ship view about the picture that would show there, or null. */
function shipModelUnderWay(className, name, kind) {
  const names = `${className}|${name}`;
  if (shipChosen.get(names)) return null;
  return modelsUnderWay.get(names) ?? modelsUnderWay.get(VEHICLES[kind] ? kind : 'spaceship') ?? null;
}

/** The ship's name with the class name's short maker code for its maker, as ship sites write it:
 *  "ANVL F8C Lightning" for ANVL_Lightning_F8C, "Anvil F8C Lightning". */
function codedName(className, name) {
  const code = /^[a-z]{3,4}(?=_)/i.exec(className ?? '')?.[0];
  const model = name?.trim().split(/\s+/).slice(1).join(' ');
  return code && model ? `${code} ${model}` : null;
}
/** The loosened names to try for a ship, longest first: drak_cutlass_black, drake_cutlass_black, drak_cutlass... */
const shipTries = (className, name) => [className, name, codedName(className, name)].filter(Boolean)
  .flatMap((n) => artKey(n).split('_').map((_, i, parts) => parts.slice(0, parts.length - i)))
  .sort((a, b) => b.length - a.length)
  .map((parts) => parts.join('_'));

/**
 * The player's picture for a ship, by its class name (DRAK_Cutlass_Black), its name (Drake Cutlass
 * Black) or that name with the maker's code (codedName): the whole name first, then shorter starts of
 * each (drake_cutlass, drak, drake). The first
 * time a ship is seen this starts loading its picture and returns nothing, so the kind's picture
 * shows for that moment.
 */
function shipPicture(className, name) {
  if (!SHIP_FILES.size || (!className && !name)) return undefined;
  const names = `${className}|${name}`;
  if (shipChosen.has(names)) return shipChosen.get(names) ?? undefined;
  shipChosen.set(names, null);
  loadShipPicture(names, shipTries(className, name), artGeneration);
  return undefined;
}

async function loadShipPicture(names, keys, generation) {
  let chosen = null;
  for (const key of keys) {
    const lines = SHIP_FILES.get(key) ?? [];
    for (const line of lines) {
      if (!fileLoaded.has(line.file)) {
        try {
          if (line.model) {
            line.note = 'being drawn from above. A large model takes a few seconds the first time.';
            onArtChange?.();
          }
          const { markup, ...shown } = await pictureFrom(line, names);
          if (generation !== artGeneration) return;
          fileLoaded.set(line.file, markup);
          Object.assign(line, { used: true, waiting: false, ...shown });
          for (const other of lines) {
            if (other !== line && other.waiting) Object.assign(other, { waiting: false, note: `${line.file} is used for this picture instead. Keep one file for each picture.` });
          }
        } catch (error) {
          if (generation !== artGeneration) return;
          fileLoaded.set(line.file, null);
          Object.assign(line, { used: false, waiting: false, note: `${error.message ?? error}.` });
        }
        onArtChange?.();
      }
      chosen = fileLoaded.get(line.file);
      if (chosen) break;
    }
    if (chosen) break;
  }
  if (generation === artGeneration) shipChosen.set(names, chosen);
}

// How each picture is shown, by file, as the player set it in Settings > Art: `turn` in quarter
// turns to the right, a model's `view` (which side it is seen from), `plain` to show a model in the
// deck's colour and not its own, and `keep` to keep an image's plain background.
const PICTURE_SIDES_KEY = 'art-picture-sides';
const pictureSides = () => {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem(PICTURE_SIDES_KEY)) ?? {}).filter(([, side]) => side && typeof side === 'object'));
  } catch {
    return {};
  }
};
function pictureSide(file, model) {
  const saved = pictureSides()[file.toLowerCase()] ?? {};
  const fallback = model ? modelDefault(model) : { view: 0, turn: 0 };
  return {
    view: Number.isInteger(saved.view) ? saved.view % MODEL_VIEWS.length : fallback.view,
    turn: Number.isInteger(saved.turn) ? saved.turn % 4 : fallback.turn,
    keep: saved.keep === true,
    plain: saved.plain === true,
  };
}
/** `view` shows a model from its next side, `turn` turns a picture a quarter, `keep` switches background removal, `plain` a model's own colours. */
function changePictureSide(file, model, what) {
  const side = pictureSide(file, model);
  if (what === 'view') side.view = (side.view + 1) % MODEL_VIEWS.length;
  else if (what === 'turn') side.turn = (side.turn + 1) % 4;
  else side[what] = !side[what];
  store(PICTURE_SIDES_KEY, JSON.stringify({ ...pictureSides(), [file.toLowerCase()]: side })); // store() is app.js's.
}
/** Puts every picture back the way it came in: no turns, and each model seen from its first side. Choices of background and colours stay. */
function resetPictureTurns() {
  const sides = Object.fromEntries(Object.entries(pictureSides())
    .map(([file, side]) => [file, Object.fromEntries(['keep', 'plain'].filter((what) => side[what] === true).map((what) => [what, true]))])
    .filter(([, side]) => Object.keys(side).length));
  store(PICTURE_SIDES_KEY, JSON.stringify(sides));
}
/** Drawing markup turned a quarter to the right `turn` times, about the picture's centre. */
const turned = (markup, turn) => (turn ? `<g transform="rotate(${turn * 90})">${markup}</g>` : markup);
const turnNote = (turn) => (turn ? `, turned ${turn * 90}°` : '');

// Images without see-through parts usually sit on a plain background. If the four corners are one
// colour, that colour is taken out from the edges inward, so the same colour inside the picture
// stays. It runs once, on an image of at most this size, when the art loads.
const BACKGROUND_IMAGE_MAX = 1024;
const BACKGROUND_TOLERANCE = 42; // RGB distance still counted as the background
const BACKGROUND_SOFT = 30; // beyond that, the edge fades over this distance

function loadImage(url) {
  const image = new Image();
  image.src = url;
  return image.decode().then(() => image, () => null);
}

// Then empty margins are trimmed: the picture fills its square as far as its shape allows.
const CROP_ALPHA = 16; // pixels fainter than this count as empty
const CROP_BORDER = 0.02; // a border kept around the picture, of its longer side

/**
 * Takes out the plain background in the pixels, if the image has one. Returns
 * `{ removed, note, removable }`.
 */
function takeOutBackground(p, w, h, keep) {
  const corners = [0, w - 1, (h - 1) * w, h * w - 1].map((i) => [p[i * 4], p[i * 4 + 1], p[i * 4 + 2]]);
  const distance = (i, c) => Math.hypot(p[i * 4] - c[0], p[i * 4 + 1] - c[1], p[i * 4 + 2] - c[2]);
  const colour = [0, 1, 2].map((k) => Math.round(corners.reduce((sum, c) => sum + c[k], 0) / 4));
  const hex = `#${colour.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  if (corners.some((c) => Math.hypot(c[0] - colour[0], c[1] - colour[1], c[2] - colour[2]) > BACKGROUND_TOLERANCE)) {
    return { removed: false, note: "background kept: the corners aren't one colour" };
  }
  if (keep) return { removed: false, note: `background ${hex} kept`, removable: true };
  // Flood from the edges through pixels near the background colour.
  const seen = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let [head, tail] = [0, 0];
  const visit = (i) => {
    if (seen[i] || distance(i, colour) > BACKGROUND_TOLERANCE) return;
    seen[i] = 1;
    queue[tail++] = i;
  };
  for (let x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { visit(y * w); visit(y * w + w - 1); }
  if (tail === 0) return { removed: false, note: 'background kept' };
  let flooded = 0;
  while (head < tail) {
    const i = queue[head++];
    const [x, y] = [i % w, (i / w) | 0];
    flooded += 1;
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (y > 0) visit(i - w);
    if (y < h - 1) visit(i + w);
  }
  if (flooded > w * h * 0.97) return { removed: false, note: 'background kept: the image is almost all one colour' };
  for (let i = 0; i < w * h; i++) if (seen[i]) p[i * 4 + 3] = 0;
  // Soften the picture's edge where it meets the background, so no hard fringe is left.
  for (let i = 0; i < w * h; i++) {
    if (seen[i]) continue;
    const [x, y] = [i % w, (i / w) | 0];
    const nextToBackground = (x > 0 && seen[i - 1]) || (x < w - 1 && seen[i + 1]) || (y > 0 && seen[i - w]) || (y < h - 1 && seen[i + w]);
    if (nextToBackground) p[i * 4 + 3] = Math.round(255 * Math.min(1, (distance(i, colour) - BACKGROUND_TOLERANCE) / BACKGROUND_SOFT));
  }
  return { removed: true, note: `background ${hex} taken out`, removable: true };
}

/**
 * An image made ready for the picture: its plain background taken out if it has one, and its
 * empty margins trimmed. Returns `{ url, note, removable }`; an image that needs neither comes
 * back as it was. Throws if nothing in it is visible.
 */
function prepareImage(image, url, keep) {
  const scale = Math.min(1, BACKGROUND_IMAGE_MAX / Math.max(image.naturalWidth, image.naturalHeight));
  const [w, h] = [Math.max(1, Math.round(image.naturalWidth * scale)), Math.max(1, Math.round(image.naturalHeight * scale))];
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [w, h];
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(image, 0, 0, w, h);
  const pixels = g.getImageData(0, 0, w, h);
  const p = pixels.data;
  let own = false;
  for (let i = 3; i < p.length && !own; i += 4) own = p[i] < 250;
  const background = own ? { removed: false, note: 'has see-through parts of its own' } : takeOutBackground(p, w, h, keep);
  const { note, removable } = background;
  if (!own && !background.removed) return { url, note, removable };

  let [left, top, right, bottom] = [w, h, -1, -1];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (p[(y * w + x) * 4 + 3] <= CROP_ALPHA) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) throw new Error('nothing in the picture is visible: it is all see-through');
  const border = Math.round(CROP_BORDER * Math.max(right - left + 1, bottom - top + 1));
  const [cw, ch] = [right - left + 1 + 2 * border, bottom - top + 1 + 2 * border];
  const trims = cw < w * 0.97 || ch < h * 0.97;
  if (!trims && !background.removed) return { url, note, removable };
  if (background.removed) g.putImageData(pixels, 0, 0);
  if (!trims) return { url: canvas.toDataURL('image/png'), note, removable };
  const cropped = document.createElement('canvas');
  [cropped.width, cropped.height] = [cw, ch];
  cropped.getContext('2d').drawImage(canvas, left - border, top - border, cw, ch, 0, 0, cw, ch);
  return { url: cropped.toDataURL('image/png'), note: `${note}, margins trimmed`, removable };
}

const IMAGE_MIME = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' };
/** An image file's bytes as a data URL, which the window's rules allow for pictures. */
function dataUrl(bytes, type) {
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result);
    reader.onerror = () => fail(new Error('the file could not be read'));
    reader.readAsDataURL(new Blob([bytes], { type }));
  });
}

/**
 * A picture file read and made ready, `{ markup, note }`, and what Settings > Art can offer for it:
 * `removable` and `kept` for a plain background, `own` and `plain` for a model with colours of its own.
 * `place` is where it will appear, see modelsUnderWay. Throws an Error for the player.
 */
async function pictureFrom(art, place) {
  const side = pictureSide(art.file, art.model);
  const read = () => window.__TAURI__.core.invoke('read_art_file', { file: art.file });
  if (art.model) {
    const drawn = await drawnWithSteps(art, side, read, place);
    const colours = [drawn.own && (drawn.plain ? "in the deck's colour" : 'own colours'),
      drawn.missing && `${drawn.missing} of ${drawn.textures} textures can't be read`].filter(Boolean).map((words) => `, ${words}`).join('');
    return {
      markup: imagePicture(drawn.url),
      note: `model, ${drawn.triangles.toLocaleString('en')} triangles${colours}, seen from ${MODEL_VIEWS[side.view]}${turnNote(side.turn)}`,
      own: drawn.own,
      plain: side.plain,
    };
  }
  const bytes = await read();
  if (art.format === 'svg') {
    const markup = cleanPicture(new TextDecoder().decode(bytes));
    return { markup: turned(markup, side.turn), note: `drawing, ${cleanPicture.count} shapes${turnNote(side.turn)}` };
  }
  if (IMAGE_MIME[art.format]) {
    const url = await dataUrl(bytes, IMAGE_MIME[art.format]);
    const image = await loadImage(url);
    if (!image) throw new Error('the picture could not be shown: the file may be damaged. Save it again');
    const plain = prepareImage(image, url, side.keep);
    return {
      markup: turned(imagePicture(plain.url), side.turn),
      note: `image, ${image.naturalWidth} × ${image.naturalHeight}, ${plain.note}${turnNote(side.turn)}`,
      removable: plain.removable,
      kept: side.keep,
    };
  }
  throw new Error('nothing to show in this file');
}

/** modelPicture(), with its steps in modelsUnderWay meanwhile. */
async function drawnWithSteps(art, side, read, place) {
  const generation = artGeneration;
  const since = performance.now();
  const say = (text, failed = false) => {
    if (generation !== artGeneration) return;
    modelsUnderWay.set(place, { file: art.file, text, since, at: performance.now(), failed });
    onModelStep?.(modelsUnderWay.get(place));
  };
  try {
    const drawn = await modelPicture(art, side, read, (step) => say(modelProgressText(step)));
    if (generation === artGeneration) modelsUnderWay.delete(place);
    return drawn;
  } catch (error) {
    say('could not be drawn', true); // Settings > Art gives the reason.
    throw error;
  }
}

/**
 * Loads the player's art, keeping the deck's own for anything that fails. For each picture the
 * files come in the order to try them (user_art.rs), and the first that works is used.
 * Returns one line for each file: `{ file, used, waiting, note, picture, model }` and what pictureFrom adds.
 * A ship file's line stays `waiting` until a matching ship loads it, then changes in place.
 */
async function loadUserArt() {
  const builtIn = await builtInPictures;
  for (const [name, [set, key]] of Object.entries(PICTURE_FILES)) set[key] = builtIn[name];
  userScenes.clear();
  tintedScenes.clear();
  drawScenes();
  artGeneration += 1;
  dropModels();
  SHIP_FILES.clear();
  shipChosen.clear();
  fileLoaded.clear();
  modelsUnderWay.clear();
  let files;
  try {
    files = await window.__TAURI__.core.invoke('read_user_art');
  } catch (error) {
    return [{ file: 'art folder', used: false, note: `could not be read: ${error}` }];
  }
  forgetModels((files ?? []).filter((art) => art.model).map((art) => art.file));
  const results = [];
  const used = new Map(); // picture -> the file used for it
  for (const art of files) {
    const result = (ok, note, extra = {}) => results.push({ file: art.file, used: ok, note, ...extra });
    const picture = art.kind === 'ship' ? `ships/${art.name}` : art.name;
    const extra = { model: art.model ?? null, picture: art.kind === 'picture' || art.kind === 'ship' };
    if (art.problem) {
      result(false, art.problem, extra);
    } else if (art.kind === 'ship') {
      // Loaded only when the player is in a matching ship (shipPicture).
      const line = { ...art, used: false, waiting: true, note: "loads when you're in a matching ship", ...extra };
      results.push(line);
      SHIP_FILES.set(art.name, [...(SHIP_FILES.get(art.name) ?? []), line]);
    } else if (art.kind === 'picture' && PICTURE_FILES[art.name]) {
      if (used.has(picture)) {
        result(false, `${used.get(picture)} is used for this picture instead. Keep one file for each picture.`, extra);
        continue;
      }
      try {
        const { markup, note, ...shown } = await pictureFrom(art, art.name);
        const [set, key] = PICTURE_FILES[art.name];
        set[key] = markup;
        used.set(picture, art.file);
        modelsUnderWay.delete(art.name); // one that failed before it, if there was one
        result(true, note, { ...extra, ...shown });
      } catch (error) {
        result(false, `${error.message ?? error}.`, extra);
      }
    } else if (art.kind === 'background' && USER_BACKGROUNDS.includes(art.name)) {
      const size = await decodes(art.url);
      if (size) {
        let svg = null;
        if (art.url.startsWith('data:image/svg+xml')) { // user_art.rs sends no format for backgrounds
          try { svg = dataUrlText(art.url); } catch { svg = null; } // still shown, as drawn
        }
        userScenes.set(art.name, { url: art.url, svg });
        drawScenes();
        result(true, `${art.name} background, ${size}${svg ? ', a drawing, so it can change with the colours (Settings > General)' : ''}`);
      } else {
        result(false, 'The picture could not be shown: the file may be damaged. Save it again.');
      }
    } else {
      result(false, 'Not used by this version of the deck.');
    }
  }
  return results;
}
