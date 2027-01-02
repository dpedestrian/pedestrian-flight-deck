'use strict';
// The panel "Jump and scan": where to leave quantum for an asteroid band without a marker, whether that worked, and
// whether a signature can be one of the player's targets. It shows only what matters now, and follows the telemetry:
// a jump that begins, one that ends, scan mode. All sums are belts.js's and signatures.js's; here is only the face.
//
// Two looks of the same thing, and a button to change: "A" puts one number in the middle, "B" a picture of the way.
// The deck never ends a jump and never presses anything.
//
// Where the ship is comes from the game's own location, a pasted or copied /showlocation, or the position read off the
// screen. The places to jump to and the planets in the way come from the player's wiki lookup (prospect-data.js), and
// may be missing: then nothing is planned, but positions read during a jump still tell where it goes.
//
// Works only on a screen of the deck that has the panel: elsewhere nothing is read, planned, shown or heard.
// Loaded after app.js, layout.js, prospect-data.js and places.js, which runs the reader of the position for both.

const prospect = (() => {
  const KEY = 'prospect';
  const SOON = 10;            // Seconds before the warning in which the panel counts down in blocks. As in warnState.
  const TYPED_OLD = 60;       // Seconds after which a typed signature counts as old.
  const HIT_STAYS = 600;      // Seconds that a possible target stays in the small row, with its number: to find it again when passing by.
  const EXACT = 1e4;          // Metres flown since a position was read, up to which a jump's direction can be told from it.
  const NO_SPEED = 1500;      // Metres a second, if the game sends no speed: more than most ships fly.
  const SILENT = 180;         // Seconds that a reader has had nothing until a small sign tells it. Single misses never show.
  const SAID_MS = 10000;      // A number that was there this short a time ago is not said again: tags flicker, and the player looks around.
  const BACK_MS = 5000;       // After the player goes back to the game, so long until a number from before is let go.
  const PAST_MS = 10000;      // So long it says to leave after the band. A player who flies on then means to.
  const WINDOW = 20;          // Seconds of the way that the picture shows during the jump.
  const OTHER_SYSTEM_MS = 10000; // So long until the next try after a position in another star system than the telemetry's.
  const STILL = 1e6;          // Metres. Moves smaller than this change no plan. After a larger one the start is read anew.
  const APART = 3e8;          // Metres between two positions in a jump, before they tell its direction.
  const ENOUGH = 6;           // So many positions of a jump tell where it goes. The reader then rests until it ends.
  const DRIVES_MAX = 60;
  const STOPS_MAX = 15;
  const panel = document.getElementById('prospect');
  const byId = new Map(TYPES.map((t) => [t.id, t]));
  const BELTS = [...BANDS, ...OTHER_BELTS];
  const PICTURES = {
    list: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
    pin: '<path d="M12 21c-4-4.6-6.5-8-6.5-11a6.5 6.5 0 0 1 13 0c0 3-2.5 6.4-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v.5"/>', off: '<path d="M7 7l10 10M17 7L7 17"/>',
    good: '<path d="M4 12.5l5.5 5.5L20 6.5"/>', on: '<path d="M4 12h15M13 6l6 6-6 6"/>', back: '<path d="M20 12H5M11 6l-6 6 6 6"/>',
    down: '<path d="M12 4v15M6 13l6 6 6-6"/>', up: '<path d="M12 20V5M6 11l6-6 6 6"/>', past: '<path d="M12 3.5l9.5 16.5h-19zM12 10v4.5M12 17v.4"/>', clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5.5l3.5 2"/>',
    A: '<path d="M6 8.5L9.5 6v12M14 7.5c1.5-2 5-1.500 5 1.200 0 2.800-5 5.300-5 9.300h5.500"/>', B: '<path d="M2.5 12h19M9.500 6.500v11M14.500 6.500v11"/>', // The look that a press changes to.
  };

  // ---- What is kept between starts: the band, the targets, the look, each ship's drive and the player's own stops.
  const kept = readObject(KEY);
  const listIn = (value) => (Array.isArray(value) ? value : []);
  const goodDrive = (d) => [d?.a1, d?.v1, d?.top].every((n) => Number.isFinite(n) && n > 0) && Number.isFinite(d.m) && d.m >= 0;
  const goodStop = (x) => [x?.warnedLeft, x?.stoppedLeft, x?.speed].every(Number.isFinite);
  const s = {
    look: kept.look === 'B' ? 'B' : 'A',
    step: 'jump',             // 'jump' or 'scan'. Set by the telemetry, or by the player until the telemetry moves on.
    band: BELTS.some((b) => b.id === kept.band) ? kept.band : null, // None: then nothing counts down.
    way: 0,                   // Which of the planned ways.
    system: null,             // The star system the ship is in, as the game names it, without "System".
    at: null,                 // Where the ship is: { name, x, y, z, from: 'game' | 'list' | 'typed' | 'screen' | 'stop' }.
    finder: 'off',            // The reader of the position: 'off' or 'on'.
    readAt: -Infinity,        // When it last gave one, and which.
    last: null,
    flown: Infinity,          // Metres the ship can have flown since `at` was true, or since `last`. Infinity: it can be anywhere.
    byHand: false,            // The player wants to choose the start, though the screen gives it.
    pasting: false,
    jump: null,               // The jump under way: beginJump.
    result: null,             // Where the last one ended: endJump.
    cameBy: null,             // The leg that it flew.
    ship: null,               // The class of the ship, for its drive.
    drives: Object.fromEntries(Object.entries(kept.drives && typeof kept.drives === 'object' ? kept.drives : {}).filter(([, d]) => goodDrive(d)).slice(-DRIVES_MAX)),
    stops: listIn(kept.stops).filter(goodStop).slice(-STOPS_MAX),
    reader: 'off',            // 'off', 'idle' (not in scan mode), 'none' (nothing right now), 'read'.
    value: null, typed: '', typedAt: 0,
    gone: null,               // { value, at }: a number that went while the player was at the deck. It stays, with its age.
    blind: false,             // Windows gives that reader no pictures.
    heardAt: -Infinity,       // When it last had a number, was turned on, or the player began to scan.
    seen: [],                 // Possible targets from before: { value, at }, the newest first.
    picked: new Set(listIn(kept.picked).filter((id) => byId.has(id))),
  };
  let mode = null;            // The game's operator mode, as last sent.
  let live = false;           // Whether the frames are the game's own, not mock data or a replay.
  let nearGround = false;     // Whether the ship measures a height above something: then both kinds of places are possible.
  let clockNow = 0;           // The time of the last frame, ms.
  const keep = () => store(KEY, JSON.stringify({ look: s.look, band: s.band, picked: [...s.picked], drives: s.drives, stops: s.stops }));

  const bandNow = () => BANDS.find((b) => b.id === s.band) ?? null;
  const beltNow = () => BELTS.find((b) => b.id === s.band) ?? null;
  const thousands = (n) => Math.round(n).toLocaleString('en-US');
  const minutes = (sec) => `${Math.floor(Math.round(sec) / 60)}:${String(Math.round(sec) % 60).padStart(2, '0')}`;
  /** Whether the band is in another star system than the ship: all sums would then be wrong. */
  const elsewhere = () => Boolean(s.system && beltNow() && beltNow().system.toLowerCase() !== s.system.toLowerCase());

  /** Whether the deck knows no band at all in the star system the ship is in, as in Pyro and Nyx: nothing to time there. */
  const untimed = () => Boolean(s.system && !BANDS.some((b) => b.system.toLowerCase() === s.system.toLowerCase()));

  // The markers and bodies of the band's star system, or none: the player's wiki lookup may be off or still under way.
  const lists = () => (bandNow() ? prospectData(bandNow().system) : null);
  const places = () => lists()?.places ?? [];
  const bodies = () => lists()?.bodies ?? [];

  /** The ship's drive: as this very jump shows it, or as learnt from an earlier one. Null: not known yet. */
  const driveNow = () => s.jump?.learnt ?? (Object.hasOwn(s.drives, s.ship ?? '') ? s.drives[s.ship] : null);
  // ---- Starting a jump and leaving it: with the game's key or the deck's button, always by the player. The deck doesn't press at zero,
  // also not if asked to: by the game's terms telemetry must never set off an action (SDK licence, section 4).
  const DRIVE_ACTION = 'v_toggle_qdrive_engagement'; // One action for both.
  const LEAVES_WITHIN = 3000; // ms. If the jump goes on for longer, the game didn't take the press.
  const driveAction = () => offered.find((a) => a.action_name === DRIVE_ACTION) ?? null;
  /** The game's delay for the way the player left last time. The button's, if that is not known. */
  const delayNow = () => learnDelay(s.stops, driveAction() && s.stops.at(-1)?.by !== 'key' ? 'button' : 'key');
  /** The button. The press is noted, as only that tells how long the game takes. */
  function leave() {
    const j = s.jump, now = performance.now();
    if (!j || !driveAction() || isLeaving(now)) return; // It is a toggle: a second press could start the drive again.
    const speed = j.speed + j.gain * 0.5, since = Math.min(0.2, Math.max(0, (now - j.began) / 1000 - (j.points.at(-1)?.[0] ?? 0)));
    j.pressed = { at: now, left: j.left - speed * since, speed };
    trigger(driveAction());
    draw();
  }
  // Spooled and calibrated. Not right after a stop: the drive says so for up to 0.6 s then, and a second press on the
  // button for leaving would start it again.
  let ready = false, endedAt = -Infinity, startedAt = -Infinity;
  const canStart = () => ready && driveAction() !== null && !s.jump && clockNow - endedAt > LEAVES_WITHIN;
  const isStarting = () => performance.now() - startedAt < LEAVES_WITHIN;
  function startButton() {
    const b = press('pp-drive pp-start', isStarting() ? 'Starting…' : 'Start jump', () => {
      if (!canStart() || isStarting()) return;
      startedAt = performance.now();
      trigger(driveAction());
      draw();
    }, 'start');
    b.disabled = isStarting();
    return b;
  }
  const isLeaving = (now = performance.now()) => Boolean(s.jump?.pressed && now - s.jump.pressed.at < LEAVES_WITHIN);
  function leaveButton() {
    const b = press('pp-drive', isLeaving() ? 'Leaving…' : 'Leave quantum', (event) => { if (event.detail === 0) leave(); }, 'leave'); // From the keyboard.
    // At once when it goes down: it has to be on time, and the panel is drawn anew at zero, which would lose a click.
    b.addEventListener('pointerdown', (event) => { if (event.button === 0) leave(); });
    b.disabled = isLeaving();
    return b;
  }

  const planWith = () => ({ drive: driveNow() ?? DRIVES[0].drive, delay: delayNow(), bodies: bodies() });

  /** Coordinates as /showlocation gives them, or null. */
  function coordinates(line) {
    const m = /x:\s*(-?[\d.]+)\s+y:\s*(-?[\d.]+)\s+z:\s*(-?[\d.]+)/i.exec(line);
    const p = m && { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) };
    return p && [p.x, p.y, p.z].every(Number.isFinite) ? p : null;
  }

  // The ways into the band from here. Worked out once for each place, band, list of markers, drive and number of stops.
  let planned = { key: '', from: null, routes: [] };
  function routes() {
    const band = bandNow(), from = lists();
    if (!band || !s.at || !from || elsewhere()) return [];
    const key = JSON.stringify([s.band, s.at, delayNow(), driveNow()]);
    if (planned.key !== key || planned.from !== from) planned = { key, from, routes: planBelt(s.at, band, from.places, { ...planWith(), most: 6 }).routes };
    return planned.routes;
  }
  const routeNow = () => routes()[Math.min(s.way, routes().length - 1)] ?? null;

  // ---- The jump, as the game tells it
  /** The place that a jump goes to, by the name the game gives, or null. */
  const placeOf = (words) => { const wanted = words && markerName(words); return places().find((p) => wanted && (p.name === wanted || wanted.startsWith(`${p.name} `))) ?? null; };
  function beginJump(q, now) {
    const route = routeNow(), leg = route?.legs[0] ?? null, length = leg && apart(leg.from, leg.to), named = placeOf(q.destination);
    const stood = isRead() && s.flown < EXACT ? { p: s.last, left: q.remaining_m } : null;
    s.step = 'jump';
    s.result = null;
    s.cameBy = null;
    s.pasting = false;
    s.byHand = false;
    s.jump = {
      leg: null, length: q.remaining_m, shift: 0, points: [], began: now, learnt: null, learntAt: 0, warned: null, second: null, pressed: null, left: q.remaining_m, eta: q.eta_seconds, speed: 0, gain: 0,
      planned: false, arrives: false, misses: false, stretch: null, told: null, to: q.destination ?? '', stood: Boolean(stood), reads: stood ? [stood] : [],
    };
    if (elsewhere()) return;
    if (leg && (!named || named.name === leg.to.name) && checkStart(length, q.remaining_m).ok) {
      follow(leg, route.legs.length === 1 && !route.jump.arrives ? route.jump.best : null, q.remaining_m - length);
      s.jump.arrives = route.legs.length === 1 && route.jump.arrives;
    } else if (s.at && named && checkStart(apart(s.at, named), q.remaining_m).ok) crossing(s.at, named, q.remaining_m - apart(s.at, named));
    if (s.jump.planned) s.jump.reads = []; // Nothing more to find out.
  }
  /** Counts down on this line. `shift`: how much more the game says than the distance to the middle of the place. */
  function follow(leg, stretch, shift) {
    const moved = stretch && { ...stretch };
    if (moved) for (const key of ['entry', 'exit', 'aim', 'warn']) moved[key] += shift;
    if (moved) moved.shown = moved.warn; // The distance to leave at, as shown. The warning itself goes by the speed: tellStop.
    Object.assign(s.jump, { leg, shift, planned: true, misses: false, stretch: moved });
  }
  /** Another jump than the planned one, or one that nobody planned: does it cross the band? A stretch that is behind
   *  the ship already doesn't count, and the one that is being counted down to stays. */
  function crossing(from, to, shift) {
    const band = bandNow(), j = s.jump, was = j.stretch;
    if (!band) return;
    if (whereInBand(to, band).inside) { follow({ from, to }, null, shift); j.arrives = true; return; }
    const way = planJump(from, to, band, planWith());
    const ahead = (way?.stretches ?? []).filter((x) => x.warn !== null && x.exit + shift < j.left);
    const off = (x) => Math.abs(x.aim + shift - was.aim);
    const best = !ahead.length ? null : was ? ahead.reduce((a, b) => (off(b) < off(a) ? b : a)) : ahead.includes(way.best) ? way.best : ahead[0];
    if (best) follow({ from, to }, best, shift); else Object.assign(j, { misses: true, planned: false, stretch: null, arrives: false });
  }
  /** The distance that was left at a moment of the jump, between two frames. Null: before the first one. */
  function leftThen(j, then) {
    const t = (then - j.began) / 1000, i = j.points.findLastIndex(([at]) => at <= t);
    if (i < 0) return null;
    const [t1, d1] = j.points[i], [t2, d2] = j.points[i + 1] ?? [t1 + 1, d1 - j.speed];
    return t2 > t1 ? d1 - (d1 - d2) * Math.min(1, (t - t1) / (t2 - t1)) : d1;
  }
  /**
   * Where a jump goes, by the positions read on its way and the distance the game says is left. A place read before the
   * jump began is exact. One read in flight is as good as its time, so the end is the middle one of what they all say.
   */
  function goesWhere(p, then) {
    const j = s.jump, left = leftThen(j, then), first = j.reads[0];
    if (left === null || (first && first.left - left < APART)) return;
    const moved = first && apart(first.p, p);
    if (first && Math.abs(moved - (first.left - left)) > 0.4 * moved) { j.reads = [{ p, left }]; j.stood = false; return; } // One of them is wrong.
    j.reads.push({ p, left });
    if (!first) { const to = placeOf(j.to); if (to) crossing(p, to, 0); return; }
    if ((j.told && j.told.state !== 'wait') || j.warned !== null) return; // Too late to change what is being counted down.
    const way = { x: (p.x - first.p.x) / moved, y: (p.y - first.p.y) / moved, z: (p.z - first.p.z) / moved };
    const along = (metres) => ({ x: first.p.x + way.x * metres, y: first.p.y + way.y * metres, z: first.p.z + way.z * metres });
    const ends = j.stood ? [first.left] : j.reads.map((r) => apart(first.p, r.p) + r.left).sort((a, b) => a - b);
    const end = ends[ends.length >> 1];
    crossing(along(end - j.length), { name: placeOf(j.to)?.name ?? j.to, ...along(end) }, 0);
  }
  function flyOn(q, now) {
    const j = s.jump, t = (now - j.began) / 1000;
    j.left = q.remaining_m ?? j.left;
    j.eta = q.eta_seconds ?? j.eta;
    if (j.points.at(-1)?.[1] === j.left) { tellStop(); return; } // The game sent the same again: that is no slower ship.
    j.points.push([t, j.left]);
    // Speed over about a second; the gain over another.
    const back = (from) => j.points.findLast(([at]) => at <= t - from) ?? j.points[0];
    const [t1, d1] = back(1), [t2, d2] = back(2);
    if (t - t1 > 0.5) { j.speed = (d1 - j.left) / (t - t1); if (t1 - t2 > 0.5) j.gain = (j.speed - (d2 - d1) / (t1 - t2)) / (t1 - t2); }
    if (!j.learnt && now - j.learntAt > 1000) {
      j.learntAt = now;
      j.learnt = learnNow(j.points, j.length);
      if (j.learnt && j.stretch && j.warned === null) crossing(j.leg.from, j.leg.to, j.shift); // Now with this ship's own speed.
    }
    tellStop();
  }
  /** The second that is shown, and with it the change to the large number. */
  function count(j) {
    const { state, seconds } = j.told;
    j.second = seconds === null || !['wait', 'soon'].includes(state) ? null : wholeSeconds(seconds, j.second);
    if (state === 'wait' && j.second !== null && j.second <= SOON) j.told.state = 'soon';
  }
  function tellStop() {
    const j = s.jump;
    if (!j.planned || !j.stretch) return;
    const drive = driveNow();
    // Without a known drive the warning goes by the speed right now: near the band that is the speed that counts.
    if (!drive && j.speed > 0 && j.warned === null) j.stretch.warn = Math.min(j.length, j.stretch.aim + (j.speed + Math.max(0, j.gain) * 0.5) * (delayNow().seconds + FRAME_SECONDS / 2));
    // The speed is that of the last second, so half a second old.
    j.told = warnState(j.stretch, { ...j, speed: j.speed + j.gain * 0.5 }, delayNow(), drive, drive && j.length);
    count(j);
    if (j.told.state === 'past') j.pastAt ??= clockNow;
    if (j.told.state === 'now' && j.warned === null) { j.warned = j.left; j.warnedSpeed = j.speed; }
  }
  function endJump() {
    const j = s.jump, band = bandNow();
    endedAt = clockNow;
    startedAt = -Infinity;
    s.jump = null;
    s.way = 0;
    const drive = live && s.ship && learnDrive(j.points);
    if (drive?.reached && goodDrive(drive)) {
      delete s.drives[s.ship]; // The newest goes last.
      s.drives = Object.fromEntries([...Object.entries(s.drives), [s.ship, { a1: drive.a1, v1: drive.v1, m: drive.m, top: drive.top }]].slice(-DRIVES_MAX));
      keep();
    }
    const pressed = j.pressed && clockNow - j.pressed.at < LEAVES_WITHIN ? j.pressed : null;
    const stopped = (by, warnedLeft, speed) => { s.stops = [...s.stops, { by, warnedLeft, stoppedLeft: j.left, speed }].slice(-STOPS_MAX); keep(); };
    if (live && pressed) stopped('button', Math.max(j.left, pressed.left), pressed.speed);
    s.flown = Infinity; // One reading after each jump: what is worked out here can be a little off.
    if (!j.planned || !band) { s.at = s.last && clockNow - s.readAt < 1000 ? { name: 'Here', ...s.last, from: 'screen' } : null; return; }
    if (!j.stretch) { // To the end: the next leg starts there, or the place lies in the band.
      const goal = planned.routes.find((r) => r.legs[0].to === j.leg.to)?.legs.at(-1).to;
      s.at = { ...j.leg.to, from: 'game' };
      s.cameBy = j.leg;
      if (j.arrives) s.result = { ...whereInBand(j.leg.to, band), way: null };
      else if (goal) s.way = Math.max(0, routes().findIndex((r) => r.legs.length === 1 && r.legs[0].to === goal));
      return;
    }
    // Flying on to the end was no late stop.
    if (live && !pressed && j.warned !== null && j.left < j.warned && j.left > j.stretch.exit / 2) stopped('key', j.warned, j.warnedSpeed);
    s.at = { name: 'Here', ...afterStop(j.leg.from, j.leg.to, j.left - j.shift), from: 'stop' };
    s.cameBy = j.leg;
    s.result = { leg: j.leg };
    judge();
  }
  /** The marker to jump back to: a start that was read has no name of its own. Null if nothing is near it. */
  function markerAt(p) {
    const near = places().reduce((a, b) => (a && apart(p, a) <= apart(p, b) ? a : b), null);
    return near && apart(p, near) < 1e8 ? near.name : null;
  }
  /** Where the ship stands to the band after a stop: again with each position that is read. */
  function judge() {
    const { leg } = s.result, band = bandNow(), w = whereInBand(s.at, band);
    const next = leg && !w.inside ? afterMiss(leg.from, leg.to, apart(s.at, leg.to), band) : { way: null };
    s.result = { leg, ...w, way: next.way, metres: next.metres, toward: leg && (next.way === 'back' ? markerAt(leg.from) : leg.to.name) };
  }

  const isPoint = (p) => [p?.x, p?.y, p?.z].every(Number.isFinite);
  /** A position read from the screen, also in the middle of a jump. A miss says nothing. `then`: when it was so. */
  function position(p, now = performance.now(), then = now) {
    if (!isPoint(p)) return;
    clockNow = now;
    s.readAt = now;
    s.last = { x: p.x, y: p.y, z: p.z };
    s.flown = 0;
    if (s.jump) { if (wantsWay()) { goesWhere(s.last, then); tellStop(); } draw(); return; }
    if (s.byHand) return;
    // Small moves change no plan: the ways are worked out again only when the ship is somewhere else.
    if (s.at?.from !== 'screen' || apart(s.at, p) > STILL) { const far = !s.at || apart(s.at, p) > 1e8; s.at = { name: 'Here', ...s.last, from: 'screen' }; if (far) s.way = 0; if (s.result && bandNow()) judge(); }
    draw();
  }
  /** Whether more positions would tell more about the jump under way. */
  const wantsWay = () => Boolean(s.jump && bandNow() && !elsewhere() && (s.jump.reads.length ? s.jump.reads.length < ENOUGH && (!s.jump.stood || s.jump.reads.length < 2) : !s.jump.planned));
  /** A start that is known without the screen. */
  function startAt(at) { s.at = at; s.flown = 0; }
  /** The place the game gave for /showlocation. */
  function located(p) {
    if (s.jump || !isPoint(p)) return;
    startAt({ name: 'Here', x: p.x, y: p.y, z: p.z, from: 'typed' });
    s.way = 0;
    s.pasting = false;
    if (s.result && bandNow()) judge();
    draw();
  }
  const isRead = () => s.at?.from === 'screen' && !s.byHand && s.finder === 'on';
  /** How far the ship can be from the start that is shown. */
  const offStart = () => s.flown + (s.at?.from === 'screen' && s.last ? apart(s.at, s.last) : 0);
  /** Whether the place shown was read, but the ship may have left it. One that it didn't leave stays good. */
  const isOld = () => isRead() && offStart() > STILL;
  const ago = (at) => { const age = Math.max(0, Math.floor((clockNow - at) / 1000)); return age < 60 ? [age, 's ago'] : [Math.floor(age / 60), 'min ago']; };
  /** Whether the reader that this step needs has had nothing for a long time. */
  const isSilent = () => (s.step === 'scan' ? ['none', 'read'].includes(s.reader) && (s.blind || (s.reader === 'none' && clockNow - s.heardAt > SILENT * 1000))
    : readingPosition !== null && clockNow - Math.max(s.readAt, positionSince) > SILENT * 1000);

  let place = null; // The place the game names, as last sent.
  let lastNamed = null; // The last one that had a name.
  let moved = { at: null, speed: 0 }; // The last frame: when, and how fast the ship was.
  /** Adds up how far the ship has flown since its place was known. */
  function fly(f, now) {
    const speed = f.ship.quantum?.state === 'Traveling' ? moved.speed : f.speed_ms ?? NO_SPEED; // A jump is not flown: it has just begun.
    if (moved.at !== null) s.flown += Math.max(speed, moved.speed) * Math.max(0, now - moved.at) / 1000;
    moved = { at: now, speed };
  }
  function frame(f, now = performance.now()) {
    const here = deckLayout.has('prospect');
    clockNow = now;
    if (!f.ship) { // Out of the ship, or the game is gone: that is no stop.
      s.jump = s.ship = null;
      if (here || readingPosition || reading) { runReaders(); draw(); }
      return;
    }
    live = f.source === 'LIVE';
    // Another ship, or back in this one: it can be somewhere else, unless the game still names the place.
    if (s.ship !== (f.ship.class_name ?? '')) {
      moved.at = null;
      if (s.at?.from !== 'game' || f.location !== place) s.flown = Infinity;
    }
    s.ship = f.ship.class_name ?? '';
    fly(f, now);
    s.system = f.location_within?.[0]?.replace(/ system$/i, '') || s.system;
    nearGround = f.ship.radar_altitude_m != null;
    const q = f.ship.quantum;
    ready = q?.spool === 100 && q.calibration === 100 && !['Traveling', 'Cooling down', 'Off'].includes(q.state);
    if (q?.state === 'Traveling' && (s.jump || q.remaining_m != null)) {
      if (!s.jump && here) beginJump(q, now);
      if (s.jump) flyOn(q, now);
    } else if (s.jump) endJump();
    if (q?.state === 'Traveling') s.flown = Infinity; // Also in a jump that the panel doesn't follow.
    if (f.location !== place) {
      place = f.location;
      const known = place && !s.jump && !(isRead() && !isOld()) && places().find((p) => p.name === markerName(place));
      if (known) { startAt({ ...known, from: 'game' }); s.way = 0; s.result = null; s.cameBy = null; }
      else if (place && place !== lastNamed && !s.jump) s.flown = Infinity; // Another place, maybe without a flight: a respawn, say.
      lastNamed = place ?? lastNamed;
    }
    if (f.operator_mode !== mode) {
      mode = f.operator_mode;
      if (mode === 'scan') { s.step = 'scan'; s.heardAt = now; } else if (mode === 'quantum') s.step = 'jump';
    }
    if (here || readingPosition || reading) { runReaders(); draw(); }
  }

  // ---- The two readers. Each runs only while the player has turned it on, the panel is on this screen, and it can help.
  let reading = false;         // Whether the signature reader was asked to run.
  let readingPosition = null;  // How often the panel needs a position: 'live', 'once' or null. places.js runs the reader, also for its own window.
  let positionSince = 0;
  let otherSystemAt = -Infinity; // When a position was read in another star system than the game's telemetry tells.
  /** Whether a position can help: for the plan, or for the way of a jump that nobody planned. */
  const usesPosition = () => s.ship !== null && s.step === 'jump' && Boolean(bandNow()) && !elsewhere() && (!s.jump || wantsWay()) && deckLayout.has('prospect');
  /** One sure position does for a plan, until the ship has left the place. A start that the player chose needs none. */
  const needsPosition = () => (!usesPosition() ? null : s.jump ? 'live' : !s.byHand && clockNow - otherSystemAt > OTHER_SYSTEM_MS && (!s.at || offStart() > STILL) ? 'once' : null);
  /** Every number that a tag can show, as far as the deck knows: the reader is stricter with others. */
  const POSSIBLE = [...new Set(TYPES.flatMap((t) => [t.value, ...(t.also ?? []).map((a) => a.value)]).filter((v) => v > 0)
    .flatMap((v) => Array.from({ length: MOST_COUNT }, (_, i) => v * (i + 1))))];
  function runReaders() {
    s.finder = settings.screenPosition && spotScreenReady ? 'on' : 'off';
    const position = s.finder === 'on' ? needsPosition() : null;
    if (position !== readingPosition) { if (!readingPosition) positionSince = clockNow; readingPosition = position; spotsForPanel(position); }
    const may = settings.screenSignature && spotScreenReady;
    const scans = may && mode === 'scan' && s.ship !== null && !s.jump && !document.hidden && deckLayout.has('prospect');
    if (scans !== reading) {
      reading = scans;
      s.blind = false;
      invoke('read_screen_signature', { on: scans, possible: scans ? POSSIBLE : null }).catch((error) => {
        toast('signature', `Can't read the screen: ${error}`, 'danger', 15000);
      });
      if (scans) read('none', null, clockNow);
    }
    if (!scans) read(may ? 'idle' : 'off', null, clockNow);
  }

  const fitsOf = (value) => glance(value, TYPES, s.picked, { place: nearGround ? null : 'space' });
  /** Keeps a possible target that has gone, for the small rows. Other numbers are not worth a second look. */
  function keepSeen(value, at) {
    if (fitsOf(value).targets.length) s.seen = [{ value, at }, ...s.seen.filter((x) => x.value !== value)].slice(0, 6);
  }
  const lastThere = new Map(); // When each number was last there, ms.
  /** Says a possible target aloud, for a player who looks at the game: only what it is. The number and count are to read. */
  function sayTarget(value, now) {
    const was = lastThere.get(value) ?? -Infinity;
    lastThere.set(value, now);
    if (now - was < SAID_MS) return;
    const found = fits(fitsOf(value).targets).map((f) => f.name.replaceAll(' / ', ' or '));
    if (found.length) playTarget(found.length > 2 ? `${found[0]}, ${found[1]}, or others` : found.join(', or '));
  }
  /** What the reader of the scanner's tag says: 'read' with a number it has seen more than once, 'none', 'idle' or 'off'.
   *  It passes over single misses by itself. It only looks at the place straight ahead, so 'none' is all it can tell: not
   *  whether there is no signal, or the head is turned. */
  function read(kind, value = null, now = performance.now()) {
    if (kind === s.reader && value === s.value) return;
    clockNow = now;
    if (kind === 'read' || s.reader !== 'none') s.heardAt = now; // Also when a number that stood has gone.
    // While the player is at the deck the last number stays: they may have come to look at it.
    const waits = kind === 'none' && s.value !== null && document.hasFocus();
    if (s.value !== null) lastThere.set(s.value, now);
    if (kind === 'read') sayTarget(value, now);
    if (!waits && s.value !== null && value !== s.value) keepSeen(s.value, now);
    if (!waits && s.gone && value !== s.gone.value) keepSeen(s.gone.value, s.gone.at);
    s.gone = waits ? { value: s.value, at: now } : null;
    s.reader = kind;
    s.value = value;
    draw();
  }
  window.addEventListener('blur', () => setTimeout(() => {
    if (!s.gone || document.hasFocus()) return;
    keepSeen(s.gone.value, s.gone.at);
    s.gone = null;
    draw();
  }, BACK_MS));
  function type(text) {
    const now = performance.now(), was = typedNow();
    if (was !== null && now - s.typedAt > 2000) keepSeen(was, now); // Not what is only on the way to a longer number.
    s.typed = text;
    s.typedAt = clockNow = now;
    drawAnswer();
  }

  // ---- Pieces of the page
  const make = (tag, cls = '', ...children) => { const node = document.createElement(tag); if (cls) node.className = cls; node.append(...children.filter((c) => c != null)); return node; };
  const put = (node, ...parts) => node.append(...parts.filter((part) => part != null));
  const sign = (name) => { const box = document.createElement('template'); box.innerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${PICTURES[name]}</svg>`; return box.content.firstChild; };
  const num = (text) => make('span', 'pp-num', text), name = (text) => make('span', 'pp-name', text);
  /** One thing, as large as it fits: `chars` is about how many characters wide it is. */
  function big(chars, ...parts) { const node = make('p', 'pp-big', ...parts); node.style.setProperty('--n', chars); return node; }
  /** A distance as elsewhere in the deck, in two parts: ["20.32", "Gm"]. */
  const far = (m) => metres(Math.abs(m)).split(' ');
  const wide = (words) => String(words).replace(/[:,.]/g, '').length + (/[:,.]/.test(words) ? 0.6 : 0); // About so many characters.
  const label = (...parts) => make('p', 'pp-label', ...parts);
  /** The age of the last position, if it is old. Its words change with the clock: tick(). */
  const ageOf = () => (isOld() ? make('span', 'pp-age pp-num') : null);
  function tick() { for (const node of panel.querySelectorAll('.pp-age')) setText(node, ago(s.readAt).join(' ')); }
  const oldPlace = () => (isOld() ? make('span', 'pp-was', sign('pin'), ageOf()) : null);
  function press(cls, words, act, focus) { const b = make('button', cls, ...[words].flat()); b.type = 'button'; b.dataset.focus = focus; b.addEventListener('click', act); return b; }
  /** A list to choose from that looks like the word it shows. `groups`: [[name or null, [[value, words]]]]. */
  function pick(what, now, groups, act) {
    const list = make('select');
    list.setAttribute('aria-label', what);
    list.dataset.focus = what;
    for (const [head, options] of groups) {
      const into = head ? list.appendChild(Object.assign(document.createElement('optgroup'), { label: head })) : list;
      for (const [value, words] of options) into.append(new Option(words, value, false, value === now));
    }
    list.addEventListener('change', () => act(list.value));
    return make('span', 'pp-pick pp-name', list);
  }
  const bandPick = () => pick('Band', s.band ?? '', [[null, [['', s.band ? 'No band' : 'Choose a band']]], ...['Stanton', 'Pyro', 'Nyx'].map((system) => [system, BELTS.filter((b) => b.system === system).map((b) => [b.id, b.name])])],
    (id) => { s.band = id || null; s.way = 0; s.result = null; s.pasting = false; keep(); runReaders(); draw(); });
  const fromPick = () => pick('From', s.at ? s.at.name : '', [
    [null, [...(s.at ? [] : [['', 'Choose']]), ...(s.byHand ? [['#screen', 'From the screen']] : []), ...(s.at && !places().some((p) => p.name === s.at.name) ? [[s.at.name, s.at.name]] : []), ['#paste', 'Paste /showlocation']]],
    ['Places', places().map((p) => [p.name, p.name])]],
    (value) => { s.way = 0; if (value === '#paste') s.pasting = true; else if (value === '#screen') { s.byHand = false; s.flown = Infinity; runReaders(); } else if (value && value !== s.at?.name) startAt({ ...places().find((p) => p.name === value), from: 'list' }); draw(); });
  const wayWords = (r) => (r.legs.length > 1 && !isRead() ? `via ${r.legs[0].to.name}` : r.legs[0].to.name); // No two ways go by the same place.
  /** How far and how long a way is, up to the stop: "2 jumps · 62.1 Gm · ~9 min". The time only with this ship's own drive,
   *  and about: between two jumps it takes 45 s for turning and spooling. */
  function tripWords(r) {
    const last = r.legs.at(-1), metres = r.legs.slice(0, -1).reduce((sum, leg) => sum + apart(leg.from, leg.to), 0) + apart(last.from, last.to) - r.jump.best.aim;
    const time = !driveNow() ? null : r.seconds < 90 ? `~${Math.round(r.seconds / 10) * 10} s` : `~${Math.round(r.seconds / 60)} min`;
    return [`${r.legs.length} jump${r.legs.length > 1 ? 's' : ''}`, far(metres).join(' '), time].filter(Boolean).join(' · ');
  }
  const trip = (r) => make('p', 'pp-trip pp-num', tripWords(r));
  /** The ways to choose from. The list lies unseen over the name: it would open in the name's own large letters, and its
   *  lines tell more than the name. */
  function towardPick() {
    const node = pick('Toward', String(routes().indexOf(routeNow())), [[null, routes().map((r, i) => [String(i), `${wayWords(r)} · ${tripWords(r)}`])]], (value) => { s.way = Number(value); draw(); });
    node.classList.add('pp-over');
    node.prepend(name(wayWords(routeNow())));
    return node;
  }
  const again = () => press('pp-quiet', 'New plan', () => { s.result = null; draw(); }, 'again');

  /** The way as a line, start at the left: the band on it, the stop, the ship. In parts of the width, 0 to 1. */
  function line({ band = null, stop = null, ship = null, high = 0, ends = false }) {
    const node = make('div', 'pp-line');
    node.setAttribute('aria-hidden', 'true');
    const at = (cls, x, wide) => { const i = make('i', cls); i.style.left = `${100 * x}%`; if (wide != null) i.style.width = `${100 * wide}%`; node.append(i); return i; };
    if (ends) { at('end', 0); at('end goal', 1); }
    if (band) at('band', band[0], band[1] - band[0]);
    if (stop !== null) at('stop', stop);
    if (ship !== null) at('ship', ship).dataset.high = Math.sign(high);
    return node;
  }
  /** Something that stands under a point of the line, and stays inside the panel. */
  const under = (x, node) => { node.classList.add('pp-hang'); node.style.setProperty('--x', x); return node; };

  // ---- Before the jump
  const stopsOn = (route) => route.legs.length === 1 && !route.jump.arrives;
  const warningOf = (route) => (!stopsOn(route) ? '' : route.legs[0].to.unsure ? 'Marker unsure' : { sure: '', fair: 'Tight timing', luck: 'Needs luck' }[route.sure]);
  /** Where on the picture of the way the stop is, 0 to 1. */
  const onLine = (route) => Math.min(0.92, Math.max(0.08, stopsOn(route) ? 1 - route.jump.best.aim / route.jump.length : 1));
  function wayLine(route) {
    const stop = stopsOn(route), x = onLine(route), wide = stop ? Math.max(0.05, (route.jump.best.entry - route.jump.best.exit) / route.jump.length) : 0.05;
    return line({ ends: true, band: stop || route.jump.arrives ? [x - wide / 2, x + wide / 2] : null, stop: stop ? x : null, ship: 0 });
  }
  /** Without the wiki's markers there is no plan. The countdown still comes, if the position is read during the jump. */
  function drawNoLists(body) {
    const why = prospectMissing(bandNow().system), off = why === 'off' && !settings.wiki;
    const words = { off: off ? 'No plan without the wiki' : 'Plans need live data', waiting: 'Getting the markers…', failed: 'Wiki not reached', turned: 'No plan here yet' }[why] ?? 'No markers known here';
    const open = (id) => () => { $('settings').click(); showSettingsTab('general'); $(id).focus(); };
    body.dataset.kind = 'nolists';
    put(body, bandPick(), big(words.length * 0.8, words), off ? press('pp-quiet', 'Turn on', open('wiki-lookup'), 'turn on') : null,
      s.finder === 'on' ? make('p', 'pp-sub', 'The countdown works all the same') : null);
  }
  function drawPlan(body, B) {
    const band = bandNow(), belt = beltNow();
    const none = untimed() ? `No timed stops in ${s.system}` : null;
    if (!belt && none) { put(body, bandPick(), big(none.length * 0.8, none), make('p', 'pp-sub', 'Jump all the way to a marker')); body.dataset.kind = 'words'; return; }
    if (!belt) { put(body, label('Where to?'), bandPick()); body.dataset.kind = 'ask'; return; }
    if (elsewhere()) { put(body, bandPick(), big(14, `This is in ${belt.system}`), none ? make('p', 'pp-sub', none) : null); body.dataset.kind = 'words'; return; }
    if (!band) { // A belt whose edges nobody has given: only its marker helps.
      put(body, bandPick(), belt.marker ? label('Jump to marker') : null, big(belt.marker ? 16 : 14, belt.marker ? name(belt.marker) : 'Position unknown'), none && !belt.marker ? make('p', 'pp-sub', none) : null);
      body.dataset.kind = 'words';
      return;
    }
    if (s.pasting) {
      const input = make('input');
      input.placeholder = '/showlocation';
      input.setAttribute('aria-label', 'Paste what /showlocation gave');
      input.dataset.focus = 'paste';
      input.addEventListener('input', () => { const p = coordinates(input.value); if (p) { startAt({ name: 'Here', ...p, from: 'typed' }); s.pasting = false; draw(); } });
      put(body, bandPick(), label('Paste here'), make('div', 'pp-ask', input, press('pp-quiet', 'Cancel', () => { s.pasting = false; draw(); }, 'cancel')));
      body.dataset.kind = 'ask';
      return;
    }
    if (!lists() && !(s.at && whereInBand(s.at, band).inside)) { drawNoLists(body); return; }
    if (!s.at) { put(body, bandPick(), label('Where are you?'), fromPick()); body.dataset.kind = 'ask'; return; }
    if (whereInBand(s.at, band).inside) {
      put(body, ...(B ? [line({ band: [0.3, 0.7], ship: placeIn(band) })] : []), big(11, sign('good'), 'In the band'), make('div', 'pp-foot', bandPick(), oldPlace()));
      body.dataset.kind = 'good';
      return;
    }
    const route = routeNow();
    if (route && isRead()) { // The normal case: the deck knows where the ship is, and will count down.
      const leg = route.legs[0], stop = route.legs.length === 1 && !route.jump.arrives, warning = warningOf(route);
      const note = warning ? make('p', 'pp-note', sign('past'), warning) : null, over = label(stop ? 'Aim at' : 'Jump all the way to');
      const what = big(wayWords(route).length + 1.8, towardPick());
      const own = press('pp-pin', [sign('pin'), ageOf()].filter(Boolean), () => { s.byHand = true; draw(); }, 'by hand');
      own.setAttribute('aria-label', 'Choose the start yourself');
      own.title = 'Choose the start yourself';
      own.dataset.old = isOld();
      body.dataset.kind = 'aim';
      if (B) put(body, wayLine(route), under(1, make('div', 'pp-stack', over, what, trip(route))), make('div', 'pp-foot', bandPick(), note, own));
      else put(body, make('div', 'pp-top', bandPick(), note, own), make('div', 'pp-mid', over, what, trip(route)));
      return;
    }
    if (!route) { put(body, bandPick(), big(12, 'No way there'), make('div', 'pp-way', fromPick())); body.dataset.kind = 'words'; return; }
    const leg = route.legs[0], best = route.jump.best, stop = route.legs.length === 1 && !route.jump.arrives;
    const what = stop ? big(wide(far(best.warn)[0]) + 2, num(far(best.warn)[0]), make('small', '', far(best.warn)[1])) : big(leg.to.name.length, name(leg.to.name));
    const over = label(stop ? 'Leave quantum at' : 'Jump all the way to');
    const warning = warningOf(route);
    const note = warning ? make('p', 'pp-note', sign('past'), warning) : null;
    if (B) {
      put(body, make('div', 'pp-ends', fromPick(), towardPick()), wayLine(route),
        make('div', 'pp-under', under(onLine(route), make('div', 'pp-stack', over, what, trip(route))), make('div', 'pp-foot', bandPick(), note)));
    } else put(body, make('div', 'pp-top', bandPick(), note), make('div', 'pp-mid', over, what, trip(route)), make('div', 'pp-way', fromPick(), sign('on'), towardPick()));
  }
  /** Where in the band's picture (0.3 to 0.7) the ship is: in the direction of its last jump, as in the picture of the
   *  jump. Without one, by its distance from the middle of the system. */
  const placeIn = (band) => 0.3 + 0.4 * Math.min(0.95, Math.max(0.05, (s.cameBy && throughBand(s.at, s.cameBy.from, s.cameBy.to, band)) ?? (fromMiddle(s.at) - band.inner) / (band.outer - band.inner)));

  // ---- In the jump. The parts are made once for each state, and then only their words change.
  function jumpNow() {
    const j = s.jump;
    const left = far(j.left);
    // Where nothing is timed the game's own time of arrival is all there is to show. It doesn't always name the place.
    if (!j.planned && untimed()) return { state: 'whole', over: 'Arrives in', main: j.eta == null ? '…' : minutes(j.eta), ...(j.to ? { sub: j.to } : { left }) };
    if (!j.planned) return { state: 'other', over: !beltNow() ? 'No band chosen' : elsewhere() ? `The band is in ${beltNow().system}` : j.misses ? 'Misses the band' : s.finder === 'on' && wantsWay() ? 'Reading the way…' : 'Way unknown', main: left[0], unit: left[1] };
    if (!j.stretch) return { state: 'whole', over: 'Stay in quantum', main: j.eta == null ? '…' : minutes(j.eta), sub: j.leg.to.name };
    const { state, seconds } = j.told, about = driveNow() ? '' : '~';
    if (state === 'past' && clockNow - j.pastAt > PAST_MS) return { state: 'other', over: 'Past the band', main: left[0], unit: left[1] };
    if (state === 'past') return { state, over: 'Past the band', main: 'LEAVE' };
    if (state === 'now') return { state, over: 'Leave quantum', main: 'NOW', left };
    // On the first jump with a ship, while it gains speed, the time can't be told: in the example it is over 40 s off.
    // The distance to press at holds all the same, so that is shown until the drive is learnt.
    if (about && state === 'wait') return { state: 'early', over: 'Leave quantum at', main: far(j.stretch.shown)[0], unit: far(j.stretch.shown)[1], left };
    return { state, over: 'Leave quantum in', main: seconds === null ? '…' : about + (state === 'soon' ? j.second : minutes(j.second)), seconds, left };
  }
  let shown = null; // The nodes that change with every frame.
  function drawJump(body, B) {
    const v = jumpNow();
    body.dataset.kind = v.state;
    const main = make('span', v.state === 'now' || v.state === 'past' ? '' : 'pp-num', v.main), over = label(v.over);
    const unit = v.unit ? make('small', '', v.unit) : null;
    const top = big(1, ...(v.state === 'past' ? [sign('past')] : []), main, unit);
    const left = v.left ? num(v.left[0]) : null, leftUnit = v.left ? make('small', '', v.left[1]) : null, sub = v.left ? make('p', 'pp-sub', left, leftUnit) : v.sub ? make('p', 'pp-sub', name(v.sub)) : null;
    const picture = v.state === 'soon' || (B && ['wait', 'early'].includes(v.state));
    let blocks = null, way = null;
    if (picture && B) way = line({ band: [0, 0], stop: 0, ship: 0 });
    else if (picture) { blocks = make('div', 'pp-blocks', ...Array.from({ length: SOON }, () => make('i'))); blocks.setAttribute('aria-hidden', 'true'); }
    const planned = ['wait', 'early', 'soon', 'now', 'past'].includes(v.state);
    put(body, make('div', 'pp-mid', over, top), sub, blocks ?? way, planned && driveAction() ? leaveButton() : null);
    shown = { main, unit, top, left, leftUnit, blocks, way };
    flyDraw(v);
  }
  function flyDraw(v) {
    const { main, unit, top, left, leftUnit, blocks, way } = shown, j = s.jump;
    setText(main, v.main);
    const n = v.state === 'past' ? 8 : v.state === 'now' ? 3.6 : wide(v.main) + (v.unit ? 1.8 : 0);
    top.style.setProperty('--n', Math.max(v.state === 'soon' ? 2 : 3, n));
    if (unit) setText(unit, v.unit);
    if (left) { setText(left, v.left[0]); setText(leftUnit, v.left[1]); }
    if (blocks) [...blocks.children].forEach((b, i) => b.classList.toggle('on', v.seconds !== null && i < j.second));
    if (way) {
      // The last seconds of the way: by time, as that is what the player has to hit.
      const drive = driveNow() ?? DRIVES[0].drive, shape = jumpShape(drive, j.length), end = secondsLeft(drive, shape, j.stretch.exit) - 3;
      const x = (metres) => Math.min(1, Math.max(0, 1 - (secondsLeft(drive, shape, metres) - end) / WINDOW));
      const [band, stop, ship] = way.children, from = x(j.stretch.entry);
      band.style.left = `${100 * from}%`;
      band.style.width = `${100 * (x(j.stretch.exit) - from)}%`;
      stop.style.left = `${100 * x(j.stretch.warn)}%`;
      ship.style.left = `${100 * x(j.left)}%`;
    }
  }

  // ---- After the stop: one line.
  function drawAfter(body, B) {
    const r = s.result, band = bandNow(), high = r.high && !r.off ? r.high : 0;
    body.dataset.kind = r.inside ? 'good' : 'miss';
    if (B) put(body, line({ band: [0.35, 0.65], ship: r.inside ? 0.35 + (placeIn(band) - 0.3) * 0.75 : high ? 0.5 : r.way === 'back' ? 0.85 : 0.15, high }));
    if (r.inside) { put(body, big(11, sign('good'), 'In the band'), make('div', 'pp-foot', name(band.name), oldPlace(), again())); return; }
    const off = far(high || (r.metres ?? r.off));
    const main = big(wide(off[0]) + 4.2, sign(high ? (high > 0 ? 'down' : 'up') : r.way === 'back' ? 'back' : 'on'), num(off[0]), make('small', '', off[1]));
    const words = high ? [high > 0 ? 'Too high' : 'Too low'] : r.way === 'none' || !r.way ? ['Outside the band'] : !r.toward ? ['Too far. Go back'] : [r.way === 'on' ? 'Short. On toward ' : 'Too far. Back toward ', name(r.toward)];
    put(body, main, make('p', 'pp-sub', ...words), make('div', 'pp-foot', oldPlace(), again()));
  }

  // ---- Scanning
  /** Types with the same value and count as one line: every gem mined by hand reads the same. */
  function fits(list) {
    const groups = Map.groupBy(list, (m) => `${m.type.group} ${m.value} ${m.count}`);
    return [...groups.values()].map((g) => ({ count: g[0].count, name: g.length === 1 ? g[0].type.name : { hand: 'Hand-mined gem', vehicle: 'Vehicle-mined gem' }[g[0].type.group] ?? g.map((m) => m.type.name).join(' / ') }));
  }
  const typedNow = () => { const all = signals(s.typed); return all.length === 1 ? all[0] : null; };
  /** One list: what the scanner shows now on top, and below it the targets from before, each with its number, to find it again. */
  function drawScan(body) {
    let head = make('p', 'pp-state');
    if (s.reader === 'off') {
      const input = make('input', 'pp-typed');
      input.inputMode = 'numeric';
      input.value = s.typed;
      input.placeholder = 'Signature';
      input.maxLength = 9;
      input.setAttribute('aria-label', 'Signature, typed: the reader is off');
      input.dataset.focus = 'signature';
      input.addEventListener('input', () => type(input.value));
      input.addEventListener('focus', () => input.select());
      head = input;
    }
    const list = make('ul', 'pp-rows');
    list.setAttribute('role', 'list');
    list.setAttribute('aria-live', 'polite');
    list.setAttribute('aria-relevant', 'additions'); // Not the ages, which change all the time.
    put(body, head, list);
    drawAnswer();
  }
  /** What a number can be: the player's targets if there are any, else the others. */
  function meaning(value) {
    const a = fitsOf(value), targets = fits(a.targets);
    // What the sources only know from the ground is not named if there is something else.
    const likely = a.others.filter((m) => !m.unlikely);
    return { hit: targets.length > 0, all: targets.length ? targets : fits(likely.length ? likely : a.others) };
  }
  function drawAnswer() {
    const list = panel.querySelector('.pp-rows');
    if (!list) return;
    const typing = s.reader === 'off', value = typing ? typedNow() : s.value;
    const rows = value === null ? [] : [{ value, at: null }];
    if (s.gone) rows.push(s.gone);
    for (const x of s.seen) if (!rows.some((r) => r.value === x.value) && meaning(x.value).hit) rows.push(x); // Else taken off the list since.
    const now = value === null ? null : meaning(value);
    const state = now ? (now.hit ? 'Possible' : now.all.length ? 'Not on your list' : 'No match') : s.reader === 'idle' ? 'Not in scan mode' : 'No signature';
    const head = panel.querySelector('.pp-state');
    if (head) setText(head, state);
    setData(list.parentElement, 'kind', typing ? 'typing' : rows.length ? 'rows' : 'none');
    const key = JSON.stringify([rows.map((r) => [r.value, r.at]), [...s.picked], nearGround]);
    if (list.dataset.key !== key) {
      list.dataset.key = key;
      list.replaceChildren(...rows.map(({ value: number, at }) => {
        const { hit, all } = meaning(number), one = (f) => [name(f.name), '\u00a0', num(`×${f.count}`)], shown = at === null && hit ? 2 : 1;
        const what = make('span', 'pp-what', ...all.slice(0, shown).flatMap((f, i) => [i ? ' or ' : null, ...one(f)]), all.length > shown ? num(` +${all.length - shown}`) : null);
        const row = make('li', '', at !== null ? sign('clock') : hit ? sign('list') : make('span'), make('b', 'pp-num', thousands(number)), what, at !== null ? make('span', 'pp-since pp-num') : null);
        row.dataset.row = `${at === null ? 'now' : 'old'}${hit ? ' hit' : ''}`;
        row.title = all.map((f) => `${f.name} ×${f.count}`).join(', ');
        return row;
      }));
    }
    rows.forEach(({ at }, i) => { if (at !== null) setText(list.children[i].querySelector('.pp-since'), ago(at).join(' ').replace(' ago', '')); });
    // As many as have room, the newest first: the style sheet can't know that a row takes two lines.
    const body = list.parentElement, space = `${key} ${body.clientWidth} ${body.clientHeight}`;
    const over = () => (head?.offsetHeight ?? body.firstElementChild.offsetHeight) + parseFloat(getComputedStyle(body).rowGap) + list.offsetHeight > body.clientHeight + 1;
    if (!body.clientHeight || (list.dataset.space === space && !over())) return;
    list.dataset.space = space;
    for (const row of list.children) row.hidden = false;
    for (let i = list.children.length - 1; i > 0 && over(); i--) list.children[i].hidden = true;
  }

  // ---- The whole panel
  // The wiki's lists get a number, as the drawing depends on which ones there are.
  let listsSeen = null, listsNumber = 0;
  const listsAt = () => { if (listsSeen !== lists()) { listsSeen = lists(); listsNumber += 1; } return listsNumber; };
  let drawn = '';
  let askedAt = -Infinity;
  /** The wiki's markers: asked for while the panel is seen and a band is chosen. askWiki itself asks once a day at most. */
  function askLists() {
    if (!bandNow() || elsewhere() || clockNow - askedAt < (lists() ? 60_000 : 3000)) return;
    askedAt = clockNow;
    askWiki(true);
  }
  /** The warning: for the deck's alert line, for screen readers, and as a sound, also while the panel is behind a tab. */
  let sounded = null; // The jump whose warning has sounded.
  // The last second that was ticked, 3 to 1, each as its number shows. Not in a jump that still gains or loses speed
  // then: there the seconds can be half a second off, and a tick has to be right.
  let ticked = { jump: null, second: 0, steady: false };
  function tell() {
    const any = s.jump && deckLayout.has('prospect') ? jumpNow() : null, urgent = any && ['soon', 'now', 'past'].includes(any.state);
    setData(panel, 'sayLevel', !urgent ? '' : any.state === 'soon' ? 'serious' : 'danger');
    setData(panel, 'say', !urgent ? '' : any.state === 'soon' ? `Leave quantum in ${any.main} s` : any.state === 'now' ? 'Leave quantum now' : 'Past the band: leave quantum');
    setText(voice, !urgent ? '' : any.state === 'soon' ? 'Get ready to leave quantum' : panel.dataset.say);
    const second = any?.state === 'soon' ? s.jump.second : 9;
    if (second <= 3 && (ticked.jump !== s.jump || second < ticked.second)) {
      ticked = { jump: s.jump, second, steady: ticked.jump === s.jump ? ticked.steady : Math.abs(s.jump.gain) <= s.jump.speed * 0.02 };
      if (ticked.steady) playTick();
    }
    if (urgent && any.state !== 'soon' && sounded !== s.jump) { sounded = s.jump; playLeave(); }
  }
  function head() {
    const steps = make('div', 'pp-steps');
    steps.setAttribute('role', 'group');
    steps.setAttribute('aria-label', 'Step');
    for (const [id, words] of [['jump', 'Jump'], ['scan', 'Scan']]) {
      const b = press('', words, () => { if (s.step === id) s.result = null; s.step = id; draw(); }, `step ${id}`);
      b.setAttribute('aria-pressed', String(s.step === id));
      steps.append(b);
    }
    const list = press('pp-list', [sign('list'), num(String(s.picked.size))], openTargets, 'targets');
    list.setAttribute('aria-label', `Looking for: ${s.picked.size} chosen`);
    list.title = 'Looking for';
    const info = press('pp-info', sign('info'), openInfo, 'info');
    const silent = isSilent(), words = silent ? 'Sources and details: nothing read for a while' : 'Sources and details';
    info.dataset.silent = silent;
    info.setAttribute('aria-label', words);
    info.title = words;
    const other = s.look === 'A' ? 'B' : 'A', change = other === 'B' ? 'Show the way as a picture' : 'Show a large number';
    const look = press('pp-look', sign(other), () => { s.look = other; keep(); draw(); }, 'look');
    look.setAttribute('aria-label', change);
    look.title = change;
    const title = make('h2', 'visually-hidden', 'Jump and scan');
    return [title, make('div', 'pp-head', steps, list, s.step === 'scan' ? null : look, info)]; // Scanning has only one look.
  }
  function draw() {
    tell();
    if (document.hidden || !deckLayout.shows('prospect')) return; // Nobody sees it. The next frame after that draws it.
    askLists();
    s.seen = s.seen.filter((x) => clockNow - x.at < HIT_STAYS * 1000);
    if (s.reader === 'off' && typedNow() !== null && clockNow - s.typedAt > TYPED_OLD * 1000) { keepSeen(typedNow(), s.typedAt); s.typed = ''; }
    const phase = s.step === 'scan' ? 'scan' : s.jump ? 'jump' : s.result ? 'after' : 'plan';
    const told = phase === 'jump' ? jumpNow() : null;
    const key = JSON.stringify([s.look, s.step, phase, isSilent(), isOld(), s.picked.size, ...(phase === 'jump' ? [told.state, told.over, isLeaving(), driveAction() !== null] : phase === 'after' ? [s.result, s.at] : phase === 'plan' ? [canStart(), isStarting(), s.band, s.system, s.at, isRead(), s.finder, s.byHand, s.way, s.pasting, s.stops.length, bandNow() && !lists() ? prospectMissing(bandNow().system) + settings.wiki : listsAt()] : [s.reader, s.value, s.gone, s.seen.length, s.reader === 'off' && s.typed === '', [...s.picked]])]);
    if (key === drawn) {
      if (phase === 'jump') flyDraw(told);
      else if (phase === 'scan' && (s.seen.length || s.gone)) drawAnswer(); // The ages.
      tick();
      return;
    }
    drawn = key;
    const had = panel.contains(document.activeElement) && document.activeElement.dataset.focus;
    const body = make('div', 'pp-body');
    body.dataset.phase = phase;
    body.dataset.look = s.look;
    ({ plan: drawPlan, jump: drawJump, after: drawAfter, scan: drawScan })[phase](body, s.look === 'B');
    if (phase === 'plan' && !['ask', 'words', 'good', 'nolists'].includes(body.dataset.kind) && canStart()) body.append(startButton());
    for (const old of panel.querySelectorAll(':scope > :is(h2, .pp-head, .pp-room)')) old.remove();
    panel.prepend(...head(), make('div', 'pp-room', body)); // The room is what the sizes in the style sheet go by.
    if (phase === 'scan') drawAnswer();
    tick();
    if (had) (panel.querySelector(`[data-focus="${had}"]`) ?? panel.querySelector('.pp-steps [aria-pressed="true"]')).focus({ preventScroll: true });
  }
  const voice = make('p', 'visually-hidden');
  voice.setAttribute('role', 'status');
  voice.setAttribute('aria-live', 'assertive');
  document.body.append(voice); // Outside the panel, which may be hidden behind a tab.

  // ---- The windows: what to look for, and where the facts come from
  function windowOf(id, title, from) {
    document.getElementById(id)?.remove();
    const box = make('dialog', 'pp-window'), heading = make('h2', '', title);
    box.id = id;
    heading.id = `${id}-title`;
    box.setAttribute('aria-labelledby', heading.id);
    // The button that opened it may have been drawn anew since.
    box.addEventListener('close', () => { box.remove(); panel.querySelector(`[data-focus="${from}"]`)?.focus({ preventScroll: true }); });
    document.body.append(box);
    return [box, heading];
  }
  const GROUP_WORDS = { ship: 'Ship mining', vehicle: 'Vehicle mining', hand: 'Hand mining', salvage: 'Salvage' };
  function openTargets() {
    const [box, heading] = windowOf('pp-targets', 'Looking for', 'targets');
    const find = make('input');
    find.type = 'search';
    find.placeholder = 'Search';
    find.setAttribute('aria-label', 'Search');
    const list = make('div', 'pp-types'), chosen = make('div', 'pp-chosen');
    chosen.setAttribute('role', 'group');
    chosen.setAttribute('aria-label', 'Chosen');
    const area = s.band?.startsWith('halo') ? 'halo' : AREAS.some((a) => a.id === s.band) ? s.band : null;
    const flip = (id) => { if (s.picked.has(id)) s.picked.delete(id); else s.picked.add(id); keep(); fill(); draw(); };
    function fill() {
      const had = document.activeElement?.dataset?.type, top = list.scrollTop;
      chosen.replaceChildren(...TYPES.filter((t) => s.picked.has(t.id)).map((t) => { const b = press('pp-chip', [t.name, sign('off')], () => { flip(t.id); find.focus(); }, ''); b.setAttribute('aria-label', `Remove ${t.name}`); return b; }));
      if (!s.picked.size) chosen.append(make('span', 'pp-none', 'Nothing chosen'));
      const ids = ['ship', 'salvage', 'vehicle', 'hand', 'gone'];
      // What the player already looks for says what they are after: that group comes first.
      if ([...s.picked].every((id) => byId.get(id).group === 'salvage') && s.picked.size) ids.sort((a, b) => (b === 'salvage') - (a === 'salvage'));
      list.replaceChildren(...ids.map((group) => {
        const all = group === 'gone' ? pickList(TYPES, { find: find.value }).filter(({ type }) => type.sure === 'doubtful') : pickList(TYPES, { area, find: find.value, group }).filter(({ type }) => type.sure !== 'doubtful');
        const known = all.filter(({ type }) => type.value), rest = all.filter(({ type }) => !type.value);
        if (!all.length) return null;
        return make('section', '', make('h3', '', GROUP_WORDS[group] ?? 'Maybe gone since game 4.7'), make('div', 'pp-grid', ...known.map(({ type, here }) => {
          const b = press('', [make('span', 'pp-type', here ? make('i', 'pp-here') : null, type.name), num(thousands(type.value))], () => flip(type.id), '');
          b.dataset.type = type.id;
          b.setAttribute('aria-pressed', String(s.picked.has(type.id)));
          b.setAttribute('aria-label', `${type.name}, ${thousands(type.value)}${here ? ', reported here' : ''}`);
          b.title = [type.note, type.source].filter(Boolean).join(' ');
          return b;
        })), rest.length ? make('p', 'pp-none', `Signature not known or never shown: ${rest.map(({ type }) => type.name).join(', ')}`) : null);
      }).filter(Boolean));
      if (!list.children.length) list.append(make('p', 'pp-none', 'Nothing found'));
      list.scrollTop = top;
      if (had) list.querySelector(`[data-type="${had}"]`)?.focus({ preventScroll: true });
    }
    find.addEventListener('input', fill);
    const key = area && make('p', 'pp-key', make('i', 'pp-here'), `Reported in ${AREAS.find((a) => a.id === area).name}`);
    box.append(make('div', 'pp-bar', heading, find), chosen, list, make('div', 'pp-bar', key ?? make('span'), press('', 'Clear', () => { s.picked.clear(); keep(); fill(); draw(); find.focus(); }, ''), press('primary', 'Done', () => box.close(), '')));
    fill();
    box.showModal();
  }
  function openInfo() {
    const [box, heading] = windowOf('pp-details', 'Sources and details', 'info');
    const rows = [], band = bandNow(), route = s.jump ? null : routeNow(), delay = delayNow();
    const FROM = { game: 'The game names it', list: 'You chose it', typed: '/showlocation', screen: `Read from the screen, ${ago(s.readAt).join(' ')}`, stop: 'Worked out from the distance left at your stop' };
    if (s.step === 'jump') {
      if (untimed()) rows.push([s.system, 'The deck knows no belt with measured edges here, so there is no stop to plan or count down to.']);
      if (beltNow()) rows.push(['Band', band ? `${band.source}. Not checked in this version.` : `${beltNow().note} ${beltNow().source ?? ''}`]);
      rows.push(['Your position', s.at ? FROM[s.at.from] : 'Not known']);
      if (isSilent()) rows.push(['Reader', `No position for ${ago(Math.max(s.readAt, positionSince))[0]} min. It needs the game's line of numbers at the top right (r_DisplayInfo).`]);
      if (lists()) rows.push(['Markers', `Star Citizen Wiki, game ${wiki.version ?? 'version not known'}`]);
      if (route?.legs.length === 1 && !route.jump.arrives) rows.push(['Time in the band', `${route.jump.best.inside.toFixed(1)} s. You may be ${route.jump.best.early.toFixed(1)} s early or ${route.jump.best.late.toFixed(1)} s late.`]);
      const button = driveAction() && s.stops.at(-1)?.by !== 'key', by = button ? "Press the deck's button at zero. The game's key is slower." : "Press the game's key at zero.";
      rows.push(['Warning', delay.from === 'guess' ? `${by} It comes ${delay.seconds.toFixed(1)} s early, for the game's delay. That is a guess until you have made ${button ? 'a stop' : 'three stops'}.` : `${by} It comes ${delay.seconds.toFixed(1)} s early: the game's usual delay in your last stops (${delay.stops}).`]);
      rows.push(['Countdown', driveNow() ? 'From an earlier jump with this ship.' : 'First jump with this ship: it comes once the deck knows the drive, about halfway or at top speed.']);
      rows.push(['After the stop', 'Asteroids can take up to a minute to appear (2022 survey).']);
    } else {
      rows.push(['Values', `${MIT_TABLE}. The ship ores agree in six sources, up to game 5.0. Not checked by us in the game.`]);
      rows.push(['Possible', 'The number fits. Other things can have the same number, and mixed groups may fit nothing.']);
      rows.push(['Reader', s.reader === 'off' ? 'Off. Turn it on in Settings, or type the number.' : `${s.blind ? 'Windows gives no picture of the game. ' : isSilent() ? `Nothing for ${ago(s.heardAt)[0]} min. ` : ''}Reads the tag straight ahead only.`]);
    }
    const facts = make('dl');
    for (const [k, v] of rows) facts.append(make('dt', '', k), make('dd', '', v));
    const close = press('primary', 'Close', () => box.close(), '');
    box.append(heading, facts, make('div', 'pp-bar', make('span'), close));
    box.showModal();
    close.focus();
  }

  watchers.push((f) => frame(f));
  // Without frames nothing else would stop the readers.
  const settingsChanged = () => { runReaders(); draw(); };
  unlinked.push(() => { s.jump = s.ship = null; settingsChanged(); });
  invoke('read_screen_signature', { on: false, possible: null }).catch(() => {}); // One that ran before the page was loaded again.
  /** What the reader of the position says: places.js passes it on. */
  function seen(payload) {
    // Also one that was read for the Places window. In a plan it has to last, so it must be sure.
    if (!settings.screenPosition || payload.state !== 'read' || !usesPosition() || !(s.jump || payload.sure)) return;
    const now = performance.now();
    s.system ??= payload.system ?? null;
    if (payload.system && payload.system.toLowerCase() !== s.system?.toLowerCase()) { // The game itself says another star system.
      clockNow = otherSystemAt = now;
      runReaders();
      return;
    }
    position(payload, now, now - Math.min(5000, Math.max(0, Date.now() - payload.at_unix_ms)));
    runReaders();
  }
  listen('showlocation', ({ payload }) => { if (settings.showlocation && deckLayout.has('prospect')) located(payload); });
  listen('screen-signature', ({ payload }) => {
    if (!reading) return;
    if (payload.state === 'number') read('read', payload.number);
    else if (payload.state === 'gone') read('none');
    s.blind = payload.state === 'blind';
  });
  document.addEventListener('visibilitychange', () => { if (reading || readingPosition) runReaders(); });
  deckLayout.onDrawn(draw);
  return { settingsChanged, frame, read, position, seen, located, type, draw, count, state: s, openTargets, openInfo };
})();
