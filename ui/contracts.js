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
// on. Some pickups have only a position inside their station. Those are named by the kind of contract.
// A place it cannot name is shown as not known, never guessed.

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
  [-772944, -324429, -362669, 'Baijini Point', 'ArcCorp'], // Pickups of contracts to another system.
  [4287404, -602530, -301922, 'ARC-L2 Lively Pathway Station', ''],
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
  [-21100600, -9275477, -9518769, 'Rod\'s Fuel \'N Supplies at the L4 Lagrange of Pyro V', ''],
].map(([x, y, z, name, where]) => ({ x, y, z, name, where }));
/** The pickup of a kind of contract (its definition), as the author's mobiGlas or a position in the log named it. All
 *  contracts of one kind pick up at the same place. */
const KNOWN_PICKUPS = {
  'c4de1ea8-9853-4caf-9e49-a6f35e0a6c72': 'Baijini Point',
  '416b5ed7-5e08-47e4-afa7-da00eef0a5fe': 'Baijini Point',
  'd437b432-f18b-4cd8-b932-c9e3e72b1d34': 'Port Tressler',
};
/** Two positions this close are one place: a spaceport's elevators are a few hundred metres apart. */
const SAME_PLACE_M = 2000;
/** A station can have a second position: Baijini Point's are 4.5 km apart. No two stations known are this
 *  close to each other, so a position this near to one is likely that one. */
const BESIDE_PLACE_M = 10_000;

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

/** The known station a little beside a position, as shown, or null if there is none or more than one. */
function besideKnown(p, learned = []) {
  if (!goodPosition(p)) return null;
  const near = [...KNOWN_PLACES, ...learned].filter((known) => !known.near && !isEither(known)
    && Math.hypot(known.x - p.x, known.y - p.y, known.z - p.z) <= BESIDE_PLACE_M);
  return near.length > 0 && near.every((known) => known.name === near[0].name) ? { ...shownPlace(near[0]), likely: true } : null;
}

/**
 * The place on the wiki's list at a position from the log, as shown, or null if none or several fit.
 * The log counts from the planet, moon or Lagrange point a place belongs to, which is `local` on the wiki's
 * list. Its height too: ArcCorp's Lagrange points are not at height 0. On microTech the two are half a turn apart, on the other bodies checked not at all. In case
 * another body has another angle, a place fits if its height and its distance from the axis do.
 * `likely`: no place fits exactly, as every other kind does, but one city is close by. The wiki has one
 * position for a city, and the game's are its spaceport's, 7 to 18 km away for the three known ones. Or
 * one station with cargo is a little beside it: see BESIDE_PLACE_M.
 */
const SAME_HEIGHT_M = 0.51; // game_log.rs rounds to whole metres.
const SAME_AXIS_M = 2;
const IN_CITY_M = 25_000;
function listedAt(p, listed) {
  if (!goodPosition(p) || Math.abs(p.z) < 1) return null;
  const axis = Math.hypot(p.x, p.y);
  const shown = ({ name, system }, likely) => ({ name, where: system[0].toUpperCase() + system.slice(1), near: false, either: false, likely });
  const height = (place) => place.local?.[2] ?? place.z;
  const exact = listed.filter((place) => Math.abs(height(place) - p.z) <= SAME_HEIGHT_M
    && (!place.local || Math.abs(Math.hypot(place.local[0], place.local[1]) - axis) <= SAME_AXIS_M));
  if (exact.length > 0) return exact.length === 1 ? shown(exact[0], false) : null;
  const within = (place, metres) => place.local
    && [1, -1].some((turn) => Math.hypot(place.local[0] - turn * p.x, place.local[1] - turn * p.y, height(place) - p.z) <= metres);
  const cities = listed.filter((place) => place.city && within(place, IN_CITY_M));
  const beside = cities.length > 0 ? cities : listed.filter((place) => takesCargo(place) && within(place, BESIDE_PLACE_M));
  return beside.length === 1 ? shown(beside[0], true) : null;
}

/** "Checkmate at the L4 Lagrange of Pyro II" is Checkmate, at Pyro II L4. */
function splitPlace(text, where = '') {
  const lagrange = /^(.+?) at the (L\d) Lagrange of (.+)$/.exec(text);
  if (lagrange) return { name: lagrange[1], where: `${lagrange[3]} ${lagrange[2]}` };
  const above = /^(.+?) above (.+)$/.exec(text);
  if (above) return { name: above[1], where: `above ${above[2]}` };
  return { name: text, where: where || (KNOWN_PLACES.find((k) => k.name === text)?.where ?? '') };
}
/** "Pyro" for "Pyro System", else null. For contracts from one star system to another the log often names only
 *  the system they go to, where the mobiGlas names the station. */
const systemOnly = (text) => /^(\S+) System$/.exec(text ?? '')?.[1] ?? null;
/** A direct contract has one pickup and one drop-off station, for all its goods. */
const isDirect = (c) => /\bDirect\b/.test(c.title ?? '');
const isEither = (known) => known?.name === SAME_GATEWAYS.join(' or ');
/** A known or learned place, as shown. `near`: only known from where the player was. `either`: one of
 *  the two gateways, not known which. */
const shownPlace = (known) => (known ? { ...splitPlace(known.name, known.where), near: Boolean(known.near), either: isEither(known), likely: false } : null);

/** A place by its name alone, as shown: one of KNOWN_PLACES, or one the wiki lists once, or just the name. */
function placeNamed(text, listed) {
  const { name, where } = splitPlace(text);
  const same = (other) => plainName(other) === plainName(name);
  const known = KNOWN_PLACES.map((k) => splitPlace(k.name, k.where)).find((k) => same(k.name));
  const found = listed.filter((p) => same(p.name));
  const system = found.length === 1 ? found[0].system : '';
  return { ...(known ?? { name, where: where || (system && system[0].toUpperCase() + system.slice(1)) }), near: false, either: false, likely: false };
}
/**
 * The pickup that the kind of contract tells, as shown, or null. `byWiki`: the one name the wiki has for
 * it, if any. That only counts for a contract with one pickup, and not if it delivers there.
 */
function pickupByKind(c, pickups, drops, listed, byWiki) {
  const own = Object.hasOwn(KNOWN_PICKUPS, c.definition ?? '') ? KNOWN_PICKUPS[c.definition] : null;
  if (own) return placeNamed(own, listed);
  if (typeof byWiki !== 'string' || !byWiki || systemOnly(byWiki) || !(isDirect(c) || pickups.length === 1)) return null;
  const place = placeNamed(byWiki, listed);
  return drops.some((s) => s.place && plainName(s.place.name) === plainName(place.name)) ? null : { ...place, likely: true, byWiki: true };
}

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
      if (!s.place?.chosen && SAME_GATEWAYS.includes(s.place?.name)) sure.set(at.zone, s.place.name); // The player can be wrong.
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
 * { key, textKey, state, place: { name, where, near } or null, system, load: parseDelivery's or null }.
 * `system`: the star system, if that is all the game named. A place the player chose (c.cargo.places, by the
 * stop's id) is `chosen`, and counts until the game tells for sure.
 * The game announces few pickups and only some drop-offs, but marks them all; the telemetry tells of a
 * drop-off without its id (`told:` keys). A told one and a marked one are the same if they are at the
 * same place, or if there is only one left of each. `listed`: the wiki's places, or none.
 * `gateways`: what gatewayNames found. `byWiki`: the pickup the wiki names for this kind of contract.
 */
function contractStops(c, learned = [], listed = [], gateways = new Map(), byWiki = null) {
  const named = (position) => {
    const known = placeAt(position, learned);
    return ((!known || known.near) && listedAt(position, listed)) || shownPlace(known) || besideKnown(position, learned);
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
    const stop = { key, textKey: key, state: o?.state ?? 'active', place: named(places[key]), system: systemOnly(load?.to), load };
    if (load && !stop.system) stop.place = splitPlace(load.to);
    if (key.startsWith('pickup_')) pickups.push(stop);
    else if (load && key.startsWith('told:')) told.push(stop);
    else if (load || key.startsWith('dropoff_')) drops.push(stop);
    else if (o) others.push({ key, text: o.text, state: o.state });
  }
  const bare = drops.filter((d) => !d.load && d.state === 'active');
  for (const t of told) {
    const same = bare.filter((d) => !d.load && d.place && t.place && (plainName(d.place.name) === plainName(t.place.name) || (d.place.either && SAME_GATEWAYS.includes(t.place.name))));
    // Several goods can go to one station: then it does not matter which marker is whose.
    const onePlace = same.length > 0 && same.every((d) => !d.place.either && plainName(d.place.name) === plainName(same[0].place.name));
    const last = told.length === 1 && bare.length === 1 && (!bare[0].place || t.system) && drops.every((d) => d === bare[0] || d.load);
    const match = same.length === 1 || onePlace ? same[0] : last ? bare[0] : null;
    if (match) Object.assign(match, { textKey: t.key, state: t.state, place: t.place ?? match.place, system: t.system, load: t.load });
    else drops.push(t);
  }
  const chosen = c.cargo?.places ?? {};
  for (const s of [...pickups, ...drops]) {
    const own = chosen[s.key] ?? chosen[s.textKey];
    if (typeof own?.name !== 'string' || (s.place && !s.place.near && !s.place.likely && !s.place.either)) continue;
    s.place = { ...splitPlace(own.name, own.where ?? ''), system: own.system ?? null, near: false, either: false, likely: false, chosen: true };
  }
  // The log marks only the first drop-off of such a contract. The others are at the same station.
  if (isDirect(c)) {
    const known = drops.filter((s) => s.place);
    if (known.length > 0 && known.every((s) => s.place.name === known[0].place.name)) {
      for (const s of drops) if (!s.place) s.place = { ...known[0].place };
    }
  }
  // No contract picks up where it delivers: if the game named one of the two gateways, the other stop
  // at their position is the other one.
  const atGateways = [...pickups, ...drops].filter((s) => isEither(placeAt(places[s.key])));
  const names = [...new Set(atGateways.filter((s) => !s.place.either).map((s) => s.place.name))];
  if (names.length === 1 && SAME_GATEWAYS.includes(names[0])) {
    const name = SAME_GATEWAYS.find((g) => g !== names[0]);
    const likely = atGateways.some((s) => s.place.chosen);
    for (const s of atGateways) if (s.place.either) s.place = { name, where: 'Pyro', near: false, either: false, likely };
  }
  for (const s of atGateways) {
    const found = s.place.either && gateways.get(places[s.key].zone);
    if (found) s.place = { ...found, where: 'Pyro', near: false, either: false };
  }
  if (pickups.some((s) => !s.place)) {
    const place = pickupByKind(c, pickups, drops, listed, byWiki);
    // Not against the log: a position that fits no known place is another place.
    for (const s of pickups) if (place && !s.place && !goodPosition(places[s.key])) s.place = { ...place };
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
/** For stops without a place: "Place not known", or "Place in Pyro not known" if the game named the system. */
function unknownPlace(stops) {
  const systems = [...new Set(stops.filter((s) => !s.place).map((s) => s.system ?? null))];
  return systems.length === 1 && systems[0] ? `Place in ${systems[0]} not known` : 'Place not known';
}
/** The places to choose from for a stop, by star system: { Pyro: [{ name, where }], … }. `listed`: the wiki's, or none. */
function placesToChoose(listed, system = null) {
  const found = new Map();
  const add = (name, where, its) => {
    const key = `${its} ${plainName(name)}`;
    if ((!system || its === system) && !found.has(key)) found.set(key, { name, where, system: its });
  };
  const capital = (text) => text[0].toUpperCase() + text.slice(1);
  for (const known of KNOWN_PLACES) {
    // All the known ones are in these two systems.
    const its = /Pyro/.test(`${known.name} ${known.where}`) ? 'Pyro' : 'Stanton';
    for (const text of isEither(known) ? SAME_GATEWAYS : [known.name]) add(splitPlace(text).name, splitPlace(text, known.where).where, its);
  }
  for (const p of listed) if (takesCargo(p)) add(p.name, capital(p.system), capital(p.system));
  const groups = {};
  for (const p of [...found.values()].sort((a, b) => a.system.localeCompare(b.system) || a.name.localeCompare(b.name))) (groups[p.system] ??= []).push(p);
  return groups;
}

if (typeof module !== 'undefined') {
  module.exports = { KNOWN_PLACES, KNOWN_PICKUPS, placeAt, listedAt, gatewayNames, takesCargo, splitPlace, plainName, contractStops, facilitiesOf, reputationText, placesText, systemOnly, unknownPlace, placesToChoose };
}
