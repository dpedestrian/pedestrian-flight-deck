'use strict';

// Where a ship can jump to in a star system, and what stands in the way, in the shape belts.js takes. All of it is
// from the player's own wiki lookup (app.js, off by default): the deck ships no positions. Metres, in the star system.

// The wiki's Pyro seems to be turned about its star by 85.23 degrees against the game's own coordinates. Until a
// location taken there has settled it, nothing that is compared with the player's location may use it.
const TURNED_SYSTEMS = ['pyro'];

/** "HUR-L1 Green Glade Station" is "HUR-L1", as the panel has little room; "CRU L2" is "CRU-L2", as players write it. */
const markerName = (name) => name.replace(/^([A-Z]{3})[ -](L[1-5])\b.*$/, '$1-$2').replace(/^Wikelo Emporium (?=.)/, '');

/**
 * { places, bodies } of one star system from the wiki's lists, or null if it has none. `places`: [{ name, x, y, z,
 * unsure }], `unsure` if the wiki does not call it a quantum destination. `bodies`: [{ name, x, y, z, radius }],
 * `radius` being where a jump is blocked, which is a little above the surface. Moons are no places to jump to: the wiki
 * calls them quantum destinations, but whether the game offers a moon of another planet has not been tried.
 */
function jumpLists(markers, bodies, system) {
  const here = (list) => list.filter((p) => p.system === system);
  const stations = here(markers).map(({ name, x, y, z, quantum }) => ({ name: markerName(name), x, y, z, ...(!quantum && { unsure: true }) }));
  const globes = here(bodies);
  const places = [...stations, ...globes.filter((b) => b.quantum && !b.moon).map(({ name, x, y, z }) => ({ name, x, y, z }))]
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!places.length || !globes.length) return null;
  return { places, bodies: globes.map(({ name, x, y, z, blocks }) => ({ name, x, y, z, radius: blocks })) };
}

/**
 * Why there are no positions for a star system: 'off' (the wiki lookup), 'turned' (Pyro, see above), 'failed' (the
 * wiki could not be reached), 'waiting' (not downloaded yet) or 'unknown' (no such system). '' if there are.
 */
function prospectMissing(system) {
  if (!wikiOn()) return 'off';
  if (TURNED_SYSTEMS.includes(system?.toLowerCase())) return 'turned';
  if (prospectData(system)) return '';
  if (wiki.bodies.length) return 'unknown';
  return !wikiBusy && wikiTried ? 'failed' : 'waiting';
}

let prospectKept = { from: null, system: null, lists: null };
/** jumpLists of the star system ("Stanton"), or null: prospectMissing says why. The same object until the wiki's
 *  lists change, so it can be asked for at every drawing. Only askWiki(true) starts the download. */
function prospectData(system) {
  const name = system?.toLowerCase() ?? null;
  if (!wikiOn() || !name || TURNED_SYSTEMS.includes(name)) return null;
  if (prospectKept.from !== wiki.bodies || prospectKept.system !== name) prospectKept = { from: wiki.bodies, system: name, lists: jumpLists(wiki.markers, wiki.bodies, name) };
  return prospectKept.lists;
}

if (typeof module !== 'undefined') module.exports = { TURNED_SYSTEMS, markerName, jumpLists };
