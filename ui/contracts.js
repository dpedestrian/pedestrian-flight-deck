'use strict';

// Where contracts go, and how the Contracts window sums one up. Kept free of the page so it can be
// checked in node. Uses parseDelivery from cargo.js.
//
// The game's log gives the position of each cargo pickup and drop-off, but a name only for some
// drop-offs ("Deliver 0/411 SCU of Potassium to Ruin Station above Pyro VI"). A station's position is
// the same in every session, so a position names a pickup too, once some drop-off has named it. The
// places below were named that way, from the author's own logs (June to December 2026), or by the
// author's mobiGlas, which names the pickups. The deck adds
// the ones it comes across, and looks for the rest on the Star Citizen Wiki's list if that lookup is
// on. A place it cannot name is shown as not known, never guessed.

/** Two stations in Pyro that the log gives one and the same position: it alone does not tell which. */
const SAME_GATEWAYS = ['Nyx Gateway', 'Stanton Gateway'];
/** Position in metres, from the centre of the body it belongs to; the name as the game writes it; and
 *  the body, where the name does not say. */
const KNOWN_PLACES = [
  [-507742, -903464, 496489, 'Everus Harbor', 'Hurston'],
  [-328668, -756980, 566540, 'Teasa Spaceport', 'Lorville, Hurston'],
  [129223, 63888, 989575, 'HDPC-Farnesway', 'Hurston'],
  [742847, 15480, 671074, 'Covalex Distribution Center S1DC06', 'Hurston'],
  [-173422, -923630, -343265, 'Sakura Sun Goldenrod Workcenter', 'microTech'],
  [-229373, -864793, -446960, 'Sakura Sun Magnolia Workcenter', 'Hurston'],
  [495237, 461677, -842035, 'HUR-L5 High Course Station', ''],
  [5876098, -1384207, 5565883, 'Seraphim Station', 'Crusader'],
  [5296874, -872491, 5280604, 'August Dunlow Spaceport', 'Orison, Crusader'],
  [3996779, 1989649, -2796441, 'CRU-L5 Beautiful Glen Station', ''],
  [-771961, -321347, -359509, 'Baijini Point', 'ArcCorp'],
  [561471, 545853, 808832, 'Port Tressler', 'microTech'],
  [520264, 435189, 736191, 'NB Int. Spaceport', 'New Babbage, microTech'],
  [-423347, -141169, -895145, 'Greycat Stanton IV Production Complex-A', 'microTech'],
  [-19162, -37842, 6728, SAME_GATEWAYS.join(' or '), 'Pyro'],
  [-11023679, -25541091, 2570931, 'Checkmate at the L4 Lagrange of Pyro II', ''],
  [379850, -718724, 226044, 'Orbituary above Pyro III', ''],
  [2281205, -14897444, 2752554, 'Patch City at the L3 Lagrange of Pyro III', ''],
  [-19125581, 10432691, 17665446, 'Gaslight at the L2 Lagrange of Pyro V', ''],
  [-315346, 302409, -100478, 'Ruin Station above Pyro VI', ''],
  [23515490, -15603579, 12705743, 'Megumi Refueling at the L5 Lagrange of Pyro VI', ''],
  [-25440591, -23932605, -10765064, 'Dudley & Daughters at the L4 Lagrange of Pyro VI', ''],
  [10905194, 4250545, 1357701, 'Starlight Service Station at the L1 Lagrange of Pyro III', ''],
  [-9820982, 7015084, 18513515, 'Rat\'s Nest at the L5 Lagrange of Pyro V', ''],
  [-14499257, -19323565, 2735552, 'Endgame at the L3 Lagrange of Pyro VI', ''],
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

/**
 * The place on the wiki's list at a position from the log, as shown, or null if none or several fit.
 * The log counts from the planet, moon or Lagrange point a place belongs to: `local` and z on the wiki's
 * list. On microTech the two are half a turn apart, on the other bodies checked not at all. In case
 * another body has another angle, a place fits if its height and its distance from the axis do.
 * `likely`: no place fits exactly, as every other kind does, but one city is close by. The wiki has one
 * position for a city, and the game's are its spaceport's, 7 to 18 km away for the three known ones.
 */
const SAME_HEIGHT_M = 0.51; // game_log.rs rounds to whole metres.
const SAME_AXIS_M = 2;
const IN_CITY_M = 25_000;
function listedAt(p, listed) {
  if (!goodPosition(p) || Math.abs(p.z) < 1) return null;
  const axis = Math.hypot(p.x, p.y);
  const shown = ({ name, system }, likely) => ({ name, where: system[0].toUpperCase() + system.slice(1), near: false, either: false, likely });
  const exact = listed.filter((place) => Math.abs(place.z - p.z) <= SAME_HEIGHT_M
    && (!place.local || Math.abs(Math.hypot(...place.local) - axis) <= SAME_AXIS_M));
  if (exact.length > 0) return exact.length === 1 ? shown(exact[0], false) : null;
  const cities = listed.filter((place) => place.city && place.local
    && [1, -1].some((turn) => Math.hypot(place.local[0] - turn * p.x, place.local[1] - turn * p.y, place.z - p.z) <= IN_CITY_M));
  return cities.length === 1 ? shown(cities[0], true) : null;
}

/** "Checkmate at the L4 Lagrange of Pyro II" is Checkmate, at Pyro II L4. */
function splitPlace(text, where = '') {
  const lagrange = /^(.+?) at the (L\d) Lagrange of (.+)$/.exec(text);
  if (lagrange) return { name: lagrange[1], where: `${lagrange[3]} ${lagrange[2]}` };
  const above = /^(.+?) above (.+)$/.exec(text);
  if (above) return { name: above[1], where: `above ${above[2]}` };
  return { name: text, where: where || (KNOWN_PLACES.find((k) => k.name === text)?.where ?? '') };
}
const isEither = (known) => known?.name === SAME_GATEWAYS.join(' or ');
/** A known or learned place, as shown. `near`: only known from where the player was. `either`: one of
 *  the two gateways, not known which. */
const shownPlace = (known) => (known ? { ...splitPlace(known.name, known.where), near: Boolean(known.near), either: isEither(known), likely: false } : null);

/**
 * Which of the two gateways each station number (`zone`) is: Map of zone to { name, likely }. A number is
 * a station's own on one server. Sure if the game named the gateway in some contract, or the other one
 * on the same server. Else likely, if both numbers of a server are known: Nyx Gateway's came first both
 * times the logs could tell, and stations' numbers keep their order from server to server.
 */
const ONE_SERVER = 50_000; // Numbers on one server are closer than this, and of two servers much further apart.
function gatewayNames(contracts) {
  const sure = new Map();
  const zones = new Set();
  for (const c of contracts) {
    const { pickups, drops } = contractStops(c);
    for (const s of [...pickups, ...drops]) {
      const at = c.places?.[s.key];
      if (!Number.isFinite(at?.zone) || !isEither(placeAt(at))) continue;
      zones.add(at.zone);
      if (SAME_GATEWAYS.includes(s.place?.name)) sure.set(at.zone, s.place.name);
    }
  }
  const names = new Map();
  for (const zone of zones) {
    const others = [...zones].filter((z) => z !== zone && Math.abs(z - zone) < ONE_SERVER);
    if (sure.has(zone)) names.set(zone, { name: sure.get(zone), likely: false });
    else if (others.length === 1 && sure.has(others[0])) names.set(zone, { name: SAME_GATEWAYS.find((g) => g !== sure.get(others[0])), likely: false });
    else if (others.length === 1) names.set(zone, { name: SAME_GATEWAYS[zone < others[0] ? 0 : 1], likely: true });
  }
  return names;
}

/**
 * A contract's cargo stops and its other objectives, each in the order the game gave them:
 * { pickups: [stop], drops: [stop], others: [{ key, text, state }] }, a stop being
 * { key, textKey, state, place: { name, where, near } or null, load: parseDelivery's or null }.
 * The game announces few pickups and only some drop-offs, but marks them all; the telemetry tells of a
 * drop-off without its id (`told:` keys). A told one and a marked one are the same if they are at the
 * same place, or if there is only one left of each. `listed`: the wiki's places, or none.
 * `gateways`: what gatewayNames found.
 */
function contractStops(c, learned = [], listed = [], gateways = new Map()) {
  const named = (position) => {
    const known = placeAt(position, learned);
    return ((!known || known.near) && listedAt(position, listed)) || shownPlace(known);
  };
  const places = c.places ?? {};
  const keys = [...new Set([...Object.entries(c.objectives).sort(([, a], [, b]) => a.first - b.first).map(([key]) => key), ...Object.keys(places)])];
  const pickups = [];
  const drops = [];
  const told = [];
  const others = [];
  for (const key of keys) {
    const o = c.objectives[key];
    const load = parseDelivery(o?.text);
    const stop = { key, textKey: key, state: o?.state ?? 'active', place: named(places[key]), load };
    if (load) stop.place = splitPlace(load.to);
    if (key.startsWith('pickup_')) pickups.push(stop);
    else if (load && key.startsWith('told:')) told.push(stop);
    else if (load || key.startsWith('dropoff_')) drops.push(stop);
    else if (o) others.push({ key, text: o.text, state: o.state });
  }
  const bare = drops.filter((d) => !d.load && d.state === 'active');
  for (const t of told) {
    const same = bare.filter((d) => !d.load && d.place && (plainName(d.place.name) === plainName(t.place.name) || (d.place.either && SAME_GATEWAYS.includes(t.place.name))));
    // Several goods can go to one station: then it does not matter which marker is whose.
    const onePlace = same.length > 0 && same.every((d) => !d.place.either && plainName(d.place.name) === plainName(same[0].place.name));
    const last = told.length === 1 && bare.length === 1 && !bare[0].place && drops.every((d) => d === bare[0] || d.load);
    const match = same.length === 1 || onePlace ? same[0] : last ? bare[0] : null;
    if (match) Object.assign(match, { textKey: t.key, state: t.state, place: t.place, load: t.load });
    else drops.push(t);
  }
  // No contract picks up where it delivers: if the game named one of the two gateways, the other stop
  // at their position is the other one.
  const atGateways = [...pickups, ...drops].filter((s) => isEither(placeAt(places[s.key])));
  const names = [...new Set(atGateways.filter((s) => !s.place.either).map((s) => s.place.name))];
  if (names.length === 1 && SAME_GATEWAYS.includes(names[0])) {
    const name = SAME_GATEWAYS.find((g) => g !== names[0]);
    for (const s of atGateways) if (s.place.either) s.place = { name, where: 'Pyro', near: false, either: false, likely: false };
  }
  for (const s of atGateways) {
    const found = s.place.either && gateways.get(places[s.key].zone);
    if (found) s.place = { ...found, where: 'Pyro', near: false, either: false };
  }
  return { pickups, drops, others };
}

/** Spellings that differ between the game's log and the wiki. */
const plainName = (name) => name.toLowerCase().replace(/\bcentre\b/g, 'center').trim();
/** The wiki lists a cargo facility there. It lists none for some places that have one, such as Brio's
 *  Breaker Yard, so without one nothing is known. */
const takesCargo = (p) => p.elevator || p.dock;
/**
 * What the wiki lists for a stop's place: { elevator, dock, hangar, pad, of }, or null if it lists nothing or two
 * places of that name differ. A spaceport is listed under its city (`of`, else null), which
 * KNOWN_PLACES names first in `where`.
 */
function facilitiesOf(place, listed) {
  if (!place || place.near) return null;
  const find = (name) => {
    const found = listed.filter((p) => plainName(p.name) === plainName(name));
    const same = found.every((p) => ['elevator', 'dock', 'hangar', 'pad'].every((k) => p[k] === found[0][k]));
    return found.length && same && (takesCargo(found[0]) || found[0].hangar || found[0].pad) ? found[0] : null;
  };
  const own = find(place.name);
  if (own) return { elevator: own.elevator, dock: own.dock, hangar: own.hangar, pad: own.pad, of: null };
  const city = /Spaceport$/.test(place.name) ? place.where.split(',')[0] : '';
  const by = city ? find(city) : null;
  return by && { elevator: by.elevator, dock: by.dock, hangar: by.hangar, pad: by.pad, of: city };
}

/** "+1,000 Hauling", "+50 faction". */
function reputationText({ scope, amount }) {
  const what = scope === 'FactionReputation' ? 'faction' : scope.startsWith('MissionProviderReputation') ? 'with the giver' : scope.replace(/([a-z])([A-Z])/g, '$1 $2');
  return `${amount > 0 ? '+' : ''}${amount.toLocaleString('en')} ${what}`;
}

/** "Checkmate", "Gaslight + Megumi Refueling", "3 drop-offs"; `none` if no place is known. */
function placesText(stops, many, none) {
  const names = [...new Set(stops.map((s) => s.place && `${s.place.name}${s.place.likely ? '?' : ''}`).filter(Boolean))];
  const unnamed = stops.some((s) => !s.place);
  if (names.length === 0) return none;
  if (names.length + (unnamed ? 1 : 0) > 2) return `${stops.length} ${many}`;
  return unnamed ? `${names[0]} + ${none}` : names.join(' + ');
}

if (typeof module !== 'undefined') {
  module.exports = { KNOWN_PLACES, placeAt, listedAt, gatewayNames, takesCargo, splitPlace, plainName, contractStops, facilitiesOf, reputationText, placesText };
}
