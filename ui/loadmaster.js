'use strict';

// Where to put each contract's boxes, for the Load master view of the Contracts window. Kept free of the
// page so it can be checked in node. Uses BOX_CELLS and boxCount from cargo.js.
//
// The game shows only the goods of a box, not its contract, so two contracts' boxes of the same goods
// cannot be told apart once mixed. Every load therefore gets a part of a grid to itself if there is room
// for that. If not, narrower parts side by side, then one part for loads that leave at the same stop, and
// last any loads on top of each other. On one that leaves earlier only if there is no plan otherwise. Every box has a place of its own. It comes out towards the ramp, so a box in front of
// it, or standing on it, is in its way: players report that a box is held in until those are moved.
// The sizes and positions of the grids are FleetYards.net's. It does not say where a ship's ramp is.
//
// This is a plan. The deck cannot see where a box really is.

const CELL = 1.25;
/** Grids this far apart along the ship, or overlapping this little across it, count as beside each other. */
const HALF_CELL = CELL / 2;

/**
 * The rows of grids from left to right, each { name, holds: [{ index, words, rank, x, y, z, max_box, left, right }] } from the
 * end furthest from the ramp to the nearest. `flip`: filled from its right side, as the mirror image of one like it on the left. `rank`: the same for grids side by side. `left` and
 * `right`: its edges, in metres across the ship. `x` is across the ship and `y` along it. A grid is behind another if they overlap across the
 * ship. `end`: 'front' or 'rear', where the ramp is. `words` says where a grid is. Null if the place of a grid is not known, or if one
 * does not stand upright: such ships carry their boxes outside, where all can be reached.
 */
function loadRows(holds, end) {
  if (holds.length === 0 || !holds.every((h) => ['across', 'along', 'height'].every((k) => Number.isFinite(h.place?.[k])))) return null;
  const all = holds.map((h, index) => {
    const [x, y] = h.place.turned ? [h.y, h.x] : [h.x, h.y];
    return { index: String(index), x, y, z: h.z, max_box: h.max_box, across: h.place.across, along: h.place.along, height: h.place.height };
  });
  const overlaps = (a, b) => Math.min(a.across + a.x * HALF_CELL, b.across + b.x * HALF_CELL)
    - Math.max(a.across - a.x * HALF_CELL, b.across - b.x * HALF_CELL) > HALF_CELL;
  let rows = [];
  for (const hold of all) {
    const same = rows.filter((row) => row.some((other) => overlaps(hold, other)));
    rows = [...rows.filter((row) => !same.includes(row)), [...same.flat(), hold]];
  }
  // Such a pair is filled from its outer sides, so that the high stacks stand at the hull on both.
  const twin = (h) => h.across > HALF_CELL && all.some((o) => o.x === h.x && o.y === h.y && Math.abs(o.across + h.across) < HALF_CELL && Math.abs(o.along - h.along) < HALF_CELL && Math.abs(o.height - h.height) < HALF_CELL);
  const middle = (row) => row.reduce((sum, h) => sum + h.across * h.x * h.y, 0) / row.reduce((sum, h) => sum + h.x * h.y, 0);
  rows.sort((a, b) => middle(a) - middle(b));
  const names = { 1: ['Hold'], 2: ['Left', 'Right'], 3: ['Left', 'Middle', 'Right'] }[rows.length] ?? rows.map((_, i) => `Row ${i + 1} from the left`);
  return rows.map((whole, i) => {
    const row = [...whole].sort((a, b) => (end === 'rear' ? a.along - b.along : b.along - a.along) || a.across - b.across);
    let rank = 0;
    const ranks = row.map((h, k) => (k && Math.abs(h.along - row[k - 1].along) > HALF_CELL ? (rank += 1) : rank));
    const bay = { Hold: '', Left: 'left bay', Middle: 'middle bay', Right: 'right bay' }[names[i]] ?? names[i].toLowerCase();
    // Beside each other, or one above the other, as on the floor and the ceiling of a hangar.
    const sidesOf = ([a, b]) => (!overlaps(a, b) ? ['left side', 'right side'] : a.height <= b.height ? ['lower grid', 'upper grid'] : ['upper grid', 'lower grid']);
    const holds = row.map((h, k) => {
      const beside = row.filter((_, n) => ranks[n] === ranks[k]);
      const fromFront = end === 'rear' ? ranks[k] : rank - ranks[k];
      const part = rank === 0 ? '' : rank === 1 ? ['front part', 'rear part'][fromFront] : `part ${fromFront + 1} from the front`;
      const side = beside.length === 1 ? '' : beside.length === 2 ? sidesOf(beside)[beside.indexOf(h)] : `${beside.indexOf(h) + 1} from the left`;
      return { index: h.index, words: [bay, part, side].filter(Boolean).join(', ') || 'the hold', rank: ranks[k], x: h.x, y: h.y, z: h.z, max_box: h.max_box, left: h.across - h.x * HALF_CELL, right: h.across + h.x * HALF_CELL, ...(twin(h) ? { flip: true } : {}) };
    });
    return { name: names[i], holds };
  });
}

/**
 * The same for a ship whose grids are loaded through different doors: a row for each room and side of the ship, seen
 * from its own door, so that no row is in the way of another. `doors`: for each grid what gridDoors in ships.js knows of it,
 * { room, name, side, doors, split, words, ways }. A grid with a door on both sides is planned in two parts, `split` cells of it from the
 * left door and the rest from the right one. But a 24 SCU box needs the full width: in the rooms of the set `whole` all of that
 * grid goes through the right door.
 * Each row has { name, room, side, out, next, walk, holds } and each grid also { out, way, whole, at, size, open }. `out` is the door, 'left', 'right', 'front' or
 * 'rear'. Behind a side door `x` is along the ship, from the front, and `y` across it, so `left` and `right` are along it too.
 * `at` and `size`: the grid in the ship's own directions, across and along, from its front left corner, in cells.
 * `way`: how to say it, see GRID_DOORS. `open`: its edges that lead to a door. `whole`: such a grid in one, so `words` does not tell the side. `walk`: how far it is to each row, and `next`: the other rows from the nearest on.
 */
function doorRows(holds, doors, whole = new Set()) {
  const parts = holds.flatMap((h, i) => {
    const d = doors[i];
    const [x, y] = h.place.turned ? [h.y, h.x] : [h.x, h.y];
    const part = (id, from, width, side, out, whole = false) => ({ index: `${i}${id}`, z: h.z, max_box: h.max_box, room: d.room, name: d.name, side, out, whole, way: d.ways[out], open: d.doors, note: d.words,
      size: [width, y], at: [h.place.across / CELL - x / 2 + from, h.place.along / CELL - y / 2] });
    if (d.doors.length < 2) return [part('', 0, x, d.side, d.doors[0])];
    if (whole.has(d.room)) return [part('', 0, x, 'right', 'right', true)];
    return [part('l', 0, d.split, 'left', 'left'), part('r', d.split, x - d.split, 'right', 'right')];
  });
  const sides = ['left', '', 'right'];
  const groups = new Map();
  for (const p of parts.sort((a, b) => a.room - b.room || sides.indexOf(a.side) - sides.indexOf(b.side))) {
    const key = `${p.room} ${p.side}`;
    if (groups.has(key)) groups.get(key).push(p); else groups.set(key, [p]);
  }
  const rows = [...groups.values()].map((list) => {
    const [{ room, name, side, out }] = list;
    const wide = out === 'left' || out === 'right' ? 1 : 0; // The axis of the ship that is `x` as seen from the door.
    const depth = (p) => (p.at[1 - wide] + p.size[1 - wide] / 2) * (out === 'left' || out === 'front' ? -1 : 1);
    const own = [];
    for (const p of list.sort((a, b) => depth(a) - depth(b))) {
      const left = p.at[wide] * CELL;
      const right = left + p.size[wide] * CELL;
      const behind = own.filter((o) => Math.min(o.right, right) - Math.max(o.left, left) > HALF_CELL);
      own.push({ index: p.index, words: [name, side && !p.whole && `${side} side`, p.note].filter(Boolean).join(', '), whole: p.whole, rank: Math.max(-1, ...behind.map((o) => o.rank)) + 1,
        x: p.size[wide], y: p.size[1 - wide], z: p.z, max_box: p.max_box, left, right, out, way: p.way, at: p.at, size: p.size, open: p.open });
    }
    return { name: `${name[0].toUpperCase()}${name.slice(1)}${side && `, ${side} side`}`, room, side, out, holds: own.sort((a, b) => a.rank - b.rank || b.x * b.y * b.z - a.x * a.y * a.z) };
  });
  // From door to door: along the ship, or all the way round it.
  const far = (a, b) => Math.abs(a.room - b.room) + (a.side && b.side && a.side !== b.side ? 5 : 0);
  for (const row of rows) row.walk = rows.map((other) => far(row, other));
  for (const [i, row] of rows.entries()) row.next = [...rows.keys()].filter((r) => r !== i).sort((a, b) => row.walk[a] - row.walk[b] || a - b);
  return rows;
}
/**
 * The rooms in which a grid with a door on both sides is loaded through one of them, for 24 SCU boxes: as many as those need,
 * or `all` that can be. A set for doorRows. `cargo`: [{ boxes, at, stop, grids, sure, row }], each load of the route: on board from the stop `at` (null if it is
 * already) to `stop`, `grids` being the `index` of each grid its boxes have a place in, if they have one, and `row` its row if
 * only that is known. A room in use stays as it is, and with `all` only if its cargo is on board for `sure`.
 */
function wholeRooms(holds, doors, cargo, all) {
  const both = new Map(holds.flatMap((_, i) => (doors[i].doors.length > 1 ? [[doors[i].room, i]] : [])));
  const [whole, halves] = [new Set(), new Set()];
  const rows = doorRows(holds, doors);
  for (const { grids, sure } of cargo) for (const index of all && !sure ? [] : grids ?? []) {
    const { room } = doors[Number.parseInt(index, 10)] ?? {};
    if (both.get(room) === Number.parseInt(index, 10)) (/[lr]$/.test(index) ? halves : whole).add(room);
  }
  for (const c of cargo) if (c.boxes[24] && !c.grids && both.has(rows[c.row]?.room)) whole.add(rows[c.row].room);
  for (const room of halves) whole.delete(room);
  // Side by side across the ship, and on top of each other within a load: the most of those stacks on board at once.
  const stacks = ({ boxes }) => Math.ceil((boxes[24] ?? 0) / Math.floor(Math.max(...holds.map((h) => h.z)) / 2));
  const besides = (room) => { const h = holds[both.get(room)]; return Math.floor((h.place.turned ? h.x : h.y) / 2); };
  const most = Math.max(0, ...cargo.map(({ stop }) => cargo.reduce((sum, c) => sum + ((c.at ?? -1) < stop && c.stop >= stop ? stacks(c) : 0), 0)));
  let left = most - [...whole].reduce((sum, room) => sum + besides(room), 0);
  for (const room of [...both.keys()].sort((a, b) => a - b)) {
    if (whole.has(room) || halves.has(room) || !(all || left > 0)) continue;
    whole.add(room);
    left -= besides(room);
  }
  return whole;
}

/** Where a part of a grid, as seen from its door, is in the ship: { x, dx } across and { y, dy } along, from the grid's front left corner. */
function inShip({ out, x: X, y: Y }, { x, dx, y, dy }) {
  if (out === 'left' || out === 'right') return { x: out === 'left' ? Y - y - dy : y, dx: dy, y: x, dy: dx };
  return { x, dx, y: out === 'front' ? Y - y - dy : y, dy };
}

/** Whether cargo in the grid `near` is between the ramp and cargo in `far`, both of one row. */
const isBefore = (near, far) => near.rank > far.rank && Math.min(near.right, far.right) - Math.max(near.left, far.left) > HALF_CELL;
const meet = (a, aSize, b, bSize) => a < b + bSize && b < a + aSize;

// A placed box is { unit, row, hold, size, x, y, z, dx, dy, dz }, in cells: `x` from the left of its grid, `y` from
// the end furthest from the ramp, `z` from the grid itself.

/** Whether the box `q` has to be moved before `p` can come out: it is in front of it, or stands on it. */
function holdsIn(q, p, holdOf) {
  if (q.row !== p.row) return false;
  if (q.hold !== p.hold) {
    const [near, far] = [holdOf.get(q.hold), holdOf.get(p.hold)];
    if (near.rank <= far.rank) return false;
    const [a, b] = [near.left + q.x * CELL, far.left + p.x * CELL];
    return Math.min(a + q.dx * CELL, b + p.dx * CELL) - Math.max(a, b) > HALF_CELL;
  }
  if (!meet(q.x, q.dx, p.x, p.dx)) return false;
  if (q.y >= p.y + p.dy) return meet(q.z, q.dz, p.z, p.dz);
  return q.z === p.z + p.dz && meet(q.y, q.dy, p.y, p.dy);
}

/** Whether two boxes are in the same place. */
function collide(boxes) {
  const cells = new Set();
  for (const b of boxes) {
    for (let x = b.x; x < b.x + b.dx; x += 1) for (let y = b.y; y < b.y + b.dy; y += 1) for (let z = b.z; z < b.z + b.dz; z += 1) {
      const cell = `${b.hold} ${x} ${y} ${z}`;
      if (cells.has(cell)) return true;
      cells.add(cell);
    }
  }
  return false;
}

/** Whether each of these boxes stands level on the grid, or on them and the `others`. */
function stands(boxes, others) {
  const all = [...new Set([...others, ...boxes])];
  return boxes.every((b) => b.z === 0 || all.reduce((sum, p) => sum + (p.hold === b.hold && p.z + p.dz === b.z
    ? Math.max(0, Math.min(p.x + p.dx, b.x + b.dx) - Math.max(p.x, b.x)) * Math.max(0, Math.min(p.y + p.dy, b.y + b.dy) - Math.max(p.y, b.y)) : 0), 0) === b.dx * b.dy);
}

/** What has to be moved to get the boxes of `units` out: [{ unit, boxes: { size: count }, of: [unit] }]. */
function inTheWay(all, units, holdOf) {
  const wanted = all.filter((b) => units.includes(b.unit));
  const rest = all.filter((b) => !units.includes(b.unit));
  const found = [];
  // What holds in a box that has to be moved has to be moved as well.
  const open = wanted.map((b) => [b, b.unit]);
  const left = new Set(rest);
  while (open.length && left.size) {
    const [p, of] = open.pop();
    for (const q of left) {
      if (!holdsIn(q, p, holdOf)) continue;
      left.delete(q);
      open.push([q, of]);
      let entry = found.find((f) => f.unit === q.unit);
      if (!entry) found.push(entry = { unit: q.unit, boxes: {}, of: [] });
      entry.boxes[q.size] = (entry.boxes[q.size] ?? 0) + 1;
      if (!entry.of.includes(of)) entry.of.push(of);
    }
  }
  return found;
}

/**
 * Puts boxes into a part of a grid, `width` cells wide from the cell `x0`, as far from the ramp as they go:
 * { placed: [box], left }. `loads` and `left`: [{ unit, boxes: { size: count } }], more than one only if they leave together. A box stands level on the grid or on others, and nothing on board may
 * be in its way in. `share`: also beside and on top of other loads there, 'stop' for those that leave at the same stop,
 * 'all' for any but those that leave earlier, or 'any'. `kin`: whether two loads are one contract's for one stop. Those
 * need not be kept apart, so one fills up what another left free.
 */
function fillPart(row, hold, byHold, { loads, leaves, x0, width, share, kin }, rows) {
  const { x: X, y: Y, z: Z } = hold;
  const last = leaves(loads[0].unit);
  const nothing = { placed: [], left: loads };
  const front = new Int16Array(X * (Y + 1)); // The tallest of what is there already, from this cell to the ramp.
  for (const near of rows[row].holds) {
    const there = byHold.get(near.index);
    if (!there || near === hold || !isBefore(near, hold)) continue;
    for (const b of there) {
      const from = (near.left + b.x * CELL - hold.left) / CELL;
      for (let x = 0; x < X; x += 1) if (Math.min(x + 1, from + b.dx) - Math.max(x, from) > 0.01) front[Y * X + x] = Z;
    }
  }
  let shut = true;
  for (let x = x0; x < x0 + width; x += 1) if (!front[Y * X + x]) shut = false;
  if (shut) return nothing;
  const height = new Int16Array(X * Y);
  const barred = new Uint8Array(X * Y);
  let start = 0;
  let used = 0;
  for (const b of byHold.get(hold.index) ?? []) {
    used += b.size;
    const apart = !share || (share === 'stop' && leaves(b.unit) !== last);
    if (apart && !loads.every((l) => kin(l.unit, b.unit)) && meet(b.x, b.dx, x0, width)) start = Math.max(start, b.y + b.dy);
    const early = share !== 'any' && leaves(b.unit) < last;
    for (let y = b.y; y < b.y + b.dy; y += 1) {
      for (let x = b.x; x < b.x + b.dx; x += 1) {
        const at = y * X + x;
        height[at] = Math.max(height[at], b.z + b.dz);
        if (early) barred[at] = 1;
      }
    }
  }
  if (start >= Y || used >= X * Y * Z) return nothing;
  for (let y = Y - 1; y >= 0; y -= 1) for (let x = 0; x < X; x += 1) front[y * X + x] = Math.max(height[y * X + x], front[(y + 1) * X + x]);

  /** How high a box would stand there, or -1 if it cannot. */
  const level = (x, y, dx, dy, dz) => {
    const z = height[y * X + x];
    if (z + dz > Z) return -1;
    for (let i = x; i < x + dx; i += 1) {
      if (front[(y + dy) * X + i] > z) return -1;
      for (let k = y; k < y + dy; k += 1) if (height[k * X + i] !== z || barred[k * X + i]) return -1;
    }
    return z;
  };
  const placed = [];
  const left = loads.map(({ unit }) => ({ unit, boxes: {} }));
  for (const size of [...new Set(loads.flatMap(({ boxes }) => Object.keys(boxes)))].map(Number).sort((a, b) => b - a)) {
    const [l, w, dz] = BOX_CELLS[size];
    const turns = l === w ? [[w, l]] : [[w, l], [l, w]];
    let ends = start + 1; // Boxes of one size go in from the far end, so the next is no further in.
    for (const [at, { unit, boxes }] of loads.entries()) for (let n = boxes[size] ?? 0; n > 0;) {
      let best = null;
      for (; size <= hold.max_box && ends <= Y; ends += 1) {
        for (const [dx, dy] of turns) {
          const y = ends - dy;
          if (y < start) continue;
          for (let i = 0; i + dx <= width; i += 1) {
            const x = hold.flip ? x0 + width - dx - i : x0 + i;
            const z = level(x, y, dx, dy, dz);
            if (z >= 0 && (!best || z < best.z)) best = { unit, row, hold: hold.index, size, x, y, z, dx, dy, dz };
          }
        }
        if (best) break;
      }
      if (!best) { left[at].boxes[size] = n; break; }
      // As many as fit on top of each other at once: much faster with hundreds of small boxes.
      const high = Math.min(n, Math.floor((Z - best.z) / dz));
      for (let k = 0; k < high; k += 1) placed.push({ ...best, z: best.z + k * dz });
      n -= high;
      for (let y = best.y; y < best.y + best.dy; y += 1) for (let x = best.x; x < best.x + best.dx; x += 1) height[y * X + x] = best.z + high * dz;
    }
  }
  return { placed, left };
}

/**
 * Puts loads that leave together into the row `first`, then into the others if it is full: { boxes: [box], full, parts }, `full` if there was no room for all. `at`: the
 * grid of that row to begin with, else the furthest from the ramp that can be reached. `part`: { x0, width } in it, which has to take some.
 * `halves`: what does not fit there goes into wide grids one side at a time.
 */
function putInto(rows, all, loads, first, at = null, { part = null, halves = false, share = '', leaves = () => 0, kin = () => false } = {}) {
  const added = [];
  const byHold = new Map();
  const note = (b) => { if (byHold.has(b.hold)) byHold.get(b.hold).push(b); else byHold.set(b.hold, [b]); };
  all.forEach(note);
  let left = loads;
  const done = () => left.every((l) => boxCount(l.boxes) === 0);
  let parts = 0;
  for (const r of [first, ...(rows[first].next ?? rows.keys())].filter((r, i) => i === 0 || r !== first)) {
    const { holds } = rows[r];
    const start = r === first ? holds.find((h) => h.index === at) : null;
    const tries = (start ? [start, ...holds.filter((h) => h !== start && h.rank >= start.rank)] : holds).flatMap((hold) => (halves ? halvesOf(hold) : [{ x0: 0, width: hold.x }]).map((p) => [hold, p.x0, p.width]));
    if (start && part) tries.unshift([start, part.x0, part.width]);
    for (const [hold, x0, width] of tries) {
      if (done()) return { boxes: added, full: false, parts };
      const put = fillPart(r, hold, byHold, { loads: left, leaves, x0, width, share, kin }, rows);
      if (!put.placed.length) {
        if (part && !added.length) return { boxes: added, full: true, parts }; // Not from there.
        continue;
      }
      added.push(...put.placed);
      put.placed.forEach(note);
      left = put.left;
      parts += 1;
    }
  }
  return { boxes: added, full: !done(), parts };
}

/**
 * Boxes after others have left: what stood on those is straight below, on whatever is left there.
 * `firm`: whether all that came down is held up everywhere, and not over an edge. `soon`: boxes still to be
 * loaded, in their places: what will stand on those stays where it is.
 */
function comeDown(boxes, soon = []) {
  const down = [];
  let firm = true;
  for (const b of [...boxes].sort((p, q) => p.z - q.z)) {
    const below = (p) => p.hold === b.hold && p.z + p.dz <= b.z && meet(p.x, p.dx, b.x, b.dx) && meet(p.y, p.dy, b.y, b.dy);
    const under = down.filter(below);
    const over = (p) => (Math.min(p.x + p.dx, b.x + b.dx) - Math.max(p.x, b.x)) * (Math.min(p.y + p.dy, b.y + b.dy) - Math.max(p.y, b.y));
    const heldAt = (z, list) => list.reduce((sum, p) => sum + (p.z + p.dz === z ? over(p) : 0), 0) === b.dx * b.dy;
    const z = soon.length && heldAt(b.z, [...under, ...soon.filter(below)]) ? b.z : Math.max(0, ...under.map((p) => p.z + p.dz));
    if (z > 0 && !heldAt(z, [...under, ...soon.filter(below)])) firm = false;
    down.push(z === b.z ? b : { ...b, z });
  }
  return { boxes: down, firm };
}

/** Parts of a grid as counted from the side it is filled from. */
const fromSide = (hold, parts) => (hold.flip ? parts.map(({ x0, width }) => ({ x0: hold.x - x0 - width, width })) : parts);
/**
 * The boxes for a part of a load, `wanted` as { size: count }, out of the places `planned` for all of it: those that go in
 * first. Null if there are not enough, or if they could not stand there without the rest. `aboard`: the boxes on board.
 */
function firstOf(planned, wanted, aboard, rows) {
  const holds = rows.flatMap((row) => row.holds);
  const nth = new Map([...new Set(planned.map((b) => b.hold))].map((hold, i) => [hold, i]));
  const inwards = (b) => (holds.find((h) => h.index === b.hold).flip ? -b.x - b.dx : b.x);
  const left = { ...wanted };
  const found = [...planned].sort((a, b) => nth.get(a.hold) - nth.get(b.hold) || a.y - b.y || inwards(a) - inwards(b) || a.z - b.z).filter((b) => left[b.size] > 0 && (left[b.size] -= 1) >= 0);
  if (boxCount(left) > 0) return null;
  const all = [...aboard, ...found];
  const { boxes, firm } = comeDown(all);
  return firm && !collide(all) && boxes.every((b) => all.includes(b)) ? found : null;
}

/** A wide grid in two, side by side. Large boxes are two cells wide. */
function halvesOf(hold) {
  if (hold.x < 4) return [{ x0: 0, width: hold.x }];
  const first = 2 * Math.round(hold.x / 4);
  return fromSide(hold, [{ x0: 0, width: first }, { x0: first, width: hold.x - first }]);
}
/** The parts of a grid a load can have: its `full` width, `halves`, or `narrow` ones as well, as wide as one or more large boxes. */
function partsOfGrid(hold, width) {
  return { full: () => [{ x0: 0, width: hold.x }], halves: () => halvesOf(hold), narrow: () => narrowParts(hold) }[width]();
}
function narrowParts(hold) {
  const parts = [{ x0: 0, width: hold.x }];
  for (let width = 2; width < hold.x; width += 2) {
    for (let x0 = 0; x0 + width <= hold.x; x0 += 2) parts.push({ x0, width });
    if ((hold.x - width) % 2) parts.push({ x0: hold.x - width, width });
  }
  return fromSide(hold, parts);
}

/** What opening an empty bay counts for while cargo for the same stop stands in another: a free bay is worth keeping for
 *  contracts still to be taken on the way. Far less than moving a box. */
const NEW_BAY_COST = 0.02;
/** What a pair of loads that look alike and are not apart counts for, in SCU to move. */
const MIXED_COST = 0.9;
/** Ways to plan, from the simplest to load to the hardest. A later one is used only if it saves moving cargo. */
const WAYS = [{ width: 'full' }, { width: 'full', group: true }, { width: 'halves' }, { width: 'narrow', group: true }, { width: 'narrow' },
  { width: 'full', group: true, share: 'all' }, { width: 'narrow', share: 'all' }];
/** One of them once more with more layouts kept, if it worked and there still is something to move or to mix up. */
const DEEP_WAY = { width: 'narrow', group: true, deep: 4 };
/** If all else fails: also on top of cargo that leaves earlier, which then has to be dug out. */
const LAST_WAYS = [{ width: 'full', group: true, share: 'any' }, { width: 'narrow', share: 'any' }];
/**
 * Where each box goes, so that the least cargo has to be moved out of the way of other cargo.
 * - `units`: { id: { boxes, scu, look, kin } }, `look` being the goods: boxes with the same can't be told apart. `kin`: the same for loads of one contract for one drop-off. `stops`: the route, each { load: [id], unload: [id] }.
 * - `aboard`: the boxes on board before the first stop. `fixed`: { id: [box] }, where loads go that were
 *   planned together with something on board: that plan is kept while the ship is being loaded, unless another now has less to move.
 * Returns { moved, moves, mixed, steps: [{ before, after, load: [{ unit, row, hold, behind, among }], blocks: [{ unit, boxes, of }] }] }:
 * `moved` in SCU and `moves` in boxes; `mixed` how many pairs of loads that look alike, but leave at different stops, are not apart; `load` in the order to load, `behind` the unit it goes in front of or null, `among` the units it shares a
 * place with, and `blocks` the boxes in the way `of` units to be unloaded, `lower` if some of them go back lower. Or null if the deck finds no way to fit them.
 */
function planStowage(input) {
  if (Object.keys(input.fixed ?? {}).length) {
    const kept = planStowage({ ...input, fixed: undefined, kept: input.fixed });
    if (kept?.moved === 0) return kept;
    const free = planStowage({ ...input, fixed: undefined });
    return kept && (!free || free.moved >= kept.moved) ? kept : free;
  }
  let best = null;
  const better = (plan) => plan && (!best || plan.moved < best.moved || (plan.moved === best.moved && plan.mixed < best.mixed));
  let deeper = false;
  const many = Object.values(input.units).reduce((sum, u) => sum + boxCount(u.boxes), 0) > 150; // It would stall the window.
  for (const way of [...WAYS, DEEP_WAY]) {
    if (way === DEEP_WAY && (!deeper || many)) break;
    const plan = planOneWay(input, way);
    if (better(plan)) best = plan;
    if (best?.moved === 0 && best.mixed === 0) break;
    if (plan && way.width === DEEP_WAY.width && way.group && !way.share) deeper = true;
  }
  for (const way of best ? [] : LAST_WAYS) {
    const plan = planOneWay(input, way);
    if (better(plan)) best = plan;
  }
  return best;
}
/**
 * The plan for loads that do not all fit, so for which planStowage finds none: what has no place is left out, and the plan goes on without it.
 * { plan, loose: { id: { size: count } } }, `loose` being the boxes without a place. A load with none in place is in no step.
 * Null if not even what is on board can be planned.
 */
function planPartly(input) {
  const units = { ...input.units };
  const loose = {};
  let { fixed = {} } = input;
  const stops = input.stops.map((s) => ({ load: [...s.load], unload: [...s.unload] }));
  /** With what comes on board before the stop `at`. */
  const until = (at) => {
    const some = stops.map((s, i) => (i < at ? s : { ...s, load: [] }));
    const there = new Set([...input.aboard.map((b) => b.unit), ...some.flatMap((s) => s.load)]);
    const only = (list) => Object.fromEntries(Object.entries(list).filter(([id]) => there.has(id)));
    return { ...input, units: only(units), fixed: only(fixed), stops: some.map((s) => ({ ...s, unload: s.unload.filter((id) => there.has(id)) })) };
  };
  for (let from = 0; ;) {
    const loads = stops.flatMap((s, i) => (i >= from && s.load.length ? [i] : []));
    if (from > 0) loads.push(stops.length); // All of it: known not to fit at first.
    // The first stop where something finds no place.
    let best = null;
    for (let [low, high] = [0, loads.length - 1]; low <= high;) {
      const k = from > 0 && low === 0 && high === loads.length - 1 ? high : Math.ceil((low + high) / 2);
      const at = loads[k];
      // From the first such stop on, what has its place keeps it: to try all anew at each would take long.
      const some = until(at);
      const plan = planStowage(from > 0 ? { ...some, fixed: undefined, kept: some.fixed } : some);
      if (plan) { best = { plan, at }; low = k + 1; } else high = k - 1;
    }
    if (!best) return null;
    if (best.at === stops.length) return { plan: best.plan, loose };
    const { at } = best;
    const { plan, put, left } = roomiest(until(at), best.plan, at, stops, units, from > 0);
    // What is in its place by now stays there. The rest is planned anew.
    fixed = {};
    for (const step of plan.steps) for (const { unit } of step.load) fixed[unit] = step.after.filter((b) => b.unit === unit);
    for (const id of [...stops[at].load]) {
      const boxes = put.filter((b) => b.unit === id);
      if (boxCount(left[id]) === 0) { fixed[id] = boxes; continue; }
      loose[id] = Object.fromEntries(Object.entries(left[id]).filter(([, n]) => n > 0));
      delete fixed[id];
      if (!boxes.length) { for (const s of stops) for (const list of [s.load, s.unload]) if (list.includes(id)) list.splice(list.indexOf(id), 1); continue; }
      const some = {};
      for (const b of boxes) some[b.size] = (some[b.size] ?? 0) + 1;
      units[id] = { ...units[id], boxes: some, scu: boxScu(some) };
      fixed[id] = boxes;
    }
    from = at + 1;
  }
}
/**
 * Of the plans up to the stop `at`, the one that leaves the most room for what is to be loaded there, for which there is not enough:
 * { plan, put, left: { id: { size: count } } }, with the boxes `put` and those `left` without a place. `keep`: all that has a place keeps it. Moving a box is as much work as finding a place for one.
 */
function roomiest(input, first, at, stops, units, keep) {
  const leaveAt = new Map(stops.flatMap((s, i) => s.unload.map((id) => [id, i])));
  const leaves = (id) => leaveAt.get(id) ?? Infinity;
  const kin = (a, b) => units[a]?.kin !== undefined && units[a].kin === units[b]?.kin;
  const holdOf = new Map(input.rows.flatMap((row) => row.holds.map((h) => [h.index, h])));
  const space = [...holdOf.values()].reduce((sum, h) => sum + h.x * h.y * h.z, 0);
  const order = [...stops[at].load].sort((a, b) => leaves(b) - leaves(a) || units[b].scu - units[a].scu);
  const fill = (plan) => {
    const there = [...plan.steps[at].after];
    const put = [];
    const left = {};
    for (const id of order) {
      let most = null;
      for (const share of ['', 'stop', 'all']) for (const row of input.rows.keys()) {
        const { boxes } = putInto(input.rows, [...there, ...put], [{ unit: id, boxes: units[id].boxes }], row, null, { share, leaves, kin });
        const scu = boxes.reduce((sum, b) => sum + b.size, 0);
        if (scu > (most?.scu ?? 0)) most = { boxes, scu };
      }
      left[id] = { ...units[id].boxes };
      for (const b of most?.boxes ?? []) left[id][b.size] -= 1;
      put.push(...most?.boxes ?? []);
    }
    const blocks = stops.reduce((sum, s) => sum + inTheWay([...there, ...put], s.unload, holdOf).filter((b) => put.some((p) => p.unit === b.unit)).reduce((n, b) => n + boxScu(b.boxes), 0), 0);
    // Of two as good, the one with more room for large boxes yet.
    const size = Math.max(...order.flatMap((id) => Object.keys(units[id].boxes).map(Number)));
    const more = [{ unit: '', boxes: { [size]: Math.ceil(space / size) } }];
    const room = Math.max(...input.rows.map((_, row) => putInto(input.rows, [...there, ...put], more, row, null, { share: 'any', leaves }).boxes.length));
    return { plan, put, left, room, cost: plan.moved + blocks + Object.values(left).reduce((sum, boxes) => sum + boxScu(boxes), 0) };
  };
  let best = fill(first);
  for (const fixed of keep ? [input.fixed] : Object.keys(input.fixed).length ? [input.fixed, {}] : [{}]) {
    for (const way of WAYS) {
      if (best.cost === 0) return best;
      const plan = planOneWay({ ...input, kept: fixed }, way);
      const made = plan && fill(plan);
      if (made && (made.cost < best.cost || (made.cost === best.cost && (made.room > best.room || (made.room === best.room && plan.mixed < best.plan.mixed))))) best = made;
    }
  }
  return best;
}
/** What takes long, by name, for planner.js. The routes are route.js's. */
function planWork(what, input) {
  return { route: () => planRoute(input), stowage: () => planStowage(input), partly: () => planPartly(input) }[what]();
}
function planOneWay({ rows, units, stops, aboard = [], kept = {} }, { width, group = false, share = '', deep = 1 }) {
  const leaveAt = new Map();
  stops.forEach((s, i) => s.unload.forEach((id) => { if (!leaveAt.has(id)) leaveAt.set(id, i); }));
  const leaves = (id) => leaveAt.get(id) ?? Infinity;
  const holdOf = new Map(rows.flatMap((row) => row.holds.map((h) => [h.index, h])));
  const count = aboard.length + Object.values(units).reduce((sum, u) => sum + boxCount(u.boxes), 0);
  const parts = rows.flatMap((r, i) => r.holds.flatMap((h) => partsOfGrid(h, width).map((p) => [i, h, p])));
  // Layouts kept after each load: fewer with many boxes or many parts to try, so that the window does not stall.
  const keep = Math.max(5, Math.round(Math.min(100, 10000 / count, 200 / parts.length)) * deep);
  const space = rows.reduce((sum, r) => sum + r.holds.reduce((n, h) => n + h.x * h.y * h.z, 0), 0);
  const number = new Map([...new Set([...Object.keys(units), ...aboard.map((b) => b.unit)])].map((id, i) => [id, i]));
  /** What a row holds, as a short text. */
  const markOf = (boxes, row) => {
    let mark = '';
    for (const b of boxes) if (b.row === row) mark += `${number.get(b.unit)},${b.hold},${b.size},${b.x},${b.y},${b.z},${b.dx};`;
    return mark;
  };
  // Bays of one shape can change places, and a bay can be mirrored: such layouts are the same, and only one is kept.
  const shapes = rows.map((r) => (r.holds.length === 1 ? [r.holds[0].x, r.holds[0].y, r.holds[0].z, r.holds[0].max_box].join() : null));
  const sameAs = (boxes) => {
    const all = rows.map((r, i) => {
      const own = boxes.filter((b) => b.row === i);
      if (!shapes[i]) return `${i}:${markOf(own, i)}`;
      const seen = (x) => own.map((b) => `${number.get(b.unit)},${b.size},${x(b)},${b.y},${b.z},${b.dx}`).sort().join(';');
      const [a, b] = [seen((q) => q.x), seen((q) => r.holds[0].x - q.x - q.dx)];
      return `${shapes[i]}:${a < b ? a : b}`;
    });
    return all.sort().join('|');
  };
  // What comes on at later stops, by its largest boxes: those are the hardest to place.
  const coming = stops.flatMap((s, at) => s.load.map((id) => {
    const size = Math.max(...Object.keys(units[id].boxes).map(Number));
    return { id, at, size, long: Math.max(...BOX_CELLS[size].slice(0, 2)), scu: size * units[id].boxes[size] };
  }));
  /** The SCU of it that will find no room without standing in front of cargo that leaves before it: an estimate. */
  const shortOf = (boxes, now) => coming.filter((l) => l.at > now).reduce((sum, { id, at, size, long, scu }) => {
    let room = 0;
    for (const hold of holdOf.values()) {
      if (hold.max_box < size) continue;
      const ends = new Array(hold.x).fill(0); // How far it is taken, for each cell across.
      for (const b of boxes) {
        if (b.hold !== hold.index || leaves(b.unit) <= at) continue;
        for (let x = b.x; x < b.x + b.dx; x += 1) ends[x] = leaves(b.unit) < leaves(id) ? hold.y : Math.max(ends[x], b.y + b.dy);
      }
      for (const end of ends) room += Math.floor((hold.y - end) / long) * long * hold.z;
    }
    return sum + Math.max(0, scu - room);
  }, 0);
  const kin = (a, b) => units[a]?.kin !== undefined && units[a].kin === units[b]?.kin;
  const alike = (a, b) => units[a]?.look && units[a].look === units[b]?.look && leaves(a) !== leaves(b);
  /** The SCU of new boxes that will be in the way of cargo that leaves earlier, once for each stop. */
  const aheadOf = (id, own, others) => {
    const early = others.filter((b) => leaves(b.unit) < leaves(id));
    const at = [...new Set(early.map((b) => leaves(b.unit)))];
    return at.reduce((sum, n) => {
      const those = early.filter((b) => leaves(b.unit) === n);
      return sum + own.reduce((scu, q) => scu + (those.some((p) => holdsIn(q, p, holdOf)) ? q.size : 0), 0);
    }, 0);
  };
  /** A little against a load in between those for other stops, and against one far from the rest for its stop. */
  const untidy = (ids, own, others, mates) => {
    const [id] = ids;
    let mixed = 0;
    for (const unit of ids) mixed += neighbours(own.filter((b) => b.unit === unit), others, holdOf).among.filter((u) => alike(unit, u)).length;
    if (!share) return { mixed, untidy: 0 };
    const { among } = neighbours(own, others, holdOf);
    const together = among.filter((u) => leaves(u) === leaves(id)).length;
    return { mixed, untidy: (among.length - together) * 0.05 + (mates && !together ? 0.03 : 0) };
  };
  // With doors of their own, rooms are far from each other for the player: see doorRows. Little enough that less to move goes first.
  const walks = Boolean(rows[0]?.walk);
  const plans = walks ? rows.map((r) => r.holds.map((h) => [h.x, h.y, h.z, h.max_box, h.rank, h.left - r.holds[0].left].join()).join(';')) : [];
  /** How far a row is from cargo that leaves with this load, and from what is loaded at the same stop. */
  const walkFrom = (layout, id) => {
    const rowsOf = (test) => [...new Set(layout.boxes.filter(test).map((b) => b.row))];
    const fresh = new Set(layout.steps.at(-1).load.map((l) => l.unit));
    const [mates, now] = [rowsOf((b) => leaves(b.unit) === leaves(id)), rowsOf((b) => fresh.has(b.unit))];
    const least = (list, r) => (list.length ? Math.min(...list.map((o) => rows[r].walk[o])) : 0);
    return (r, first = r) => (first === r ? least(mates, r) : least([...mates, first], r)) * 0.004 + least(now, r) * 0.002;
  };
  /** Of empty rooms that are all alike, only the nearest is worth a try. */
  const sameRooms = (marks, far) => {
    const nearest = new Map();
    for (const [r, mark] of marks.entries()) if (!mark && !(nearest.has(plans[r]) && far(nearest.get(plans[r])) <= far(r))) nearest.set(plans[r], r);
    return new Set([...rows.keys()].filter((r) => !marks[r] && nearest.get(plans[r]) !== r));
  };
  /** Loads that leave together, into one place: as compact as they go, and then each as much by itself as that allows. */
  const putAll = (boxes, loads, row, at, part) => {
    const how = { part, halves: width !== 'full', share, leaves, kin };
    const together = putInto(rows, boxes, loads, row, at, how);
    if (loads.length < 2 || together.full) return together;
    const ids = loads.map((l) => l.unit);
    const reach = (list) => Math.max(...list.map((b) => b.y + b.dy));
    let best = shareOut(together.boxes, ids);
    if (together.boxes.some((b) => b.hold !== at)) return { ...together, boxes: best.boxes };
    const wide = 2 * Math.floor((part?.width ?? 0) / loads.length / 2);
    for (const side of ['front', 'beside', 'after']) {
      if (!best.cost) break;
      if (side === 'beside' && !wide) continue;
      const own = [];
      for (const [i, load] of loads.entries()) {
        const room = i === loads.length - 1 ? part.width - i * wide : wide;
        const x0 = holdOf.get(at).flip ? part.x0 + part.width - i * wide - room : part.x0 + i * wide;
        const place = side === 'beside' ? { ...how, part: { x0, width: room }, halves: false } : { ...how, share: own.length && side === 'after' ? share || 'stop' : own.length ? '' : share };
        const put = putInto(rows, [...boxes, ...own], [load], row, at, place);
        own.push(...put.boxes);
        if (put.full || put.boxes.some((b) => b.hold !== at) || reach(own) > reach(together.boxes)) { own.length = 0; break; }
      }
      const made = own.length ? shareOut(own, ids) : null;
      if (made && made.cost < best.cost) best = made;
    }
    return { ...together, boxes: best.boxes };
  };
  const tried = new Map();
  let layouts = [{ cost: 0, moved: 0, mixed: 0, boxes: aboard, steps: [] }];
  for (const [now, stop] of stops.entries()) {
    layouts = layouts.map((layout) => {
      const blocks = stop.unload.length ? inTheWay(layout.boxes, stop.unload, holdOf) : [];
      const moved = blocks.reduce((sum, b) => sum + boxScu(b.boxes), 0);
      const left = layout.boxes.filter((b) => !stop.unload.includes(b.unit));
      const { boxes, firm } = blocks.length ? comeDown(left) : { boxes: left, firm: true };
      for (const b of blocks) b.lower = boxes.some((p) => p.unit === b.unit && !left.includes(p));
      return { firm, cost: layout.cost + moved, moved: layout.moved + moved, mixed: layout.mixed, boxes, steps: [...layout.steps, { before: layout.boxes, after: boxes, load: [], blocks }] };
    });
    // Over an edge is no place to put a box back, unless what is on board already leaves no other way.
    if (!aboard.length || layouts.some((layout) => layout.firm)) layouts = layouts.filter((layout) => layout.firm);
    // Of what comes on here, the cargo that leaves last goes in first.
    const order = [...stop.load].sort((a, b) => leaves(b) - leaves(a) || units[b].scu - units[a].scu);
    for (const id of order.filter((u) => kept[u])) {
      layouts = layouts.filter((layout) => !collide([...layout.boxes, ...kept[id]])).map((layout) => {
        const boxes = [...layout.boxes, ...kept[id]];
        const step = layout.steps.at(-1);
        const load = { unit: id, row: kept[id][0].row, hold: kept[id][0].hold, ...neighbours(kept[id], layout.boxes, holdOf) };
        return { ...layout, boxes, steps: [...layout.steps.slice(0, -1), { ...step, after: boxes, load: [...step.load, load] }] };
      });
    }
    // Some may stand on others that go in after them.
    const placed = order.flatMap((u) => kept[u] ?? []);
    if (placed.length) layouts = layouts.filter((layout) => stands(placed, layout.boxes));
    const batches = [];
    for (const id of order.filter((u) => !kept[u])) {
      if (group && batches.length && leaves(batches.at(-1)[0]) === leaves(id)) batches.at(-1).push(id);
      else batches.push([id]);
    }
    for (const batch of batches) {
      const [id] = batch; // They all leave together.
      const loads = batch.map((unit) => ({ unit, boxes: units[unit].boxes }));
      const next = new Map();
      const mates = layouts[0]?.boxes.some((b) => leaves(b.unit) === leaves(id)); // The same in every layout.
      for (const layout of layouts) {
        const marks = rows.map((_, r) => markOf(layout.boxes, r));
        const far = walks ? walkFrom(layout, id) : null;
        const skipped = walks ? sameRooms(marks, far) : null;
        for (const [row, hold, part] of parts) {
          if (skipped?.has(row)) continue;
          // Many layouts have the same row in them, and only that matters unless the load needs more than one.
          globalThis.breathe?.(); // See planner.js.
          const known = [id, hold.index, part.x0, part.width, marks[row]].join('/');
          const whole = `${known}/${marks.join('|')}`;
          let made = tried.get(known) ?? tried.get(whole);
          if (!made) {
            const put = putAll(layout.boxes, loads, row, hold.index, part);
            made = put.full || put.boxes[0]?.hold !== hold.index ? { fits: false } : { fits: true, put, ahead: aheadOf(id, put.boxes, layout.boxes), ...untidy(batch, put.boxes, layout.boxes, mates) };
            tried.set(put.boxes.every((b) => b.row === row) && (!put.full || !put.boxes.length) ? known : whole, made);
          }
          if (!made.fits) continue;
          const { put } = made;
          const key = sameAs([...layout.boxes, ...put.boxes]) + put.parts;
          if (next.has(key)) continue;
          // What it will be in the way of, so that good layouts are not dropped too early; and a little
          // against spreading one load, against narrow parts, against reaching nearer the ramp than needed, and
          // against closing off space: a small load across the full width leaves none for the next.
          const reach = Math.max(...put.boxes.map((b) => b.y + b.dy)) / hold.y;
          const here = put.boxes.filter((b) => b.hold === hold.index);
          const long = Math.max(...here.map((b) => b.y + b.dy)) - Math.min(...here.map((b) => b.y));
          const waste = Math.max(0, part.width * long * hold.z - here.reduce((sum, b) => sum + b.size, 0)) / space;
          const opens = mates && !layout.boxes.some((b) => b.hold === hold.index);
          const cost = layout.cost + (opens ? NEW_BAY_COST : 0) + (put.parts - 1) / 30 + (part.width < hold.x ? 0.002 : 0) + reach / 1000 + waste / 20 + made.untidy + made.mixed * MIXED_COST
            + (walks ? [...new Set(put.boxes.map((b) => b.row))].reduce((sum, r) => sum + far(r, row), 0) : 0);
          const ahead = (layout.ahead ?? 0) + made.ahead;
          next.set(key, { cost, guess: cost + ahead + shortOf([...layout.boxes, ...put.boxes], now), ahead, moved: layout.moved, mixed: layout.mixed + made.mixed, steps: layout.steps, put: { layout, own: put.boxes, row, hold: hold.index } });
        }
      }
      layouts = [...next.values()].sort((a, b) => a.guess - b.guess).slice(0, keep).map(({ put, ...made }) => {
        const step = made.steps.at(-1);
        const load = batch.map((unit, k) => {
          const own = put.own.filter((b) => b.unit === unit);
          const there = [...put.layout.boxes, ...put.own.filter((b) => batch.indexOf(b.unit) < k)];
          return { unit, row: own[0].row, hold: own[0].hold, ...neighbours(own, there, holdOf) };
        });
        const boxes = [...put.layout.boxes, ...put.own];
        return { ...made, boxes, steps: [...made.steps.slice(0, -1), { ...step, after: boxes, load: [...step.load, ...load] }] };
      });
    }
    // What was ahead counts only until it is moved, and then as moved.
    layouts = layouts.map((layout) => ({ ...layout, ahead: 0 }));
  }
  const best = layouts.sort((a, b) => a.cost - b.cost)[0];
  if (!best) return null;
  // Counted again at the end, with what was on board or placed before.
  const pairs = new Set(best.steps.flatMap((s) => [...new Set(s.after.map((b) => b.unit))].flatMap((id) => notApart(id, s.after).filter((o) => alike(id, o)).map((o) => [id, o].sort().join('|')))));
  return { moved: best.moved, mixed: pairs.size, moves: best.steps.reduce((sum, s) => sum + s.blocks.reduce((n, b) => n + boxCount(b.boxes), 0), 0), steps: best.steps };
}
/**
 * The boxes of loads that leave together, with the places shared out anew, so that each load is by itself as far as
 * that goes: the game takes a box only for its own contract. Boxes of one size can change places.
 */
function shareOut(own, ids) {
  const cost = (boxes) => {
    let sum = 0;
    for (const hold of new Set(boxes.map((b) => b.hold))) {
      const spans = ids.map((id) => boxes.filter((b) => b.unit === id && b.hold === hold)).filter((l) => l.length)
        .map((l) => [Math.min(...l.map((b) => b.x)), Math.max(...l.map((b) => b.x + b.dx)), Math.min(...l.map((b) => b.y)), Math.max(...l.map((b) => b.y + b.dy))]);
      spans.forEach((a, i) => spans.slice(i + 1).forEach((b) => { sum += Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[2], b[2])); }));
    }
    // One on another that is loaded after it could not be put there yet.
    for (const q of boxes) for (const p of boxes) if (ids.indexOf(p.unit) > ids.indexOf(q.unit) && p.hold === q.hold && q.z >= p.z + p.dz && meet(p.x, p.dx, q.x, q.dx) && meet(p.y, p.dy, q.y, q.dy)) sum += 10;
    return sum;
  };
  let best = own;
  let least = cost(own);
  const sizes = [...new Set(own.map((b) => b.size))];
  for (const [one, two] of [['x', 'y'], ['y', 'x']]) {
    for (const order of [ids, [...ids].reverse()]) {
      if (!least) return { boxes: best, cost: least };
      const shared = sizes.flatMap((size) => {
        const places = own.filter((b) => b.size === size).sort((a, b) => (a.hold < b.hold ? -1 : a.hold > b.hold ? 1 : a[one] - b[one] || a[two] - b[two] || a.z - b.z));
        const names = order.flatMap((id) => own.filter((b) => b.size === size && b.unit === id).map(() => id));
        return places.map((b, i) => ({ ...b, unit: names[i] }));
      });
      const now = cost(shared);
      if (now < least) [best, least] = [shared, now];
    }
  }
  return { boxes: best, cost: least };
}
/** The boxes of a load that stand on one of the `later` loads, and so have to wait for it: { boxes: { size: count }, on: [unit] }. */
function waitFor(unit, later, boxes) {
  const found = { boxes: {}, on: [] };
  // What stands on one that waits has to wait too.
  const waiting = boxes.filter((b) => later.includes(b.unit));
  for (const q of boxes.filter((b) => b.unit === unit).sort((a, b) => a.z - b.z)) {
    const under = waiting.filter((p) => p.hold === q.hold && q.z === p.z + p.dz && meet(p.x, p.dx, q.x, q.dx) && meet(p.y, p.dy, q.y, q.dy));
    if (!under.length) continue;
    waiting.push(q);
    found.boxes[q.size] = (found.boxes[q.size] ?? 0) + 1;
    for (const p of under) if (p.unit !== unit && !found.on.includes(p.unit)) found.on.push(p.unit);
  }
  return found;
}
/** The loads among `boxes` that one of them is not apart from: they share a part of the floor, or stand on each other. */
function notApart(unit, boxes) {
  const spans = new Map();
  for (const b of boxes) {
    const key = `${b.unit} ${b.hold}`;
    const s = spans.get(key) ?? { unit: b.unit, hold: b.hold, x0: b.x, x1: 0, y0: b.y, y1: 0 };
    spans.set(key, Object.assign(s, { x0: Math.min(s.x0, b.x), x1: Math.max(s.x1, b.x + b.dx), y0: Math.min(s.y0, b.y), y1: Math.max(s.y1, b.y + b.dy) }));
  }
  const all = [...spans.values()];
  return [...new Set(all.filter((s) => s.unit !== unit && all.some((o) => o.unit === unit && o.hold === s.hold && o.x0 < s.x1 && s.x0 < o.x1 && o.y0 < s.y1 && s.y0 < o.y1)).map((s) => s.unit))];
}
/** The load that new boxes stand right in front of, and those they stand on or between. */
function neighbours(own, others, holdOf) {
  const near = (b) => holdOf.get(b.hold).rank * 1000 + b.y + b.dy;
  const span = (list) => ({ from: Math.min(...list.map((b) => b.y)), to: Math.max(...list.map((b) => b.y + b.dy)), left: Math.min(...list.map((b) => b.x)), right: Math.max(...list.map((b) => b.x + b.dx)) });
  const among = [...new Set(others.map((b) => b.unit))].filter((unit) => [...new Set(own.map((b) => b.hold))].some((hold) => {
    const [mine, theirs] = [own, others.filter((b) => b.unit === unit)].map((list) => list.filter((b) => b.hold === hold));
    if (!theirs.length) return false;
    const [a, b] = [span(mine), span(theirs)];
    return a.from < b.to && b.from < a.to && a.left < b.right && b.left < a.right;
  }));
  // Worked out only when asked for: with many small boxes it takes long, and `untidy` in planOneWay does without it.
  return { get behind() { return others.filter((p) => !among.includes(p.unit) && own.some((q) => holdsIn(q, p, holdOf))).sort((a, b) => near(b) - near(a))[0]?.unit ?? null; }, among };
}

if (typeof module !== 'undefined') module.exports = { loadRows, doorRows, wholeRooms, inShip, putInto, planStowage, planPartly, firstOf, inTheWay, comeDown, collide, holdsIn };
