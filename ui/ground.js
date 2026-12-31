'use strict';

// Saved places on turning ground. The game gives a location in metres in the star system, and a planet or
// moon turns under it. To compare a saved place with a newer location, the saved one is turned on to the
// moment of the newer one.
//
// `hours` are real hours. The game's UniverseTime runs 6 times as fast: hours of that clock must be divided by 6.
//
// Needed of a body: its middle, its axis and how fast it turns. NOT needed: its angle at some start time.
// That only matters for latitude and longitude. Here two times are compared, so it drops out.
//
// Taken for granted: every axis is parallel to z, and bodies turn counterclockwise seen from +z, by real time.
// Angles that two players' projects measured in Stanton months apart agree with this and with the hours below.
//
// A body is { name, x, y, z, radius, hours, off, top }. Metres; `hours` is one full turn, 0 if the body
// doesn't turn, null if not known. `off`: by which share the speed may be wrong. `top`: how high things
// belong to the ground, if not GROUND.top. A location is { x, y, z, at }, `at` in unix ms by this PC's clock,
// and `build` if the game's build is known.

const GROUND = {
  // Heights over the mean radius. Known ground places lie between -6 and 14 km, the lowest station at 110 km.
  floor: -10e3, // Deeper than this nobody stands: the body's data must be wrong.
  top: 20e3,
  orbit: 100e3, // From here on, things don't turn with the ground. In between it isn't known.
  off: 1e-6, // Published speeds and angles measured months apart fit together at least this well.
  clock: 1, // Seconds by which the time between two locations may be wrong, though the clock wasn't changed.
  back: 5, // Seconds a newer location may seem older before the clock must have been changed.
  fastest: 1.5, // Hours. No known body turns faster (Yela: 1.82), so this bounds one whose speed isn't known.
  enough: 1000, // An error up to this many metres is always good enough,
  share: 0.2, // and a larger one up to this share of the distance.
};

// Hours for one full turn, by star system and body, in the wiki's spelling. As several players' projects publish them
// (among them VerseTime and Quantum). `GROUND_MEASURED` names the bodies measured for the deck in the game.
// Not here: Pyro, as the wiki's positions there seem to be turned (prospect-data.js), and Nyx, as the wiki has
// no position for three of its bodies, so a place on one of them would pass for open space.
const GROUND_HOURS = {
  stanton: {
    Hurston: 2.48, Aberdeen: 2.6, Arial: 5.51, Ita: 4.85, Magda: 1.94, Crusader: 5.1, Cellin: 4.45, Daymar: 2.48, Yela: 1.82,
    ArcCorp: 3.11, Lyria: 6.43, Wala: 6.32, microTech: 4.12, Calliope: 4.59, Clio: 3.25, Euterpe: 4.28,
  },
};
const GROUND_MEASURED = [];
const GROUND_TOPS = { Crusader: 90e3 }; // Its platforms float this high.

/**
 * The bodies of a star system for groundAt and wayBack, from the wiki's list of { name, system, x, y, z, radius }.
 * Null if the hours are not known, or if the list lacks one of the bodies: then near ground can't be told from space.
 */
function groundBodies(list, system) {
  const name = system?.toLowerCase();
  const hours = Object.hasOwn(GROUND_HOURS, name ?? '') ? Object.entries(GROUND_HOURS[name]) : [];
  const found = hours.map(([body, turn]) => {
    const at = list.find((b) => b.system === name && b.name === body);
    return at && { name: body, x: at.x, y: at.y, z: at.z, radius: at.radius, hours: turn, ...(GROUND_TOPS[body] && { top: GROUND_TOPS[body] }) };
  });
  return found.length && found.every(Boolean) ? found : null;
}

/** The point turned about an axis through `middle`, parallel to z. Counterclockwise seen from +z. */
function turnedBy(point, middle, angle) {
  const x = point.x - middle.x;
  const y = point.y - middle.y;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: middle.x + x * cos - y * sin, y: middle.y + x * sin + y * cos, z: point.z };
}
/** Radians a second. Null if not known. */
const turnRate = (body) => (body.hours === 0 ? 0 : body.hours ? (2 * Math.PI) / (body.hours * 3600) : null);

/**
 * What the point belongs to: { on, body, height }. `on` is 'ground' (turns with the body), 'space' (doesn't)
 * or 'unsure'. Without `bodies` of the star system it is always 'unsure'.
 */
function groundAt(point, bodies) {
  let near = null;
  for (const body of bodies ?? []) {
    const height = Math.hypot(point.x - body.x, point.y - body.y, point.z - body.z) - body.radius;
    // The nearest surface counts, from above or below: so a moon close to its planet keeps its own ground.
    if (!near || Math.abs(height) < Math.abs(near.height)) near = { body, height };
  }
  if (!near) return { on: 'unsure', body: null, height: null };
  const { body, height } = near;
  if (height >= Math.max(GROUND.orbit, body.top ?? 0)) return { on: 'space', body: null, height: null };
  return { on: height >= GROUND.floor && height <= (body.top ?? GROUND.top) ? 'ground' : 'unsure', body, height };
}

/** From one point to another over the ground of a body: { along, bearing }. Bearing in degrees, 0 is north (+z), 90 east. */
function groundWay(from, to, body) {
  const a = [from.x - body.x, from.y - body.y, from.z - body.z];
  const b = [to.x - body.x, to.y - body.y, to.z - body.z];
  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const cross = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  // atan2 and not acos: exact for points close together as well.
  const along = Math.atan2(Math.hypot(...cross), dot(a, b)) * body.radius;
  const high = Math.hypot(...a);
  const flat = Math.hypot(a[0], a[1]);
  if (flat < 1 || along < 1) return { along, bearing: null }; // At a pole every way is south or north.
  const east = dot(b, [-a[1] / flat, a[0] / flat, 0]);
  const north = dot(b, [(-a[2] * a[0]) / (flat * high), (-a[2] * a[1]) / (flat * high), flat / high]);
  return { along, bearing: ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360 };
}

/** Metres by which a point may be off after being turned for `seconds`. */
function groundError(point, body, seconds, clock = GROUND.clock) {
  const flat = Math.hypot(point.x - body.x, point.y - body.y); // Nothing moves at the poles.
  const chord = (angle) => 2 * flat * Math.sin(Math.min(Math.abs(angle), Math.PI) / 2);
  const rate = turnRate(body);
  // Not known how fast, so it may have stood still or turned as fast as any.
  if (rate === null) return chord((2 * Math.PI * (Math.abs(seconds) + clock)) / (GROUND.fastest * 3600));
  return chord(rate * (Math.abs(seconds) * (body.off ?? GROUND.off) + clock));
}

/**
 * The way from a location back to a saved place: { metres, along, bearing, error, on, body, why }.
 * `metres` is the straight distance at the moment of `from`. It is null when it can't be told well enough.
 * `along` and `bearing` are null unless both are at the same body. `error` is in metres, null if there is no
 * way to tell. `why`: '' | 'clock' (it was changed) | 'speed' (the error got too large) | 'updated' (another
 * build of the game: the angle may have jumped, so the distance is only likely) | 'bodies' (none given, so
 * the distance is wrong if the place is on turning ground).
 */
function wayBack(spot, from, bodies, clock = GROUND.clock) {
  const { on, body } = groundAt(spot, bodies);
  const none = (why, error = null) => ({ metres: null, along: null, bearing: null, error, on, body, why });
  const straight = (to) => Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
  if (on === 'space') return { ...none('', 0), metres: straight(spot) };
  if (!body) return { ...none('bodies'), metres: straight(spot) };
  const seconds = (from.at - spot.at) / 1000;
  if (seconds < -GROUND.back) return none('clock');
  const now = turnedBy(spot, body, (turnRate(body) ?? 0) * seconds);
  let error = groundError(spot, body, seconds, clock);
  // Between ground and orbit it may or may not have turned: either could be right.
  if (on === 'unsure') error += Math.hypot(now.x - spot.x, now.y - spot.y);
  const metres = straight(now);
  if (error > GROUND.enough && error > metres * GROUND.share) return none('speed', error);
  const here = groundAt(from, bodies);
  const way = here.body === body ? groundWay(from, now, body) : { along: null, bearing: null };
  if (error > way.along / 2) way.bearing = null; // So close that it could be on any side.
  const updated = spot.build && from.build && spot.build !== from.build;
  return { metres, ...way, error, on, body, why: updated ? 'updated' : '' };
}

/**
 * How fast a body turns, from two locations of the same spot on its ground. Null if they can't tell.
 * Else { found, fits }: `fits` lists every { hours, error } that agrees with them, as whole turns in between
 * can't be seen; negative hours mean the other direction, 0 that it stood still. `found` is the only one, or the only one that agrees
 * with `body.hours` if that is given, or null. `apart`: metres between the two spots at most. A clock that was
 * changed in between gives a wrong speed: with `body.hours` nothing is found then, unless the change was small.
 */
function measureTurn(first, second, body, { apart = 5, clock = GROUND.clock, shortest = GROUND.fastest, longest = 24 } = {}) {
  const seconds = (second.at - first.at) / 1000;
  const flat = Math.min(...[first, second].map((p) => Math.hypot(p.x - body.x, p.y - body.y)));
  const blur = apart / flat; // Radians
  if (!(seconds > clock * 10) || !(blur < 0.1)) return null; // Too soon, or too close to a pole.
  const angle = (p) => Math.atan2(p.y - body.y, p.x - body.x);
  const seen = angle(second) - angle(first);
  const most = Math.ceil(seconds / (shortest * 3600)) + 1;
  const fits = [];
  for (let turns = -most; turns <= most; turns++) {
    const turned = seen + turns * 2 * Math.PI;
    if (Math.abs(turned) <= blur) {
      fits.push({ hours: 0, error: 0 }); // Stood still, or made whole turns, which are the other fits.
      continue;
    }
    const hours = (2 * Math.PI * seconds) / turned / 3600;
    if (Math.abs(hours) < shortest || Math.abs(hours) > longest) continue;
    fits.push({ hours, error: Math.abs(hours) * (blur / Math.abs(turned) + clock / seconds) });
  }
  const agree = body.hours != null
    ? fits.filter((fit) => Math.abs(fit.hours - body.hours) <= fit.error + body.hours * (body.off ?? GROUND.off)) : fits;
  return { found: agree.length === 1 ? agree[0] : null, fits };
}

if (typeof module !== 'undefined') module.exports = { GROUND, GROUND_HOURS, GROUND_MEASURED, groundBodies, turnedBy, turnRate, groundAt, groundWay, groundError, wayBack, measureTurn };
