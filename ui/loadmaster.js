'use strict';

// Where to put each contract's boxes, for the Load master view of the Contracts window. Kept free of the
// page so it can be checked in node. Uses packBoxes and boxCount from cargo.js.
//
// The game tags each box with its contract but shows only the goods, so two contracts' boxes of the same
// goods cannot be told apart once mixed. Every load therefore gets a part of a grid to itself, across its
// full width (or that of one side, see `halves`), from the end furthest from the ramp towards it. The sizes and positions of the grids are
// FleetYards.net's. It does not say where a ship's ramp is: the player does.
//
// This is a plan. The deck cannot see where a box really is.

const CELL = 1.25;
/** Grids this far apart along the ship, or overlapping this little across it, count as beside each other. */
const HALF_CELL = CELL / 2;

/**
 * The rows of grids from left to right, each { name, holds: [{ index, words, rank, x, y, z, max_box, left, right }] } from the
 * end furthest from the ramp to the nearest. `rank`: the same for grids side by side. `left` and
 * `right`: its edges, in metres across the ship. `x` is across the ship and `y` along it. A grid is behind another if they overlap across the
 * ship. `end`: 'front' or 'rear', where the ramp is. `halves`: with every wide grid as two, side by side, for
 * when loads do not fit one behind the other. `words` says where a grid is. Null if the place of a grid is not known, or if one
 * does not stand upright: such ships carry their boxes outside, where all can be reached.
 */
function loadRows(holds, end, halves = false) {
  if (holds.length === 0 || !holds.every((h) => ['across', 'along', 'height'].every((k) => Number.isFinite(h.place?.[k])))) return null;
  const all = holds.map((h, index) => {
    const [x, y] = h.place.turned ? [h.y, h.x] : [h.x, h.y];
    return { index: String(index), x, y, z: h.z, max_box: h.max_box, across: h.place.across, along: h.place.along };
  });
  const inTwo = (hold) => {
    if (!halves || hold.x < 4) return [hold];
    const left = 2 * Math.round(hold.x / 4); // Large boxes are two cells wide.
    return [
      { ...hold, index: `${hold.index} left`, x: left, across: hold.across - (hold.x - left) * HALF_CELL },
      { ...hold, index: `${hold.index} right`, x: hold.x - left, across: hold.across + left * HALF_CELL },
    ];
  };
  const overlaps = (a, b) => Math.min(a.across + a.x * HALF_CELL, b.across + b.x * HALF_CELL)
    - Math.max(a.across - a.x * HALF_CELL, b.across - b.x * HALF_CELL) > HALF_CELL;
  let rows = [];
  for (const hold of all) {
    const same = rows.filter((row) => row.some((other) => overlaps(hold, other)));
    rows = [...rows.filter((row) => !same.includes(row)), [...same.flat(), hold]];
  }
  const middle = (row) => row.reduce((sum, h) => sum + h.across * h.x * h.y, 0) / row.reduce((sum, h) => sum + h.x * h.y, 0);
  rows.sort((a, b) => middle(a) - middle(b));
  const names = { 1: ['Hold'], 2: ['Left', 'Right'], 3: ['Left', 'Middle', 'Right'] }[rows.length] ?? rows.map((_, i) => `Row ${i + 1} from the left`);
  return rows.map((whole, i) => {
    const row = whole.flatMap(inTwo).sort((a, b) => (end === 'rear' ? a.along - b.along : b.along - a.along) || a.across - b.across);
    let rank = 0;
    const ranks = row.map((h, k) => (k && Math.abs(h.along - row[k - 1].along) > HALF_CELL ? (rank += 1) : rank));
    const bay = { Hold: '', Left: 'left bay', Middle: 'middle bay', Right: 'right bay' }[names[i]] ?? names[i].toLowerCase();
    const holds = row.map((h, k) => {
      const beside = row.filter((_, n) => ranks[n] === ranks[k]);
      const fromFront = end === 'rear' ? ranks[k] : rank - ranks[k];
      const part = rank === 0 ? '' : rank === 1 ? ['front part', 'rear part'][fromFront] : `part ${fromFront + 1} from the front`;
      const side = beside.length === 1 ? '' : beside.length === 2 ? ['left side', 'right side'][beside.indexOf(h)] : `${beside.indexOf(h) + 1} from the left`;
      return { index: h.index, words: [bay, part, side].filter(Boolean).join(', ') || 'the hold', rank: ranks[k], x: h.x, y: h.y, z: h.z, max_box: h.max_box, left: h.across - h.x * HALF_CELL, right: h.across + h.x * HALF_CELL };
    });
    return { name: names[i], holds };
  });
}

/** Whether cargo in the grid `near` is between the ramp and cargo in `far`, both of one row. */
const isBefore = (near, far) => near.rank > far.rank && Math.min(near.right, far.right) - Math.max(near.left, far.left) > HALF_CELL;

const packed = new Map();
/** The boxes that fit the first `y` cells of a grid, and how many cells along it they take. */
function packInto(boxes, hold, y) {
  const key = JSON.stringify([boxes, hold.x, y, hold.z, hold.max_box]);
  if (packed.has(key)) return packed.get(key);
  const pack = (length) => packBoxes(boxes, [{ x: hold.x, y: length, z: hold.z, max_box: hold.max_box }]);
  const all = pack(y);
  let length = boxCount(all.placed) ? y : 0;
  if (length) for (let shorter = 1; shorter < y; shorter += 1) if (boxCount(pack(shorter).placed) === boxCount(all.placed)) { length = shorter; break; }
  const result = { placed: all.placed, left: all.left, length };
  if (packed.size > 5000) packed.clear();
  packed.set(key, result);
  return result;
}

/**
 * Puts boxes into the row `first`, then into the others if it is full: { pieces, left }. `pieces` are what
 * is on board already, each { unit, row, hold, rank, from, length, boxes }: nothing goes behind them.
 * `at`: the grid of that row to begin with, else the furthest from the ramp that can be reached.
 */
function putInto(rows, pieces, unit, boxes, first, at = null) {
  const added = [];
  let left = boxes;
  for (const r of [first, ...rows.keys()].filter((r, i) => i === 0 || r !== first)) {
    const here = pieces.filter((p) => p.row === r);
    const taken = rows[r].holds.filter((h) => here.some((p) => p.hold === h.index));
    const start = r === first ? rows[r].holds.find((h) => h.index === at) : null;
    for (const hold of start ? [start, ...rows[r].holds.filter((h) => h !== start && h.rank >= start.rank)] : rows[r].holds) {
      if (boxCount(left) === 0) return { pieces: added, left };
      if (taken.some((h) => isBefore(h, hold))) continue;
      const from = Math.max(0, ...here.filter((p) => p.hold === hold.index).map((p) => p.from + p.length));
      if (from >= hold.y) continue;
      const fit = packInto(left, hold, hold.y - from);
      if (!fit.length) continue;
      added.push({ unit, row: r, hold: hold.index, rank: hold.rank, from, length: fit.length, boxes: fit.placed });
      left = fit.left;
    }
  }
  return { pieces: added, left };
}

const LAYOUTS = 200; // Kept after each load.
/**
 * Where each load goes, so that the least cargo has to be moved out of the way of other cargo.
 * - `units`: { id: { boxes, scu } }. `stops`: the route, each { load: [id], unload: [id] }.
 * - `aboard`: the pieces on board before the first stop.
 * Returns { moved, steps: [{ before, after, load: [{ unit, row, hold, behind }], blocks: [{ unit, of }] }] }, `load`
 * in the order to load, `behind` the unit it goes in front of or null, and `blocks` the units in the way
 * `of` one to be unloaded. Or null if the loads do not fit with a part of a grid each.
 */
function planStowage({ rows, units, stops, aboard = [] }) {
  const leaves = (id) => { const at = stops.findIndex((s) => s.unload.includes(id)); return at < 0 ? Infinity : at; };
  const holdOf = new Map(rows.flatMap((row) => row.holds.map((h) => [h.index, h])));
  /** Whether the piece `q` is in the way of the piece `p`. */
  const inWay = (q, p) => q.row === p.row && ((q.hold === p.hold && q.from > p.from) || isBefore(holdOf.get(q.hold), holdOf.get(p.hold)));
  let layouts = [{ cost: 0, moved: 0, pieces: aboard, steps: [] }];
  for (const stop of stops) {
    layouts = layouts.map((layout) => {
      const blocks = [];
      for (const id of stop.unload) {
        for (const p of layout.pieces.filter((x) => x.unit === id)) {
          for (const q of layout.pieces) {
            if (stop.unload.includes(q.unit) || !inWay(q, p)) continue;
            const known = blocks.find((b) => b.unit === q.unit);
            if (!known) blocks.push({ unit: q.unit, of: [id] });
            else if (!known.of.includes(id)) known.of.push(id);
          }
        }
      }
      const moved = blocks.reduce((sum, b) => sum + units[b.unit].scu, 0);
      const pieces = layout.pieces.filter((p) => !stop.unload.includes(p.unit));
      return { cost: layout.cost + moved, moved: layout.moved + moved, pieces, steps: [...layout.steps, { before: layout.pieces, after: pieces, load: [], blocks }] };
    });
    // Of what comes on here, the cargo that leaves last goes in first.
    for (const id of [...stop.load].sort((a, b) => leaves(b) - leaves(a) || units[b].scu - units[a].scu)) {
      const next = [];
      for (const layout of layouts) {
        for (const [row, hold] of rows.flatMap((r, i) => r.holds.map((h) => [i, h.index]))) {
          const put = putInto(rows, layout.pieces, id, units[id].boxes, row, hold);
          if (boxCount(put.left) || put.pieces[0]?.hold !== hold) continue;
          const at = put.pieces[0];
          const behind = layout.pieces.filter((p) => inWay(at, p))
            .sort((a, b) => b.rank - a.rank || b.from - a.from)[0]?.unit ?? null;
          const pieces = [...layout.pieces, ...put.pieces];
          const step = layout.steps.at(-1);
          const steps = [...layout.steps.slice(0, -1), { ...step, after: pieces, load: [...step.load, { unit: id, row, hold, behind }] }];
          // What it will be in the way of, so that good layouts are not dropped too early; and a little
          // against spreading one load over several rows.
          const ahead = [...new Set(layout.pieces.filter((p) => leaves(p.unit) < leaves(id)
            && put.pieces.some((q) => inWay(q, p))).map((p) => leaves(p.unit)))].length;
          const spread = put.pieces.length - 1;
          next.push({ cost: layout.cost + spread / 100, guess: layout.cost + spread / 100 + ahead * units[id].scu, moved: layout.moved, pieces, steps });
        }
      }
      layouts = next.sort((a, b) => a.guess - b.guess).slice(0, LAYOUTS);
    }
  }
  const best = layouts.sort((a, b) => a.cost - b.cost)[0];
  return best ? { moved: best.moved, steps: best.steps } : null;
}

if (typeof module !== 'undefined') module.exports = { loadRows, putInto, planStowage };
