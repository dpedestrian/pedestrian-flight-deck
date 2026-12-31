'use strict';

// The hold in 3D, for the Load master view: the same step of the plan as the picture from above (drawHold in
// app.js), to turn around and to go through box by box. Uses CELL, NEXT_TO, GAP_DEPTH, holdsIn and inTheWay from loadmaster.js. The first part
// is free of the page, so it can be checked in node; the second draws, on a canvas and only when something changed.
//
// What locks a box to its grid, as DPedestrian tested in the game: a box standing on it, or other boxes touching two opposite
// sides of it, however small they are and however little they touch. A free top or a free way to the ramp does not help. The game
// sometimes lets such a box go, but not reliably, so here it counts as locked. Walls of the ship lock nothing.
// Going in, a box can snap into a place between two stacks if that is not too deep, see GAP_DEPTH in loadmaster.js.
// A box that is not locked still needs a way out: past walls and other boxes, and not through a gap narrower than
// itself. The deck knows the grids, not the walls around them. So the edge of a grid counts as no way out, except towards the
// ramp, and on an open ship except at the front. If each grid has a door of its own ('doors'), except towards those.

const TINY = 0.01; // In cells. Grids beside each other are not placed to the last millimetre.
const SIDES = [['front', 1, -1], ['rear', 1, 1], ['left', 0, -1], ['right', 0, 1]]; // Name, axis and direction.

/**
 * The grids in the ship's own directions, in cells: { grids: [{ index, row, at: [x, y, z], size: [x, y, z], out, open, seen }], byIndex, end, hangs, low, high }.
 * x goes from left to right, y from front to rear, z away from the grid's own floor (downwards if the boxes hang).
 * `out`: the side towards the ramp or the grid's own door, `open` those that lead out, and `seen` the grid as the plan has it.
 * `holds`: what `rows` was made from, for where the grids are along the ship. FleetYards.net gives the middle of each.
 * Grids laid flat beside each other, with `flat` (see ownGrids in ships.js), are where that drawing has them.
 */
function holdSpace(rows, holds, end, hangs = false) {
  const grids = rows.flatMap((row, r) => row.holds.map((h) => {
    if (row.flat) return { index: h.index, row: r, at: [...h.at, h.floor], size: [...h.size, h.z], out: h.out, open: h.open, seen: h };
    const { along, height } = holds[Number.parseInt(h.index, 10)].place; // A part of a grid has a letter after the number.
    const z = height / CELL;
    const floor = hangs ? -z - h.z / 2 : z - h.z / 2;
    if (h.out) return { index: h.index, row: r, at: [...h.at, floor], size: [...h.size, h.z], out: h.out, open: h.open, seen: h };
    const [out, open] = end === 'open' ? ['rear', ['rear', 'left', 'right']] : [end, [end]];
    return { index: h.index, row: r, at: [h.left / CELL, along / CELL - h.y / 2, floor], size: [h.x, h.y, h.z], out, open, seen: { out, x: h.x, y: h.y } };
  }));
  const low = [0, 1, 2].map((a) => Math.min(...grids.map((g) => g.at[a])));
  const high = [0, 1, 2].map((a) => Math.max(...grids.map((g) => g.at[a] + g.size[a])));
  return { grids, byIndex: new Map(grids.map((g) => [g.index, g])), end, hangs, low, high };
}

/** How far a box is towards the ramp or its door. */
const outwards = ({ grid, at, size }) => {
  const axis = grid.out === 'left' || grid.out === 'right' ? 0 : 1;
  return grid.out === 'left' || grid.out === 'front' ? -(grid.at[axis] + at[axis]) : grid.at[axis] + at[axis] + size[axis];
};
const boxKey = (b) => `${b.unit}|${b.hold}|${b.size}|${b.x}|${b.y}|${b.z}|${b.dx}`;

/**
 * Boxes of the plan in that space: { space, solids: [{ box, grid, at, size }], cells }. `at` is within the grid, and `cells`
 * has for each grid the number of the solid in each cell, or -1. The plan counts y from the end furthest from the ramp.
 */
function sceneOf(space, boxes) {
  const cells = new Map(space.grids.map((g) => [g.index, new Int32Array(g.size[0] * g.size[1] * g.size[2]).fill(-1)]));
  const solids = boxes.map((box, n) => {
    const grid = space.byIndex.get(box.hold);
    const { x: x0, y: y0, dx, dy } = inShip(grid.seen, box);
    const at = [x0, y0, box.z];
    const size = [dx, dy, box.dz];
    const list = cells.get(box.hold);
    const [X, Y] = grid.size;
    for (let z = at[2]; z < at[2] + size[2]; z += 1) for (let y = at[1]; y < at[1] + size[1]; y += 1) for (let x = at[0]; x < at[0] + size[0]; x += 1) list[(z * Y + y) * X + x] = n;
    return { box, grid, at, size };
  });
  return { space, solids, cells };
}

/** The solids in a part of the space, { from, to }, and whether all of it is within the grids. */
function lookInto(scene, from, to) {
  const found = new Set();
  let room = 0;
  for (const g of scene.space.grids) {
    const a = [0, 1, 2].map((k) => Math.max(from[k] - g.at[k], 0));
    const b = [0, 1, 2].map((k) => Math.min(to[k] - g.at[k], g.size[k]));
    if ([0, 1, 2].some((k) => b[k] - a[k] < TINY)) continue;
    room += (b[0] - a[0]) * (b[1] - a[1]) * (b[2] - a[2]);
    const list = scene.cells.get(g.index);
    const [first, last] = [a.map((v) => Math.floor(v + TINY)), b.map((v) => Math.ceil(v - TINY))];
    for (let z = first[2]; z < last[2]; z += 1) for (let y = first[1]; y < last[1]; y += 1) for (let x = first[0]; x < last[0]; x += 1) {
      const n = list[(z * g.size[1] + y) * g.size[0] + x];
      if (n >= 0) found.add(n);
    }
  }
  const all = (to[0] - from[0]) * (to[1] - from[1]) * (to[2] - from[2]);
  return { found: [...found], within: room > all * (1 - TINY) };
}

/**
 * What holds a box in, by the rule above: { free, locked, on: [solid], sides: [{ side, touch: [solid], over: [solid], by: [solid], edge }] }, solids by number.
 * `touch`: the boxes against that side. `by`: those in the way there, with them. `edge`: the box would have to leave the
 * grids there, where the deck knows of no way out. `over`: those of the stack there that make its place too deep to go down to. `free`: not locked, and a side without both, so it goes straight out.
 */
function whatHolds(scene, n) {
  const { grid, at, size } = scene.solids[n];
  const from = at.map((v, a) => v + grid.at[a]);
  const to = from.map((v, a) => v + size[a]);
  const on = at[2] + size[2] < grid.size[2] ? lookInto(scene, [from[0], from[1], to[2]], [to[0], to[1], to[2] + 0.5]).found : [];
  const sides = SIDES.map(([side, axis, way]) => {
    const beside = (far) => {
      const [a, b] = [[...from], [...to]];
      if (way > 0) [a[axis], b[axis]] = [to[axis], to[axis] + far]; else [a[axis], b[axis]] = [from[axis] - far, from[axis]];
      return lookInto(scene, a, b);
    };
    // As much room beside it as the box is long that way, or it does not get out.
    const { found, within } = beside(size[axis]);
    const over = () => {
      const [a, b] = [[...from], [...to]];
      if (way > 0) [a[axis], b[axis]] = [to[axis], to[axis] + NEXT_TO]; else [a[axis], b[axis]] = [from[axis] - NEXT_TO, from[axis]];
      [a[2], b[2]] = [from[2] + GAP_DEPTH, scene.space.high[2]];
      return b[2] - a[2] > TINY ? lookInto(scene, a, b).found : [];
    };
    return { side, touch: found.length ? beside(NEXT_TO).found : [], over: over(), by: found, edge: !within && !grid.open.includes(side) };
  });
  const locked = on.length > 0 || between(sides, 'touch') !== null;
  return { free: !locked && sides.some((s) => !s.edge && !s.by.length), locked, on, sides };
}
/** The two opposite sides with something in the list `what`, or null. */
const between = (sides, what) => [[sides[0], sides[1]], [sides[2], sides[3]]].find((two) => two.every((s) => s[what].length)) ?? null;

/**
 * The order to take the solids `movers` out, everything else staying: { order: [solid], stuck: [solid] }, `stuck` being
 * those that never come free. `level`: a solid's turn, higher ones first. Within one, from the ramp inwards and stack by
 * stack. What is not free waits, and what holds it in goes first. `waits`: for a solid, others that have to go before it all the same.
 * `putIn`: the order the other way round is for putting them in, each to a place that is still open, onto what is there already. Then one
 * may go in between two others, but only if there is no other way, and never too deep.
 */
function orderOut(scene, movers, level, { waits = () => [], putIn = false } = {}) {
  const held = new Map(movers.map((n) => { const { on, sides } = whatHolds(scene, n); return [n, { on: [...on, ...waits(n)], sides }]; }));
  const holding = new Map(); // solid -> [the counts it is part of, and which one]
  const counts = new Map();
  for (const [n, { on, sides }] of held) {
    const count = [on.length, ...sides.map((s) => (s.edge ? Infinity : s.by.length)), ...sides.map((s) => s.touch.length), ...sides.map((s) => s.over.length)];
    counts.set(n, count);
    [on, ...sides.map((s) => s.by), ...sides.map((s) => s.touch), ...sides.map((s) => s.over)].forEach((list, i) => list.forEach((o) => { if (!holding.has(o)) holding.set(o, []); holding.get(o).push([count, i]); }));
  }
  /** `snaps`: one that can only be put in between two others counts too. */
  const isFree = (n, snaps = false) => {
    const c = counts.get(n);
    const shut = snaps ? 9 : 5; // Where the counts of `over` and `touch` begin.
    return c[0] === 0 && (c[1] === 0 || c[2] === 0 || c[3] === 0 || c[4] === 0) && !(c[shut] && c[shut + 1]) && !(c[shut + 2] && c[shut + 3]);
  };
  const place = new Map(movers.map((n) => {
    const { grid, at } = scene.solids[n];
    return [n, [grid.row, outwards(scene.solids[n]), at[grid.out === 'left' || grid.out === 'right' ? 1 : 0], at[2]]];
  }));
  const first = (a, b) => {
    const [p, q] = [place.get(a), place.get(b)];
    return level(b) - level(a) || q[0] - p[0] || (Math.abs(q[1] - p[1]) > TINY ? q[1] - p[1] : 0) || q[2] - p[2] || q[3] - p[3];
  };
  const left = new Set([...movers].sort(first)); // Keeps this order.
  const order = [];
  while (left.size) {
    const [front] = left;
    let next;
    const ring = [];
    for (const n of left) {
      if (level(n) !== level(front)) break;
      if (isFree(n)) { next = n; break; }
      ring.push(n);
    }
    if (next === undefined && putIn) next = ring.find((n) => isFree(n, true));
    // None of this turn is free: the nearest free one of what holds them in, step by step.
    const seen = new Set(ring);
    for (let i = 0; next === undefined && i < ring.length; i += 1) {
      const { on, sides } = held.get(ring[i]);
      for (const o of [...on, ...sides.flatMap((s) => [...s.by, ...s.touch, ...s.over])]) {
        if (seen.has(o) || !left.has(o)) continue;
        if (isFree(o, putIn)) { next = o; break; }
        seen.add(o);
        ring.push(o);
      }
    }
    if (next === undefined) next = [...left].find((n) => isFree(n, putIn));
    if (next === undefined) break;
    order.push(next);
    left.delete(next);
    for (const [count, i] of holding.get(next) ?? []) count[i] -= 1;
  }
  return { order, stuck: [...left] };
}

/**
 * One cargo step box by box: { start: [box], moves: [{ box, what }], stuck: [box] }. `what`: 'load', 'out', 'aside' (another
 * load's box in the way, by the plan) or 'back' (that box put back, perhaps lower). `stuck`: boxes for which there is no
 * order that works. Those to load are in `start`, those to unload stay to the end.
 */
function boxMoves(space, rows, step, loaded) {
  if (loaded) {
    const had = new Set(step.before.map((b) => b.unit));
    const turn = new Map(step.load.map((l, i) => [l.unit, i]));
    const scene = sceneOf(space, step.after);
    const isNew = (b) => turn.has(b.unit) && !had.has(b.unit);
    const { order, stuck } = orderOut(scene, scene.solids.flatMap((s, n) => (isNew(s.box) ? [n] : [])), (n) => turn.get(scene.solids[n].box.unit), { putIn: true });
    const held = new Set(stuck.map((n) => scene.solids[n].box));
    return { start: step.after.filter((b) => !isNew(b) || held.has(b)), moves: order.reverse().map((n) => ({ box: scene.solids[n].box, what: 'load' })), stuck: [...held] };
  }
  const stay = new Set(step.after.map((b) => b.unit));
  const wanted = step.before.filter((b) => !stay.has(b.unit));
  // The boxes behind step.blocks, found the way the plan found them.
  const aside = new Set();
  const inWay = new Map(); // box -> [the boxes that are to be moved before it]
  if (step.blocks.length) {
    const holdOf = new Map(rows.flatMap((row) => row.holds.map((h) => [h.index, h])));
    inTheWay(step.before, [...new Set(wanted.map((b) => b.unit))], holdOf, aside);
    for (const p of [...wanted, ...aside]) inWay.set(p, [...aside].filter((q) => holdsIn(q, p, holdOf)));
  }
  const scene = sceneOf(space, step.before);
  // The load nearest to the ramp first, and other loads' boxes only when they are in the way. With doors, room by room.
  const near = (s) => outwards(s) - (space.end === 'doors' ? s.grid.row * 1000 : 0);
  const reach = new Map();
  for (const s of scene.solids) reach.set(s.box.unit, Math.max(reach.get(s.box.unit) ?? -Infinity, near(s)));
  const units = [...new Set(wanted.map((b) => b.unit))].sort((a, b) => reach.get(a) - reach.get(b));
  const turn = new Map(units.map((unit, i) => [unit, i]));
  const numbers = new Map(scene.solids.map((s, n) => [s.box, n]));
  const { order, stuck } = orderOut(scene, scene.solids.flatMap((s, n) => (turn.has(s.box.unit) || aside.has(s.box) ? [n] : [])), (n) => turn.get(scene.solids[n].box.unit) ?? -1,
    { waits: (n) => (inWay.get(scene.solids[n].box) ?? []).map((q) => numbers.get(q)) });
  const moves = order.map((n) => ({ box: scene.solids[n].box, what: aside.has(scene.solids[n].box) ? 'aside' : 'out' }));
  if (stuck.length || !aside.size) return { start: step.before, moves, stuck: stuck.map((n) => scene.solids[n].box) };
  const kept = new Set(step.before.filter((b) => stay.has(b.unit) && !aside.has(b)).map(boxKey));
  const had = new Set(step.before.map((b) => b.unit));
  const then = sceneOf(space, step.after.filter((b) => had.has(b.unit))); // What is loaded here comes later.
  const back = orderOut(then, then.solids.flatMap((s, n) => (kept.has(boxKey(s.box)) ? [] : [n])), () => 0, { putIn: true });
  return { start: step.before, moves: [...moves, ...back.order.reverse().map((n) => ({ box: then.solids[n].box, what: 'back' }))], stuck: back.stuck.map((n) => then.solids[n].box) };
}
/** The boxes to show at move `at` (from 1), with the one it is about: { boxes, now }. One going out is still there. */
function boxesAt({ start, moves }, at) {
  const there = new Set(start);
  for (const { box, what } of moves.slice(0, at - 1)) if (what === 'load' || what === 'back') there.add(box); else there.delete(box);
  const { box } = moves[at - 1];
  there.add(box);
  return { boxes: [...there], now: box };
}

/** Where one looks from: { yaw, pitch } in degrees. Yaw 0 is from the rear, 180 from the front. At the start from the ramp, a little from one side; with side doors from the right. */
const startView = ({ end, hangs }) => ({ yaw: end === 'front' ? 152 : end === 'doors' ? -58 : -28, pitch: hangs ? -28 : end === 'doors' ? 38 : 30 });
/** The directions on the picture for that: `right`, `down`, and `near`, towards the viewer. */
function viewOf({ yaw, pitch }, hangs) {
  const [t, p, up] = [yaw * Math.PI / 180, pitch * Math.PI / 180, hangs ? -1 : 1];
  return { right: [Math.cos(t), Math.sin(t), 0], down: [-Math.sin(t) * Math.sin(p), Math.cos(t) * Math.sin(p), -up * Math.cos(p)], near: [-Math.sin(t) * Math.cos(p), Math.cos(t) * Math.cos(p), up * Math.sin(p)] };
}
/** The grids from the furthest from the viewer to the nearest. */
function gridOrder(space, near) {
  // One hides another only if it is nearer in some direction, and in none further.
  const isNearer = (a, b) => {
    let nearer = false;
    for (let k = 0; k < 3; k += 1) {
      const above = a.at[k] >= b.at[k] + b.size[k] - TINY;
      const below = b.at[k] >= a.at[k] + a.size[k] - TINY;
      if (above === below || Math.abs(near[k]) < 1e-9) continue;
      if (above !== near[k] > 0) return false;
      nearer = true;
    }
    return nearer;
  };
  const done = new Set();
  const order = [];
  const add = (g) => { if (done.has(g)) return; done.add(g); for (const o of space.grids) if (isNearer(g, o)) add(o); order.push(g); };
  space.grids.forEach(add);
  return order;
}

/**
 * The sides of cells that can be seen at all, for each grid and the 6 directions (axis * 2, + 1 if away from the start): 0, or
 * 1 plus for each of the square's 4 edges, 2 bits: 0 within a box, 1 between boxes that look the same, 2 where that ends.
 * `looks`: for each solid a text, equal for boxes that belong together. Sides against another box are left out.
 */
function skinOf(scene, looks) {
  const skins = new Map();
  for (const { index, size } of scene.space.grids) {
    const list = scene.cells.get(index);
    const skin = Array.from({ length: 6 }, () => new Uint16Array(list.length));
    skins.set(index, skin);
    const strides = [1, size[0], size[0] * size[1]];
    const at = [0, 0, 0];
    for (let c = 0; c < list.length; c += 1) {
      const n = list[c];
      if (n >= 0) {
        for (let d = 0; d < 6; d += 1) {
          const axis = d >> 1;
          const out = d & 1 ? strides[axis] : -strides[axis];
          const last = (d & 1 ? at[axis] === size[axis] - 1 : at[axis] === 0);
          if (!last && list[c + out] >= 0) continue;
          let code = 1;
          const [b, e] = [(axis + 1) % 3, (axis + 2) % 3];
          [[e, -1], [b, 1], [e, 1], [b, -1]].forEach(([k, way], i) => {
            let edge = 2;
            if (at[k] + way >= 0 && at[k] + way < size[k]) {
              const next = c + way * strides[k];
              const other = list[next];
              if (other === n) edge = 0;
              else if (other >= 0 && looks[other] === looks[n] && (last || list[next + out] < 0)) edge = 1;
            }
            code |= edge << (1 + 2 * i);
          });
          skin[d][c] = code;
        }
      }
      if ((at[0] += 1) === size[0]) { at[0] = 0; if ((at[1] += 1) === size[1]) { at[1] = 0; at[2] += 1; } }
    }
  }
  return skins;
}
/** Calls `paint(grid, x, y, z, direction, solid, edges)` for each side of a cell that faces the viewer, from the furthest to the nearest. */
function paintOrder(scene, skins, near, paint) {
  const facing = [0, 1, 2].filter((k) => Math.abs(near[k]) > 1e-6).map((k) => k * 2 + (near[k] > 0 ? 1 : 0));
  for (const grid of gridOrder(scene.space, near)) {
    const list = scene.cells.get(grid.index);
    const skin = skins.get(grid.index);
    const [X, Y, Z] = grid.size;
    for (let k = 0; k < Z; k += 1) {
      const z = near[2] > 0 ? k : Z - 1 - k;
      for (let j = 0; j < Y; j += 1) {
        const y = near[1] > 0 ? j : Y - 1 - j;
        for (let i = 0; i < X; i += 1) {
          const x = near[0] > 0 ? i : X - 1 - i;
          const c = (z * Y + y) * X + x;
          if (list[c] < 0) continue;
          for (const d of facing) if (skin[d][c]) paint(grid, x, y, z, d, list[c], skin[d][c]);
        }
      }
    }
  }
}
/** The solid that is seen at `point` of the space, looking against `near`: the nearest to the viewer on that line, or -1. */
function solidAt(scene, point, near) {
  let best = -Infinity;
  let found = -1;
  for (const g of scene.space.grids) {
    let [t0, t1] = [-Infinity, Infinity];
    for (let k = 0; k < 3; k += 1) {
      const low = g.at[k] - point[k];
      if (Math.abs(near[k]) < 1e-9) { if (low > 0 || low + g.size[k] < 0) t1 = -Infinity; continue; }
      const [a, b] = [low / near[k], (low + g.size[k]) / near[k]];
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
    }
    if (t1 <= t0 || t1 <= best) continue;
    // From the near end of the line through this grid, cell by cell.
    const list = scene.cells.get(g.index);
    const cell = [0, 1, 2].map((k) => Math.max(0, Math.min(g.size[k] - 1, Math.floor(point[k] + near[k] * (t1 - 1e-7) - g.at[k]))));
    const edge = (k) => (Math.abs(near[k]) < 1e-9 ? -Infinity : (g.at[k] + cell[k] + (near[k] > 0 ? 0 : 1) - point[k]) / near[k]);
    const next = [edge(0), edge(1), edge(2)];
    for (let t = t1; t > best;) {
      const n = list[(cell[2] * g.size[1] + cell[1]) * g.size[0] + cell[0]];
      if (n >= 0) { best = t; found = n; break; }
      const k = next[0] >= next[1] && next[0] >= next[2] ? 0 : next[1] >= next[2] ? 1 : 2;
      t = next[k];
      cell[k] += near[k] > 0 ? -1 : 1;
      if (cell[k] < 0 || cell[k] >= g.size[k]) break;
      next[k] = edge(k);
    }
  }
  return found;
}

// The colours of loads, --load-1-1 and so on in style.css: a hue for each contract by its letter, a shade for each drop-off.
// No fourth hue was found that stays apart in every shade, for colour-blind eyes too, and from the alert colours. So
// contracts from D on share one grey, and their tag says which it is. A sixth drop-off starts again with the first shade.
const LOAD_HUES = 3;
const LOAD_SHADES = 5;
/** The colour of a load by its tag (A, or A2 where a contract has several drop-offs): '1-2', or 'rest' for the grey. */
function loadColour(tag) {
  const [, letter, drop] = /^([A-Z])(\d*)$/.exec(tag ?? '') ?? [];
  const hue = letter ? letter.charCodeAt(0) - 64 : Infinity;
  return hue > LOAD_HUES ? 'rest' : `${hue}-${(Math.max(1, Number(drop)) - 1) % LOAD_SHADES + 1}`;
}

// ---- On the page. Everything below is called from buildLoad in app.js, and uses its element(), store() and the like.

const HOLD_VIEW_KEY = 'hold-view';
const HOLD_STATES = { new: 'New here', more: 'More here', out: 'Out now', move: 'Move first' };
const MOST_SHARP = 2; // Pixels of the canvas for one of the page. More costs time and is hardly seen.
const TURN_STEP = { yaw: 8, pitch: 6 };
/** What stays when the window is drawn again: the angle for this ship and ramp, and the picture itself while its step is the same. */
const holdSeen = { ship: '', view: null, picture: null };
let holdThemes = null; // Watches for another theme, once a picture has been drawn.

/**
 * The choice between the picture from above and 3D, and the 3D picture if that is chosen. False if the caller is to draw the
 * one from above. `picture` is what drawHold takes; `cls` the ship, `hangs` whether its cargo hangs under it, `holds` its grids, `around`
 * what is known of the ship around them, or null.
 */
function drawSolidHold(parent, picture, { cls, hangs, holds, around }) {
  let solid = false;
  try { solid = localStorage.getItem(HOLD_VIEW_KEY) === '3d'; } catch { /* From above, then. */ }
  const bar = element('div', parent);
  bar.className = 'seen-as';
  const choice = element('div', bar);
  choice.setAttribute('role', 'group');
  choice.setAttribute('aria-label', 'How the hold is drawn');
  for (const [value, words] of [['above', 'From above'], ['3d', '3D']]) {
    const button = element('button', choice, words);
    button.type = 'button';
    button.dataset.focus = `hold ${value}`;
    button.setAttribute('aria-pressed', String((value === '3d') === solid));
    button.addEventListener('click', () => { store(HOLD_VIEW_KEY, value); drawRoute(); });
  }
  if (!solid) { holdSeen.picture = null; return false; }
  const { rows, units, step, loaded, more, end, way } = picture;
  const ship = `${cls} ${end}`;
  const space = holdSpace(rows, holds, end, hangs);
  if (holdSeen.ship !== ship) { holdSeen.ship = ship; holdSeen.view = startView(space); }
  const words = Object.entries(units).map(([id, u]) => [id, u.tag ?? titleOf(u.contract.c), u.good, u.to, more.has(u.contract)]);
  const same = JSON.stringify([ship, way, hangs, loaded, rows, step, words]);
  if (holdSeen.picture?.same !== same) holdSeen.picture = { same, ...makeSolidHold(space, { ...picture, around }) };
  bar.append(holdSeen.picture.turns);
  parent.append(holdSeen.picture.root);
  return true;
}

/** Makes the picture: { root, turns, repaint }, `turns` being the buttons to turn it and `repaint` for a new theme. */
function makeSolidHold(space, { rows, units, step, loaded, more, end, way, around }) {
  const root = document.createElement('div');
  root.className = 'hold3d';
  const button = (parent, words, focus, act, label) => {
    const node = element('button', parent, words);
    node.type = 'button';
    node.dataset.focus = `hold3d ${focus}`;
    if (label) { node.title = label; node.setAttribute('aria-label', label); }
    node.addEventListener('click', act);
    return node;
  };
  const flat = Boolean(rows[0].flat); // Grids laid flat side by side: no side in the picture is one of the ship.
  const maybe = end === 'open' || flat;
  const whole = loaded ? step.after : step.before;
  const plan = boxMoves(space, rows, step, loaded);
  const isBack = plan.moves.some((m) => m.what === 'back' || m.what === 'aside');
  const tagOf = (id) => units[id].tag ?? titleOf(units[id].contract.c);
  const stateOf = (id) => (!loaded && step.blocks.some((b) => b.unit === id) ? 'move'
    : !loaded && !step.after.some((b) => b.unit === id) ? 'out'
    : loaded && step.load.some((l) => l.unit === id) ? 'new'
    : loaded && more.has(units[id].contract) ? 'more' : '');
  const stateWords = (id) => (stateOf(id) === 'move' && maybe ? 'May need moving' : HOLD_STATES[stateOf(id)] ?? '');
  const ids = [...new Set(whole.map((b) => b.unit))];
  const states = new Map(ids.map((id) => [id, stateOf(id)]));
  // Of a load in the way, only the boxes that are. The key below has one line for the whole load.
  const inWay = new Set([...plan.moves.filter((m) => m.what === 'aside').map((m) => m.box), ...plan.stuck]);
  const boxState = (box) => (states.get(box.unit) === 'move' && !inWay.has(box) ? '' : states.get(box.unit) ?? '');
  // The colour goes by the tag, so a load keeps it through all steps.
  const shades = new Map(ids.map((id, i) => [id, i]));

  const turns = document.createElement('div');
  turns.className = 'turns';
  turns.setAttribute('role', 'group');
  turns.setAttribute('aria-label', 'Turn the picture');
  const turn = (yaw, pitch) => { turnTo(holdSeen.view.yaw + yaw * TURN_STEP.yaw, holdSeen.view.pitch + pitch * TURN_STEP.pitch); };
  for (const [sign, label, yaw, pitch] of [['←', 'Turn left', 1, 0], ['→', 'Turn right', -1, 0], ['↑', 'Tilt up', 0, -1], ['↓', 'Tilt down', 0, 1]]) button(turns, sign, label, () => turn(yaw, pitch), label);
  button(turns, 'Start view', 'start', () => { const { yaw, pitch } = startView(space); turnTo(yaw, pitch); }, flat ? 'Start view' : end === 'open' ? 'Start view, from the rear' : end === 'doors' ? 'Start view, from the right and the rear' : `Start view, from the ${way}`);
  // Above the picture: with a long plan beside it, what is below may be out of sight.
  const walk = element('div', root);
  walk.className = 'walk';
  const back = button(walk, 'Previous box', 'box -1', () => goTo(at - 1));
  const say = element('p', walk);
  say.setAttribute('aria-live', 'polite');
  const next = button(walk, 'Next box', 'box 1', () => goTo(at + 1));
  const canvas = element('canvas', root);
  canvas.tabIndex = 0;
  canvas.dataset.focus = 'hold3d picture';
  canvas.setAttribute('role', 'application');
  canvas.setAttribute('aria-roledescription', '3D picture');
  canvas.setAttribute('aria-label', `The hold in 3D. ${ids.length ? ids.map((id) => `${tagOf(id)} to ${units[id].to}${stateWords(id) ? `, ${stateWords(id).toLowerCase()}` : ''}`).join('; ') : 'Empty'}.`);
  const key = element('ul', root);
  key.className = 'key';
  key.setAttribute('aria-label', 'Loads in this picture');
  // A contract's pickups are loads of their own, but look the same here.
  const lineOf = (id) => [tagOf(id), units[id].to, units[id].good, states.get(id)].join('|');
  for (const id of ids.filter((one, i) => ids.findIndex((o) => lineOf(o) === lineOf(one)) === i)) {
    const item = element('li', key);
    const swatch = tintLoad(element('b', item, tagOf(id)), units[id].tag);
    if (states.get(id)) swatch.dataset.state = states.get(id);
    element('span', item, `→ ${units[id].to}`);
    if (stateWords(id)) element('em', item, stateWords(id));
    item.title = `${tagOf(id)}: ${units[id].good}, to ${units[id].to}`;
  }
  const hint = element('p', root, 'Drag it or use the arrow keys to turn it. Click a box, or press Page Up or Page Down, to see if it is locked and by what.');
  hint.className = 'quiet';
  hint.id = 'hold3d-hint';
  canvas.setAttribute('aria-describedby', hint.id);
  element('p', root, `A box is locked if something ${space.hangs ? 'hangs on' : 'stands on'} it or other boxes touch two opposite sides of it, as tested in the game. The game sometimes lets such a box go, but not reliably. Walls lock nothing, but can be in the way. ${flat ? 'The grids are laid flat side by side, not as they are on the ship. The deck does not know what is around them: it counts one side of each, the one it is filled from, as no way out and the others as open. That is its reading of FleetYards.net\'s places, not tested in the game.' : end === 'open' ? around ?? 'The deck does not know what is around the boxes: the front edge of a grid counts as no way out, the others as open.' : `The deck does not know the walls: the edge of a grid counts as no way out, except towards ${end === 'doors' ? 'its doors' : `the ${way}`}.`} Walls and struts of the ship are not drawn.`).className = 'quiet';

  let at = 0; // The move shown, 0 for the whole step.
  let chosen = null; // The box asked about.
  let scene; // What is drawn, with how each box looks.
  let skins;
  let marks;
  let colours = null;
  let drawn = null; // Where things are on the canvas, for a click.
  let stale = true;
  let frame = 0;
  let [width, height] = [0, 0];

  /** Asks for one drawing with the next screen refresh. Out of sight it waits until it is seen. */
  const wake = () => {
    stale = true;
    if (!frame && width && height) frame = requestAnimationFrame(() => { frame = 0; if (stale && width && height && canvas.checkVisibility()) { stale = false; draw(); } });
  };
  function turnTo(yaw, pitch) {
    const now = { yaw: ((yaw % 360) + 360) % 360, pitch: Math.max(-89, Math.min(89, pitch)) };
    if (now.yaw === holdSeen.view.yaw && now.pitch === holdSeen.view.pitch) return;
    holdSeen.view = now;
    wake();
  }
  function goTo(to) {
    if (to < 0 || to > plan.moves.length) return;
    at = to;
    chosen = null;
    show();
  }
  const oneOf = (b) => `${b.size} SCU, load ${tagOf(b.unit)}`;
  const list = (numbers) => {
    const counts = new Map();
    for (const n of numbers) { const tag = tagOf(scene.solids[n].box.unit); counts.set(tag, (counts.get(tag) ?? 0) + 1); }
    return `${counts.size > 1 ? 'loads' : 'load'} ${[...counts].map(([tag, n]) => (n > 1 ? `${tag} (${n} boxes)` : tag)).join(', ')}`;
  };
  /** What holds a box in, in words. */
  const holdWords = ({ free, locked, on, sides }) => {
    const open = sides.filter((s) => !s.edge && !s.by.length).map((s) => s.side);
    const openWords = flat ? `on ${open.length === 1 ? 'one side' : `${open.length} sides`}` : open.includes(end) ? `towards the ${way}` : `on its ${open.join(' and ')} side${open.length > 1 ? 's' : ''}`;
    if (free) return `Not locked: open ${openWords}.`;
    const beside = [...new Set(sides.flatMap((s) => s.by))];
    if (!locked) {
      const edges = sides.filter((s) => s.edge && !s.by.length).map((s) => s.side);
      return ['Not locked, but with no clear way straight out.', beside.length && `In the way: ${list(beside)}.`, edges.length && !flat && `The grid ends at its ${edges.join(' and ')} side${edges.length > 1 ? 's' : ''}, where a wall may be.`].filter(Boolean).join(' ');
    }
    const two = between(sides, 'touch');
    return ['Locked.', two && `Cargo touches it on two opposite sides: ${two.map((s) => list(s.touch)).join(' and ')}.`, on.length && `${space.hangs ? 'Hanging on it' : 'On top of it'}: ${list(on)}.`,
      open.length ? `Otherwise it would be open ${openWords}.` : beside.length && !two && `In the way beside it: ${list(beside)}.`].filter(Boolean).join(' ');
  };
  /** Puts the words and the picture to what is chosen. */
  function show() {
    const { boxes, now } = at ? boxesAt(plan, at) : { boxes: whole, now: null };
    scene = sceneOf(space, boxes);
    const focus = chosen ?? now;
    const n = focus ? scene.solids.findIndex((s) => s.box === focus) : -1;
    const held = chosen ? whatHolds(scene, n) : null;
    const holders = new Set(held && !held.free ? [...held.on, ...held.sides.flatMap((s) => s.by)] : []);
    marks = scene.solids.map(({ box }, i) => ({ state: boxState(box), shade: shades.get(box.unit), mark: i === n ? 'now' : holders.has(i) ? 'holds' : '', dim: chosen !== null && i !== n && !holders.has(i) }));
    skins = skinOf(scene, marks.map((m, i) => (m.mark ? String(i) : `${scene.solids[i].box.unit}|${m.state}`)));
    const total = plan.moves.length;
    back.setAttribute('aria-disabled', String(at === 0));
    next.setAttribute('aria-disabled', String(at === total));
    const parts = [];
    if (chosen) parts.push(`${tagOf(chosen.unit)}, ${chosen.size} SCU ${units[chosen.unit].good} → ${units[chosen.unit].to}.`, holdWords(held));
    else if (at) {
      const { box, what } = plan.moves[at - 1];
      const open = maybe;
      parts.push(`${isBack ? 'Move' : 'Box'} ${at} of ${total}: ${{ load: '', out: isBack ? 'out, ' : '', aside: open ? 'may need moving first, ' : 'move first, ', back: open ? 'back in place, if you moved it, ' : 'back in place, ' }[what]}${oneOf(box)} → ${units[box.unit].to}`);
    } else {
      if (total) parts.push(`${loaded ? 'All in place' : 'Before unloading'}: ${total} ${isBack ? 'moves' : total === 1 ? 'box' : 'boxes'}. Next box shows ${total === 1 ? 'it' : 'them one by one, in an order that works'}.`);
      if (plan.stuck.length) parts.push(`The deck finds no order for ${plan.stuck.length} of the boxes (${[...new Set(plan.stuck.map((b) => tagOf(b.unit)))].join(', ')}): none of them ever has a clear way out. They are not part of the box by box view.`);
      const rest = [...new Set(ids.filter((id) => states.get(id) === 'more').map(tagOf))];
      if (rest.length) parts.push(`More of ${rest.join(', ')} comes on board here. The deck does not know which boxes.`);
      if (!parts.length) parts.push(whole.length ? 'Nothing to load or unload in this step.' : 'Nothing on board.');
    }
    if (say.textContent !== parts.join(' ')) say.textContent = parts.join(' ');
    wake();
  }

  function draw() {
    const sharp = Math.min(MOST_SHARP, devicePixelRatio || 1);
    const [w, h] = [Math.round(width * sharp), Math.round(height * sharp)];
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    colours ??= holdColours(root, ids.map((id) => loadColour(units[id].tag)));
    drawn = paintHold(canvas.getContext('2d'), { width, height, sharp, scene, skins, marks, colours, rows, way, tagOf, view: viewOf(holdSeen.view, space.hangs) });
  }
  const pick = (event) => {
    if (!drawn) return -1;
    const area = canvas.getBoundingClientRect();
    return solidAt(scene, drawn.pointAt(event.clientX - area.left - canvas.clientLeft, event.clientY - area.top - canvas.clientTop), drawn.near);
  };
  const choose = (n) => { chosen = n < 0 || scene.solids[n].box === chosen ? null : scene.solids[n].box; show(); };

  let drag = null;
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button) return;
    drag = { x: event.clientX, y: event.clientY, ...holdSeen.view, moved: false };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y];
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
    drag.moved = true;
    canvas.classList.add('turning');
    turnTo(drag.yaw - dx * 0.4, drag.pitch + dy * 0.4);
  });
  const drop = () => { drag = null; canvas.classList.remove('turning'); };
  canvas.addEventListener('pointerup', (event) => { const click = drag && !drag.moved; drop(); if (click) choose(pick(event)); });
  canvas.addEventListener('pointercancel', drop);
  canvas.addEventListener('lostpointercapture', drop);
  canvas.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const by = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    const along = { PageDown: 1, PageUp: -1 }[event.key];
    if (!by && !along) return;
    event.preventDefault();
    if (by) { turn(...by); return; }
    if (!scene.solids.length) return;
    const now = chosen ? scene.solids.findIndex((s) => s.box === chosen) : along > 0 ? -1 : scene.solids.length;
    choose((now + along + scene.solids.length) % scene.solids.length);
  });
  // Tells the size, and whether it can be seen at all: hidden, it is 0.
  new ResizeObserver(([entry]) => {
    const [w, h] = [Math.floor(entry.contentRect.width), Math.floor(entry.contentRect.height)];
    [width, height] = [w, h];
    if (w && h && (stale || drawn?.width !== w || drawn.height !== h)) wake();
  }).observe(canvas);
  holdThemes ??= new MutationObserver(() => holdSeen.picture?.repaint());
  holdThemes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-alerts'] });
  show();
  return { root, turns, repaint: () => { colours = null; wake(); } };
}

/** Gives a node the colour of the load with that tag (style.css does the rest). Returns the node. */
function tintLoad(node, tag) {
  node.dataset.load = loadColour(tag);
  return node;
}

/** The theme's colours for the picture, and those of the loads, by name as loadColour() gives them. */
function holdColours(node, loads) {
  const style = getComputedStyle(node);
  const own = (name) => style.getPropertyValue(name).trim();
  const of = (name) => own(name).split(/\s+/).map(Number);
  const mix = (a, b, part) => a.map((v, i) => Math.round(v * part + b[i] * (1 - part)));
  const text = (c, alpha = 1) => `rgb(${c.join(' ')} / ${alpha})`;
  const light = (c) => c.reduce((sum, v, i) => sum + [0.2126, 0.7152, 0.0722][i] * (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4), 0.05);
  const [deep, deeper] = [of('--deep'), of('--deeper')];
  const [white, black] = [of('--load-light'), of('--load-dark')];
  const shades = loads.map((name) => {
    // Across, along and up: the light is from above. Not darker than this, or the hues come too close.
    const faces = [0.74, 0.87, 1].map((part) => mix(of(`--load-${name}`), deeper, part));
    const faint = faces.map((c) => mix(c, deep, 0.45));
    const ink = (c) => text(light(c) ** 2 > light(white) * light(black) ? black : white);
    return { faces: faces.map((c) => text(c)), dim: faint.map((c) => text(c)), ink: faces.map(ink), dimInk: faint.map(ink), pale: name === 'rest' };
  });
  return { shades, thin: text(deeper, 0.75), ink: own('--ink'), quiet: own('--quiet'), back: text(deeper, 0.86), floor: text(of('--tint'), 0.07), line: text(of('--tint'), 0.2), rim: text(of('--tint'), 0.55), ramp: text(of('--glow'), 0.3), rampRim: text(of('--glow'), 0.8),
    edges: { '': text(of('--tint'), 0.75), new: own('--accent'), more: own('--accent'), out: text(of('--good-rgb')), move: text(of('--warning-rgb')), now: own('--ink'), holds: text(of('--warning-rgb')) }, font: style.fontFamily };
}

/** A mark for each door, `deep` cells wide: [{ x: [from, to], y: [from, to], side, words, bare }], beside the grids of its room. `bare`: not drawn,
 *  for a grid planned by itself of which the deck knows no side to be the way out. */
function doorMarks(space, rows, deep) {
  const marks = [];
  for (const room of new Set(rows.map((row) => row.room))) {
    const own = space.grids.filter((g) => rows[g.row].room === room);
    const [low, high] = [0, 1].map((k) => [Math.min(...own.map((g) => g.at[k])), Math.max(...own.map((g) => g.at[k] + g.size[k]))]);
    for (const side of new Set(own.map((g) => g.out))) {
      const axis = side === 'left' || side === 'right' ? 0 : 1;
      const [from, to] = [low, high][axis];
      const place = [low, high];
      place[axis] = side === 'left' || side === 'front' ? [from - deep - 0.3, from - 0.3] : [to + 0.3, to + deep + 0.3];
      marks.push({ x: place[0], y: place[1], side, words: rows[own[0].row].name.split(',')[0], bare: rows[own[0].row].flat && own[0].seen.way[1] !== 'outer' });
    }
  }
  return marks;
}

/** Draws it. Returns { near, pointAt, width, height }, `pointAt` giving a point of the space for one of the canvas. */
function paintHold(g, { width, height, sharp, scene, skins, marks, colours, rows, way, tagOf, view }) {
  const { space } = scene;
  const { right, down, near } = view;
  const { low, high, end } = space;
  const flat = (p) => [p[0] * right[0] + p[1] * right[1], p[0] * down[0] + p[1] * down[1] + p[2] * down[2]];
  const RAMP = 1.6; // How far the mark for the ramp end goes, in cells.
  /** The marks for the ways in, on the floor: [{ x: [from, to], y: [from, to], words }], `words` only for doors. */
  const ends = end === 'doors' ? doorMarks(space, rows, 0.9) : end === 'open' ? [] : [{ x: [low[0], high[0]], y: end === 'front' ? [low[1] - RAMP - 0.3, low[1] - 0.3] : [high[1] + 0.3, high[1] + RAMP + 0.3] }];
  const corners = [];
  for (const { at, size } of space.grids) for (let i = 0; i < 8; i += 1) corners.push(flat([at[0] + (i & 1 ? size[0] : 0), at[1] + (i & 2 ? size[1] : 0), at[2] + (i & 4 ? size[2] : 0)]));
  for (const mark of ends) for (const x of mark.x) for (const y of mark.y) corners.push(flat([x, y, low[2]]));
  const range = (k) => [Math.min(...corners.map((c) => c[k])), Math.max(...corners.map((c) => c[k]))];
  const [[x0, x1], [y0, y1]] = [range(0), range(1)];
  const scale = Math.max(0.5, Math.min((width - 36) / (x1 - x0), (height - 64) / (y1 - y0)));
  const [ox, oy] = [width / 2 - (x0 + x1) / 2 * scale, height / 2 - (y0 + y1) / 2 * scale];
  const px = (p) => { const [a, b] = flat(p); return [ox + a * scale, oy + b * scale]; };
  const axes = [0, 1, 2].map((k) => [right[k] * scale, down[k] * scale]);
  g.setTransform(sharp, 0, 0, sharp, 0, 0);
  g.clearRect(0, 0, width, height);
  g.lineJoin = 'round';
  g.lineCap = 'round';
  const shape = (points) => { g.beginPath(); points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); };

  const drawFloors = () => {
    for (const { at, size } of space.grids) {
      const p = (x, y) => px([at[0] + x, at[1] + y, at[2]]);
      shape([p(0, 0), p(size[0], 0), p(size[0], size[1]), p(0, size[1])]);
      g.fillStyle = colours.floor;
      g.fill();
      g.strokeStyle = colours.rim;
      g.lineWidth = 1.2;
      g.stroke();
      g.beginPath();
      for (let i = 1; i < size[0]; i += 1) { g.moveTo(...p(i, 0)); g.lineTo(...p(i, size[1])); }
      for (let i = 1; i < size[1]; i += 1) { g.moveTo(...p(0, i)); g.lineTo(...p(size[0], i)); }
      g.strokeStyle = colours.line;
      g.lineWidth = 1;
      g.stroke();
    }
    for (const { x: [x0, x1], y: [a, b] } of ends.filter((mark) => !mark.bare)) {
      shape([px([x0, a, low[2]]), px([x1, a, low[2]]), px([x1, b, low[2]]), px([x0, b, low[2]])]);
      g.fillStyle = colours.ramp;
      g.fill();
      g.strokeStyle = colours.rampRim;
      g.lineWidth = 1.5;
      g.stroke();
    }
  };
  if (near[2] >= 0) drawFloors();

  // The boxes, square by square.
  const seen = new Map(); // solid -> { direction: true } for those with a side to the viewer.
  const starts = new Map(space.grids.map((grid) => [grid.index, px(grid.at)]));
  const GROW = 0.5; // Within a box the squares overlap a little, or the seams would show.
  const lengths = axes.map(([x, y]) => Math.hypot(x, y) || 1);
  paintOrder(scene, skins, near, (grid, x, y, z, d, n, code) => {
    const axis = d >> 1;
    const [o, a, b] = [axes[axis], axes[(axis + 1) % 3], axes[(axis + 2) % 3]];
    const start = starts.get(grid.index);
    let sx = start[0] + x * axes[0][0] + y * axes[1][0] + z * axes[2][0];
    let sy = start[1] + x * axes[0][1] + y * axes[1][1] + z * axes[2][1];
    if (d & 1) { sx += o[0]; sy += o[1]; }
    if (!seen.has(n)) seen.set(n, new Set());
    seen.get(n).add(d);
    const edges = [(code >> 1) & 3, (code >> 3) & 3, (code >> 5) & 3, (code >> 7) & 3];
    const mark = marks[n];
    const shade = colours.shades[mark.shade];
    const [ga, gb] = [GROW / lengths[(axis + 1) % 3], GROW / lengths[(axis + 2) % 3]];
    const [a0, a1, b0, b1] = [edges[3] ? 0 : -ga, edges[1] ? 1 : 1 + ga, edges[0] ? 0 : -gb, edges[2] ? 1 : 1 + gb];
    g.beginPath();
    g.moveTo(sx + a0 * a[0] + b0 * b[0], sy + a0 * a[1] + b0 * b[1]);
    g.lineTo(sx + a1 * a[0] + b0 * b[0], sy + a1 * a[1] + b0 * b[1]);
    g.lineTo(sx + a1 * a[0] + b1 * b[0], sy + a1 * a[1] + b1 * b[1]);
    g.lineTo(sx + a0 * a[0] + b1 * b[0], sy + a0 * a[1] + b1 * b[1]);
    g.closePath();
    g.fillStyle = (mark.dim ? shade.dim : shade.faces)[axis];
    g.fill();
    const colour = colours.edges[mark.mark || mark.state];
    if ((mark.state === 'out' || mark.state === 'move') && !mark.dim) { // Stripes, and crossed ones for what is in the way.
      g.beginPath();
      for (const [u0, v0, u1, v1] of mark.state === 'out' ? [[0, 0.5, 0.5, 0], [0.5, 1, 1, 0.5]] : [[0, 0.5, 0.5, 0], [0.5, 1, 1, 0.5], [0, 0.5, 0.5, 1], [0.5, 0, 1, 0.5]]) {
        g.moveTo(sx + u0 * a[0] + v0 * b[0], sy + u0 * a[1] + v0 * b[1]);
        g.lineTo(sx + u1 * a[0] + v1 * b[0], sy + u1 * a[1] + v1 * b[1]);
      }
      g.strokeStyle = shade.pale ? colours.back : colours.edges[mark.state]; // Light on light would not be seen.
      g.globalAlpha = 0.4;
      g.lineWidth = 1;
      g.stroke();
      g.globalAlpha = 1;
    }
    const line = (kind) => {
      g.beginPath();
      if (edges[0] === kind) { g.moveTo(sx, sy); g.lineTo(sx + a[0], sy + a[1]); }
      if (edges[1] === kind) { g.moveTo(sx + a[0], sy + a[1]); g.lineTo(sx + a[0] + b[0], sy + a[1] + b[1]); }
      if (edges[2] === kind) { g.moveTo(sx + b[0], sy + b[1]); g.lineTo(sx + a[0] + b[0], sy + a[1] + b[1]); }
      if (edges[3] === kind) { g.moveTo(sx, sy); g.lineTo(sx + b[0], sy + b[1]); }
      g.stroke();
    };
    if (edges.includes(1)) { g.strokeStyle = colours.thin; g.lineWidth = 1.2; line(1); }
    if (edges.includes(2)) {
      const thick = mark.mark === 'now' ? 3.5 : mark.mark || mark.state ? 2.2 : 1.2;
      if (mark.dim) g.globalAlpha = 0.4;
      if (shade.pale) { // A dark line under the light one, with flat ends: round ones would cut into the square before.
        g.strokeStyle = colours.back;
        g.lineWidth = thick + 2.5;
        g.lineCap = 'butt';
        line(2);
        g.lineCap = 'round';
      }
      g.strokeStyle = colour;
      g.lineWidth = thick;
      if (mark.state === 'out' && !mark.mark) g.setLineDash([5, 4]);
      line(2);
      g.setLineDash([]);
      g.globalAlpha = 1;
    }
  });
  if (near[2] < 0) drawFloors();

  // Words. Each one only where nothing is in front of it, and none over another.
  const taken = [];
  const clear = (x, y, w, h) => !taken.some((t) => Math.abs(t[0] - x) < (t[2] + w) / 2 && Math.abs(t[1] - y) < (t[3] + h) / 2);
  const centre = [0, 1, 2].map((k) => (low[k] + high[k]) / 2);
  const pointAt = (x, y) => {
    const [cu, cv] = flat(centre);
    const [u, v] = [(x - ox) / scale - cu, (y - oy) / scale - cv];
    return centre.map((c, k) => c + u * right[k] + v * down[k]);
  };
  const shows = (n, x, y) => solidAt(scene, pointAt(x, y), near) === n;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const widths = new Map();
  const wide = (words) => { // For a size of 1.
    if (!widths.has(words)) { g.font = `700 20px ${colours.font}`; widths.set(words, g.measureText(words).width / 20); }
    return widths.get(words);
  };
  const byUnit = new Map();
  for (const [n, faces] of seen) {
    const { unit } = scene.solids[n].box;
    if (!byUnit.has(unit)) byUnit.set(unit, []);
    byUnit.get(unit).push([n, faces]);
  }
  /** The sides of a box for words, upright in the middle, the best first: [{ x, y, size, axis }]. */
  const spotsOn = (n, faces, words) => {
    const { grid, at, size } = scene.solids[n];
    const spots = [];
    for (const d of faces) {
      const axis = d >> 1;
      const [j, k] = [(axis + 1) % 3, (axis + 2) % 3];
      const middle = at.map((v, i) => grid.at[i] + v + (i === axis ? (d & 1 ? size[i] : 0) : size[i] / 2));
      const [a, b] = [axes[j].map((v) => v * size[j] / 2), axes[k].map((v) => v * size[k] / 2)];
      const area = a[0] * b[1] - a[1] * b[0];
      if (Math.abs(area) < 1) continue;
      const [hw, hh] = [wide(words) / 2 + 0.15, 0.55];
      const reach = Math.max(...[1, -1].flatMap((s) => [Math.abs(hw * b[1] - s * hh * b[0]), Math.abs(s * hh * a[0] - hw * a[1])])) / Math.abs(area);
      const [x, y] = px(middle);
      spots.push({ x, y, size: 1 / reach, axis });
    }
    return spots.sort((a, b) => b.size - a.size);
  };
  const write = (words, x, y, size, colour) => { g.font = `700 ${size.toFixed(1)}px ${colours.font}`; g.fillStyle = colour; g.fillText(words, x, y); };
  const plate = (words, x, y, size, colour, strong) => {
    const [w, h] = [wide(words) * size + 10, size + 7];
    g.beginPath();
    g.roundRect(x - w / 2, y - h / 2, w, h, 4);
    g.fillStyle = colours.back;
    g.fill();
    g.strokeStyle = colour;
    g.lineWidth = strong ? 2 : 1;
    g.stroke();
    write(words, x, y + 0.5, size, colours.ink);
    taken.push([x, y, w, h]);
  };
  // The box it is about first: its label is never left out.
  const now = marks.findIndex((m) => m.mark === 'now');
  if (now >= 0) {
    const { box, grid, at, size } = scene.solids[now];
    const words = `${tagOf(box.unit)} · ${box.size}`;
    const spot = seen.has(now) ? spotsOn(now, seen.get(now), words).find((s) => s.size >= 14 && shows(now, s.x, s.y)) : null;
    let [x, y] = spot ? [spot.x, spot.y] : px(at.map((v, k) => grid.at[k] + v + size[k] / 2));
    // Above a box that it would cover.
    if (!spot) y = Math.max(14, y - size.reduce((sum, v, k) => sum + v * Math.abs(axes[k][1]), 0) / 2 - 14);
    plate(words, x, y, 14, colours.edges.now, true);
  }
  for (const [unit, boxes] of byUnit) {
    const tag = tagOf(unit);
    const [least, most] = [11, 17];
    const spots = [];
    for (const [n, faces] of boxes) {
      if (n === now) continue;
      const words = [`${tag} · ${scene.solids[n].box.size}`, tag];
      const fit = words.flatMap((text) => spotsOn(n, faces, text).filter((s) => s.size >= least).map((s) => ({ text, ...s, size: Math.min(most, s.size) })));
      if (fit.length) spots.push({ n, fit });
    }
    // With many small boxes, one plate says it better than a letter on each.
    let written = 0;
    if (boxes.length <= 20) {
      for (const { n, fit } of spots) {
        const best = fit.find((s) => { const half = wide(s.text) * s.size / 2; return clear(s.x, s.y, half * 2, s.size) && [0, -half, half].every((q) => shows(n, s.x + q, s.y)); });
        if (!best) continue;
        const { text, x, y, size, axis } = best;
        const shade = colours.shades[marks[n].shade];
        write(text, x, y, size, (marks[n].dim ? shade.dimInk : shade.ink)[axis]);
        taken.push([x, y, wide(text) * size, size]);
        written += 1;
      }
    }
    if (written) continue;
    const middles = boxes.filter(([n]) => n !== now).map(([n, faces]) => ({ n, ...spotsOn(n, faces, tag)[0] })).filter((s) => s.size);
    if (!middles.length) continue;
    const [cx, cy] = ['x', 'y'].map((k) => middles.reduce((sum, m) => sum + m[k], 0) / middles.length);
    const far = (m) => Math.hypot(m.x - cx, m.y - cy);
    const size = 14;
    const spot = middles.sort((a, b) => far(a) - far(b)).find((m) => clear(m.x, m.y, wide(tag) * size + 10, size + 7) && shows(m.n, m.x, m.y));
    if (spot) plate(tag, spot.x, spot.y, size, colours.edges[marks[spot.n].state], Boolean(marks[spot.n].state));
  }

  // The ends of the ship, outside the space that boxes can take.
  const solids = space.grids.flatMap(({ at, size }) => [0, 1, 2].map((axis) => {
    const [j, k] = [(axis + 1) % 3, (axis + 2) % 3];
    return (near[axis] > 0 ? [0, 1] : [1, 0]).slice(0, 1).map((far) => {
      const p = at.map((v, i) => (i === axis ? v + (far ? 0 : size[i]) : v));
      return [px(p), axes[j].map((v) => v * size[j]), axes[k].map((v) => v * size[k])];
    })[0];
  })).filter(([, a, b]) => Math.abs(a[0] * b[1] - a[1] * b[0]) > 1);
  const covers = (x, y, over = solids) => over.some(([p, a, b]) => {
    const area = a[0] * b[1] - a[1] * b[0];
    const [u, v] = [((x - p[0]) * b[1] - (y - p[1]) * b[0]) / area, (a[0] * (y - p[1]) - a[1] * (x - p[0])) / area];
    return u > 0 && u < 1 && v > 0 && v < 1;
  });
  const middle = px(centre);
  // The names of the ends also keep off the marks of doors.
  const kept = end !== 'doors' ? solids : [...solids, ...ends.map(({ x: [x0, x1], y: [a, b] }) => [px([x0, a, low[2]]), axes[0].map((v) => v * (x1 - x0)), axes[1].map((v) => v * (b - a))])];
  for (const [name, y, sign] of rows[0].flat ? [] : [['front', low[1], -1], ['rear', high[1], 1]]) {
    const isRamp = name === end;
    const words = isRamp ? `${way === 'ramp' ? 'Ramp' : 'Opening'} · ${name} of the ship` : `${name === 'front' ? 'Front' : 'Rear'} of the ship`;
    const size = isRamp ? 14 : 13;
    const [w, h] = [wide(words) * size + (isRamp ? 12 : 0), size + (isRamp ? 8 : 2)];
    let [x, v] = px([centre[0], y + sign * (isRamp ? RAMP / 2 + 0.3 : end === 'doors' ? 2.4 : 0.8), low[2]]); // Beyond the mark of a door there.
    let [dx, dy] = [x - middle[0], v - middle[1]];
    const long = Math.hypot(dx, dy);
    [dx, dy] = long < 20 ? [0, sign * near[1] > 0 ? 1 : -1] : [dx / long, dy / long];
    const free = () => ![-0.5, -0.25, 0, 0.25, 0.5].some((s) => [-0.5, 0.5].some((t) => covers(x + s * w, v + t * h, kept))) && clear(x, v, w, h);
    const [left, below] = [w / 2 + 3, h / 2 + 3];
    x = Math.max(left, Math.min(width - left, x));
    for (let i = 0; i < 300 && !free(); i += 1) { // At the side of the picture, on along it.
      const on = x + dx * 3;
      const stop = on < left || on > width - left;
      if (!stop) x = on;
      v += stop ? Math.sign(dy || -1) * 3 : dy * 3;
    }
    v = Math.max(below, Math.min(height - below, v));
    if (isRamp) plate(words, x, v, size, colours.rampRim, true);
    else { write(words, x, v, size, colours.quiet); taken.push([x, v, w, h]); }
  }
  // Which grid is which, if they are laid flat: beside it on the viewer's side, or on its floor. Those with boxes first.
  if (rows[0].flat) {
    const full = new Set(scene.solids.map((s) => s.grid.index));
    for (const { index, row, at: [x, y], size: [dx, dy] } of [...space.grids].sort((a, b) => full.has(b.index) - full.has(a.index))) {
      const words = rows[row].name;
      const [w, h] = [wide(words) * 11 + 10, 18];
      const spots = [[x + dx / 2, near[1] > 0 ? y + dy + 1.5 : y - 1.5], [near[0] > 0 ? x + dx + 1.5 : x - 1.5, y + dy / 2], [x + dx / 2, y + dy / 2], [x + dx / 2, near[1] > 0 ? y - 1.5 : y + dy + 1.5]]
        .map(([a, b]) => px([a, b, low[2]])).map(([a, b]) => [Math.max(w / 2 + 3, Math.min(width - w / 2 - 3, a)), Math.max(h / 2 + 3, Math.min(height - h / 2 - 3, b))])
        .filter(([a, b]) => clear(a, b, w, h));
      const onBoxes = ([a, b]) => [-0.5, 0, 0.5].some((s) => [-0.5, 0.5].some((t) => solidAt(scene, pointAt(a + s * w, b + t * h), near) >= 0));
      const spot = spots.find((s) => !onBoxes(s)) ?? (full.has(index) ? spots[0] : null);
      if (spot) plate(words, ...spot, 11, colours.rim);
    }
  }
  // Which room is which, at the doors on the viewer's side.
  else if (end === 'doors') {
    const facing = { left: near[0] < -0.2, right: near[0] > 0.2, front: near[1] < 0, rear: near[1] > 0 };
    for (const { x, y, side, words } of ends.filter((mark) => facing[mark.side]).sort((a, b) => b.words.length - a.words.length)) {
      const out = { left: [-1.6, 0], right: [1.6, 0], front: [0, -1.4], rear: [0, 1.4] }[side];
      const [a, b] = px([(x[0] + x[1]) / 2 + out[0], (y[0] + y[1]) / 2 + out[1], low[2]]);
      const w = wide(words) * 12;
      const at = Math.max(w / 2 + 3, Math.min(width - w / 2 - 3, a));
      if (clear(at, b, w, 13) && !covers(at, b)) { write(words, at, b, 12, colours.ink); taken.push([at, b, w, 13]); }
    }
  }
  // Which bay is which: seen from the front, the left one is on the right.
  else if (rows.length === 2 || rows.length === 3) {
    rows.forEach((row, r) => {
      const own = space.grids.filter((q) => q.row === r);
      const x = (Math.min(...own.map((q) => q.at[0])) + Math.max(...own.map((q) => q.at[0] + q.size[0]))) / 2;
      const y = near[1] > 0 ? Math.max(...own.map((q) => q.at[1] + q.size[1])) + 0.9 : Math.min(...own.map((q) => q.at[1])) - 0.9;
      const [a, b] = px([x, y, low[2]]);
      const w = wide(row.name) * 12;
      if (clear(a, b, w, 12) && !covers(a, b)) { write(row.name, a, b, 12, colours.ink); taken.push([a, b, w, 12]); }
    });
  }
  return { near, pointAt, width, height };
}

if (typeof module !== 'undefined') module.exports = { doorMarks, holdSpace, sceneOf, whatHolds, orderOut, boxMoves, boxesAt, startView, viewOf, gridOrder, skinOf, paintOrder, solidAt, loadColour };
