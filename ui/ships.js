// What the deck knows about ships besides FleetYards' answer: at which end each is loaded, and who says so.
// Class names are the game's, in lower case. A version of a ship (a reward, a special paint) has the entries of
// the ship it is a version of: which that is, the lookup tells (`base`, from the list of endings in
// fleetyards.rs), so there is no second list here.

/** Where ships are loaded in the game, as players told (December 2026), for ships whose doors FleetYards names
 *  without an end: 'front', 'rear', 'both', or 'open' for cargo in the open with no ramp. The cargo area of the
 *  MOLE and of the Constellation Taurus comes down, and is reached from the front and from the rear. The game has
 *  two class names for the Taurus. Only for the ships named: a sister ship may differ. */
const REPORTED_ENDS = {
  argo_raft: 'open', drak_golem_ox: 'open', rsi_hermes: 'rear', misc_starlancer_max: 'rear',
  argo_mole: 'both', rsi_constellation_taurus: 'both', rsi_constellation_taurus_gs: 'both',
};
/** Ships with a door at each end by FleetYards' names, of which only one leads to the cargo. The Tyilui's grids are
 *  on the floor and the ceiling of its hangar: on the 3D model that is closed towards the front, and the wiki tells
 *  of the aft hangar door, and of doors for people from the elevator room (read December 2026). */
const CARGO_DOORS = { gama_tyilui: 'rear' };
/** Ships whose doors FleetYards calls only "ramp", from their pages on the Star Citizen Wiki
 *  (starcitizen.tools, read December 2026). The Ironclads' top door is left out: most loading is by the ramp.
 *  The Starlancer TAC is from the makers' answers kept there: all its cargo is in the rear hold, with a rear ramp. */
const WIKI_RAMPS = {
  drak_ironclad: 'front', drak_ironclad_assault: 'front', drak_corsair: 'rear', crus_spirit_c1: 'rear', misc_reliant: 'rear',
  misc_starlancer_tac: 'rear',
};
/**
 * Ends measured on FleetYards.net's 3D models (December 2026), for ships where no source says it in words.
 * From the front and rear of the grids, lines a quarter of a metre apart run outward, and the hull each one
 * passes is counted. An end is in this list only if all of this is so:
 * - most lines there pass less than 3.5 m of hull (a ramp; the bulkheads of known ships are 4 to 40 m),
 * - at the other end none do,
 * - FleetYards names a ramp or a cargo door on the ship, not only lifts, side doors or a way in for the crew,
 * - the grids are inside the hull, and another page does not say otherwise.
 * The ends of the Cutlass, Freelancer, Corsair, C1 and C2, which are known, come out right this way.
 * In doubt a ship stays out: then the player is asked, which is better than a wrong plan.
 */
const MEASURED_ENDS = {
  rsi_zeus_cl: 'rear', rsi_zeus_es: 'rear', drak_vulture: 'rear', drak_cutter: 'rear', drak_cutter_rambler: 'rear',
  drak_cutter_scout: 'rear',
};

/** A ship's entry in one of the lists above: { value, ofBase }, or null. `data` is the lookup's answer. */
function shipEntry(list, cls, data) {
  const own = cls.toLowerCase();
  if (Object.hasOwn(list, own)) return { value: list[own], ofBase: false };
  const base = data?.base;
  return typeof base === 'string' && Object.hasOwn(list, base) ? { value: list[base], ofBase: true } : null;
}

/**
 * Ships whose grids are loaded through different doors, by class name: { words, from, ways, rooms }, the rooms from the front to the rear.
 * `ways`: for each door how to say that cargo goes that way, which side of other cargo is nearer to it, and its mark on the pictures.
 * Of each grid: `size` in cells across, along and up; `doors` it is loaded through, as sides of the ship; `off`, how far its
 * middle is from that of the first grid of its room, in metres across and along (FleetYards.net's places, December 2026).
 * `split`: of a grid with a door on each side, the cells from the left that are planned from the left door.
 * `side`: on which side of the ship it stands, if its door does not tell. `words`: which grid of the room it is.
 * The Caterpillar, as players told in December 2026: a door on each side of every room, best used for the side where the
 * cargo stands, as a catwalk is in the way of a small part from each side; the front bay has only the front door. They remember the
 * rooms as split down the middle. FleetYards has one grid, 6 cells wide, with a narrow one to its left: 7 in all. So 3 of
 * them count as the left side and 4 as the right one: the wide grid in 2 and 4, which large boxes fill without a gap.
 */
const GRID_DOORS = {
  drak_caterpillar: {
    words: 'Each room from its side doors, the front bay from the front door', from: 'reported by players',
    ways: { left: ['through the left door', 'door', 'Left door'], right: ['through the right door', 'door', 'Right door'], front: ['through the front door', 'door', 'Front door'] },
    rooms: [
      { name: 'front bay', grids: [{ size: [5, 4, 3], doors: ['front'], words: 'front part' }, { size: [5, 2, 2], doors: ['front'], off: [0, 3.75], words: 'rear part' }] },
      ...[1, 2, 3, 4].map((n) => ({ name: `room ${n}`, grids: [
        { size: [6, 4, 4], doors: ['left', 'right'], split: 2 },
        { size: [5, 1, 4], doors: ['right'], off: [0.63, 3.13], words: 'narrow grid at the rear wall' },
        { size: [1, 4, 2], doors: ['left'], off: [-4.38, 0], words: 'low grid at the door' },
      ] })),
    ],
  },
  misc_starlancer_max: {
    words: 'The front hold comes down and loads from both sides, the rear hold from the rear', from: 'from the Star Citizen Wiki and pictures by CIG',
    ways: { left: ['from the left side of the ship', 'outer', 'Loaded from here'], right: ['from the right side of the ship', 'outer', 'Loaded from here'], rear: ['from the rear', 'rear', 'Loaded from here'] },
    rooms: [
      { name: 'front hold', grids: [{ size: [2, 16, 2], doors: ['left'] }, { size: [2, 16, 2], doors: ['right'], off: [4.22, 0] }] },
      { name: 'rear hold', grids: [{ size: [2, 8, 3], doors: ['rear'], side: 'left' }, { size: [2, 8, 3], doors: ['rear'], side: 'right', off: [9, 0] }] },
    ],
  },
};
/**
 * The doors of a ship's grids: { words, from, ofBase, grids }, `grids` having for each of `holds` its { room, name, side, doors, split, words, ways }.
 * Null if the ship is not in the list above, or if its grids are not as they were then: known by their sizes and where
 * they stand to each other, as FleetYards' names for them are not kept. Then one end counts for the whole ship.
 */
function gridDoors(cls, data, holds) {
  const entry = shipEntry(GRID_DOORS, cls, data);
  if (!entry) return null;
  const { words, from, ways, rooms } = entry.value;
  if (holds.length !== rooms.reduce((sum, r) => sum + r.grids.length, 0) || !holds.every((h) => ['across', 'along'].every((k) => Number.isFinite(h.place?.[k])))) return null;
  const left = new Set(holds.keys());
  const grids = [];
  let end = -Infinity; // Where the room before ends.
  for (const [room, { name, grids: own }] of rooms.entries()) {
    let first = null;
    for (const { size, doors, off = [0, 0], side, split = 0, words: note = '' } of own) {
      const alike = [...left].filter((i) => { const h = holds[i]; return size.join() === [...(h.place.turned ? [h.y, h.x] : [h.x, h.y]), h.z].join(); });
      const place = (i) => holds[i].place;
      const found = first ? alike.find((i) => Math.abs(place(i).across - first.across - off[0]) < 1 && Math.abs(place(i).along - first.along - off[1]) < 1)
        : alike.sort((a, b) => (Math.abs(place(a).along - place(b).along) < 1 ? place(a).across - place(b).across : place(a).along - place(b).along))[0];
      if (found === undefined || place(found).along < end) return null;
      first ??= place(found);
      left.delete(found);
      grids[found] = { room, name, side: side ?? (['left', 'right'].includes(doors[0]) && doors.length === 1 ? doors[0] : ''), doors, split, words: note, ways };
    }
    end = Math.max(...grids.flatMap((g, i) => (g?.room === room ? [holds[i].place.along] : [])));
  }
  return { words, from, ofBase: entry.ofBase, grids };
}

/** Ships whose cargo hangs under them, their grid above the boxes (on FleetYards.net's 3D models, December 2026). */
const HANGING_SHIPS = { argo_raft: true, drak_golem_ox: true };
const hangsUnder = (cls, data) => shipEntry(HANGING_SHIPS, cls, data) !== null;
/** Ships that are not loaded over a ramp: a cargo area that comes down, or a hangar door. The plan says "opening". */
const NO_RAMP = { argo_mole: true, rsi_constellation_taurus: true, rsi_constellation_taurus_gs: true, gama_tyilui: true };
const wayIn = (cls, data) => (shipEntry(NO_RAMP, cls, data) ? 'opening' : 'ramp');

/** What is around the boxes of a ship that carries them in the open, for the 3D picture: from players, December 2026. Null if not known. */
const AROUND = {
  argo_raft: 'The cabin\'s wall closes the front and the rear is open, as reported by players. The landing legs stand beside some of the boxes at the sides: the deck does not know which, and counts the sides as open.',
};
const aroundBoxes = (cls, data) => shipEntry(AROUND, cls, data)?.value ?? null;

/** The name of the ship whose data stands in for a version that FleetYards does not have, or null. */
const gridsOf = (data) => (typeof data?.grids_of === 'string' && data.grids_of ? data.grids_of : null);

/**
 * Which end a ship is loaded from, or 'open', or 'doors' if each grid has a door of its own (`doors`, from gridDoors), and who
 * says so: { end, from, both }. `end` is null if no source tells, or if it can be loaded from `both` ends: then the player
 * chooses. The player's own choice goes before everything, and what a source says before what was measured.
 */
function shipEnd(cls, data, chosen, doors = null) {
  if (['front', 'rear', 'open'].includes(chosen)) return { end: chosen, from: 'chosen by you' };
  const like = (ofBase) => (ofBase ? `, for the ${gridsOf(data) ?? 'ship it is a version of'}` : '');
  if (doors) return { end: 'doors', from: doors.from + like(doors.ofBase) };
  const told = (end, from) => (end === 'both' ? { end: null, both: true, from: `both ends ${from}` } : { end, from });
  const door = shipEntry(CARGO_DOORS, cls, data);
  if (door) return told(door.value, `the door of the hangar its grids are in, from FleetYards.net's 3D model and the Star Citizen Wiki${like(door.ofBase)}`);
  const ramps = Array.isArray(data?.ramps) ? data.ramps : [];
  if (ramps.length) return told(ramps.length > 1 ? 'both' : ramps[0], `from FleetYards.net${like(gridsOf(data))}`);
  for (const [list, from] of [
    [REPORTED_ENDS, 'reported by players'],
    [WIKI_RAMPS, 'from the Star Citizen Wiki'],
    [MEASURED_ENDS, 'measured on FleetYards.net\'s 3D model'],
  ]) {
    const entry = shipEntry(list, cls, data);
    if (entry) return told(entry.value, from + like(entry.ofBase));
  }
  return { end: null };
}

/** What to know about a ship's grids, beside them: null if nothing. */
function gridNote(cls, data) {
  if (shipEntry({ rsi_galaxy: true }, cls, data)) {
    // The wiki's game data: 64 SCU in the hangar whatever is fitted, and more with the cargo module (December 2026).
    return 'Only the Galaxy\'s own hangar grids: the game does not tell which module is fitted, and a cargo module\'s grids are not counted.';
  }
  return gridsOf(data) ? `Grids of the ${gridsOf(data)}: FleetYards.net does not list this version of it.` : null;
}
