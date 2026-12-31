'use strict';

// Where a quantum jump crosses an asteroid belt that has no marker, and when to say "leave quantum now".
// Pure: no page, no clock, no storage, so it can be checked in node. The belts are in belts-data.js, the places to
// jump between and the planets in the way in prospect-data.js.
//
// Lengths are metres, times seconds. Positions are those of the star system: the middle of the map is
// 0, 0, 0 and z is the height above the plane of the planets. That middle is the "Stanton" marker, not the
// star itself (Cornerstone's survey says the star stands beside it).
//
// A band is a flat ring: { inner, outer, dense, above, below }. `dense` is its densest distance, or null.
// `above` and `below` are how far it reaches over and under the plane, or null if nobody has measured it.
//
// The player always ends the jump themselves. Nothing here acts on the game.

/** A point of the straight line from `a` to `b`, `f` from 0 to 1. */
const pointOn = (a, b, f) => ({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f });
const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
/** Distance from the middle of the system, along the plane: what decides the band. */
const fromMiddle = (p) => Math.hypot(p.x, p.y);

/** The part of the line, as [from, to] within 0 to 1, that is nearer than `r` to the middle, or null. */
function withinCircle(a, b, r) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const A = dx * dx + dy * dy, B = a.x * dx + a.y * dy, C = a.x * a.x + a.y * a.y - r * r;
  if (A === 0) return C <= 0 ? [0, 1] : null;
  const D = B * B - A * C;
  if (D <= 0) return null;
  const from = Math.max(0, (-B - Math.sqrt(D)) / A), to = Math.min(1, (-B + Math.sqrt(D)) / A);
  return from < to ? [from, to] : null;
}

/** The part of the line within the band's height. A band of unknown height does not limit it. */
function withinHeight(a, b, band) {
  if (band.above == null || band.below == null) return [0, 1];
  const dz = b.z - a.z;
  if (dz === 0) return a.z <= band.above && a.z >= -band.below ? [0, 1] : null;
  const ends = [(band.above - a.z) / dz, (-band.below - a.z) / dz].sort((p, q) => p - q);
  const from = Math.max(0, ends[0]), to = Math.min(1, ends[1]);
  return from < to ? [from, to] : null;
}

/** The stretches of the line from `a` to `b` inside the band: none, one or two of [from, to]. */
function crossings(a, b, band) {
  const outer = withinCircle(a, b, band.outer);
  const height = withinHeight(a, b, band);
  if (!outer || !height) return [];
  const from = Math.max(outer[0], height[0]), to = Math.min(outer[1], height[1]);
  if (from >= to) return [];
  const inner = withinCircle(a, b, band.inner);
  if (!inner) return [[from, to]];
  return [[from, Math.min(to, inner[0])], [Math.max(from, inner[1]), to]].filter(([f, t]) => f < t);
}

/** The first body the line goes through: { body, near: 'start' | 'end' | null }, or null. `near` says that the
 *  start is close to that body, so that flying round it first helps. A body that is the destination, or that
 *  the destination is at, does not count from the far side only: the game ends the jump before it. */
function bodyInTheWay(a, b, bodies) {
  let first = null;
  for (const body of bodies) {
    const L2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 + (b.z - a.z) ** 2;
    if (L2 === 0 || apart(b, body) <= body.radius) continue;
    const f = ((body.x - a.x) * (b.x - a.x) + (body.y - a.y) * (b.y - a.y) + (body.z - a.z) * (b.z - a.z)) / L2;
    const at = Math.min(1, Math.max(0, f));
    if (apart(pointOn(a, b, at), body) >= body.radius || (first && first.f <= at)) continue;
    const near = apart(a, body) < 10 * body.radius ? 'start' : apart(b, body) < 10 * body.radius ? 'end' : null;
    first = { body, near, f: at };
  }
  return first && { body: first.body, near: first.near };
}

// ---- Speed during a jump -------------------------------------------------------------------------------
// Read from 28 recorded jumps of six ships: a drive gains speed evenly (`a1`) up to the speed `v1`, from there
// on the gain grows evenly with the speed (`m` per second), until the top speed. Slowing down is the same
// backwards. A jump too short for the top speed turns round halfway.

/** Seconds and metres to reach speed `v` from standstill. */
function climb(drive, v) {
  const { a1, v1, m } = drive;
  if (v <= v1 || m <= 0) return { t: v / a1, s: v * v / (2 * a1) };
  const w = a1 + m * (v - v1);
  const ln = Math.log(w / a1);
  return { t: v1 / a1 + ln / m, s: v1 * v1 / (2 * a1) + (v1 - a1 / m) * ln / m + (w - a1) / (m * m) };
}

/** The speed reached after `s` metres from standstill. */
function speedAfter(drive, s) {
  const plain = Math.sqrt(2 * drive.a1 * Math.max(0, s));
  if (plain <= drive.v1 || drive.m <= 0) return plain;
  let low = drive.v1, high = Math.max(drive.top, plain) * 4;
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (climb(drive, mid).s < s) low = mid; else high = mid;
  }
  return (low + high) / 2;
}

/** What a jump of `length` metres looks like: top speed reached, seconds and metres to get there, all seconds. */
function jumpShape(drive, length) {
  const full = climb(drive, drive.top);
  const peak = full.s * 2 <= length ? drive.top : speedAfter(drive, length / 2);
  const ramp = full.s * 2 <= length ? full : climb(drive, peak);
  const cruise = Math.max(0, length - 2 * ramp.s) / peak;
  return { length, peak, ramp, cruise, seconds: 2 * ramp.t + cruise };
}

/** Seconds that are left of a jump when `left` metres are left. */
function secondsLeft(drive, shape, left) {
  const { ramp, peak, length } = shape;
  const d = Math.min(length, Math.max(0, left));
  if (d <= ramp.s) return climb(drive, Math.min(peak, speedAfter(drive, d))).t;
  if (d <= length - ramp.s) return ramp.t + (d - ramp.s) / peak;
  return shape.seconds - climb(drive, Math.min(peak, speedAfter(drive, length - d))).t;
}

/** The speed when `left` metres are left. */
function speedAt(drive, shape, left) {
  const d = Math.min(shape.length, Math.max(0, left));
  return Math.min(shape.peak, speedAfter(drive, Math.min(d, shape.length - d)));
}

/** Metres left when `seconds` of the jump are left. */
function leftAt(drive, shape, seconds) {
  let low = 0, high = shape.length;
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (secondsLeft(drive, shape, mid) < seconds) low = mid; else high = mid;
  }
  return (low + high) / 2;
}

/**
 * Learns a ship's drive from one whole jump: `points` are [seconds, metres left], in order. Returns
 * { a1, v1, m, top, reached } or null if there is too little to go by. `reached`: the jump held its top speed,
 * so `top` is the drive's; otherwise the drive may be faster and only `top` was seen.
 */
function learnDrive(points) {
  // Speeds over about a second each: single frames repeat a distance now and then.
  const speeds = [];
  let k = 0;
  for (let i = 0; i < points.length; i = k) {
    k = i + 1;
    while (k < points.length && points[k][0] < points[i][0] + 1) k++;
    if (k >= points.length) break;
    speeds.push([(points[i][0] + points[k][0]) / 2, (points[i][1] - points[k][1]) / (points[k][0] - points[i][0])]);
  }
  const good = speeds.filter(([, v]) => v > 0 && Number.isFinite(v));
  if (good.length < 12) return null;
  const sorted = good.map(([, v]) => v).sort((p, q) => p - q);
  const most = sorted[Math.floor(sorted.length * 0.98)];
  const flat = sorted.filter((v) => v > most * 0.995).length;
  const reached = flat >= 8;
  const top = reached ? sorted.filter((v) => v > most * 0.995).reduce((sum, v) => sum + v, 0) / flat : most;
  const gains = [];
  for (let i = 1; i < good.length - 1; i++) {
    const gain = Math.abs((good[i + 1][1] - good[i - 1][1]) / (good[i + 1][0] - good[i - 1][0]));
    if (good[i][1] < top * 0.97 && Number.isFinite(gain) && good[i + 1][0] - good[i - 1][0] < 4) gains.push([good[i][1], gain]);
  }
  const middle = (list) => list.sort((p, q) => p - q)[list.length >> 1];
  const slow = gains.filter(([v]) => v < top * 0.3).map(([, a]) => a);
  if (slow.length < 3) return null;
  const a1 = middle(slow);
  // The bend: tried in steps, each with the slope that fits best above it.
  let best = { v1: top, m: 0, off: gains.reduce((sum, [, a]) => sum + Math.min(Math.abs(a - a1), a1 * 0.1), 0) };
  for (let share = 0.2; share < 0.95; share += 0.01) {
    const v1 = top * share;
    const over = gains.filter(([v]) => v > v1);
    if (over.length < 3) break;
    const m = Math.max(0, middle(over.map(([v, a]) => (a - a1) / (v - v1))));
    const off = gains.reduce((sum, [v, a]) => sum + Math.min(Math.abs(a - a1 - m * Math.max(0, v - v1)), a1 * 0.1), 0);
    if (off < best.off * 0.98) best = { v1, m, off };
  }
  return { a1, v1: best.v1, m: best.m, top, reached };
}

/**
 * The drive as this very jump shows it so far. Slowing down is speeding up backwards, so a jump seen from its
 * start tells how it will end, also on the first jump with a ship. Before the top speed or halfway there is
 * nothing to go by yet: null. `length`: the whole jump.
 */
function learnNow(points, length) {
  const drive = learnDrive(points);
  if (!drive || drive.reached) return drive;
  return points.at(-1)[1] < length / 2 ? { ...drive, top: 3e9 } : null; // It turned round before its top speed.
}

/** The whole seconds to show, rounded up. `before`: what was shown last. The time moves a little from frame to
 *  frame, and a countdown that goes up again is hard to follow: it only does if it was half a second wrong. */
function wholeSeconds(seconds, before = null) {
  return before !== null && seconds > before && seconds <= before + 0.5 ? before : Math.max(1, Math.ceil(seconds));
}

/**
 * Seconds until `target` metres are left, from what the game sends now: `left` (remaining distance) and `eta`
 * (seconds to arrival), with the speed `speed` worked out from the last frames. With a learnt drive its shape
 * is used, but near the target only while the ship really flies at that drive's speed: with another drive built
 * in since, the countdown was up to 16 s off in recorded jumps. Without one, the two numbers of the game are enough at top speed: slowing down evenly from there
 * must use up exactly what is missing between speed times seconds and the distance. While the ship still
 * gains speed, `gain` (m/s2, from the last frames) is taken to go on: good for the next few seconds only.
 */
function secondsUntil(target, now, drive = null, length = null) {
  if (now.left <= target) return 0;
  if (drive && length) {
    const shape = jumpShape(drive, length), planned = Math.max(0, now.eta - secondsLeft(drive, shape, target));
    if (!(now.speed > 0)) return planned;
    // How far the drive's speed is from the real one: up to 3 % it counts, from 7 % on it doesn't, between them in part.
    const off = Math.abs(speedAt(drive, shape, now.left) / now.speed - 1), share = Math.min(1, Math.max(0, (off - 0.03) / 0.04));
    if (share === 0) return planned;
    const flown = secondsUntil(target, now);
    // Far from the target and still gaining speed, the speed of now says less than even another drive.
    if (planned > 15 && flown > 15 && Math.abs(now.gain) > now.speed * 0.02) return planned;
    return planned + (flown - planned) * share;
  }
  const missing = now.speed * now.eta - now.left;
  if (!(now.speed > 0)) return null;
  if (now.gain > now.speed * 0.005) return (Math.sqrt(now.speed * now.speed + 2 * now.gain * (now.left - target)) - now.speed) / now.gain;
  if (missing <= 0) return (now.left - target) / now.speed;
  const slowing = now.speed * now.speed / (2 * missing); // m/s2, as if even
  const brake = now.speed * now.speed / (2 * slowing);
  if (target >= brake) return (now.left - target) / now.speed;
  return Math.max(0, now.eta - Math.sqrt(2 * target / slowing));
}

// ---- Warning in time ------------------------------------------------------------------------------------

const FRAME_SECONDS = 0.052; // A new distance comes this often: the middle value of recorded jumps.
// Seconds from the warning until the jump really ends. The player is taken to press right at zero, so this is the game's
// own time from the key to the exit; the ship then stops at once, at full speed. The game answers faster or slower from
// one time to the next. Only known roughly: a player had to press more than a second early (game 5.0).
const FIRST_DELAY = { seconds: 1.3, spread: 0.5, from: 'guess', stops: 0 };
// The deck's own button is a tap that the game takes at once, while its key seems to want to be held. Seen: about 0.1 s.
const FIRST_BUTTON_DELAY = { seconds: 0.2, spread: 0.3, from: 'guess', stops: 0 };
// A jump that ended sooner after the warning was left before it. That tells nothing about the delay, and to learn from it
// would move the warning later each time the player presses early.
const LEAST_DELAY = 0.3;
const LEAST_STOPS = 3; // Fewer say little, as the game's answer varies.
const LEAST_SPREAD = 0.25;

/**
 * How long the game takes from the warning to the end of the jump, from the player's own stops, each
 * { warnedLeft, stoppedLeft, speed }: the distances left at the warning and after the stop, and the speed
 * then. The middle value counts, so that one slow answer does not spoil it. `by`: 'key' or 'button'. Of a stop with
 * the deck's button `warnedLeft` is the distance at the press itself: it is measured, so one is enough.
 */
function learnDelay(stops, by = 'key') {
  const button = by === 'button', first = button ? FIRST_BUTTON_DELAY : FIRST_DELAY;
  const took = stops.filter((s) => (s.by ?? 'key') === by && s.speed > 0 && s.warnedLeft >= s.stoppedLeft)
    .map((s) => (s.warnedLeft - s.stoppedLeft) / s.speed).filter((t) => t >= (button ? 0 : LEAST_DELAY) && t < 6).sort((p, q) => p - q);
  if (took.length < (button ? 1 : LEAST_STOPS)) return { ...first };
  const seconds = took[took.length >> 1];
  const off = took.map((t) => Math.abs(t - seconds)).sort((p, q) => p - q);
  const spread = took.length < LEAST_STOPS ? first.spread : Math.max(LEAST_SPREAD, 1.5 * off[off.length >> 1]);
  return { seconds, spread, from: 'stops', stops: took.length };
}

/** The chance that a normally spread value stays below `z` spreads. */
function shareBelow(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const tail = 0.5 * t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-z * z / 2);
  return z >= 0 ? 1 - tail : tail;
}

/**
 * One jump from `a` to `b` through the band. Returns null if it does not cross it, else
 * { length, seconds, stretches: [stretch], best: stretch, blocked }, each stretch having the metres left at
 * `entry`, `aim` and `exit`, `inside` (seconds from entry to exit), `early` and `late` (seconds of error
 * allowed on each side of the aim), `warn` (metres left at which to warn), `radius`, `z` and `speed` at the
 * aim, `chance` (of ending up inside, by the spread of the delay) and `until` (seconds from the start of the
 * jump to the aim).
 */
function planJump(a, b, band, { drive, delay = FIRST_DELAY, bodies = [] }) {
  const length = apart(a, b);
  if (!(length > 0)) return null;
  const parts = crossings(a, b, band);
  if (parts.length === 0) return null;
  const shape = jumpShape(drive, length);
  const wait = delay.seconds + FRAME_SECONDS / 2;
  const stretches = parts.map(([from, to]) => {
    const entry = length * (1 - from), exit = length * (1 - to);
    const entrySeconds = secondsLeft(drive, shape, entry), exitSeconds = secondsLeft(drive, shape, exit);
    const inside = entrySeconds - exitSeconds;
    // Aim at the densest part, but never so near an edge that a usual error of the player leaves the band.
    const room = Math.min(inside / 2, 3 * delay.spread);
    const dense = band.dense == null ? null : densest(a, b, from, to, band.dense);
    const wanted = dense === null ? (entrySeconds + exitSeconds) / 2 : secondsLeft(drive, shape, length * (1 - dense));
    const aimSeconds = Math.min(entrySeconds - room, Math.max(exitSeconds + room, wanted));
    const aim = leftAt(drive, shape, aimSeconds);
    const at = pointOn(a, b, 1 - aim / length);
    const early = entrySeconds - aimSeconds, late = aimSeconds - exitSeconds;
    const warnSeconds = aimSeconds + wait;
    return {
      entry, exit, aim, inside, early, late,
      warn: warnSeconds < shape.seconds ? leftAt(drive, shape, warnSeconds) : null,
      radius: fromMiddle(at), z: at.z, speed: speedAt(drive, shape, aim),
      chance: shareBelow(late / delay.spread) - shareBelow(-early / delay.spread),
      until: shape.seconds - aimSeconds,
    };
  });
  const best = stretches.reduce((p, q) => (q.chance > p.chance + 0.01 ? q : p));
  return { length, seconds: shape.seconds, stretches, best, blocked: bodyInTheWay(a, b, bodies) };
}

/** A jump to a marker that lies in the band itself: nothing to time, the game stops there. */
function planArrival(a, b, { drive, bodies = [] }) {
  const length = apart(a, b), shape = jumpShape(drive, length);
  const best = { entry: null, exit: 0, aim: 0, inside: null, early: null, late: null, warn: null, radius: fromMiddle(b), z: b.z, speed: 0, chance: 1, until: shape.seconds };
  return { length, seconds: shape.seconds, stretches: [best], best, arrives: true, blocked: bodyInTheWay(a, b, bodies) };
}

/** Where on the stretch the line comes closest to the densest distance, 0 to 1 along the whole line. */
function densest(a, b, from, to, r) {
  const near = [from, to];
  for (const part of [withinCircle(a, b, r)].filter(Boolean)) near.push(...part.filter((f) => f >= from && f <= to));
  const dx = b.x - a.x, dy = b.y - a.y, A = dx * dx + dy * dy;
  const closest = A === 0 ? from : -(a.x * dx + a.y * dy) / A;
  if (closest > from && closest < to) near.push(closest);
  return near.reduce((p, q) => (Math.abs(fromMiddle(pointOn(a, b, q)) - r) < Math.abs(fromMiddle(pointOn(a, b, p)) - r) ? q : p));
}

/** In words how sure a stop is. `chance` rests on the delay's spread, which is a guess until learnt. */
const SURE = 0.95, FAIR = 0.75;
const howSure = (chance) => (chance >= SURE ? 'sure' : chance >= FAIR ? 'fair' : 'luck');

const LEAST_NOTICE = 5; // Seconds of the jump before the warning: less leaves no time to look at the deck.
const NEIGHBOURS = 1e8; // Two places nearer than this count as one: a station and its planet.
const BETWEEN_JUMPS = 45; // Seconds for turning, spooling and calibrating: a guess, only used to compare routes.

/**
 * The best ways into a band. `start`: { name, x, y, z }, or null if it is not known, then every place is tried
 * as a start and the way to it is not counted. `places`: where the ship can jump to, [{ name, x, y, z }].
 * Options: `drive`, `delay`, `bodies` ([{ name, x, y, z, radius }]), `most` (how many to return) and
 * `twoLegs` (false: only straight there). Returns { routes, refused }: a route is { legs: [{ from, to }],
 * jump: planJump of the last leg, seconds, sure, whole }, sorted by how sure the stop is and then by time;
 * `refused` are jumps through a body: { from, to, body, near }. A place inside the band counts as arriving
 * (`jump.arrives`). Of the ways that begin alike (by the same place, or straight to neighbours) only the best
 * is kept, so that the alternatives are real ones. A start that is in the band already gives `here: true`.
 */
function planBelt(start, band, places, { drive, delay = FIRST_DELAY, bodies = [], most = 6, twoLegs = true } = {}) {
  const refused = [];
  // A start given as a planet is its middle. The ship is somewhere round it, so that planet is not in the way.
  const round = start ? bodies.filter((body) => apart(start, body) > body.radius / 2) : bodies;
  const plan = (from, to) => {
    const inBand = whereInBand(to, band).inside, inTheWay = from === start ? round : bodies;
    const jump = inBand ? planArrival(from, to, { drive, bodies: inTheWay }) : planJump(from, to, band, { drive, delay, bodies: inTheWay });
    if (jump && !inBand && (jump.best.warn === null || secondsLeft(drive, jumpShape(drive, jump.length), jump.best.warn) > jump.seconds - LEAST_NOTICE)) return null;
    if (jump?.blocked) { refused.push({ from, to, body: jump.blocked.body, near: jump.blocked.near }); return null; }
    return jump;
  };
  const routes = [];
  const add = (legs, jump, before) => routes.push({
    legs, jump, seconds: before + jump.best.until, sure: howSure(jump.best.chance), whole: before + jump.seconds,
  });
  const far = places.filter((p) => !start || apart(p, start) > NEIGHBOURS);
  if (start) {
    for (const to of far) {
      const jump = plan(start, to);
      if (jump) add([{ from: start, to }], jump, 0);
    }
  }
  if (!start || twoLegs) {
    for (const via of far) {
      if (whereInBand(via, band).inside) continue; // Being there is enough: see arriving.
      let before = 0;
      if (start) {
        if (bodyInTheWay(start, via, round)) continue;
        before = jumpShape(drive, apart(start, via)).seconds + BETWEEN_JUMPS;
      }
      for (const to of far) {
        if (to === via || apart(to, via) < NEIGHBOURS) continue;
        const jump = plan(via, to);
        if (jump) add(start ? [{ from: start, to: via }, { from: via, to }] : [{ from: via, to }], jump, before);
      }
    }
  }
  // A marker in the band needs no timing, so it comes first, and going there by way of another place is no choice.
  const direct = routes.some((r) => r.jump.arrives && r.legs.length === 1);
  const rank = (r) => (r.jump.arrives ? 0 : { sure: 1, fair: 2, luck: 3 }[r.sure]);
  routes.sort((p, q) => rank(p) - rank(q) || (p.sure === 'luck' ? q.jump.best.chance - p.jump.best.chance : 0) || p.seconds - q.seconds);
  const kept = [];
  for (const r of routes) {
    const alike = (k) => k.legs.length === r.legs.length && (r.legs.length === 2 || !start
      ? apart(k.legs.at(-1).from, r.legs.at(-1).from) < NEIGHBOURS : apart(k.legs[0].to, r.legs[0].to) < NEIGHBOURS);
    if (r.jump.arrives && r.legs.length > 1 && direct) continue;
    if (kept.length < most && !kept.some(alike)) kept.push(r);
  }
  return { routes: kept, refused, here: Boolean(start) && whereInBand(start, band).inside };
}

// ---- During the jump and after it -----------------------------------------------------------------------

/**
 * Whether the jump that has begun is the planned one: the game's remaining distance at the start against the
 * planned length. { ok, off } with `off` in metres (the game says more: positive). A wrong destination, or a
 * start elsewhere, shows here before anybody relies on the countdown.
 */
function checkStart(planned, firstLeft) {
  const off = firstLeft - planned;
  return { ok: Math.abs(off) <= Math.max(5e6, planned * 0.002), off };
}

/** What the deck shows now: { state: 'wait' | 'soon' | 'now' | 'past', seconds } with `seconds` to the
 *  moment to press, or null if it can't be told. That moment is the time to the aim less the game's delay.
 *  'now' lasts from there to the far edge of the band: `now.warned` keeps it, once it was reached. */
function warnState(stretch, now, delay = FIRST_DELAY, drive = null, length = null) {
  if (now.left <= stretch.exit) return { state: 'past', seconds: 0 };
  if (stretch.warn === null || (now.warned ?? null) !== null) return { state: 'now', seconds: 0 };
  const aim = secondsUntil(stretch.aim, now, drive, length);
  const seconds = aim === null ? null : aim - delay.seconds - FRAME_SECONDS / 2;
  if (seconds !== null && seconds <= 0) return { state: 'now', seconds: 0 };
  return { state: seconds !== null && seconds <= 10 ? 'soon' : 'wait', seconds };
}

/**
 * Where a stop came out. `at`: a known position (from /showlocation), or worked out with afterStop. Returns
 * { inside, off, side, z, high }: `off` is metres to the nearest edge (0 inside), `side` 'inner' or 'outer'
 * when outside, `toMiddle` metres from the band's middle (positive: too far out), `high` metres above or
 * (negative) below the band's height, 0 within it, null if the height is not known.
 */
function whereInBand(at, band) {
  const r = fromMiddle(at);
  const off = r < band.inner ? band.inner - r : r > band.outer ? r - band.outer : 0;
  const high = band.above == null || band.below == null ? null : at.z > band.above ? at.z - band.above : at.z < -band.below ? at.z + band.below : 0;
  return { inside: off === 0 && !high, radius: r, off, side: off === 0 ? null : r < band.inner ? 'inner' : 'outer', toMiddle: r - (band.inner + band.outer) / 2, high };
}

/** The position after a stop on the way from `a` to `b` with `left` metres left. */
const afterStop = (a, b, left) => pointOn(a, b, Math.min(1, Math.max(0, 1 - left / apart(a, b))));

/**
 * What to do after a miss: 'on' = the band is still ahead on the same line, jump on and stop `metres` later;
 * 'back' = it is behind; 'none' = this line does not touch it again. For `back` the start of the same line is
 * the way: `metres` from here to the nearest part of the band.
 */
function afterMiss(a, b, left, band) {
  const f = 1 - left / apart(a, b), length = apart(a, b);
  const parts = crossings(a, b, band);
  const ahead = parts.filter(([, to]) => to > f).map(([from]) => (from - f) * length);
  const behind = parts.filter(([, to]) => to <= f).map(([, to]) => (f - to) * length);
  const on = ahead.length ? Math.max(0, Math.min(...ahead)) : Infinity, back = behind.length ? Math.min(...behind) : Infinity;
  if (on === Infinity && back === Infinity) return { way: 'none', metres: null };
  return on <= back ? { way: 'on', metres: on } : { way: 'back', metres: back };
}

/** How far through the band the ship at `p` is, 0 to 1, in the direction it flew from `a` to `b`. Null if that way misses it. */
function throughBand(p, a, b, band) {
  const f = 1 - apart(p, b) / apart(a, b), away = ([from, to]) => Math.max(from - f, f - to, 0);
  const parts = crossings(a, b, band).filter(([from, to]) => to > from);
  if (parts.length === 0 || !Number.isFinite(f)) return null;
  const [from, to] = parts.reduce((x, y) => (away(y) < away(x) ? y : x));
  return Math.min(1, Math.max(0, (f - from) / (to - from)));
}

if (typeof module !== 'undefined') {
  module.exports = { pointOn, apart, fromMiddle, crossings, bodyInTheWay, climb, speedAfter, jumpShape, secondsLeft, speedAt, leftAt, learnDrive, learnNow,
    secondsUntil, wholeSeconds, learnDelay, planJump, planArrival, planBelt, howSure, checkStart, warnState, whereInBand, afterStop, afterMiss, throughBand, FIRST_DELAY, LEAST_DELAY, BETWEEN_JUMPS, FRAME_SECONDS };
}
