'use strict';

// The shortest order to fly the ticked contracts in, for the Route view of the Contracts window. Kept
// free of the page so it can be checked in node. Uses plainName from contracts.js.
//
// Distances are straight lines between the Star Citizen Wiki's positions of the stations. Each star
// system has positions of its own, so a leg to another system goes by the gateway stations at the jump
// point between them. This is the shortest route, not the fastest: the deck does not know flying times.

/** The place on the wiki's list, or null if it is not there, or if two of that name are far apart and
 *  `system` does not settle which. A spaceport is listed under its city (see facilitiesOf). */
function listedPlace(place, listed, system = null) {
  if (!place) return null;
  system = place.system?.toLowerCase() ?? system; // As the player chose it.
  const city = /Spaceport$/.test(place.name) ? (place.where ?? '').split(',')[0] : '';
  for (const name of [place.name, city].filter(Boolean)) {
    let found = listed.filter((p) => plainName(p.name) === plainName(name) && [p.x, p.y, p.z].every(Number.isFinite));
    if (found.length === 0) continue;
    if (system && found.some((p) => p.system === system)) found = found.filter((p) => p.system === system);
    const one = found.every((p) => p.system === found[0].system && straight(p, found[0]) < 1e9);
    return one ? found[0] : null;
  }
  return null;
}
const straight = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Metres between two listed places, by way of jump points if need be: { metres, jumps }, or null. */
function legBetween(a, b, listed) {
  if (a.system === b.system) return { metres: straight(a, b), jumps: 0 };
  const systems = [...new Set(listed.map((p) => p.system))];
  const gate = (from, to) => listed.find((p) => p.system === from && plainName(p.name) === `${to} gateway`);
  let best = null;
  const go = (at, metres, jumps, seen) => {
    if (at.system === b.system) {
      const all = metres + straight(at, b);
      if (!best || all < best.metres) best = { metres: all, jumps };
      return;
    }
    for (const next of systems) {
      const out = gate(at.system, next);
      const into = gate(next, at.system);
      if (!seen.includes(next) && out && into) go(into, metres + straight(at, out), jumps + 1, [...seen, next]);
    }
  };
  go(a, 0, 0, [a.system]);
  return best;
}

const MOST_TASKS = 30; // One bit each.
const BEAM = 400;
const SEARCH_STEPS = 20_000;

/**
 * The shortest order of stops.
 * - `loads`: the contracts, each { total, begun, pickups: [place], drops: [{ at, amount }] } with only
 *   what is still to do. `total`: SCU not delivered yet. `begun`: some of it is on board already.
 *   `amount`: null if the game has not said how much goes there.
 * - `metres[a][b]`: the distances between places, which are numbers from 0. `start`: a place, or null to
 *   begin at whichever is best.
 * - `capacity`: SCU, or null if not known.
 * - `alone`: a contract whose cargo is never on board together with another's, or null.
 * - `after`: [contract, pickup, contract, drop], for pickups that must wait until something is delivered.
 * - `order`: [[contract, number, whether a pickup]] in the order to do them, to work out that route and not look
 *   for another. It is not checked for room: `over` in the result says if it goes over the capacity.
 * A contract's cargo is all picked up before any is delivered: the game does not say what is at which
 * pickup. For the same reason its whole load counts from its first pickup on, except where the player has
 * said: a load's `gives` is the SCU of each pickup or null, and `onBoard` what is counted on board now.
 * Returns { metres, exact, held, stops: [{ at, leg, load: [[contract, pickup]], unload: [[contract, drop]],
 * held, aboard }] }, `aboard` being the contracts with cargo on board after it, or { error }: 'many' or
 * 'none' (no order keeps within the capacity) or 'order' (`order` leaves some out). `exact` is false if there were too many orders to try all.
 */
function planRoute({ loads, metres, start = null, capacity = null, alone = null, after = [], order = null }) {
  const tasks = loads.flatMap((load, c) => [
    ...load.pickups.map((at, i) => ({ c, i, at, pickup: true })),
    ...load.drops.map((drop, i) => ({ c, i, at: drop.at, amount: drop.amount ?? 0, pickup: false })),
  ]);
  if (tasks.length > MOST_TASKS) return { error: 'many' };
  const bits = (some) => tasks.reduce((mask, t, i) => (some(t) ? mask | (1 << i) : mask), 0);
  const all = bits(() => true);
  const pickupsOf = loads.map((_, c) => bits((t) => t.c === c && t.pickup));
  const dropsOf = loads.map((_, c) => bits((t) => t.c === c && !t.pickup));
  const placeBits = new Map([...new Set(tasks.map((t) => t.at))].map((at) => [at, bits((t) => t.at === at)]));
  const begun = (c, mask) => loads[c].begun || (mask & pickupsOf[c]) !== 0;
  const aboard = (mask) => loads.map((_, c) => c).filter((c) => begun(c, mask) && (dropsOf[c] & ~mask) !== 0);
  const gives = loads.map((l) => l.pickups.map((_, i) => l.gives?.[i] ?? null));
  const onBoard = loads.map((l) => l.onBoard ?? (l.begun ? l.total : 0));
  const rest = loads.map((l, c) => Math.max(0, l.total - onBoard[c] - gives[c].reduce((sum, n) => sum + (n ?? 0), 0)));
  // The rest counts from the first pickup whose amount is not known.
  const openOf = loads.map((_, c) => bits((t) => t.c === c && t.pickup && gives[c][t.i] === null));
  const adds = (t, mask) => gives[t.c][t.i] ?? (mask & openOf[t.c] ? 0 : rest[t.c]);
  const heldOf = (c, mask) => tasks.reduce((sum, t, i) => {
    if (t.c !== c || !(mask & (1 << i))) return sum;
    return t.pickup ? sum + (gives[c][t.i] ?? 0) : sum - t.amount;
  }, onBoard[c] + (mask & openOf[c] ? rest[c] : 0));
  const held = (mask) => aboard(mask).reduce((sum, c) => sum + heldOf(c, mask), 0);
  const room = capacity === null || loads.reduce((sum, l) => sum + l.total, 0) <= capacity ? Infinity : capacity;
  const apart = (t, mask) => alone === null || aboard(mask).every((c) => (c === alone) === (t.c === alone));
  for (const t of tasks) t.waits = t.pickup ? bits((d) => !d.pickup && after.some(([c, i, c2, j]) => c === t.c && i === t.i && c2 === d.c && j === d.i)) : 0;
  const ready = (t, mask) => (t.pickup
    ? (t.waits & ~mask) === 0 && (room === Infinity || adds(t, mask) === 0 || held(mask) + adds(t, mask) <= room) && apart(t, mask)
    : (pickupsOf[t.c] & ~mask) === 0);

  // At a place, whatever can only help is done at once: unloading, and loading that needs no more room.
  const settle = (mask, at) => {
    let now = mask;
    for (let again = true; again;) {
      again = false;
      tasks.forEach((t, i) => {
        if (t.at !== at || now & (1 << i) || !ready(t, now)) return;
        if (t.pickup && ((room !== Infinity && adds(t, now) > 0) || (alone !== null && !begun(t.c, now)))) return;
        now |= 1 << i;
        again = true;
      });
    }
    return now;
  };
  const moves = ({ mask, at, d }) => {
    const next = [];
    // With little room, what to load first is a choice too.
    tasks.forEach((t, i) => {
      if (t.at === at && !(mask & (1 << i)) && ready(t, mask)) next.push({ mask: settle(mask | (1 << i), at), at, d });
    });
    for (const [to, here] of placeBits) {
      if (to === at || !tasks.some((t, i) => here & (1 << i) && !(mask & (1 << i)) && ready(t, mask))) continue;
      next.push({ mask: settle(mask, to), at: to, d: d + (at === null ? 0 : metres[at][to]) });
    }
    return next;
  };
  // No route is shorter than the shortest tree that joins the places still to visit.
  const bounds = new Map();
  const least = ({ mask, at }) => {
    const key = keyOf({ mask, at });
    if (bounds.has(key)) return bounds.get(key);
    let left = [...placeBits].filter(([to, here]) => to !== at && (here & ~mask) !== 0).map(([to]) => to);
    let near = at === null ? left.map(() => Infinity) : left.map((to) => metres[at][to]);
    if (at === null && near.length) near[0] = 0;
    let sum = 0;
    while (left.length) {
      const i = near.indexOf(Math.min(...near));
      const joined = left[i];
      sum += near[i];
      near = near.map((n, k) => Math.min(n, metres[joined][left[k]])).filter((_, k) => k !== i);
      left = left.filter((_, k) => k !== i);
    }
    bounds.set(key, sum);
    return sum;
  };
  const keyOf = ({ mask, at }) => mask * 256 + (at ?? 255);
  const first = { mask: start === null ? 0 : settle(0, start), at: start, d: 0, from: null };

  // A quick good route first, then every order that could still beat it.
  let best = null;
  const finish = (state) => { if (state.mask === all && (!best || state.d < best.d - 1)) best = state; };
  if (order) {
    let state = { mask: 0, at: start, d: 0, from: null };
    for (const [c, i, pickup] of order) {
      const n = tasks.findIndex((t) => t.c === c && t.i === i && t.pickup === pickup);
      if (n < 0) continue;
      const { at } = tasks[n];
      state = { mask: state.mask | (1 << n), at, d: state.d + (state.at === null ? 0 : metres[state.at][at]), from: state };
    }
    if (state.mask !== all) return { error: 'order' };
    best = state;
  } else finish(first);
  const reachedAt = new Map(); // Over all levels, so that no state flies to and fro without doing anything.
  for (let level = order ? [] : [first]; level.length;) {
    const reached = new Map();
    for (const state of level) {
      globalThis.breathe?.(); // See planner.js.
      for (const move of state.mask === all ? [] : moves(state)) {
        const key = keyOf(move);
        if (reachedAt.get(key) <= move.d) continue;
        reachedAt.set(key, move.d);
        reached.set(key, { ...move, from: state });
      }
    }
    const states = [...reached.values()];
    states.forEach(finish);
    level = states.filter((s) => s.mask !== all).sort((a, b) => a.d + least(a) - b.d - least(b)).slice(0, BEAM);
  }
  let steps = 0;
  const seen = new Map();
  const search = (state) => {
    if (state.mask === all) { finish(state); return; }
    if (steps >= SEARCH_STEPS || (best && state.d + least(state) >= best.d - 1)) return;
    const key = keyOf(state);
    if (seen.get(key) <= state.d) return;
    seen.set(key, state.d);
    steps += 1;
    globalThis.breathe?.();
    for (const move of moves(state).sort((a, b) => a.d - b.d)) search({ ...move, from: state });
  };
  if (!order) search(first);
  if (!best) return { error: 'none' };

  const states = [];
  for (let state = best; state; state = state.from) states.unshift(state);
  const stops = [];
  let before = { mask: 0, at: start, d: 0 };
  for (const state of states) {
    const done = tasks.filter((_, i) => state.mask & (1 << i) && !(before.mask & (1 << i)));
    if (done.length) {
      let stop = stops.at(-1);
      if (!stop || stop.at !== state.at) {
        stop = { at: state.at, leg: before.at === null ? null : state.d - before.d, load: [], unload: [] };
        stops.push(stop);
      }
      for (const t of done) (t.pickup ? stop.load : stop.unload).push([t.c, t.i]);
      stop.held = held(state.mask);
      stop.aboard = aboard(state.mask).map((c) => ({
        contract: c,
        held: heldOf(c, state.mask),
        drops: tasks.filter((t, i) => t.c === c && !t.pickup && !(state.mask & (1 << i))).map((t) => t.i),
        sure: ((pickupsOf[c] & ~state.mask) === 0 || (loads[c].gives && !(state.mask & openOf[c]))) && !tasks.some((t, i) => t.c === c && !t.pickup && state.mask & (1 << i) && loads[c].drops[t.i].amount == null),
      }));
      before = state;
    }
  }
  return { metres: best.d, exact: steps < SEARCH_STEPS, held: held(0), stops, over: capacity !== null && stops.some((s) => s.held > capacity) };
}

/** "28 Gm", "under 1 Gm". */
const gigametres = (metres) => (metres < 0.95e9 ? 'under 1 Gm' : `${Math.round(metres / 1e9)} Gm`);

if (typeof module !== 'undefined') module.exports = { listedPlace, legBetween, planRoute, gigametres };
