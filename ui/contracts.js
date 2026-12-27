'use strict';

// Where contracts go, and how the Contracts window sums one up. Kept free of the page so it can be
// checked in node. Uses parseDelivery from cargo.js.
//
// The game's log gives the position of each cargo pickup and drop-off, but a name only for some
// drop-offs ("Deliver 0/411 SCU of Potassium to Ruin Station above Pyro VI"). A station's position is
// the same in every session, so a position names a pickup too, once some drop-off has named it. The
// places below were named that way, from the author's own logs (June to December 2026). The deck adds
// the ones it comes across. A place it cannot name is shown as not known, never guessed.

/** Position in metres, from the centre of the body it belongs to; the name as the game writes it; and
 *  the body, where the name does not say. */
const KNOWN_PLACES = [
  [-507742, -903464, 496489, 'Everus Harbor', 'Hurston'],
  [-328668, -756980, 566540, 'Teasa Spaceport', 'Lorville, Hurston'],
  [129223, 63888, 989575, 'HDPC-Farnesway', 'Hurston'],
  [742847, 15480, 671074, 'Covalex Distribution Center S1DC06', 'Hurston'],
  [-173422, -923630, -343265, 'Sakura Sun Goldenrod Workcenter', 'Hurston'],
  [-229373, -864793, -446960, 'Sakura Sun Magnolia Workcenter', 'Hurston'],
  [495237, 461677, -842035, 'HUR-L5 High Course Station', ''],
  [5876098, -1384207, 5565883, 'Seraphim Station', 'Crusader'],
  [5296874, -872491, 5280604, 'August Dunlow Spaceport', 'Orison, Crusader'],
  [3996779, 1989649, -2796441, 'CRU-L5 Beautiful Glen Station', ''],
  [-771961, -321347, -359509, 'Baijini Point', 'ArcCorp'],
  [561471, 545853, 808832, 'Port Tressler', 'microTech'],
  [520264, 435189, 736191, 'NB Int. Spaceport', 'New Babbage, microTech'],
  [-423347, -141169, -895145, 'Greycat Stanton IV Production Complex-A', 'microTech'],
  [-19162, -37842, 6728, 'Stanton Gateway', ''],
  [-11023679, -25541091, 2570931, 'Checkmate at the L4 Lagrange of Pyro II', ''],
  [379850, -718724, 226044, 'Orbituary above Pyro III', ''],
  [2281205, -14897444, 2752554, 'Patch City at the L3 Lagrange of Pyro III', ''],
  [-19125581, 10432691, 17665446, 'Gaslight at the L2 Lagrange of Pyro V', ''],
  [-315346, 302409, -100478, 'Ruin Station above Pyro VI', ''],
  [23515490, -15603579, 12705743, 'Megumi Refueling at the L5 Lagrange of Pyro VI', ''],
  [-25440591, -23932605, -10765064, 'Dudley & Daughters at the L4 Lagrange of Pyro VI', ''],
].map(([x, y, z, name, where]) => ({ x, y, z, name, where }));
/** Two positions this close are one place: a spaceport's elevators are a few hundred metres apart. */
const SAME_PLACE_M = 2000;

const goodPosition = (p) => ['x', 'y', 'z'].every((axis) => Number.isFinite(p?.[axis]))
  && Math.hypot(p.x, p.y, p.z) > SAME_PLACE_M; // The game marks some places as 0, 0, 0.

/** The known place at a position, or null. `learned`: more places like KNOWN_PLACES. */
function placeAt(p, learned = []) {
  if (!goodPosition(p)) return null;
  let best = null;
  for (const known of [...KNOWN_PLACES, ...learned]) {
    const far = Math.hypot(known.x - p.x, known.y - p.y, known.z - p.z);
    if (far <= SAME_PLACE_M && (!best || far < best.far)) best = { known, far };
  }
  return best?.known ?? null;
}

/** "Checkmate at the L4 Lagrange of Pyro II" is Checkmate, at Pyro II L4. */
function splitPlace(text, where = '') {
  const lagrange = /^(.+?) at the (L\d) Lagrange of (.+)$/.exec(text);
  if (lagrange) return { name: lagrange[1], where: `${lagrange[3]} ${lagrange[2]}` };
  const above = /^(.+?) above (.+)$/.exec(text);
  if (above) return { name: above[1], where: `above ${above[2]}` };
  return { name: text, where: where || (KNOWN_PLACES.find((k) => k.name === text)?.where ?? '') };
}
/** A known or learned place, as shown. `near`: only known from where the player was. */
const shownPlace = (known) => (known ? { ...splitPlace(known.name, known.where), near: Boolean(known.near) } : null);

/**
 * A contract's cargo stops and its other objectives, each in the order the game gave them:
 * { pickups: [stop], drops: [stop], others: [{ key, text, state }] }, a stop being
 * { key, textKey, state, place: { name, where, near } or null, load: parseDelivery's or null }.
 * The game announces few pickups and only some drop-offs, but marks them all; the telemetry tells of a
 * drop-off without its id (`told:` keys). A told one and a marked one are the same if they are at the
 * same place, or if there is only one of each.
 */
function contractStops(c, learned = []) {
  const places = c.places ?? {};
  const keys = [...new Set([...Object.entries(c.objectives).sort(([, a], [, b]) => a.first - b.first).map(([key]) => key), ...Object.keys(places)])];
  const pickups = [];
  const drops = [];
  const told = [];
  const others = [];
  for (const key of keys) {
    const o = c.objectives[key];
    const load = parseDelivery(o?.text);
    const stop = { key, textKey: key, state: o?.state ?? 'active', place: shownPlace(placeAt(places[key], learned)), load };
    if (load) stop.place = splitPlace(load.to);
    if (key.startsWith('pickup_')) pickups.push(stop);
    else if (load && key.startsWith('told:')) told.push(stop);
    else if (load || key.startsWith('dropoff_')) drops.push(stop);
    else if (o) others.push({ key, text: o.text, state: o.state });
  }
  const bare = drops.filter((d) => !d.load && d.state === 'active');
  for (const t of told) {
    const same = bare.filter((d) => !d.load && d.place && d.place.name === t.place.name);
    const match = same.length === 1 ? same[0] : told.length === 1 && bare.length === 1 && !bare[0].place ? bare[0] : null;
    if (match) Object.assign(match, { textKey: t.key, state: t.state, place: t.place, load: t.load });
    else drops.push(t);
  }
  return { pickups, drops, others };
}

/** Spellings that differ between the game's log and the wiki. */
const plainName = (name) => name.toLowerCase().replace(/\bcentre\b/g, 'center').trim();
/**
 * What the wiki lists for a stop's place: { elevator, dock, of }, or null if it lists nothing or two
 * places of that name differ. A spaceport is listed under its city (`of`, else null), which
 * KNOWN_PLACES names first in `where`.
 */
function facilitiesOf(place, listed) {
  if (!place || place.near) return null;
  const find = (name) => {
    const found = listed.filter((p) => plainName(p.name) === plainName(name));
    const same = found.every((p) => p.elevator === found[0].elevator && p.dock === found[0].dock);
    return found.length && same ? found[0] : null;
  };
  const own = find(place.name);
  if (own) return { elevator: own.elevator, dock: own.dock, of: null };
  const city = /Spaceport$/.test(place.name) ? place.where.split(',')[0] : '';
  const by = city ? find(city) : null;
  return by && { elevator: by.elevator, dock: by.dock, of: city };
}

/** "+1,000 Hauling", "+50 faction". */
function reputationText({ scope, amount }) {
  const what = scope === 'FactionReputation' ? 'faction' : scope.startsWith('MissionProviderReputation') ? 'with the giver' : scope.replace(/([a-z])([A-Z])/g, '$1 $2');
  return `${amount > 0 ? '+' : ''}${amount.toLocaleString('en')} ${what}`;
}

/** "Checkmate", "Gaslight + Megumi Refueling", "3 drop-offs"; `none` if no place is known. */
function placesText(stops, many, none) {
  const names = [...new Set(stops.map((s) => s.place?.name).filter(Boolean))];
  const unnamed = stops.some((s) => !s.place);
  if (names.length === 0) return none;
  if (names.length + (unnamed ? 1 : 0) > 2) return `${stops.length} ${many}`;
  return unnamed ? `${names[0]} + ${none}` : names.join(' + ');
}

if (typeof module !== 'undefined') {
  module.exports = { KNOWN_PLACES, placeAt, splitPlace, contractStops, facilitiesOf, reputationText, placesText };
}
