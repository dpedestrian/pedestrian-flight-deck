'use strict';

// Places: the player's location as the game gave it, places saved from it, and how far away they are.
// A location comes from the line the game copies for /showlocation (showlocation.rs) or off the screen
// (screen_position.rs). Both are off until the player turns them on in Settings > General. The numbers are
// metres in the star system, with nothing said about which system or place that is: these come from the
// telemetry of the same moment, or are not known. Loaded after app.js, whose helpers it uses, and ground.js.

const SPOTS_KEY = 'saved-places'; // 'places' holds the stations the deck learned the names of (app.js).
const SPOTS_MAX = 500;
const SPOT_NAME_MAX = 60;
const SPOT_FRAME_MS = 5000; // Telemetry older than this doesn't tell where the player is.
const SPOT_LEFT_MS = 10 * 60 * 1000; // For this long the ship is one the player has just left.
const SPOT_OFFER_MS = 2 * 60 * 1000; // How long the bar offers to save a new location.
// On turning ground a saved place moves on through the system, by about 200 m a second at the equator of a small
// moon that turns fast. After this long the deck gives no distance to it, unless it can work out the turn.
const SPOT_GROUND_MS = 60 * 1000;
// Why a distance on turned ground is missing or may be wrong: `why` of wayBack in ground.js.
const SPOT_WAY = { clock: 'PC clock changed', speed: 'Too long ago', updated: 'Game updated since' };
const SPOT_MISS_MS = 10000; // So long without a position off the screen before the deck says it isn't read.
const SPOT_SLOW_MISS_MS = 16000; // The same while a place is tracked, which reads every 5 s.
// How often the screen is read (Need in screen_position.rs), the slowest first. Reading costs the game frames, so
// mostly it isn't read at all.
const SPOT_NEEDS = [null, 'slow', 'once', 'live'];
const SPOT_SOURCES = { clipboard: 'from /showlocation', screen: 'read off the screen' };
const SPOT_NOT_READ = {
  not_in_front: 'Waiting for the game window',
  no_lines: 'Not read: type r_DisplayInfo 1 in the console',
  unsure: 'Not read: look at a darker background',
  jump: 'Not read: checking again',
  no_picture: 'Not read: no picture of the game',
  no_recognition: 'Not read: add the English language pack in Windows',
};

const goodSpot = (s) => typeof s?.id === 'string' && typeof s.name === 'string' && s.name !== ''
  && [s.x, s.y, s.z, s.at].every(Number.isFinite);
let spots = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(SPOTS_KEY));
    if (!Array.isArray(saved)) return [];
    const text = (value) => (typeof value === 'string' && value !== '' ? value : null);
    return saved.filter(goodSpot).map((s) => ({
      id: s.id, name: s.name, x: s.x, y: s.y, z: s.z, at: s.at, system: text(s.system), place: text(s.place),
      ship: text(s.ship?.name) && { name: s.ship.name, left_ms: Number.isFinite(s.ship.left_ms) ? s.ship.left_ms : null },
      ground: typeof s.ground === 'boolean' ? s.ground : null, source: Object.hasOwn(SPOT_SOURCES, s.source) ? s.source : null,
      build: text(s.build),
    }));
  } catch {
    return [];
  }
})();
let lastSpot = null; // The newest location: { x, y, z, at, system, place, ship, source, build, saved }. Not kept when the deck closes.
let spotUndo = null; // { spot, at }: the last one deleted, and where in the list it was.
let spotRenaming = null; // The id of the place whose name is being changed.
let spotOpen = null; // The id of the place whose details and buttons are shown.
let spotScreen = null; // What the screen reader last said: 'read' or a key of SPOT_NOT_READ.
let spotScreenAt = 0; // When it said so.
let spotReadAt = -Infinity; // When it last gave a position.
let spotSince = 0; // When this window last began to wait for one.
let spotNeed; // What the reader was last asked for, one of SPOT_NEEDS. At first not known: it may run from before the page was loaded.
let spotWants = false; // Whether this window still waits for a sure position, since it was opened.
let spotTracked = null; // The id of the place that is tracked. Not kept when the deck closes.
let spotPanel = null; // What the panel "Jump and scan" needs now (prospect.js), one of SPOT_NEEDS.
let spotScreenReady = false; // Whether this build can read the screen.
let spotOfferTimer;

function saveSpots(next) {
  const before = spots;
  spots = next;
  if (store(SPOTS_KEY, JSON.stringify(next))) return true;
  spots = before; // Never show as saved what is not.
  return false;
}

// ---- What the telemetry knows of the moment ----

let spotAboard = null; // The name of the ship the player sits in.
let spotLeft = null; // { name, at }: the ship whose seat they left last.
watchers.push((frame) => {
  if (frame.source !== 'LIVE' || frame.context === 'Menu') return;
  const ship = frame.ship?.name ?? null;
  if (!ship && spotAboard) spotLeft = { name: spotAboard, at: Date.now() };
  spotAboard = ship;
});
/** The star system, place and ship at the time `at`. Null for each that the telemetry doesn't tell. */
function spotContext(at) {
  const fresh = Math.abs(at - lastPlace.at) < SPOT_FRAME_MS;
  const [outer, ...within] = fresh ? lastPlace.within : [];
  const left = fresh && !spotAboard && spotLeft && at - spotLeft.at < SPOT_LEFT_MS ? spotLeft : null;
  return {
    system: outer?.replace(/ system$/i, '') || null,
    place: within.at(-1) || null,
    ship: fresh && spotAboard ? { name: spotAboard, left_ms: null } : left && { name: left.name, left_ms: Math.max(0, at - left.at) },
  };
}
const suggestedName = (s) => ([s.ship?.name, s.place].filter(Boolean).join(' at ') || `Place of ${localStamp.format(s.at)}`).slice(0, SPOT_NAME_MAX);

/** A new location. The system read off the screen counts only if the telemetry gives none, and never against it. */
function takeSpot(source, { x, y, z, at_unix_ms: at, system = null }) {
  if (![x, y, z, at].every(Number.isFinite)) return;
  const context = spotContext(at);
  if (system && context.system && context.system.toLowerCase() !== system.toLowerCase()) context.system = null;
  else context.system ??= system;
  // The game's build: an update may turn the planets to another angle, and then no turn can be worked out.
  lastSpot = { x, y, z, at, ...context, source, build: gameVersion?.build ?? null, saved: false };
  drawSpots();
}

// ---- Distances ----

/**
 * How far it is from the last location to a saved place: { metres, note, about }. Without metres when it can't be
 * told, and the note says why. `about`: worked out from the turning of the ground, which nobody has checked in the
 * game for the deck yet. That takes the wiki lookup, and the player's word that the place is on the ground.
 */
function spotDistance(spot, from) {
  const no = (note) => ({ metres: null, note });
  if (!from) return no('');
  if (!spot.system) return no('System not known');
  if (!from.system) return no('Your system is not known');
  if (spot.system.toLowerCase() !== from.system.toLowerCase()) return no(`In ${spot.system}`);
  const straight = Math.hypot(spot.x - from.x, spot.y - from.y, spot.z - from.z);
  if (spot.ground === false) return { metres: straight, note: '' };
  const early = Math.abs(from.at - spot.at) <= SPOT_GROUND_MS;
  if (spot.ground) {
    const bodies = wikiOn() ? groundBodies(wiki.bodies, spot.system) : null;
    if (groundAt(spot, bodies).body) {
      const { metres: far, error, why } = wayBack(spot, from, bodies);
      return { metres: far, note: SPOT_WAY[why] ?? (error >= 100 ? `± ${metres(error)}` : ''), about: true };
    }
    return early ? { metres: straight, note: 'For now: the ground turns' }
      : no('The ground has turned');
  }
  return { metres: straight, note: early ? '' : 'Wrong if on a planet or moon' };
}

// ---- Saving, renaming, deleting ----

function saveLastSpot(name) {
  if (!lastSpot || lastSpot.saved) return;
  const { saved, ...seen } = lastSpot;
  const spot = { id: crypto.randomUUID(), name: name.trim().slice(0, SPOT_NAME_MAX) || suggestedName(lastSpot), ...seen, ground: null };
  if (spots.length >= SPOTS_MAX) {
    toast('spot', `Not saved: the list is full (${SPOTS_MAX} places). Delete some first.`, 'warning', 10000);
    return;
  }
  if (!saveSpots([spot, ...spots])) return;
  lastSpot.saved = true;
  toast('spot', `Saved: ${spot.name}`, 'good');
  drawSpots();
}
function changeSpot(id, changes) {
  saveSpots(spots.map((s) => (s.id === id ? { ...s, ...changes } : s)));
  drawSpots();
}
function deleteSpot(id) {
  const at = spots.findIndex((s) => s.id === id);
  if (at < 0) return;
  const spot = spots[at];
  if (!saveSpots(spots.filter((s) => s.id !== id))) return;
  spotUndo = { spot, at };
  if (spotTracked === id) trackSpot(null); else drawSpots();
  $('places-undo').querySelector('button').focus();
}
function undoDelete() {
  if (!spotUndo) return;
  const { spot, at } = spotUndo;
  if (!saveSpots(spots.toSpliced(at, 0, spot))) return;
  spotUndo = null;
  drawSpots();
  $('places-list').querySelector(`[data-focus="more ${spot.id}"]`)?.focus();
}

// ---- Drawing ----

const spotAgo = (at) => {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  return seconds < 5 ? 'just now' : seconds < 60 ? `${seconds} s ago` : seconds < 3600 ? `${Math.floor(seconds / 60)} min ago` : localStamp.format(at);
};
const spotShip = (s) => (!s.ship ? '' : s.ship.left_ms == null ? `In your ${s.ship.name}`
  : `${s.ship.left_ms < 60_000 ? 'Just' : `${Math.floor(s.ship.left_ms / 60_000)} min`} after leaving the seat of your ${s.ship.name}`);
const spotWhere = (s) => [s.place, s.system].filter(Boolean).join(' · ') || 'System not known';
const spotButton = (parent, label, focus, act, name = label) => {
  const button = element('button', parent, label);
  button.type = 'button';
  button.dataset.focus = focus;
  if (name !== label) button.setAttribute('aria-label', name);
  button.addEventListener('click', act);
  return button;
};

function drawSpots() {
  const on = settings.showlocation || (settings.screenPosition && spotScreenReady);
  setHidden($('places'), !on && spots.length === 0);
  drawSpotOffer();
  if (!$('places-dialog').open) return;
  drawLastSpot();
  // A name being typed stays; it is drawn when that is done.
  if (!spotRenaming || !$('places-list').querySelector('.rename')) keepFocus($('places-list'), drawSpotList, () => $('places-done'));
  const undo = $('places-undo');
  setHidden(undo, !spotUndo);
  if (spotUndo) setText(undo.querySelector('span'), `Deleted: ${spotUndo.spot.name}`);
  drawSpotTimes();
}
/** The offer in the bar at the bottom: one press saves the location with the suggested name. */
function drawSpotOffer() {
  clearTimeout(spotOfferTimer);
  const left = lastSpot && lastSpot.source === 'clipboard' && !lastSpot.saved && !$('places-dialog').open ? lastSpot.at + SPOT_OFFER_MS - Date.now() : 0;
  setHidden($('place-save'), left <= 0);
  if (left <= 0) return;
  setText($('place-save-name'), suggestedName(lastSpot));
  spotOfferTimer = setTimeout(drawSpotOffer, left);
}
function drawLastSpot() {
  const screen = settings.screenPosition && spotScreenReady;
  const on = settings.showlocation || screen;
  // How to get a location, until there is one. The screen reader has a line of its own.
  setText($('places-how'), settings.showlocation ? 'Type /showlocation in the game\'s chat' : on ? '' : 'Your location is off');
  setHidden($('places-none'), on && (Boolean(lastSpot) || !settings.showlocation));
  setHidden($('places-settings'), on);
  const card = $('places-last');
  setHidden(card, !lastSpot);
  setHidden($('places-screen'), !screen);
  if (!lastSpot) return;
  setText($('places-last-where'), spotWhere(lastSpot));
  $('places-last-where').title = `x ${whole(lastSpot.x)}  y ${whole(lastSpot.y)}  z ${whole(lastSpot.z)} m, ${SPOT_SOURCES[lastSpot.source]}`;
  const name = $('places-name');
  // The suggestion follows each new location until the player types a name of their own.
  if (name.value === '' || name.value === name.dataset.suggested) name.value = suggestedName(lastSpot);
  name.dataset.suggested = suggestedName(lastSpot);
  const save = $('places-save');
  save.disabled = lastSpot.saved;
  setText(save, lastSpot.saved ? 'Saved' : 'Save');
}
/** What changes by itself: the screen reader's state, ages and distances, without a new list. */
function drawSpotTimes() {
  const status = $('places-screen');
  const again = spotTracked !== null || spotNeed === 'live', long = spotTracked !== null && spotNeed !== 'live' ? SPOT_SLOW_MISS_MS : SPOT_MISS_MS;
  // A miss now and then says nothing: the last location stays, with its age.
  const missed = Date.now() - Math.max(spotReadAt, spotSince) > long;
  const waits = spotScreen === 'not_in_front' || spotScreen === 'no_recognition';
  const done = !again && !spotWants; // Read once, which is enough.
  const live = again && spotReadAt >= spotSince && !missed && !waits;
  setText(status, done ? `Read ${spotAgo(spotReadAt)}` : live ? 'Reading live'
    : missed && Date.now() - spotScreenAt > long ? 'Not read: the reader is silent'
      : (missed || waits) && SPOT_NOT_READ[spotScreen] || 'Starting to read the screen…');
  setData(status, 'state', done || live ? 'read' : '');
  if (lastSpot) setText($('places-last-time'), spotAgo(lastSpot.at));
  for (const item of $('places-list').querySelectorAll('li[data-id]')) {
    const spot = spots.find((s) => s.id === item.dataset.id);
    if (!spot) continue;
    const { metres: far, note, about } = spotDistance(spot, lastSpot);
    setText(item.querySelector('.far'), far == null ? NO_DATA : `${about ? 'about ' : ''}${metres(far)}`);
    setText(item.querySelector('.why'), note);
  }
}
function drawSpotList() {
  const list = $('places-list');
  list.replaceChildren();
  if (!spots.length) element('li', list, 'None yet').className = 'none';
  for (const spot of spots) {
    const item = element('li', list);
    item.dataset.id = spot.id;
    const about = element('div', item);
    about.className = 'about';
    if (spotRenaming === spot.id) drawSpotRename(about, spot);
    else element('strong', about, spot.name);
    element('span', about, `${spotWhere(spot)} · ${localStamp.format(spot.at)}`);
    const far = element('div', item);
    far.className = 'distance';
    element('b', far).className = 'far';
    element('span', far).className = 'why';
    if (settings.screenPosition && spotScreenReady) {
      const track = spotButton(item, 'Track', `track ${spot.id}`, () => trackSpot(spotTracked === spot.id ? null : spot.id), `Track ${spot.name}`);
      track.className = 'follow';
      track.title = 'Distance every 5 s while Places is open';
      track.setAttribute('aria-pressed', spotTracked === spot.id);
    }
    const open = spotOpen === spot.id;
    const more = spotButton(item, '⋯', `more ${spot.id}`, () => {
      spotOpen = open ? null : spot.id;
      drawSpots();
    }, `More about ${spot.name}`);
    more.className = 'more';
    more.setAttribute('aria-expanded', open);
    const row = element('div', item);
    row.className = 'row';
    setHidden(row, !open);
    if (spot.ship) element('p', row, spotShip(spot));
    const ground = element('label', row, 'On a planet or moon? ');
    const choice = element('select', ground);
    choice.dataset.focus = `ground ${spot.id}`;
    for (const [value, label] of [['', 'Not sure'], ['yes', 'Yes'], ['no', 'No']]) element('option', choice, label).value = value;
    choice.value = spot.ground == null ? '' : spot.ground ? 'yes' : 'no';
    choice.addEventListener('change', () => changeSpot(spot.id, { ground: choice.value === '' ? null : choice.value === 'yes' }));
    spotButton(row, 'Rename', `rename ${spot.id}`, () => {
      spotRenaming = spot.id;
      drawSpotList();
      drawSpotTimes();
      const input = $('places-list').querySelector('.rename input');
      input.focus();
      input.select();
    }, `Rename ${spot.name}`);
    spotButton(row, 'Delete', `delete ${spot.id}`, () => deleteSpot(spot.id), `Delete ${spot.name}`);
  }
}
function drawSpotRename(parent, spot) {
  const form = element('form', parent);
  form.className = 'rename';
  const input = element('input', form);
  input.maxLength = SPOT_NAME_MAX;
  input.value = spot.name;
  input.setAttribute('aria-label', `New name for ${spot.name}`);
  const done = (name) => {
    spotRenaming = null;
    form.remove();
    if (name) changeSpot(spot.id, { name });
    else drawSpots();
    $('places-list').querySelector(`[data-focus="rename ${spot.id}"]`)?.focus();
  };
  element('button', form, 'Save').className = 'primary';
  spotButton(form, 'Cancel', 'cancel rename', () => done(null));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    done(input.value.trim());
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault(); // Escape would close the whole window.
    done(null);
  });
}

// ---- The two readers ----

/** What this window needs of the screen reader. */
const spotsNeed = () => (!$('places-dialog').open ? null : spotTracked ? 'slow' : spotWants ? 'once' : null);
/** Turns each reader on or off, as the settings say and as somebody needs it. */
function runSpotReaders() {
  invoke('watch_showlocation', { on: settings.showlocation }).catch((error) => {
    toast('spot', `Can't watch for /showlocation: ${error}`, 'danger', 15000);
  });
  const may = settings.screenPosition && spotScreenReady && !document.hidden;
  const need = may ? SPOT_NEEDS[Math.max(SPOT_NEEDS.indexOf(spotsNeed()), SPOT_NEEDS.indexOf(spotPanel))] : null;
  if (need !== spotNeed) {
    if (!spotNeed && Date.now() - spotReadAt > 1000) waitForSpot(); // One that was read just now still counts.
    spotNeed = need;
    invoke('read_screen_position', { need }).catch((error) => {
      spotNeed = undefined; // So that it is asked for again.
      toast('spot', `Can't read the screen: ${error}`, 'danger', 15000);
    });
  }
  drawSpots();
}
/** From now on a position may take its time, and what the reader said before doesn't count. */
function waitForSpot() {
  spotScreen = null;
  spotSince = spotScreenAt = Date.now();
}
/** The panel needs positions this often, or none. One reader serves it and this window: the one who needs more wins. */
function spotsForPanel(need) {
  spotPanel = need;
  runSpotReaders();
}
/** Tracks this place instead of the one before, or none. */
function trackSpot(id) {
  spotTracked = id;
  waitForSpot();
  runSpotReaders();
}
listen('showlocation', ({ payload }) => {
  if (!settings.showlocation) return; // Still on its way when it was turned off.
  takeSpot('clipboard', payload);
  if (!$('places-dialog').open) toast('spot', 'Location received');
});
listen('screen-position', ({ payload }) => {
  // The reader ends by itself after the one that was asked for. Who still needs one after this asks anew.
  const ended = payload.state === 'read' && payload.sure && spotNeed === 'once';
  if (ended) spotNeed = undefined; // Another one may have been started since, so the backend is told in any case.
  takeScreen(payload);
  prospect.seen(payload);
  if (ended) runSpotReaders();
});
function takeScreen(payload) {
  if (!settings.screenPosition || !$('places-dialog').open) return;
  spotScreen = payload.state === 'read' ? 'read' : payload.why;
  spotScreenAt = Date.now();
  if (payload.state === 'read') {
    spotReadAt = spotScreenAt;
    if (payload.sure) spotWants = false;
    takeSpot('screen', payload);
    return;
  }
  if (spotScreen === 'not_in_front') spotSince = spotScreenAt; // Nothing was missed.
  drawSpotTimes();
}

$('places').append(icon('place'));
$('places').addEventListener('click', () => {
  $('places-dialog').showModal();
  askWiki(true); // The planets and moons, for places on the ground. Only with the wiki lookup on.
  spotWants = true;
  waitForSpot();
  if (spotNeed === 'once') spotNeed = undefined; // Asked anew for the panel's too: after a while without luck it tries less often.
  runSpotReaders();
});
$('places-dialog').addEventListener('close', () => {
  spotUndo = spotRenaming = null;
  spotWants = false;
  runSpotReaders();
});
// Also with the window closed: a hidden page may not be told that it was.
document.addEventListener('visibilitychange', runSpotReaders);
$('place-save').addEventListener('click', () => saveLastSpot(''));
$('places-save-form').addEventListener('submit', (event) => {
  event.preventDefault();
  saveLastSpot($('places-name').value);
});
$('places-undo').querySelector('button').addEventListener('click', undoDelete);
$('places-settings').addEventListener('click', () => {
  $('places-dialog').close();
  $('settings').click();
  showSettingsTab('general');
  $('showlocation-on').focus();
});
setInterval(() => { if ($('places-dialog').open && !document.hidden) drawSpotTimes(); }, 1000);
invoke('can_read_screen_position').catch(() => false).then((ready) => {
  spotScreenReady = ready === true;
  for (const node of document.querySelectorAll('.screen-position')) setHidden(node, !spotScreenReady);
  runSpotReaders();
});
