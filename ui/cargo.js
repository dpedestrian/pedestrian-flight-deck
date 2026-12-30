'use strict';

// The cargo planner's sums, kept free of the page so they can be checked in node.
//
// What is known and what is guessed (researched December 2026):
// - Box sizes, in 1.25 m cells (Star Citizen Wiki): 1 SCU 1x1x1, 2 SCU 2x1x1, 4 SCU 2x2x1,
//   8 SCU 2x2x2, 16 SCU 4x2x2, 24 SCU 6x2x2, 32 SCU 8x2x2 (length, width, height).
// - A contract's largest box, by its size and rank (Star Citizen Wiki, Hauling): Extra Small 1,
//   Small 4, Medium 8 (16 from Experienced rank), Large 32. Read from the contract's title.
// - How a contract splits its SCU into boxes is not documented anywhere. Largest allowed box
//   first, then smaller ones, matches what has been seen in the game (10 SCU, 8 SCU limit: 1x8 and 1x2;
//   120 SCU, 32 SCU limit: 3x32 and 1x24).
//   Each drop-off is its own load. Treat the result as an estimate.
// - Ship grids come from FleetYards.net (opt-in): each hold's size in cells and its largest box
//   (maxContainerSize). Its "limits" field is not used: it disagrees with maxContainerSize and with
//   the game (it gives the Cutlass grid a 2 SCU maximum and the Hull C a 32 SCU minimum). The fit packs boxes upright, turned either way on the floor, largest first,
//   lowest layer first. A good packing, not the best possible: the game may fit more.

/** Sizes a contract's SCU is split into, largest first. */
const BOX_SIZES = [32, 24, 16, 8, 4, 2, 1];
/** Box size in cells: length, width, height. */
const BOX_CELLS = { 1: [1, 1, 1], 2: [2, 1, 1], 4: [2, 2, 1], 8: [2, 2, 2], 16: [4, 2, 2], 24: [6, 2, 2], 32: [8, 2, 2] };

/** "Deliver 32/596 SCU of Waste to Checkmate at the L4 Lagrange of Pyro II" */
function parseDelivery(text) {
  const match = /^Deliver\s+(\d+)\s*\/\s*(\d+)\s+SCU\s+of\s+(.+?)\s+to\s+(.+?)\s*$/i.exec(text ?? '');
  if (!match) return null;
  const done = Number(match[1]);
  const total = Number(match[2]);
  if (!(total > 0) || done > total) return null;
  return { done, total, left: total - done, commodity: match[3], to: match[4] };
}

/** An objective's text without its progress, to know it again as the progress changes. */
const withoutProgress = (text) => (text ?? '').replace(/\d+\s*\/\s*(?=\d)/g, '');

const SENIOR_RANKS = /\b(experienced|senior|master|elite)\b/i;
/** The contract's largest box from its title, such as "Member Rank - Small Cargo Haul". */
function boxLimitFromTitle(title) {
  const t = title ?? '';
  if (/extra\s*small/i.test(t)) return { limit: 1, why: 'Extra Small contract' };
  if (/\bsmall\b/i.test(t)) return { limit: 4, why: 'Small contract' };
  if (/\bmedium\b/i.test(t)) {
    return SENIOR_RANKS.test(t)
      ? { limit: 16, why: 'Medium contract, Experienced rank or above' }
      : { limit: 8, why: 'Medium contract, below Experienced rank' };
  }
  if (/\blarge\b/i.test(t)) return { limit: 32, why: 'Large contract' };
  return null;
}

/** Boxes for one load: { size: count }, largest allowed box first. */
function splitBoxes(scu, limit) {
  const boxes = {};
  let left = Math.max(0, Math.round(scu));
  for (const size of BOX_SIZES.filter((s) => s <= limit)) {
    const n = Math.floor(left / size);
    if (n > 0) boxes[size] = n;
    left -= n * size;
  }
  return boxes;
}

function addBoxes(a, b) {
  const sum = { ...a };
  for (const [size, n] of Object.entries(b)) sum[size] = (sum[size] ?? 0) + n;
  return sum;
}

const boxScu = (boxes) => Object.entries(boxes).reduce((total, [size, n]) => total + size * n, 0);
const boxCount = (boxes) => Object.values(boxes).reduce((total, n) => total + n, 0);
/** "2 × 8 SCU, 1 × 2 SCU", largest first. */
const boxText = (boxes) => Object.entries(boxes)
  .filter(([, n]) => n > 0)
  .sort(([a], [b]) => b - a)
  .map(([size, n]) => `${n} × ${size} SCU`)
  .join(', ');

/**
 * Packs the boxes into the holds. Holds: { x, y, z, max_box }, sizes in cells.
 * Returns { placed, left, holds: [{ scu, used, max_box }] }, with `placed` and `left` as { size: count }.
 */
function packBoxes(boxes, holds) {
  const grids = holds.map((h) => ({ ...h, cells: new Uint8Array(h.x * h.y * h.z), used: 0 }));
  const byTightness = [...grids].sort((a, b) => a.max_box - b.max_box);
  const placed = {};
  const left = {};
  const free = (g, x0, y0, z0, [lx, ly, lz]) => {
    for (let z = z0; z < z0 + lz; z += 1) {
      for (let y = y0; y < y0 + ly; y += 1) {
        for (let x = x0; x < x0 + lx; x += 1) if (g.cells[(z * g.y + y) * g.x + x]) return false;
      }
    }
    return true;
  };
  const fill = (g, x0, y0, z0, [lx, ly, lz]) => {
    for (let z = z0; z < z0 + lz; z += 1) {
      for (let y = y0; y < y0 + ly; y += 1) {
        for (let x = x0; x < x0 + lx; x += 1) g.cells[(z * g.y + y) * g.x + x] = 1;
      }
    }
  };
  // Boxes of one size are placed in turn, and cells only ever fill, so a spot that did not take
  // the last box will not take the next: each search goes on from where the last one stopped.
  // Without that, thousands of 1 SCU boxes (a typed SCU can be 100000) would freeze the window.
  const placeAll = (size, count) => {
    const [l, w, h] = BOX_CELLS[size];
    const turns = l === w ? [[l, w, h]] : [[l, w, h], [w, l, h]];
    let done = 0;
    // The tightest hold first: small boxes go where big ones cannot, leaving room for the big ones.
    for (const g of byTightness) {
      if (size > g.max_box) continue;
      // Lowest layer first, so boxes stand on the floor or on other boxes.
      for (let z = 0; z + h <= g.z; z += 1) {
        for (const dims of turns) {
          for (let y = 0; y + dims[1] <= g.y; y += 1) {
            for (let x = 0; x + dims[0] <= g.x; x += 1) {
              if (done === count) return done;
              if (free(g, x, y, z, dims)) {
                fill(g, x, y, z, dims);
                g.used += size;
                done += 1;
              }
            }
          }
        }
      }
    }
    return done;
  };
  for (const size of Object.keys(boxes).map(Number).sort((a, b) => b - a)) {
    const count = boxes[size];
    if (!(count > 0)) continue;
    const done = placeAll(size, count);
    if (done) placed[size] = done;
    if (done < count) left[size] = count - done;
  }
  return { placed, left, holds: grids.map((g) => ({ scu: g.x * g.y * g.z, used: g.used, max_box: g.max_box })) };
}

if (typeof module !== 'undefined') {
  module.exports = { BOX_SIZES, BOX_CELLS, parseDelivery, boxLimitFromTitle, splitBoxes, addBoxes, boxScu, boxCount, boxText, packBoxes };
}
