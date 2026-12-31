'use strict';

// What a number on the scanner can be: every ore, deposit or piece of salvage whose radar signature fits it,
// with how many of them. Pure: no page, no storage of its own (readHunts and readOwn take text), so it can be
// checked in node. The number is typed by the player, or read off the screen.
//
// The scanner, as the sources describe it, shows the sum of a group: signature of one times how many. A group of
// mixed things is not told apart by the number; the deck then says "no match" rather than guess.
//
// A type: { id, name, group, value, source, version, sure, also, note, where }
//  value   radar signature of one, or null: "signature not known", still listed
//  sure    'agreed' (sources agree), 'differs' (see also), 'single' (one source only), 'own' (the player's)
//          or 'doubtful' (another source says the game no longer has it): still listed and answered, but last
//  also    other values that sources give: [{ value, source }]
//  where   ids of areas where a source says it occurs, or null if that is not known
//  place   'space', 'ground' or 'both': where such a thing is found at all, as far as the sources say
//  silent  true: the sources say that the scanner never shows it

const GROUPS = [
  { id: 'ship', name: 'Ship mining' },
  { id: 'vehicle', name: 'Vehicle mining (ROC)' },
  { id: 'hand', name: 'Hand mining' },
  { id: 'salvage', name: 'Salvage' },
];
const MOST_COUNT = 20;
const doubtful = (type) => type.sure === 'doubtful';

/**
 * Everything that fits a reading: [{ type, count, value, other }], the fewest pieces first. `other` is the
 * source of the value if it is not the type's main one. `most`: how many of one kind to consider.
 */
function matches(reading, types, most = MOST_COUNT) {
  const n = Number(reading);
  if (!Number.isInteger(n) || n <= 0) return [];
  const found = [];
  for (const type of types) {
    for (const { value, source } of [{ value: type.value, source: null }, ...(type.also ?? [])]) {
      if (!(value > 0) || n % value !== 0 || n / value > most || found.some((f) => f.type === type && f.count === n / value)) continue;
      found.push({ type, count: n / value, value, other: source });
    }
  }
  return found.sort((a, b) => a.count - b.count || a.value - b.value || a.type.name.localeCompare(b.type.name));
}

/**
 * A reading, answered for the targets first. `picked`: ids. `place`: 'space' or 'ground' if it is known where
 * the ship is: what is not found there gets `unlikely` and goes to the end, but is never left out. Returns
 * { reading, targets, others, shared, none, nearby }: `shared` is true if a target and something else fit the same number, `nearby` the targets that are
 * one misread digit away (only if none fits). `none` is true if nothing at all fits.
 */
function answer(reading, types, picked, { place = null, most = MOST_COUNT } = {}) {
  const unlikely = (t) => place !== null && t.place != null && t.place !== 'both' && t.place !== place;
  const all = matches(reading, types, most).map((m) => ({ ...m, unlikely: unlikely(m.type) })).sort((a, b) => doubtful(a.type) - doubtful(b.type) || a.unlikely - b.unlikely);
  const targets = all.filter((m) => picked.has(m.type.id)), others = all.filter((m) => !picked.has(m.type.id));
  const near = targets.length ? [] : misreads(reading, types, most).flatMap((r) => r.fits.filter((m) => picked.has(m.type.id)).map((m) => ({ ...m, reading: r.reading })));
  return { reading: Number(reading), targets, others, shared: targets.length > 0 && others.some((m) => !doubtful(m.type)), none: all.length === 0, nearby: near };
}

/** The signals in a line, typed or read from the screen: "6340 9,510; 6,0??" gives 6340, 9510, null. Null is a
 *  signal whose number could not be read ("?" for a covered digit). A comma, dot or thin space is taken as a
 *  thousands mark only before exactly three digits. */
function signals(line) {
  const parts = String(line).replace(/([\d?])[,.\u202f\u00a0'](?=[\d?]{3}(?![\d?]))/g, '$1').split(/[\s;,]+/).filter(Boolean);
  const all = parts.map((p) => (/^\d+$/.test(p) && Number(p) > 0 && Number(p) < 1e7 ? Number(p) : null));
  return all.filter((n, i) => n === null || all.indexOf(n) === i).slice(0, 12);
}
/** Only the numbers of such a line. */
const readings = (line) => signals(line).filter((n) => n !== null);

/**
 * The answer at one glance: is a signal a possible match for the player's list? It does not settle which type it
 * is. Returns { state, targets, others }: 'target' (at least one of the list fits), 'other' (none of the list) or
 * 'unread' (no number, so nothing from an earlier signal may stay on the screen). `others` leaves out the doubtful
 * types, unless nothing else fits.
 */
function glance(reading, types, picked, options = {}) {
  if (reading === null || reading === undefined) return { state: 'unread', targets: [], others: [] };
  const a = answer(reading, types, picked, options), sound = a.others.filter((m) => !doubtful(m.type));
  return { state: a.targets.length ? 'target' : 'other', targets: a.targets, others: sound.length || a.targets.length ? sound : a.others };
}

/** The numbers to look for: a row for each target with a known value, [{ type, sums }], lowest value first. */
function lookFor(types, picked, most = 8) {
  return types.filter((t) => picked.has(t.id) && t.value > 0).sort((a, b) => a.value - b.value)
    .map((type) => ({ type, sums: Array.from({ length: most }, (_, i) => type.value * (i + 1)) }));
}

/** Numbers that two or more different types share, for counts 1 to `most`: [{ reading, fits }], sorted. Types
 *  with the very same value (all hand-mined gems) always share, so they count as one. Doubtful types are left out. */
function collisions(types, most = MOST_COUNT) {
  const at = new Map();
  for (const type of types) {
    if (!(type.value > 0) || doubtful(type)) continue;
    for (let count = 1; count <= most; count++) {
      const reading = type.value * count;
      at.set(reading, [...(at.get(reading) ?? []), { type, count }]);
    }
  }
  return [...at].map(([reading, fits]) => ({ reading, fits })).filter(({ fits }) => new Set(fits.map((f) => f.type.value)).size > 1).sort((a, b) => a.reading - b.reading);
}

/**
 * Every number the scanner could show, for a reader that compares a picture of the tag against them:
 * [{ reading, fits: [{ type, count }], nearest, alike }], sorted. `picked`: only these ids, or null for all
 * types but the doubtful ones. `nearest`: in how many digits the closest other number of the list differs (null: it is the only one
 * with that many digits, so its length tells it apart); `alike`: the numbers at that distance.
 */
function possibleReadings(types, { picked = null, most = MOST_COUNT } = {}) {
  const at = new Map();
  for (const type of types) {
    if (!(type.value > 0) || (picked ? !picked.has(type.id) : doubtful(type))) continue;
    for (let count = 1; count <= most; count++) at.set(type.value * count, [...(at.get(type.value * count) ?? []), { type, count }]);
  }
  const all = [...at.keys()].sort((a, b) => a - b);
  return all.map((reading) => {
    let nearest = null, alike = [];
    for (const other of all) {
      const off = other === reading ? null : digitsApart(reading, other);
      if (off === null || (nearest !== null && off > nearest)) continue;
      if (off === nearest) alike.push(other); else { nearest = off; alike = [other]; }
    }
    return { reading, fits: at.get(reading), nearest, alike };
  });
}

/** In how many places two numbers differ, digit by digit, or null if one is longer: the tag's width tells. */
function digitsApart(a, b) {
  const p = String(a), q = String(b);
  return p.length !== q.length ? null : [...p].filter((d, i) => d !== q[i]).length;
}

/** The possible readings that fit a partly read tag, "?" for a digit that is covered: "60??" or "6,0??". */
function fitPattern(pattern, possible) {
  const digits = String(pattern).replace(/[,.\s]/g, '');
  if (!/^[\d?]+$/.test(digits)) return [];
  const like = new RegExp(`^${digits.replaceAll('?', '\\d')}$`);
  return possible.filter((p) => like.test(String(p.reading)));
}

// Digits that look alike in the game's thin figures. An assumption, to be checked against real screenshots.
const ALIKE = { 0: '68', 1: '7', 2: '7', 3: '89', 4: '9', 5: '6', 6: '058', 7: '12', 8: '0369', 9: '348' };

/** The numbers that one misread digit could make of a reading, with what fits them: [{ reading, fits }]. */
function misreads(reading, types, most = MOST_COUNT) {
  const digits = String(reading), out = [];
  for (let i = 0; i < digits.length; i++) {
    for (const d of ALIKE[digits[i]] ?? '') {
      if (i === 0 && d === '0') continue;
      const other = Number(digits.slice(0, i) + d + digits.slice(i + 1)), fits = matches(other, types, most);
      if (fits.length) out.push({ reading: other, fits });
    }
  }
  return out;
}

/** The types for the pick list, those of the area first: [{ type, here }] with `here` true, false or null (not
 *  known). `find`: text in the name. Nothing is left out for being unknown. */
function pickList(types, { area = null, find = '', group = null } = {}) {
  const text = find.trim().toLowerCase();
  const here = (t) => (area === null || t.where == null ? null : t.where.includes(area));
  const order = (h) => (h === true ? 0 : 1);
  return types.filter((t) => (!group || t.group === group) && t.name.toLowerCase().includes(text))
    .map((type, i) => ({ type, here: here(type), i })).sort((a, b) => order(a.here) - order(b.here) || a.i - b.i)
    .map(({ type, here: h }) => ({ type, here: h }));
}

// ---- The player's own values and saved lists ------------------------------------------------------------

const MOST_VALUE = 1e6;
const text = (v, most) => (typeof v === 'string' ? v.trim().slice(0, most) : '');
const parsed = (saved) => { try { return JSON.parse(saved); } catch { return null; } };

/** The player's own values from what was saved: { id: { value, name?, group? } }. Broken parts are dropped. */
function readOwn(saved) {
  const all = parsed(saved), out = {};
  if (all === null || typeof all !== 'object' || Array.isArray(all)) return out;
  for (const [id, own] of Object.entries(all).slice(0, 200)) {
    if (!/^[a-z0-9-]{1,40}$/.test(id) || own === null || typeof own !== 'object') continue;
    if (!Number.isInteger(own.value) || own.value <= 0 || own.value > MOST_VALUE) continue;
    const name = text(own.name, 40), group = GROUPS.some((g) => g.id === own.group) ? own.group : null;
    out[id] = { value: own.value, ...(name && group ? { name, group } : {}) };
  }
  return out;
}

/** The built-in types with the player's own values in their place, and the types they added. */
function withOwn(types, own) {
  const known = new Set(types.map((t) => t.id));
  const mine = (o) => ({ value: o.value, sure: 'own', source: 'Entered by you', version: null });
  return [
    ...types.map((t) => (Object.hasOwn(own, t.id) ? { ...t, ...mine(own[t.id]), also: [], was: t.value } : t)),
    ...Object.entries(own).filter(([id, o]) => !known.has(id) && o.name).map(([id, o]) => ({ id, name: o.name, group: o.group, also: [], note: null, where: null, was: null, ...mine(o) })),
  ];
}

/** Saved hunt lists: { last: [ids], lists: [{ name, ids }] }. Ids of types that are gone are kept: a game patch
 *  or a deleted value may bring them back; the page shows how many are not in the table. */
function readHunts(saved) {
  const all = parsed(saved);
  const ids = (list) => (Array.isArray(list) ? [...new Set(list.filter((id) => typeof id === 'string' && /^[a-z0-9-]{1,40}$/.test(id)))].slice(0, 100) : []);
  const lists = Array.isArray(all?.lists) ? all.lists : [], seen = new Set();
  return {
    last: ids(all?.last),
    lists: lists.map((l) => ({ name: text(l?.name, 40), ids: ids(l?.ids) })).filter((l) => l.name && l.ids.length && !seen.has(l.name) && seen.add(l.name)).slice(0, 30),
  };
}

if (typeof module !== 'undefined') {
  module.exports = { GROUPS, MOST_COUNT, matches, answer, signals, readings, glance, lookFor, collisions, misreads, possibleReadings, digitsApart, fitPattern, pickList, readOwn, withOwn, readHunts, ALIKE };
}
