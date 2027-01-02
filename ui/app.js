'use strict';

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);

// Errors in this page do not end the deck, but can stop a panel: each kind goes into the crash log once.
const errorsNoted = new Set();
function noteError(error, message = String(error)) {
  // The first lines of the stack, without the page's own address.
  const stack = String(error?.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line)).slice(0, 4)
    .map((line) => line.trim().replaceAll(`${location.origin}/`, '')).join(' ');
  const text = `${message} ${stack}`.trim();
  if (errorsNoted.size >= 20 || errorsNoted.has(text)) return;
  errorsNoted.add(text);
  invoke('log_window_error', { message: text }).catch(() => {});
}
// A resize that is told of one frame late is no error, though browsers report it as one.
addEventListener('error', (e) => String(e.message).startsWith('ResizeObserver loop') || noteError(e.error, `${e.message} (${String(e.filename).split('/').at(-1)}:${e.lineno})`));
addEventListener('unhandledrejection', (e) => noteError(e.reason));

const NO_DATA = '—';
const HOLD_MS = 1000;
const PINS_KEY = 'pinned-actions';
// Shown until the player chooses actions, if the game offers them.
const DEFAULT_PINS = [
  'v_invoke_ping', 'v_atc_request', 'v_flightready', 'v_open_all_doors',
  'v_close_all_doors', 'v_unlock_all_doors', 'v_lock_all_doors', 'v_lights',
];

// ---- Formatting. The backend sends null for missing data. ----

const number = (digits) => {
  const format = new Intl.NumberFormat(undefined, {
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  });
  return (value) => format.format(value);
};
const whole = number(0);
const one = number(1);
const two = number(2);
const or = (value, format) => (value == null ? NO_DATA : format(value));

const metres = (m) => {
  const size = Math.abs(m);
  if (size < 1e3) return `${whole(m)} m`;
  if (size < 1e6) return `${one(m / 1e3)} km`;
  if (size < 1e9) return `${two(m / 1e6)} Mm`;
  return `${two(m / 1e9)} Gm`;
};
const duration = (seconds) => {
  const total = Math.max(0, Math.ceil(seconds));
  const pad = (n) => String(n).padStart(2, '0');
  const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
};
// Speed arrives in m/s, as the ship HUD shows it; km/h is a setting. Quantum speeds do not fit
// digit by digit, so millions shorten to "M".
const SPEED_UNITS = { ms: { label: 'm/s', factor: 1 }, kmh: { label: 'km/h', factor: 3.6 } };
const speed = (ms) => {
  const value = ms * SPEED_UNITS[settings.speedUnit].factor;
  return value >= 1e6 ? `${two(value / 1e6)}M` : whole(value);
};

// Returns the alert level of a value. Each limit is [warning, serious, critical]: amber, bold amber,
// then red and blinking.
const below = ([warning, serious, critical = -Infinity]) => (v) => (
  v <= critical ? 'critical' : v <= serious ? 'serious' : v <= warning ? 'warning' : '');
const above = ([warning, serious, critical = Infinity]) => (v) => (
  v >= critical ? 'critical' : v >= serious ? 'serious' : v >= warning ? 'warning' : '');
// Fuel, vitals, hull and shields: quiet down to 30%, so a half-empty tank is not a warning.
const fuelLevel = below([30, 15, 10]);
const vitalLevel = below([30, 15, 10]);
// Body temperature: the SDK field catalog's limits (hypothermia below 35 °C, heat stroke at 40 °C).
// Radiation: CIG's viewer is amber from 0.3 and red from 0.7; the catalog adds 1.5.
const bodyTemperatureLevel = (v) => below([35.5, 35, 34])(v) || above([38, 39, 40])(v);
const outsideLevel = (v) => (v <= -20 || v >= 40 ? 'warning' : '');
const radiationLevel = above([0.3, 0.7, 1.5]);

// ---- Drawing. Frames arrive 20 times a second, so write only what changed. ----

const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
// For readings that change all the time. A new text node would make the browser check every :has() rule
// up to the page again, so this changes the one that is there. Not for text that a screen reader says.
const setReading = (node, text) => {
  const now = node.firstChild;
  if (text && now?.nodeType === Node.TEXT_NODE && !now.nextSibling) {
    if (now.data !== text) now.data = text;
  } else setText(node, text);
};
const setData = (node, key, value) => { if (node.dataset[key] !== value) node.dataset[key] = value; };
const setHidden = (node, hidden) => { if (node.hidden !== hidden) node.hidden = hidden; };
// A list is not rebuilt while the player types a number in it or has one of its menus open: that would
// throw away what is typed. It is drawn as soon as they are done.
const heldDraws = new Map(); // container -> its newest redraw
let heldTimer = null;
function stillEntering(container) {
  const node = document.activeElement;
  if (!container.contains(node)) return false;
  if (node.matches('input[type="number"]')) return node.value !== node.defaultValue;
  return node.matches('select') && CSS.supports('selector(:open)') && node.matches(':open');
}
function drawHeld() {
  heldTimer = null;
  for (const draw of [...heldDraws.values()]) draw();
}
/**
 * Runs `rebuild`, which redraws `container` from scratch, and puts the keyboard focus back on the
 * new control with the same data-focus key as the one that had it. If that control is gone (a
 * dismissed contract) or disabled, the focus goes to `fallback(key)`, so it is never lost to the page.
 */
function keepFocus(container, rebuild, fallback = null) {
  if (stillEntering(container)) {
    heldDraws.set(container, () => keepFocus(container, rebuild, fallback));
    heldTimer ??= setTimeout(drawHeld, 500);
    return;
  }
  heldDraws.delete(container);
  const had = container.contains(document.activeElement) ? document.activeElement.dataset.focus : undefined;
  rebuild();
  if (had === undefined || container.contains(document.activeElement)) return;
  const again = [...container.querySelectorAll('[data-focus]')].find((node) => node.dataset.focus === had);
  (again && !again.disabled ? again : fallback?.(had))?.focus();
}
const element = (tag, parent, text) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  parent.append(node);
  return node;
};

/**
 * Each updater takes a frame. Updaters draw, at most once a screen refresh, from the newest frame
 * (draw() below), so a frame they never see is no loss. Watchers see every frame as it arrives:
 * those that time things or notice changes, which a skipped frame could miss.
 */
const updaters = [];
const watchers = [];
const unlinked = []; // Called when the link to the game ends: no frame follows that could tell a watcher.
let deckWaiting = true; // While waiting, the ship, place, mission and stats are from before.

/**
 * A labelled bar from 0 to 100. The number and colour change on the frame the value arrives.
 * The fill drops at once and leaves a fading trail for a big drop; it glides up for 150 ms.
 * `ticks` marks where the warning and serious levels start. `eta` adds a time estimate:
 * 'both' for time to empty and to full, 'fill' for time to full only.
 */
function addBar(parentId, iconName, label, read, level, { ticks = [], eta } = {}) {
  const bar = element('div', $(parentId));
  bar.className = 'bar';
  bar.append(icon(iconName));
  const name = element('span', bar, label);
  const reading = element('span', bar);
  reading.className = 'reading';
  const estimate = eta && element('small', reading);
  const output = element('output', reading);
  const track = element('div', bar);
  track.className = 'track';
  const trail = element('b', track);
  const fill = element('i', track);
  ticks.forEach((at, k) => {
    const tick = element('u', track);
    tick.className = k ? 'serious' : 'warning';
    tick.style.left = `${at}%`;
  });
  const scale = (node, value, glide) => {
    node.style.transition = glide ? '' : 'none';
    node.style.transform = `scaleX(${(value ?? 0) / 100})`;
  };
  let shown = null;
  let trailFrom = null;
  let trailStart = 0;
  let trailTimer;
  // Each further drop holds the trail a little longer, up to TRAIL_MAX_MS from the first.
  const hold = () => { trailTimer = setTimeout(fade, Math.max(0, Math.min(TRAIL_HOLD_MS, trailStart + TRAIL_MAX_MS - performance.now()))); };
  const fade = () => {
    trailFrom = null;
    scale(trail, shown, true);
    trailTimer = setTimeout(() => scale(trail, 0, false), TRAIL_FADE_MS);
  };
  const clock = eta && fuelClock();
  updaters.push((frame) => {
    const value = read(frame) ?? null;
    if (clock) setText(estimate, clock(value, eta));
    if (value === shown) return;
    const before = shown;
    shown = value;
    setReading(output, or(value, percent));
    setData(bar, 'level', value === null ? '' : level(value));
    const drop = before !== null && value !== null && value < before;
    scale(fill, value, !drop);
    clearTimeout(trailTimer);
    if (drop && (trailFrom !== null || before - value >= TRAIL_MIN)) {
      if (trailFrom === null) trailStart = performance.now();
      trailFrom = Math.max(trailFrom ?? before, before);
      scale(trail, trailFrom, false);
      hold();
    } else if (trailFrom !== null && value !== null && value < trailFrom) {
      hold();
    } else {
      trailFrom = null;
      scale(trail, 0, false);
    }
  });
  return name;
}

/**
 * A faint line of the last minute of a value, put in `parent` before `before`. It is sampled
 * twice a second whatever the frame rate (a watcher, so it goes on while the window is hidden),
 * and redrawn as one SVG path only then, and not while the window is hidden. A gap in the data
 * breaks the line, and the line is hidden while the value has no reading. The scale fits the minute shown, but
 * spans at least `minSpan`, so a steady value is a flat line and not magnified noise; with
 * `zero`, 0 is always in range and drawn as a dotted line. The scale never starts below `floor`;
 * With `at`, which turns a value into 0 to 100, the scale is fixed instead: 50 is the dotted zero line.
 * `onScale` gets its ends, (low, high), at each redraw, or (null, null) while there is no line.
 */
function addTrend(parent, before, read, { minSpan = 0, zero = false, floor = -Infinity, at = null, onScale = null }) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'trend');
  svg.setAttribute('viewBox', `0 0 ${TREND_SAMPLES - 1} 20`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const axis = document.createElementNS(SVG_NS, 'path');
  axis.setAttribute('class', 'zero');
  const line = document.createElementNS(SVG_NS, 'path');
  svg.append(axis, line);
  parent.insertBefore(svg, before);
  const samples = [];
  let next = 0;
  watchers.push((frame) => {
    const now = performance.now();
    if (now < next) return;
    next = now + TREND_EVERY_MS;
    const value = read(frame);
    samples.push(Number.isFinite(value) ? value : null);
    if (samples.length > TREND_SAMPLES) samples.shift();
    if (document.hidden) return;
    // Hidden, not removed: it keeps its room, so the value beside it does not move.
    svg.classList.toggle('blank', samples.at(-1) === null);
    const known = samples.filter((v) => v !== null);
    if (known.length < 2) {
      line.setAttribute('d', '');
      axis.setAttribute('d', '');
      onScale?.(null, null);
      return;
    }
    let low = Math.min(...known, ...(zero ? [0] : []));
    let high = Math.max(...known, ...(zero ? [0] : []));
    const span = Math.max(high - low, minSpan);
    const middle = (low + high) / 2;
    low = Math.max(floor, middle - span / 2);
    onScale?.(low, low + span);
    const y = (v) => (1 + 18 * (1 - (at ? at(v) / 100 : (v - low) / span))).toFixed(1);
    const start = TREND_SAMPLES - samples.length;
    let d = '';
    let pen = 'M';
    samples.forEach((v, k) => {
      if (v === null) { pen = 'M'; return; }
      d += `${pen}${start + k} ${y(v)}`;
      pen = 'L';
    });
    line.setAttribute('d', d);
    axis.setAttribute('d', zero ? `M0 ${y(0)}H${TREND_SAMPLES - 1}` : '');
  });
}
/**
 * A small bar chart of the last three minutes between a row's label and value: one bar per 5 s,
 * the average of that time, scaled to the tallest bar. Sampled twice a second like the trend
 * lines, and drawn as one SVG path only when a bar closes.
 */
function addHistogram(row, read) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'histogram');
  svg.setAttribute('viewBox', `0 0 ${HISTOGRAM_BARS * 3} 20`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  svg.append(path);
  row.insertBefore(svg, row.lastElementChild);
  const bars = [];
  let sum = 0;
  let count = 0;
  let next = 0;
  let closes = 0;
  watchers.push((frame) => {
    const now = performance.now();
    if (now < next) return;
    next = now + TREND_EVERY_MS;
    const value = read(frame);
    if (Number.isFinite(value)) { sum += value; count++; }
    if (now < closes) return;
    closes = now + HISTOGRAM_BAR_MS;
    bars.push(count ? sum / count : null);
    sum = count = 0;
    if (bars.length > HISTOGRAM_BARS) bars.shift();
    if (document.hidden) return;
    const top = Math.max(1, ...bars.filter((b) => b !== null));
    const start = HISTOGRAM_BARS - bars.length;
    path.setAttribute('d', bars.map((b, k) => (b === null ? '' : `M${(start + k) * 3 + 1.5} 20V${(20 - 19 * b / top).toFixed(1)}`)).join(''));
  });
}
const HISTOGRAM_BARS = 36; // Three minutes.
const HISTOGRAM_BAR_MS = 5000;
const SVG_NS = 'http://www.w3.org/2000/svg';
const TREND_SAMPLES = 120; // A minute, at two a second.
const TREND_EVERY_MS = 500;

// A drop this big, in percent, leaves a trail, held then shrunk to the new value.
const TRAIL_MIN = 3;
const TRAIL_HOLD_MS = 800;
const TRAIL_MAX_MS = 2500;
const TRAIL_FADE_MS = 450;

/**
 * Time to empty or to full from the last two minutes of changes. Fuel comes in whole percent,
 * so the rate is taken between the first and last change seen, and only once it has moved
 * at least 2 points the same way. Text is rewritten at most once a second.
 */
function fuelClock() {
  const WINDOW_MS = 120_000;
  let changes = [];
  let last = null;
  let text = '';
  let written = 0;
  return (value, mode) => {
    const now = performance.now();
    if (value === null) { changes = []; last = null; return (text = ''); }
    if (value !== last) {
      // A change against the trend, such as refuelling after a burn, starts a new one.
      const trend = changes.length ? Math.sign(last - changes[0].v) : 0;
      if (trend && Math.sign(value - last) !== trend) changes = [changes.at(-1)];
      changes.push({ t: now, v: value });
      last = value;
    }
    changes = changes.filter((c, k) => k === changes.length - 1 || now - c.t <= WINDOW_MS);
    if (now - written < 1000) return text;
    written = now;
    const first = changes[0];
    const latest = changes.at(-1);
    const moved = latest.v - first.v;
    const span = latest.t - first.t;
    // Stale once nothing has changed for three times the usual gap (at least 15 s).
    const gap = changes.length > 1 ? span / (changes.length - 1) : 0;
    if (Math.abs(moved) < 2 || now - latest.t > Math.max(15_000, 3 * gap)) return (text = '');
    const perMs = moved / span;
    if (moved < 0 && mode !== 'both') return (text = '');
    const ms = moved < 0 ? value / -perMs : (100 - value) / perMs;
    const time = ms < 60_000 ? 'under 1 min' : `≈ ${clockTime(ms)}`;
    return (text = moved < 0 ? `${time} left` : value >= 100 ? '' : `full ${time}`);
  };
}
const clockTime = (ms) => {
  const min = Math.round(ms / 60_000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
};

function addValue(parentId, iconName, label, read, level) {
  const row = element('div', $(parentId));
  const dt = element('dt', row);
  if (iconName) dt.append(icon(iconName));
  const name = element('span', dt, label);
  const dd = element('dd', row);
  updaters.push((frame) => {
    setValue(dd, read(frame) ?? NO_DATA);
    if (level) setData(dd, 'level', level(frame) || '');
  });
  return name;
}

/**
 * Writes a value, drawing a trailing unit ("12.4 km", "8.7 of 12.0 GB") smaller and quieter than
 * the number. Only rewrites the page when the text changes, and reuses its two nodes.
 */
const UNIT = /^(.*\d) (m|km|m\/s|km\/h|ms|bpm|°C|hPa|g|GB|MB|SCU)$/;
function setValue(node, text) {
  if (node.shownText === text) return;
  node.shownText = text;
  const parts = UNIT.exec(text);
  if (!parts) {
    setReading(node, text);
    node.unitNodes = null;
    return;
  }
  if (!node.unitNodes) {
    const unit = document.createElement('small');
    unit.className = 'unit';
    node.unitNodes = [document.createTextNode(''), unit];
    node.replaceChildren(...node.unitNodes);
  }
  node.unitNodes[0].data = parts[1];
  setReading(node.unitNodes[1], parts[2]);
}

const percent = (v) => `${v}%`;
const leveled = (read, level) => (f) => { const v = read(f); return v == null ? '' : level(v); };
const heartRate = (f) => or(f.heart_rate, (v) => `${whole(v)} bpm`);

// The tracked mission

const mission = (f) => f.contract;
// The game can leave a counter unfilled, as in "Waves Defeated: %ls".
const objectiveText = (text) => text?.replace(/:?\s*%l?[sd]/g, '');
updaters.push((f) => {
  // The bar also shows when no contract is tracked but it has something else to say.
  // While waiting it is from before, so hidden. One write a frame: :root:has() rules watch it.
  $('mission').classList.toggle('empty', deckWaiting || (!mission(f) && $('next-stop').hidden && $('coming-up').hidden));
  findTracked(f);
  if (!mission(f)) {
    setText($('mission-title'), '');
    setText($('mission-objective'), 'No tracked contract');
    $('mission-objective').title = '';
    return;
  }
  const { title, giver } = mission(f);
  const objective = objectiveText(mission(f).objective);
  setText($('mission-title'), title);
  const tip = giver ? `${title}, from ${giver}` : title;
  if ($('mission-title').title !== tip) $('mission-title').title = tip;
  setText($('mission-objective'), objective ?? 'No active objective');
  if ($('mission-objective').title !== (objective ?? '')) $('mission-objective').title = objective ?? '';
});
const missionCount = addValue('mission-values', null, 'Objectives', (f) => mission(f) && `${mission(f).completed} of ${mission(f).total}`);
updaters.push((f) => missionCount.closest('div').classList.toggle('empty', !mission(f)));
const missionTime = addValue('mission-values', null, 'Time left', (f) => or(mission(f)?.seconds_left, duration));
updaters.push((f) => missionTime.closest('div').classList.toggle('empty', mission(f)?.seconds_left == null));
// A line along the mission bar's foot shrinks from when the contract was taken to its deadline.
// It needs the contract matched from the log (findTracked), for the time it was taken.
updaters.push((f) => {
  const left = mission(f)?.seconds_left;
  const taken = contracts[trackedContract]?.accepted;
  const now = Date.now();
  const span = left != null && taken != null ? now + left * 1000 - taken : 0;
  const share = span > 0 && taken < now ? Math.min(1, (left * 1000) / span) : null;
  setData($('mission'), 'timeLeft', share === null ? '' : share <= 0.1 ? 'danger' : share <= 0.25 ? 'warning' : 'on');
  const style = $('mission').style;
  if (share !== null && style.getPropertyValue('--time-left') !== share.toFixed(4)) style.setProperty('--time-left', share.toFixed(4));
});

// Game and server performance. The SDK gives no limits for these, so they have no alert colours.

const stats = (f) => f.performance;
const milliseconds = (v) => `${one(v)} ms`;
const gigabytes = (mb) => one(mb / 1024);
// The game and server line is debug data, so the player can hide it (Settings > General).
updaters.push((f) => $('stats').classList.toggle('empty', deckWaiting || !stats(f) || !settings.gameLine));
addHistogram(addValue('game-stats', null, 'FPS', (f) => or(stats(f)?.fps, whole)).closest('div'), (f) => stats(f)?.fps);
addValue('game-stats', null, 'Main', (f) => or(stats(f)?.main_thread_ms, milliseconds));
addValue('game-stats', null, 'Render', (f) => or(stats(f)?.render_thread_ms, milliseconds));
addValue('game-stats', null, 'GPU', (f) => or(stats(f)?.gpu_ms, milliseconds));
// The budget can be missing while the amount used is known: then only that.
addValue('game-stats', null, 'VRAM', (f) => or(stats(f)?.vram_used_mb, (used) => (stats(f).vram_budget_mb == null
  ? `${gigabytes(used)} GB` : `${gigabytes(used)} of ${gigabytes(stats(f).vram_budget_mb)} GB`)));
addHistogram(addValue('server-stats', null, 'FPS', (f) => or(stats(f)?.server_fps, whole)).closest('div'), (f) => stats(f)?.server_fps);
addValue('server-stats', null, 'Slowest', (f) => or(stats(f)?.server_slowest_frame_ms, milliseconds));
addValue('server-stats', null, 'Ping', (f) => or(stats(f)?.ping_ms, (v) => `${whole(v)} ms`));
addValue('server-stats', null, 'Loss', (f) => or(stats(f)?.packet_loss_percent, (v) => `${one(v)}%`));
const shardValue = addValue('server-stats', null, 'Shard', (f) => stats(f)?.shard).closest('div').querySelector('dd');

// A new shard is lit for a while, because what was left on the old one is not there. Only a different
// ID counts: it can go missing on the way, and the first one has nothing to differ from.
const SHARD_LIT_MS = 15_000;
let lastShard = null;
let shardTimer = 0;
updaters.push((f) => {
  const shard = stats(f)?.shard;
  if (!shard || deckWaiting || shard === lastShard) return;
  if (lastShard) {
    shardValue.title = `Changed from ${lastShard}`;
    setData(shardValue, 'changed', 'on');
    clearTimeout(shardTimer);
    shardTimer = setTimeout(() => setData(shardValue, 'changed', ''), SHARD_LIT_MS);
  }
  lastShard = shard;
});

// On foot and EVA

const VITAL_TICKS = { ticks: [30, 15] };
addBar('vital-bars', 'heart', 'Health', (f) => f.health, vitalLevel, VITAL_TICKS);
addBar('vital-bars', 'oxygen', 'Blood oxygen', (f) => f.oxygen, vitalLevel, VITAL_TICKS);
addBar('vital-bars', 'food', 'Hunger', (f) => f.hunger, vitalLevel, VITAL_TICKS);
addBar('vital-bars', 'drop', 'Thirst', (f) => f.thirst, vitalLevel, VITAL_TICKS);

addValue('body-values', 'pulse', 'Heart rate', heartRate);
addValue('body-values', 'thermometer', 'Body temperature',
  (f) => or(f.body_temperature, (v) => `${one(v)} °C`),
  leveled((f) => f.body_temperature, bodyTemperatureLevel));
const INTOXICATION = [null, ['Mild', 'warning'], ['Intoxicated', 'serious'], ['Overdosed', 'critical']];
const intoxication = (f) => INTOXICATION[f.intoxication ?? 0] ?? null;
const drug = addValue('body-values', 'pulse', 'Intoxication', (f) => intoxication(f)?.[0], (f) => intoxication(f)?.[1]);
updaters.push((f) => drug.closest('div').classList.toggle('empty', !intoxication(f)));
const ROLES = { pilot: 'Pilot', gunner: 'Gunner', crew: 'Crew' };
const seat = (f) => ROLES[f.pilot?.crew_role] ?? null;
const seatName = addValue('body-values', 'mode', 'Seat', seat);
updaters.push((f) => seatName.closest('div').classList.toggle('empty', !seat(f)));

const env = (f) => f.environment;
addValue('env-values', 'place', 'Location', (f) => f.location);
// Not breathable is only a caution: the game does not say whether the helmet is on. Blood oxygen
// stayed at 100% in every recording, unbreathable air included, so less than that means trouble.
const oxygenFalling = (f) => (f.oxygen ?? 100) < 100;
addValue('env-values', 'air', 'Atmosphere',
  (f) => env(f) && (env(f).breathable ? 'Breathable'
    : oxygenFalling(f) ? `Not breathable · O₂ ${percent(f.oxygen)}` : 'Not breathable'),
  (f) => (!env(f) ? '' : env(f).breathable ? 'good' : oxygenFalling(f) ? 'danger' : 'warning'));
addValue('env-values', 'thermometer', 'Temperature',
  (f) => or(env(f)?.temperature, (v) => `${one(v)} °C`),
  leveled((f) => env(f)?.temperature, outsideLevel));
addValue('env-values', 'radiation', 'Radiation',
  (f) => or(env(f)?.radiation, (v) => (v <= 0 ? 'None' : two(v))),
  leveled((f) => env(f)?.radiation, (v) => (v <= 0 ? 'good' : radiationLevel(v))));
addValue('env-values', 'pressure', 'Pressure',
  (f) => or(env(f)?.pressure_atm, (v) => `${whole(v * 1013.25)} hPa`));
addValue('env-values', 'gravity', 'Gravity', (f) => or(env(f)?.gravity, (v) => `${two(v)} g`));

// Flight, mining and salvage

// The game reports a speed of about 0 during a quantum jump, so show no speed then.
const jumping = (f) => f.ship?.quantum?.state === 'Traveling';
let lastJump = -Infinity;
watchers.push((f) => { if (jumping(f)) lastJump = performance.now(); });
let speedShown = null; // m/s; null while jumping or without data
let inQuantum = false;
function drawSpeed() {
  setReading($('speed'), inQuantum ? 'In quantum' : or(speedShown, speed));
  setData($('speed'), 'words', inQuantum ? 'on' : '');
  setText($('speed-unit'), inQuantum ? '' : SPEED_UNITS[settings.speedUnit].label);
}
updaters.push((f) => {
  inQuantum = jumping(f);
  speedShown = inQuantum ? null : f.speed_ms;
  drawSpeed();
});
updaters.push((f) => {
  const maker = f.ship?.class_name?.split('_')[0]?.toUpperCase() ?? null;
  if (maker === shipMaker) return;
  shipMaker = maker;
  if (maker) lastShipMaker = maker;
  applyColours(true);
});
// The speed's line fills the room between the speed and the compass, with its scale's ends beside it.
addTrend($('speed-trend'), $('speed-trend').firstElementChild, (f) => (jumping(f) ? null : f.speed_ms), {
  minSpan: 10,
  floor: 0,
  onScale: (low, high) => {
    setReading($('speed-high'), high === null ? '' : speed(high));
    setReading($('speed-low'), low === null ? '' : speed(low));
  },
});
addValue('flight-values', null, 'Altitude', (f) => or(f.ship?.altitude_m, metres));
let shownHeight = null; // Above ground, 0 when landed (heightWatch in callouts.js); set once a frame.
const aboveGround = addValue('flight-values', null, 'Above ground', () => or(shownHeight, metres))
  .parentElement.nextElementSibling;
addTrend(aboveGround.parentElement, aboveGround, () => shownHeight, { minSpan: 20 });
// Where a vertical speed stands on a fixed scale of 0 to 100, with 0 m/s at 50. Tighter towards the ends,
// as on an aircraft's instrument, so a landing's small rates have the most room. The recordings' fastest
// descents were near 90 m/s.
const VSI_TOP = 100; // m/s
const vsiAt = (rate) => 50 + 50 * Math.sign(rate) * Math.sqrt(Math.min(1, Math.abs(rate) / VSI_TOP));
const verticalSpeed = addValue('flight-values', null, 'Vertical speed',
  (f) => or(f.ship?.vertical_speed_ms, (v) => `${one(v)} m/s`), () => (ground.sink ? 'warning' : ''))
  .parentElement.nextElementSibling;
addTrend(verticalSpeed.parentElement, verticalSpeed, (f) => f.ship?.vertical_speed_ms, { zero: true, at: vsiAt });
verticalSpeed.classList.add('steady'); // Or the line beside it would stretch as the digits change.
addValue('flight-values', null, 'G-force (peak)',
  (f) => or(f.ship?.g_force, (v) => `${one(v)} (${or(f.ship.g_peak, one)})`));

// Near the ground, below the speed: the height in larger type beside a scale with the last minute on it.
addValue('low-values', null, 'Vertical', (f) => or(f.ship?.vertical_speed_ms, (v) => `${one(v)} m/s`), () => (ground.sink ? 'warning' : ''));
addValue('low-values', null, 'Altitude', (f) => or(f.ship?.altitude_m, metres));
addValue('low-values', null, 'G (peak)', (f) => or(f.ship?.g_force, (v) => `${one(v)} (${or(f.ship.g_peak, one)})`));
{
  const scale = $('low-scale');
  const line = scale.querySelector('.line');
  const area = scale.querySelector('.area');
  const mark = scale.querySelector('.mark');
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((part) => {
    const tick = element('b', scale);
    tick.style.bottom = `${part * 100}%`;
    return [element('span', tick), part];
  });
  const vsi = $('low-vsi');
  const vsiRate = vsi.querySelector('.rate');
  const vsiMark = vsi.querySelector('.mark');
  for (const rate of [100, 25, 5, 0, -5, -25, -100]) {
    const tick = element('b', vsi);
    tick.style.bottom = `${vsiAt(rate)}%`;
    element('span', tick, whole(rate));
    if (!rate) tick.className = 'zero';
  }
  new ResizeObserver(([{ contentRect }]) => $('flight-views').style.setProperty('--views-height', `${contentRect.height}px`))
    .observe($('flight-views'));
  let heights = [];
  let next = 0;
  let drawnTop = 0;
  const at = (height) => Math.min(100, Math.max(0, (height / lowFlight.top) * 100));
  const draw = () => {
    drawnTop = lowFlight.top;
    const start = TREND_SAMPLES - heights.length;
    let d = '';
    let fill = '';
    let from = null; // Where the current run of readings began.
    const close = (k) => { if (from !== null) fill += `L${k} 100L${from} 100Z`; from = null; };
    heights.forEach((h, k) => {
      const x = start + k;
      if (h === null) { close(x - 1); return; }
      const point = `${from === null ? 'M' : 'L'}${x} ${(100 - at(h)).toFixed(1)}`;
      from ??= x;
      d += point;
      fill += point;
    });
    close(TREND_SAMPLES - 1);
    line.setAttribute('d', d);
    area.setAttribute('d', fill);
  };
  watchers.push((frame) => {
    const now = performance.now();
    if (now < next) return;
    next = now + TREND_EVERY_MS;
    const height = jumping(frame) ? null : shownHeight;
    heights.push(Number.isFinite(height) ? height : null);
    if (heights.length > TREND_SAMPLES) heights.shift();
    if (lowFlight.low && !document.hidden) draw();
  });
  updaters.push((f) => {
    const { low, top, seconds, level } = lowFlight;
    setData($('flight-views'), 'show', low ? 'low' : 'cruise');
    if (!low) return;
    const height = shownHeight;
    setReading($('low-height'), whole(height));
    setText($('low-time'), f.ship.landed ? 'Landed' : seconds === null ? '' : `Ground in ${Math.ceil(seconds)} s`);
    setData($('flight-views'), 'close', level || (ground.sink ? 'amber' : ''));
    for (const [label, part] of ticks) setReading(label, whole(top * part));
    if (drawnTop !== top) draw();
    mark.style.bottom = `${at(height)}%`;
    const climb = f.ship.vertical_speed_ms;
    const known = Number.isFinite(climb);
    setHidden(vsiMark, !known);
    setHidden(vsiRate, !known);
    if (known) {
      const end = vsiAt(climb);
      vsiMark.style.bottom = `${end}%`;
      vsiRate.style.bottom = `${Math.min(50, end)}%`;
      vsiRate.style.height = `${Math.abs(end - 50)}%`;
    }
  });
}
// Ground call-outs and the gear-up and sink-rate warnings (callouts.js), worked out once a frame
// before anything is drawn. A called height lights up the "Above ground" value for a moment.
let watchGround = groundWatch();
let watchLow = lowFlightWatch();
let watchHeight = heightWatch();
let lowFlight = { low: false, top: 1000, rate: 0, seconds: null, level: '' };
let ground = { call: null, gear: false, sink: false };
const CALLOUT_FLASH_MS = 1500;
let calloutTimer;
function watchTheGround(frame, waiting) {
  const now = performance.now();
  const ship = waiting ? null : frame.ship ?? null;
  ground = watchGround(ship, now);
  shownHeight = watchHeight(ship, now, frame.speed_ms);
  lowFlight = watchLow(jumping(frame) ? null : ship, now, shownHeight);
  if (ground.call) {
    clearTimeout(calloutTimer);
    for (const node of [aboveGround, $('low-height')]) setData(node, 'callout', ground.call);
    calloutTimer = setTimeout(() => {
      for (const node of [aboveGround, $('low-height')]) setData(node, 'callout', '');
    }, CALLOUT_FLASH_MS);
    playCallout(ground.call);
  }
  soundWarnings(ground, now);
}

// ---- Saving. Every save goes through store(): a full storage throws, and that must never stop a
// frame from being drawn or a timer from finishing. The console hears of it once; the player gets
// one toast, shown again at each failed save.
let storeFailed = false;
function store(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (error) {
    if (!storeFailed) console.warn(`Could not save ${key}:`, error);
    storeFailed = true;
    toast('storage', "Could not save: the deck's storage is full", 'danger', 15000);
    return false;
  }
}

// ---- Settings (the Settings window; sound has its own key below) ----
const SETTINGS_KEY = 'settings';
// Colour themes and alert colours, as in style.css. "Change with my ship" picks a theme by the
// maker code that starts the ship's class name (MISC_Hull_C); the matches are approximate.
const THEMES = ['blue', 'yellow', 'green', 'amber', 'teal', 'contrast', 'dark', 'vivid'];
const ALERT_COLOURS = ['standard', 'redgreen', 'blueyellow'];
const MAKER_THEMES = { ANVL: 'green', DRAK: 'amber', MISC: 'yellow', ARGO: 'yellow', AEGS: 'teal', RSI: 'blue', ORIG: 'blue', CRUS: 'blue' };
const SETTING_DEFAULTS = {
  autoConnect: false, gameLine: true, redAlert: true, fightScreen: true, hitFlash: true, fleetyards: false, wiki: false, nextStop: true, releaseCheck: false, showlocation: false, screenPosition: false, screenSignature: false, speedUnit: 'ms',
  theme: 'blue', alertColours: 'standard', themeFollowsShip: false, themeKeepsShip: false, tintOwnBackgrounds: false,
};
const SETTING_CHOICES = { speedUnit: Object.keys(SPEED_UNITS), theme: THEMES, alertColours: ALERT_COLOURS };
const settingValid = (key, value) => (SETTING_CHOICES[key] ? SETTING_CHOICES[key].includes(value) : typeof value === 'boolean');
let settings = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY)) ?? {};
    return Object.fromEntries(Object.entries(SETTING_DEFAULTS)
      .map(([key, value]) => [key, settingValid(key, saved[key]) ? saved[key] : value]));
  } catch {
    return { ...SETTING_DEFAULTS };
  }
})();
function setSetting(key, value) {
  settings = { ...settings, [key]: value };
  store(SETTINGS_KEY, JSON.stringify(settings));
}
// The colours on <html>, and the backgrounds in them (pictures.js). A change from boarding fades in
// (theme-fade in style.css); a change in Settings shows at once, as the preview.
let shipMaker = null; // The maker code of the ship the player is in, or null.
let lastShipMaker = null; // The maker code of the last ship the player was in, kept on foot and in EVA.
let themeFade;
function applyColours(fromShip = false) {
  const root = document.documentElement;
  // "Keep them on foot and in EVA": out of a ship, the last ship's colours stay until the next ship.
  const maker = shipMaker ?? (settings.themeKeepsShip ? lastShipMaker : null);
  const theme = (settings.themeFollowsShip && MAKER_THEMES[maker]) || settings.theme;
  if (root.dataset.alerts !== settings.alertColours) root.dataset.alerts = settings.alertColours;
  if (root.dataset.theme !== theme) {
    const fade = fromShip && root.dataset.theme && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (fade) {
      root.classList.add('theme-fade');
      clearTimeout(themeFade);
      themeFade = setTimeout(() => root.classList.remove('theme-fade'), 900);
    }
    root.dataset.theme = theme;
  }
  tintScenes(settings.tintOwnBackgrounds);
}
applyColours();

// Red alert (callouts.js): the whole window glows red while it is up, and pulses while hits land.
// It sounds once, when it goes up, and a new missile sounds once; the glow keeps going.
let watchCombat = combatWatch();
let combat = { red: false, underFire: false, missile: false };
// The spoken damage report waits this long after the first hit: in the author's recorded fight the
// shields showed a hit 1.3 to 2.4 s after the HIT light.
const DAMAGE_REPORT_MS = 2500;
let latest = null; // The newest frame, for the damage report.
let beforeFire = null; // The last frame before hits began, to measure the damage against.
let reportTimer;
function watchTheFight(frame, waiting) {
  const now = performance.now();
  combat = watchCombat(waiting ? null : frame.ship ?? undefined, now);
  latest = waiting ? null : frame;
  flashHits(waiting ? null : frame);
  noteFight(frame, waiting); // The incident log keeps red alerts even with the alert turned off.
  if (!combat.underFire) beforeFire = latest;
  if (!settings.redAlert) {
    setData(document.body, 'combat', '');
    return;
  }
  if (combat.newMissile) playMissile();
  else if (combat.raised) {
    playRedAlert();
    const base = beforeFire;
    clearTimeout(reportTimer);
    reportTimer = setTimeout(() => { if (combat.red && latest) sayDamage(base, latest); }, DAMAGE_REPORT_MS);
  }
  setData(document.body, 'combat', combat.underFire ? 'fire' : combat.red ? 'red' : '');
}
// A hit flashes the ship picture: each time the HIT light comes on. On foot and in EVA the game
// sends no hit light, so a sudden fall in health flashes the player picture instead.
const SUDDEN_HEALTH_DROP = 2; // Percentage points in one frame; hunger and thirst take far less.
let hitWasLit = false;
let lastHealth = null;
function flash(picture) {
  picture.classList.remove('hit');
  void picture.getBoundingClientRect(); // Restarts the animation if it is still running.
  picture.classList.add('hit');
}
for (const id of ['shield-map', 'figure']) $(id).addEventListener('animationend', () => $(id).classList.remove('hit'));
function flashHits(frame) {
  const state = frame?.ship?.conditions?.hit;
  const lit = state === 'minor' || state === 'major';
  const health = frame?.health ?? null;
  if (settings.hitFlash && frame) {
    if (lit && !hitWasLit) flash($('shield-map'));
    if (health != null && lastHealth != null && lastHealth - health >= SUDDEN_HEALTH_DROP) flash($('figure'));
  }
  hitWasLit = lit;
  lastHealth = health;
}
// The face that lost the most shield, and the hull if it lost any, against the frame before.
const SHIELD_FACES = ['Forward', 'Aft', 'Port', 'Starboard'];
function damageWords(before, now) {
  const words = [];
  const drops = now.shields.map((v, i) => (v == null || before?.shields[i] == null ? 0 : before.shields[i] - v));
  const worst = drops.indexOf(Math.max(...drops));
  if (drops[worst] >= 2) {
    const name = now.shields.filter((v) => v != null).length === 4 ? `${SHIELD_FACES[worst]} shield` : 'Shield';
    words.push(`${name} ${now.shields[worst]} percent`);
  }
  if (before?.ship?.health != null && now.ship?.health != null && now.ship.health < before.ship.health) {
    words.push(`Hull ${now.ship.health} percent`);
  }
  return words;
}
updaters.push((f) => {
  setText($('phase'), f.ship?.phase ?? '');
  setData($('phase'), 'level', ground.gear ? 'warning' : '');
  const density = f.ship?.air_density == null ? '' : `Air density ${two(f.ship.air_density)} kg/m³`;
  if ($('phase').title !== density) $('phase').title = density;
  const heading = f.ship?.heading ?? null;
  const degrees = heading === null ? NO_DATA : `${Math.round(heading) % 360}°`;
  if ($('heading').textContent !== degrees) {
    setReading($('heading'), degrees);
    $('compass').setAttribute('aria-label', heading === null ? 'Heading, no reading' : `Heading ${degrees}`);
  }
  $('compass').classList.toggle('off', heading === null);
  $('compass-card').setAttribute('transform', `rotate(${(-(heading ?? 0)).toFixed(1)} 50 50)`);
});

// Quantum fuel drains in bursts while jumping, so only its refuelling gets a time.
addBar('supply-bars', 'fuel', 'Hydrogen fuel', (f) => f.hydro_fuel, fuelLevel, { ticks: [30, 15], eta: 'both' });
addBar('supply-bars', 'quantum', 'Quantum fuel', (f) => f.qt_fuel, fuelLevel, { ticks: [30, 15], eta: 'fill' });
const boostName = addBar('supply-bars', 'boost', 'Boost', (f) => f.ship?.boost?.reserves, () => '');
updaters.push((f) => {
  const boost = f.ship?.boost;
  setText(boostName, boost?.critical ? 'Boost, critical' : boost?.engaged ? 'Boost, engaged' : 'Boost');
  setData(boostName.parentElement, 'level', boost?.critical ? 'danger' : '');
});

// The pilot's vitals while seated: each chip fills from the bottom with its level, coloured by
// its alert level, and shows an icon only (the name is its tooltip), as five labels do not fit.
function addVitalChip(iconName, label, read) {
  const name = addValue('pilot-values', iconName, label, (f) => or(read(f), percent), leveled(read, vitalLevel));
  const chip = name.closest('div');
  chip.classList.add('level-fill');
  chip.title = label;
  let shown;
  updaters.push((f) => {
    const value = read(f) ?? null;
    if (value === shown) return;
    shown = value;
    chip.style.setProperty('--level-fill', value === null ? 0 : value / 100); // Not --fill: that is the theme's fill colour.
  });
}
addVitalChip('heart', 'Health', (f) => f.health);
addVitalChip('oxygen', 'Oxygen', (f) => f.oxygen);
addVitalChip('food', 'Food', (f) => f.hunger);
addVitalChip('drop', 'Water', (f) => f.thirst);
addValue('pilot-values', 'pulse', 'Pulse', (f) => or(f.heart_rate, whole)).closest('div').title = 'Pulse';

const hideWithout = (id, read) => updaters.push((f) => $(id).classList.toggle('empty', !read(f)));
hideWithout('gear', (f) => f.ship?.gear);
updaters.push((f) => {
  setText($('gear').querySelector('output'), f.ship?.gear ?? NO_DATA);
  setData($('gear'), 'gear', f.ship?.gear ?? '');
});

const quantum = (f) => f.ship?.quantum;
hideWithout('weapon-panel', (f) => f.weapons);
hideWithout('systems-panel', (f) => f.ship?.power || f.ship?.conditions);
// The game names the target only while it aligns or travels, and sends the arrival time only while
// it travels. It calls the drive idle, our "Ready", while that spools and calibrates.
const underWay = (f) => ['Aligning', 'Traveling'].includes(quantum(f)?.state);

// Moments of a jump, as the author's recordings show them. Straight after each arrival the
// drive says idle with spool and calibration full for up to 0.6 s before its cooldown starts, so
// "ready" waits ARRIVAL_MS after a jump. The arrival time is right to 0.2 s. How long a cooldown
// lasts cannot be predicted, so the deck counts up, and does not announce the end of a short one.
const ARRIVAL_MS = 1500;
const ANNOUNCED_COOLDOWN_MS = 2500;
const newJump = () => ({
  seen: false, state: null, ready: false, arrived: -Infinity, cooling: null, firstEta: null, eta: null,
  alert: null, countdown: false,
});
let jump = newJump();
// Jump alerts stay in the quantum panel, in its title row, for ALERT_MS. "Ready to
// jump" has none: the Drive row glows instead.
const ALERT_MS = 8000;
const announce = (text, level = '') => { jump.alert = [text, level, performance.now()]; };
function trackJump(f) {
  const q = quantum(f);
  if (!q) { jump = newJump(); return; } // A new ship starts fresh, without announcements.
  const now = performance.now();
  const { seen, state: was } = jump; // The first frame only sets the starting point.
  if (was === 'Traveling' && q.state !== 'Traveling') jump.arrived = now;

  const ready = q.state === 'Ready' && q.spool === 100 && q.calibration === 100
    && now - jump.arrived >= ARRIVAL_MS;
  jump.ready = ready;

  if (q.state === 'Traveling') {
    if (was !== 'Traveling') jump.firstEta = q.eta_seconds ?? null;
    const eta = q.eta_seconds;
    if (seen && jump.firstEta > 12 && jump.eta > 10 && eta != null && eta <= 10) jump.countdown = true;
    // From 10 s out, the alert counts down with the game's arrival time until the ship arrives.
    if (jump.countdown && eta != null) announce(`Arriving in ${Math.max(0, Math.ceil(eta))} s`);
    if (eta != null) jump.eta = eta;
  } else {
    jump.firstEta = jump.eta = null;
    if (jump.countdown) jump.alert = null; // Arrived: the Drive row says so.
    jump.countdown = false;
  }

  if (q.state === 'Cooling down') {
    if (was !== 'Cooling down') jump.cooling = seen ? now : NaN; // NaN: it began before we saw it.
  } else {
    if (was === 'Cooling down' && now - jump.cooling >= ANNOUNCED_COOLDOWN_MS) announce('Drive ready', 'good'); // The panel title already says quantum.
    jump.cooling = null;
  }
  jump.state = q.state;
  jump.seen = true;
}
watchers.push(trackJump);

const driveState = ({ state, spool, calibration }) => {
  if (state === 'Cooling down') {
    return Number.isNaN(jump.cooling) ? state : `${state} ${duration((performance.now() - jump.cooling) / 1000)}`;
  }
  if (state !== 'Ready') return state;
  if (jump.ready) return 'Ready to jump';
  if (performance.now() - jump.arrived < ARRIVAL_MS) return 'Arrived';
  if (spool < 100) return spool > 0 ? 'Spooling' : 'Idle';
  if (calibration === 0) return 'Ready';
  return calibration < 100 ? 'Calibrating' : 'Calibrated';
};

// A thin line under the destination fills as the jump goes, by time: distance is not even.
updaters.push((f) => {
  const q = quantum(f);
  const share = q?.state === 'Traveling' && jump.firstEta > 0 && q.eta_seconds != null
    ? Math.min(1, Math.max(0, 1 - q.eta_seconds / jump.firstEta)) : null;
  setData($('jump-values'), 'progress', share === null ? '' : 'on');
  const value = share === null ? '' : share.toFixed(3);
  const style = $('jump-values').style;
  if (style.getPropertyValue('--progress') !== value) style.setProperty('--progress', value);
});
addValue('jump-values', null, 'Destination',
  (f) => quantum(f)?.destination ?? (underWay(f) ? 'Not sent by the game' : 'Sent when the jump starts'),
  (f) => (quantum(f)?.destination ? '' : 'off'));
addValue('jump-values', null, 'Arrival in', (f) => or(quantum(f)?.eta_seconds, duration),
  (f) => (quantum(f)?.eta_seconds == null ? 'off' : ''));
addValue('quantum-values', null, 'Drive', (f) => quantum(f) && driveState(quantum(f)),
  () => (jump.ready ? 'good' : ''));
addValue('quantum-values', null, 'Distance left', (f) => or(quantum(f)?.remaining_m, metres));
addValue('quantum-values', null, 'Spool', (f) => or(quantum(f)?.spool, percent));
addValue('quantum-values', null, 'Calibration', (f) => or(quantum(f)?.calibration, percent));

const onOff = (v) => (v ? 'On' : 'Off');
/**
 * A setting that is on or off, as a light: filled when on, a ring when off, half filled while it
 * changes (VTOL, a transformation), dashed while the game sends nothing. The words are said to
 * screen readers and shown on hover, so the light is never colour or shape alone. `words` turns
 * a true or false into them. A light with `hideEmpty` is left out while the game sends nothing.
 * `name` is what the words are said of, if the label already says what a lit light means
 * ("Doors open" is said as "Doors: closed").
 */
function addLight(parentId, label, read, { words = onOff, hideEmpty = false, name = label } = {}) {
  const row = element('li', $(parentId));
  element('i', row).className = 'lamp';
  element('span', row, label).ariaHidden = 'true';
  const said = element('span', row);
  said.className = 'visually-hidden';
  updaters.push((f) => {
    const value = read(f);
    if (hideEmpty) setHidden(row, value == null);
    const text = value == null ? 'no reading' : typeof value === 'string' ? value : words(value);
    setData(row, 'light', value == null ? '' : value === true || value === 'On' ? 'on'
      : value === false || value === 'Off' ? 'off' : 'changing');
    setText(said, `${name}: ${text}`);
    if (row.title !== `${name}: ${text}`) row.title = `${name}: ${text}`;
  });
}
for (const [key, label, words] of [
  ['coupled', 'Coupled', (v) => (v ? 'Coupled' : 'Decoupled')], ['cruise', 'Cruise'],
  ['g_safe', 'G-safe'], ['speed_limiter', 'Speed limiter'],
  ['gravity_compensation', 'Gravity comp.'], ['proximity_assist', 'Proximity'],
  ['stability', 'Stability'], ['esp', 'ESP'],
]) addLight('assist-values', label, (f) => f.ship?.assists?.[key], { words });
const shipValue = (key) => (f) => f.ship?.assists?.[key] ?? f.ship?.[key];
for (const [key, label] of [
  ['ifcs_core', 'IFCS core'], ['wind_compensation', 'Wind comp.'],
  ['command_behaviour', 'Control surfaces'], ['proximity_assist_landing', 'Landing assist'],
  ['vtol', 'VTOL'], ['transformation', 'Transform'],
]) addLight('assist-values', label, shipValue(key), { hideEmpty: true });
// Under the ship: its master mode as a badge, and the switches as lights. None of them is a fault,
// so none is amber.
updaters.push((f) => {
  const mode = f.ship?.master_mode;
  setHidden($('master-mode'), !mode);
  setText($('master-mode'), !mode ? '' : f.ship.mode_spooling ? `${mode} · spooling` : mode);
});
addLight('ship-values', 'Doors open', (f) => or(f.ship?.doors, (v) => v === 'Open'),
  { words: (v) => (v ? 'open' : 'closed'), name: 'Doors' });
addLight('ship-values', 'Locked', (f) => f.ship?.doors_locked,
  { words: (v) => (v ? 'locked' : 'unlocked'), name: 'Door locks' });
addLight('ship-values', 'Lights', (f) => f.ship?.lights);
addLight('ship-values', 'Night vision', (f) => f.ship?.night_vision, { hideEmpty: true });
// How the guns aim, with the weapons in every mode.
for (const [key, label, words] of [
  ['gimbals_locked', 'Gimbals locked', (v) => (v ? 'Locked' : 'Free')], ['staggered_fire', 'Staggered fire'],
  ['lag_pips', 'Lag pips', (v) => (v ? 'Lag' : 'Lead')],
  ['single_pip', 'Group pip', (v) => (v ? 'One for the group' : 'One for each weapon')],
  ['precision_lines', 'Precision lines'],
]) addLight('aiming-values', label, (f) => f.weapons?.aiming?.[key], { words, hideEmpty: true });

// The panel under the ship follows the operator mode, like the game. NAV and SCM each have three
// modes. Any other mode, such as mining, gets a tab while it is on, in either of them. The game does
// not say whether a ship has missiles, so SCM always has that tab.
const OPERATOR_MODES = {
  quantum: ['QT', 'Quantum travel', 'v_set_quantum_mode'],
  guns: ['GUN', 'Guns', 'v_set_guns_mode'],
  missiles: ['MSL', 'Missiles', null], // The game has no action for it, only the two that cycle.
  flight: ['FLT', 'Flight', 'v_set_flight_mode'],
  scan: ['SCAN', 'Scanning', 'v_set_scan_mode'],
  turret: ['TURRET', 'Turret', null],
  mining: ['MINE', 'Mining', 'v_set_mining_mode'],
  salvage: ['SALV', 'Salvage', 'v_set_salvage_mode'],
  refuel: ['REFUEL', 'Refuelling', 'v_set_refuel_mode'],
};
const MASTER_TABS = {
  NAV: ['quantum', 'flight', 'scan'], SCM: ['guns', 'missiles', 'scan'], Stealth: ['guns', 'missiles', 'scan'],
};
const isTab = (f, mode) => mode === f.operator_mode
  || (MASTER_TABS[f.ship?.master_mode] ?? []).includes(mode);
function modeView(f) {
  if (underWay(f)) return 'quantum'; // The arrival time matters most during a jump.
  const mode = f.operator_mode;
  if (mode === 'turret') return 'guns';
  if (mode === 'quantum' || !mode) return quantum(f) ? 'quantum' : 'flight';
  return mode === 'refuel' ? 'flight' : mode;
}
function addCycleButton(label, title, action) {
  const button = element('button', $('mode-tabs'), label);
  button.type = 'button';
  button.className = 'cycle';
  button.title = title;
  button.setAttribute('aria-label', title);
  button.disabled = true; // Until the game offers the action.
  button.addEventListener('click', () => trigger({ action_name: action }));
  return [button, action];
}
const previousMode = addCycleButton('‹', 'Previous mode', 'v_operator_mode_cycle_back');
const modeTabs = Object.entries(OPERATOR_MODES).map(([mode, [label, title, action]]) => {
  const tab = element('button', $('mode-tabs'), label);
  tab.type = 'button';
  // These switch the game's mode; the panel below follows the game.
  tab.title = action ? `Switch the game to ${title.toLowerCase()} mode` : `${title} mode: switch to it with ‹ and ›`;
  tab.setAttribute('aria-label', `${title} mode`);
  tab.disabled = true; // Until the game offers the action.
  if (action) tab.addEventListener('click', () => trigger({ action_name: action }));
  updaters.push((f) => {
    const hidden = !isTab(f, mode);
    if (tab.hidden !== hidden) tab.hidden = hidden;
    const pressed = String(f.operator_mode === mode);
    if (tab.getAttribute('aria-pressed') !== pressed) tab.setAttribute('aria-pressed', pressed);
  });
  return [tab, action];
});
modeTabs.push(previousMode, addCycleButton('›', 'Next mode', 'v_operator_mode_cycle_forward'));
hideWithout('mode-panel', (f) => f.operator_mode || quantum(f) || f.ship?.assists);
let shownView;
updaters.push((f) => {
  const view = modeView(f);
  if (view === shownView) return;
  shownView = view;
  setText($('mode-title'), OPERATOR_MODES[view][1]);
  for (const node of document.querySelectorAll('[data-view]')) node.hidden = node.dataset.view !== view;
});
// The flight assists, in every mode. During a jump they do nothing, so the jump readings get the
// panel; before it, in the quantum mode, those readings shorten to make room for them.
updaters.push((f) => {
  const hidden = !f.ship?.assists || underWay(f);
  setHidden($('assist-values'), hidden);
  setData($('quantum-panel'), 'compact', shownView === 'quantum' && !hidden ? 'on' : '');
});
updaters.push(() => {
  const [text, level, at] = jump.alert ?? ['', '', -Infinity];
  const shown = shownView === 'quantum' && performance.now() - at <= ALERT_MS;
  if ($('qt-alert').hidden !== !shown) $('qt-alert').hidden = !shown;
  setText($('qt-alert'), shown ? text : '');
  if ($('qt-alert').title !== text) $('qt-alert').title = text; // All of it, if a narrow window cuts it short.
  setData($('qt-alert'), 'level', level);
});

// Each system joins its power switch and its warning light, if the game sends them.
// The lights also come on without damage, for example while shields charge, so they are not called faults.
// Both lights are amber: the major one stands out more, but red is for a broken or critical state.
const CONDITIONS = {
  ok: ['Normal', ''], off: ['Off', 'off'], minor: ['Caution', 'warning'], major: ['Warning', 'serious'],
};
const SYSTEMS = [
  ['power', 'Power plant', 'powerplants', 'power'],
  ['engine', 'Engines', 'engines', 'thrusters'],
  ['shield', 'Shield generators', 'shield_generators', 'shields'],
  ['shield', 'Shield emitters', 'shield_emitters', null],
  ['weapon', 'Weapon systems', 'weapons', 'weapons'],
  ['cooler', 'Coolers', 'coolers', 'cooling'],
  ['quantum', 'Quantum drive', null, 'quantum'],
  ['radar', 'Radar', 'sensors', 'radar'],
  ['air', 'Life support', 'life_support', null],
  ['gravity', 'Gravity', 'gravity_generators', null],
];
function systemState(frame, powerKey, conditionKey) {
  const { ship, weapons } = frame;
  const condition = ship?.conditions?.[conditionKey];
  const on = ship?.power?.[powerKey];
  // Recorded in the game: an undamaged ship gets the major thruster light during quantum travel,
  // and for about 0.3 seconds after it.
  if (conditionKey === 'thrusters') {
    if (jumping(frame)) return ['Quantum travel', 'off'];
    if (performance.now() - lastJump < 1000) return on === false ? CONDITIONS.off : ['On', ''];
  }
  // Recorded in the game: the minor weapon light stays on while every weapon reports ready. In the
  // flight and scan modes, weapons with power report that they are not ready, which is normal.
  if (conditionKey === 'weapons' && condition === 'minor' && weapons?.list.length) {
    if (weapons.list.every((w) => w.ready)) return ['Ready', ''];
    if (frame.operator_mode !== 'guns' && weapons.list.every((w) => w.powered)) return ['On', ''];
  }
  if (condition === 'minor' || condition === 'major') return CONDITIONS[condition];
  if (on === false) return CONDITIONS.off;
  // The power switch wins over an unlit light: the C2 reports its coolers as on with the light off.
  if (condition && !(condition === 'off' && on)) return CONDITIONS[condition];
  return on == null ? null : ['On', ''];
}
for (const [iconName, label, powerKey, conditionKey] of SYSTEMS) {
  const row = element('li', $('systems'));
  row.append(icon(iconName));
  element('span', row, label);
  const state = element('span', row);
  updaters.push((f) => {
    const found = systemState(f, powerKey, conditionKey);
    row.classList.toggle('empty', !found);
    if (!found) return;
    setText(state, found[0]);
    setData(row, 'level', found[1]);
  });
}
updaters.push((f) => {
  const levels = SYSTEMS.map(([, , power, condition]) => systemState(f, power, condition)?.[1]);
  const lit = levels.filter((level) => level === 'warning' || level === 'serious').length;
  setText($('issues'), lit === 0 ? '' : lit === 1 ? '1 warning light' : `${lit} warning lights`);
  setData($('issues'), 'level', levels.includes('serious') ? 'serious' : 'warning');
});

for (const [key, label] of [['missile', 'Missile warning'], ['hit', 'Incoming hit'], ['proximity', 'Proximity']]) {
  const item = element('li', $('alerts'));
  item.hidden = true; // Until lit; a screen reader is told each time one comes on.
  item.append(icon(key));
  element('span', item, label);
  updaters.push((f) => {
    const condition = f.ship?.conditions?.[key];
    const hidden = condition !== 'minor' && condition !== 'major';
    if (item.hidden && !hidden) tellScreenReader(label);
    setHidden(item, hidden);
    setData(item, 'level', condition === 'minor' ? 'warning' : 'danger');
  });
}

// The right column's lower panel: the weapons, which work in most modes. (Versions before 0.2.2 kept
// a Weapons or Assists choice here.)
localStorage.removeItem('right-panel');
updaters.push((f) => setText($('weapon-group'), f.weapons?.group ?? ''));
addValue('weapon-values', 'weapon', 'Ready', (f) => or(f.weapons?.list,
  (list) => `${list.filter((w) => w.ready).length} of ${list.length}`));
addValue('weapon-values', 'boost', 'Decoys', (f) => or(f.weapons?.decoys, whole),
  (f) => (f.weapons?.decoys === 0 ? 'serious' : ''));
addValue('weapon-values', 'air', 'Noise', (f) => or(f.weapons?.noise, whole),
  (f) => (f.weapons?.noise === 0 ? 'serious' : ''));
const turretVision = addValue('weapon-values', 'light', 'Night vision', (f) => or(f.turret_night_vision, onOff));
updaters.push((f) => turretVision.closest('div').classList.toggle('empty', f.turret_night_vision == null));
// The game can send an internal name, such as BEHR_LaserCannon_S5_100000000005: the maker's code,
// the kind and the size. It is shown size first, "S5 Laser Cannon", with the maker on hover.
const WEAPON_MAKERS = {
  AMRS: 'Amon & Reese', APAR: 'Apocalypse Arms', BEHR: 'Behring', ESPR: 'Esperia',
  GATS: 'Gallenson Tactical Systems', HRST: 'Hurston Dynamics', JOKR: 'Joker Engineering',
  KLWE: 'Klaus & Werner', MXOX: 'MaxOx', PRAR: 'Preacher Armaments',
}; // Any other maker shows as its code.
function weaponName(name) {
  const parts = name.replace(/_\d{6,}$/, '').split('_').filter(Boolean);
  if (parts.length < 2 || name.includes(' ')) return { text: name.replaceAll('_', ' '), maker: '' };
  const code = parts.length > 2 && /^[A-Z]{4}$/i.test(parts[0]) ? parts.shift().toUpperCase() : '';
  const size = parts.findIndex((part) => /^S\d{1,2}$/i.test(part));
  const sized = size < 0 ? '' : parts.splice(size, 1)[0].toUpperCase();
  const words = parts.map((part) => part.replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/^[a-z]/, (c) => c.toUpperCase()));
  return { text: [sized, ...words].filter(Boolean).join(' '), maker: WEAPON_MAKERS[code] ?? code };
}
// A weapon that is not ready matters while the guns are up; in other modes it is only quiet.
let shownWeapons;
updaters.push((f) => {
  const list = f.weapons?.list ?? [];
  const gunsUp = f.operator_mode === 'guns';
  const key = JSON.stringify([gunsUp, list]);
  if (key === shownWeapons) return;
  shownWeapons = key;
  $('weapon-list').replaceChildren();
  for (const weapon of list) {
    const row = element('li', $('weapon-list'));
    row.append(icon('weapon'));
    const { text, maker } = weaponName(weapon.name);
    element('span', row, text).title = [maker, weapon.name].filter(Boolean).join(' · ');
    element('span', row, weapon.ready ? 'Ready' : weapon.powered ? 'Not ready' : 'No power');
    row.dataset.level = weapon.ready ? '' : gunsUp && weapon.powered ? 'warning' : 'off';
  }
  countHiddenWeapons();
});
// Each weapon keeps its own row, as each has its own state; past the panel the list scrolls, and
// a line under it says how many are below.
function countHiddenWeapons() {
  const list = $('weapon-list');
  if (list.clientHeight === 0) return; // Hidden: counted again when shown.
  const bottom = list.getBoundingClientRect().bottom;
  const below = [...list.children].filter((row) => { const r = row.getBoundingClientRect(); return (r.top + r.bottom) / 2 > bottom; }).length;
  setText($('weapon-more'), below === 0 ? '' : `${below} more below ↓`);
  setHidden($('weapon-more'), below === 0);
}
$('weapon-list').addEventListener('scroll', countHiddenWeapons, { passive: true });
new ResizeObserver(countHiddenWeapons).observe($('weapon-list')); // Also when the tab shows it.

// ---- Pictures ----

const svgElement = (tag, parent, attributes, text) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text) node.textContent = text;
  parent.append(node);
  return node;
};

/** A drawing that can change with the frame and takes the colour of a health value. */
function addPicture(svg, scale, pick, read) {
  svgElement('circle', svg, { class: 'fade', r: 108 });
  const craft = svgElement('g', svg, { class: 'craft', transform: `scale(${scale})` });
  let shown;
  updaters.push((f) => {
    const drawing = pick(f);
    if (drawing !== shown) {
      shown = drawing;
      craft.innerHTML = drawing;
    }
    setData(craft, 'level', leveled(read, vitalLevel)(f));
  });
}
addPicture($('figure'), 1, (f) => FIGURES[f.context] ?? FIGURES.OnFoot, (f) => f.health);
// A ship's own picture from the player's art folder comes first, then the picture for its kind.
addPicture($('shield-map'), 0.88, (f) => shipPicture(f.ship?.class_name, f.ship?.name) ?? VEHICLES[f.ship?.kind] ?? VEHICLES.spaceship, (f) => f.ship?.health);

/** Changes `seen` at once, and `said`, which only a screen reader gets, every 10 s at most. `urgent` text is said at once. */
function nowAndThen(seen, said) {
  said.className = 'visually-hidden';
  let last = -Infinity;
  return (text, urgent = false) => {
    setText(seen, text);
    if (text && !urgent && performance.now() - last < 10_000) return;
    last = text ? performance.now() : -Infinity;
    setText(said, text);
  };
}
// A large model takes a while to draw. From the first second on, the ship view says what is going on,
// under the deck's own drawing, which shows until the picture is there. A failure shows for a while.
const SHIP_MODEL_AFTER_MS = 1000;
const SHIP_MODEL_FAILED_MS = 20_000;
let shipInView = null;
const changeShipModel = nowAndThen(...$('ship-model').children);
let shipModelTimer;
function drawShipModel() {
  const model = shipInView && shipModelUnderWay(shipInView.class_name, shipInView.name, shipInView.kind);
  const now = performance.now();
  let text = '';
  if (model?.failed) {
    if (now - model.at < SHIP_MODEL_FAILED_MS) text = `${model.file} ${model.text}. See Settings\u00a0›\u00a0Art.`;
  } else if (model) {
    const early = SHIP_MODEL_AFTER_MS - (now - model.since);
    clearTimeout(shipModelTimer);
    if (early > 0) shipModelTimer = setTimeout(drawShipModel, early + 10);
    else text = `Ship picture: ${model.text}`;
  }
  changeShipModel(text, model?.failed);
}
updaters.push((f) => {
  shipInView = f.ship ?? null;
  drawShipModel();
});

const hull = $('hull').querySelector('output');
updaters.push((f) => {
  setReading(hull, or(f.ship?.health, percent));
  setData(hull, 'level', leveled((frame) => frame.ship?.health, vitalLevel)(f));
});

// Shield faces arrive as forward, aft, port, starboard.
{
  const [r, half] = [118, 38];
  const point = (degrees) => {
    const a = (degrees * Math.PI) / 180;
    return `${(r * Math.cos(a)).toFixed(1)} ${(r * Math.sin(a)).toFixed(1)}`;
  };
  const faces = [
    ['Fwd', -90, 0, -138, -38, 0], ['Aft', 90, 0, 140, -38, 0],
    ['Port', 180, -158, 9, 0, -19], ['Stbd', 0, 158, 9, 0, -19],
  ];
  faces.forEach(([name, angle, x, y, dx, dy], index) => {
    const group = svgElement('g', $('shield-map'), {});
    const d = `M ${point(angle - half)} A ${r} ${r} 0 0 1 ${point(angle + half)}`;
    svgElement('path', group, { d, class: 'base' });
    const face = svgElement('path', group, { d, class: 'face', pathLength: 100 });
    face.addEventListener('animationend', () => face.classList.remove('hit'));
    svgElement('text', group, { x: x + dx, y: y + dy, class: 'caption' }, name);
    const text = svgElement('text', group, { x, y });
    let shown;
    let glowAt = -Infinity;
    updaters.push((f) => {
      const value = f.shields[index];
      const off = f.ship?.power?.shield_generators === false; // Empty shields are normal then, as in NAV.
      setData(group, 'level', off ? 'off' : value === null ? '' : vitalLevel(value));
      if (value === shown) return;
      // A face that loses shield glows bright for a moment and fades back, unless the generators
      // are off (the faces drain then) or Flash on hits is off. At most once in 1.5 s, so under
      // steady fire the face still shows its warning or danger colour most of the time.
      const now = performance.now();
      if (settings.hitFlash && !off && value != null && shown != null && value < shown && now - glowAt >= 1500) {
        glowAt = now;
        face.classList.remove('hit');
        void face.getBoundingClientRect(); // Restarts the glow if it is still running.
        face.classList.add('hit');
      }
      shown = value;
      setReading(text, or(value, percent));
      // Each face fills outward from its middle; an empty face hides, as a round end would leave a dot.
      const filled = value ?? 0;
      face.setAttribute('stroke-dasharray', `${filled} 100`);
      face.setAttribute('stroke-dashoffset', `${-(100 - filled) / 2}`);
      face.style.visibility = filled > 0 ? '' : 'hidden';
    });
  });
}
// The shield map's name, for screen readers: each face and its level. It is rewritten only when a
// face moves SHIELD_LABEL_STEP points or changes level, so it is not a number that changes all the time.
const SHIELD_LABEL_STEP = 5;
{
  let said = null; // { off, values, levels } as the name says them
  updaters.push((f) => {
    const off = f.ship?.power?.shield_generators === false;
    const values = SHIELD_FACES.map((_, i) => f.shields[i] ?? null);
    const levels = values.map((v) => (v === null ? null : vitalLevel(v)));
    const moved = !said || off !== said.off || values.some((v, i) => levels[i] !== said.levels[i]
      || (v === null) !== (said.values[i] === null) || Math.abs(v - said.values[i]) >= SHIELD_LABEL_STEP);
    if (!moved) return;
    said = { off, values, levels };
    const faces = values.flatMap((v, i) => (v === null ? [] : [`${SHIELD_FACES[i].toLowerCase()} ${v}%${levels[i] ? ` (${levels[i]})` : ''}`]));
    const label = off ? 'Ship, shield generators off' : faces.length ? `Ship. Shields: ${faces.join(', ')}` : 'Ship, no shield readings';
    $('shield-map').setAttribute('aria-label', label);
  });
}

// Every critical reading, named in the header whichever panels show.
const lowestShield = (f) => {
  if (f.ship?.power?.shield_generators === false) return null; // Empty shields are normal then.
  const faces = f.shields.filter((v) => v != null);
  return faces.length ? Math.min(...faces) : null;
};
const CRITICAL = [
  ['Health', (f) => f.health, vitalLevel, percent],
  ['Oxygen', (f) => f.oxygen, vitalLevel, percent],
  ['Body temperature', (f) => f.body_temperature, bodyTemperatureLevel, (v) => `${one(v)} °C`],
  ['Radiation', (f) => env(f)?.radiation, radiationLevel, two],
  ['Hull', (f) => f.ship?.health, vitalLevel, percent],
  ['Shields', lowestShield, vitalLevel, percent],
  ['Hydrogen', (f) => f.hydro_fuel, fuelLevel, percent],
  ['Quantum fuel', (f) => f.qt_fuel, fuelLevel, percent],
];
// A death or revival counts once: the first counter seen after connecting is only noted.
const EVENT_MS = 8000;
let lifeSeen = null;
let event = null;
function noteEvents(frame) {
  const now = performance.now();
  if (lifeSeen === null) lifeSeen = frame.life_seq;
  const changed = frame.life_seq !== lifeSeen;
  noteLife(frame, changed);
  if (changed) {
    lifeSeen = frame.life_seq;
    event = frame.life === 'died' ? ['You died', 'danger', now] : ['Respawned', '', now];
  }
  if (frame.downed) event = ['You are downed', 'danger', now];
  if (event && now - event[2] > EVENT_MS) event = null;
}

// Notices from the game's own log (live) or made up (mock). They show as toasts in the action
// bar's title row, which holds no readings, so they never cover a value or a critical alert.
const TOAST_MS = 6000;
// The queue toast stays until "Hangar ready" replaces it; this is only in case that never comes.
const HANGAR_QUEUE_MS = 120000;
const HANGAR_READY_MS = 60000;
const FADE_MS = 600;
const TOASTS_MAX = 2;
const toasts = new Map(); // key -> [item, timer]
/**
 * Keeps the row to TOASTS_MAX notices. The least urgent goes first, then the oldest: red ones and
 * the hangar's stay longest. Crimes, lost ships and refinery jobs are kept in their own lists.
 */
function trimToasts() {
  const urgent = ([key, [item]]) => key === 'hangar' || item.dataset.level === 'danger';
  const shown = [...toasts].filter(([, [item]]) => !item.classList.contains('out'));
  while (shown.length > TOASTS_MAX) {
    const at = Math.max(0, shown.findIndex((entry) => !urgent(entry)));
    const [[key, [item, timer]]] = shown.splice(at, 1);
    clearTimeout(timer);
    item.remove();
    toasts.delete(key);
  }
}
function toast(key, text, level = '', ms = TOAST_MS) {
  const [old, timer] = toasts.get(key) ?? [];
  clearTimeout(timer);
  const item = old ?? element('li', $('toasts'));
  item.classList.remove('out');
  setText(item, text);
  item.title = text;
  setData(item, 'level', level);
  const fade = () => {
    item.classList.add('out');
    toasts.set(key, [item, setTimeout(() => { item.remove(); toasts.delete(key); }, FADE_MS)]);
  };
  toasts.set(key, [item, setTimeout(fade, ms)]);
  trimToasts();
}

// Finished refinery jobs stay listed, across reconnects and restarts, until dismissed. Only live
// ones are saved: mock data makes up a job every 30 s, and those must never join the real list.
const REFINERY_KEY = 'refinery-done';
const savedRefinery = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(REFINERY_KEY));
    // A bad time would make the clock below throw, and stop the whole page from starting.
    const valid = (job) => typeof job?.station === 'string' && Number.isFinite(job.at);
    return Array.isArray(saved) ? saved.filter(valid) : [];
  } catch {
    return [];
  }
};
let refinerySaved = true; // False on mock data or a replay.
let refinery = savedRefinery();
function useSavedRefinery(saved) {
  refinerySaved = saved;
  refinery = saved ? savedRefinery() : [];
  drawRefinery();
}
const clock = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
function drawRefinery() {
  $('refinery').hidden = refinery.length === 0;
  setText($('refinery-count'), String(refinery.length));
  const list = $('refinery-list');
  list.replaceChildren();
  refinery.forEach((job, index) => {
    const row = element('li', list);
    element('span', row, job.station);
    element('time', row, clock.format(job.at));
    const dismiss = element('button', row, 'Dismiss');
    dismiss.type = 'button';
    dismiss.addEventListener('click', () => setRefinery(refinery.filter((_, i) => i !== index)));
  });
  if (refinery.length === 0 && $('refinery-dialog').open) $('refinery-dialog').close();
}
function setRefinery(jobs) {
  refinery = jobs;
  if (refinerySaved) store(REFINERY_KEY, JSON.stringify(jobs));
  drawRefinery();
}
$('refinery').addEventListener('click', () => $('refinery-dialog').showModal());
$('refinery-clear').addEventListener('click', () => setRefinery([]));
drawRefinery();

// ---- Contracts and their objectives, from the game's log. The telemetry names only the tracked
// contract and its top objective. Kept across reconnects and restarts like the refinery jobs, live
// ones only. Each notice carries its log time, so reading the same log twice changes nothing.
const CONTRACTS_KEY = 'contracts';
const ENDED_KEEP_MS = 60 * 60 * 1000; // An ended contract stays listed for an hour.
const STALE_MS = 3 * 24 * 60 * 60 * 1000; // No news for three days: the game has surely dropped it.
const OBJECTIVE_STATES = ['active', 'complete', 'withdrawn'];
const CONTRACT_KINDS = ['contract_accepted', 'contract_kind', 'contract_ended', 'contracts_active', 'objective', 'objective_place', 'objective_done', 'part_delivered', 'pickup_begun', 'cargo_ordered'];
// Outcomes the deck gives itself: the game had dropped the contract without a word.
const GONE = 'gone';
const savedContracts = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(CONTRACTS_KEY));
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {};
    const goodObjective = (o) => typeof o?.text === 'string' && OBJECTIVE_STATES.includes(o.state)
      && Number.isFinite(o.at) && Number.isFinite(o.first);
    const good = (c) => typeof c?.title === 'string' && Number.isFinite(c.at) && Number.isFinite(c.accepted)
      && (c.ended === null || (typeof c.ended?.outcome === 'string' && Number.isFinite(c.ended.at)))
      && c.objectives && typeof c.objectives === 'object' && Object.values(c.objectives).every(goodObjective);
    return Object.fromEntries(Object.entries(saved).filter(([, c]) => good(c)));
  } catch {
    return {};
  }
};
// The definition each accepted contract was made from, by mission id. Not saved: the log is read from
// its start at every connection, and a new session names them again.
const contractKinds = {};
// Where each contract's cargo objectives are, by mission id, as the log told it: a marker often comes
// just before its contract. Kept with the contract once that is known (saveContracts).
const markedPlaces = {};
// Places the deck learned the name of (contracts.js has those it knows): the game named a drop-off
// there, or else the player finished a pickup there (`near`: the name is where the player was).
const PLACES_KEY = 'places';
const PLACES_MAX = 200;
const goodPlace = (p) => goodPosition(p) && typeof p.name === 'string' && p.name !== '' && !systemOnly(p.name);
let learnedPlaces = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(PLACES_KEY));
    return Array.isArray(saved) ? saved.filter(goodPlace) : [];
  } catch {
    return [];
  }
})();
let lastPlace = { name: null, at: 0, within: [] };
watchers.push((frame) => {
  if (frame.source !== 'LIVE') return;
  lastPlace = { name: frame.location ?? null, at: Date.now(), within: frame.location_within ?? [] };
  if (cargoOrder && leftFor(cargoOrder.within, lastPlace.within)) {
    cargoOrder = null;
    drawContracts();
  }
  noteWhere(lastPlace.within);
});
function learnPlace(position, name, near) {
  if (!contractsSaved || !goodPosition(position) || !name || systemOnly(name)) return;
  const known = placeAt(position, learnedPlaces);
  if (known && (near || !known.near)) return;
  learnedPlaces = [...learnedPlaces.filter((p) => p !== known), { x: position.x, y: position.y, z: position.z, name, near }].slice(-PLACES_MAX);
  store(PLACES_KEY, JSON.stringify(learnedPlaces));
}
let contractsSaved = true; // False on mock data or a replay.
let contracts = savedContracts();
let trackedContract = null; // The mission id the telemetry's tracked contract matches, if one does.
let trackedObjective = null;
// Chosen before connecting: the log is read as soon as the connection starts, and its first
// notices must land in the right list. Staying on the saved list keeps what is not saved yet.
function useSavedContracts(saved) {
  if (saved && contractsSaved) return;
  contractsSaved = saved;
  contracts = saved ? savedContracts() : {};
  drawContracts();
}
// Listed: not ended an hour ago, not stale. Tracked first, then the newest.
function listedContracts(now = Date.now()) {
  return Object.entries(contracts)
    .filter(([, c]) => (c.ended ? now - c.ended.at < ENDED_KEEP_MS : now - c.at < STALE_MS))
    .sort(([a, x], [b, y]) => (b === trackedContract) - (a === trackedContract)
      || Boolean(x.ended) - Boolean(y.ended) || y.accepted - x.accepted);
}
function noteContract(notice) {
  const at = notice.at_unix_ms;
  if (notice.kind === 'contracts_active') {
    noteActiveContracts(notice);
    return;
  }
  if (notice.kind === 'cargo_ordered') {
    if (Number.isFinite(at)) noteOrder(at);
    return;
  }
  if (!Number.isFinite(at) || typeof notice.mission !== 'string') return;
  if (notice.kind === 'contract_kind') {
    contractKinds[notice.mission] = notice.definition; // Comes before the contract's own notice.
    return;
  }
  if (notice.kind === 'objective_place') {
    // Made-up places never reach the player's own list, nor a place that a late mock notice brings.
    if (contractsSaved && notice.mission.startsWith('mock-')) return;
    (markedPlaces[notice.mission] ??= {})[notice.objective] = { x: notice.x, y: notice.y, z: notice.z, zone: notice.zone };
    if (contracts[notice.mission]) saveContracts();
    return;
  }
  // The game's own messages have no title: news only for a contract the deck knows.
  const untitled = notice.kind === 'objective_done' || notice.kind === 'part_delivered' || notice.kind === 'pickup_begun' || (notice.kind === 'contract_ended' && !notice.title);
  if (untitled && !contracts[notice.mission]) return;
  // A made-up notice from mock data, still on its way when the player switched to the game.
  if (contractsSaved && notice.mission.startsWith('mock-')) return;
  const c = contracts[notice.mission] ??= { title: '', at, accepted: at, ended: null, objectives: {} };
  c.at = Math.max(c.at, at);
  if (notice.kind === 'pickup_begun' || notice.kind === 'objective_done') addToOrder(notice.mission, notice.objective, at);
  if (notice.kind === 'contract_accepted') {
    c.title = notice.title;
    // Comes again at each login for a contract that is still active: it keeps the time it was taken.
    if (c.ended && c.ended.at < at) {
      c.ended = null; // Taken again.
      c.accepted = at;
    }
  } else if (notice.kind === 'contract_ended') {
    if (!c.title) c.title = notice.title;
    if (!c.ended || c.ended.at < at) c.ended = { outcome: notice.outcome, at };
  } else if (notice.kind === 'objective') {
    if (c.ended?.outcome === GONE && c.ended.at < at) c.ended = null; // Not gone after all.
    const o = c.objectives[notice.objective];
    if (!o) {
      // The same objective, if the telemetry told of it first.
      const told = toldKey(notice.text);
      const before = c.objectives[told];
      delete c.objectives[told];
      if (before) renameStop(c, told, notice.objective);
      c.objectives[notice.objective] = { text: notice.text, state: notice.state, at, first: before?.first ?? at };
    } else if (at >= o.at) Object.assign(o, { text: notice.text, state: notice.state, at });
  } else if (notice.kind === 'objective_done') {
    finishObjective(notice.mission, notice.objective, at);
    // A pickup finished just now is where the player is, as closely as the game says.
    const here = Math.abs(Date.now() - at) < 15_000 && Math.abs(lastPlace.at - at) < 15_000 ? lastPlace.name : null;
    if (notice.objective.startsWith('pickup_') && here && !/ System$/.test(here)) {
      learnPlace(markedPlaces[notice.mission]?.[notice.objective], here, true);
    }
  } else if (notice.kind === 'pickup_begun') {
    c.called = { ...c.called, [notice.objective]: Math.max(c.called?.[notice.objective] ?? 0, at) };
  } else if (notice.kind === 'part_delivered') {
    c.parts = { ...c.parts, [notice.objective]: Math.max(c.parts?.[notice.objective] ?? 0, at) };
  }
  saveContracts();
}
// The last cargo ordered at a freight elevator. The log does not say what was ordered, but names each
// contract it is for within seconds, before the platform is up. If it names none, neither does the deck.
const ORDER_NAMED_MS = 10_000;
const ORDER_KEEP_MS = 30 * 60 * 1000;
let cargoOrder = null; // { at, within, found: [mission id] }, until the next order or the player leaves the place.
let orderTimers = [];
/** Whether the player went from one place to another (both outermost first), not just to another room of
 *  the same station. The first two names can be the star system and the planet. */
const leftFor = (from, to) => from.length > 0 && to.length > 0 && !to.includes(from.at(-1)) && from.indexOf(to.at(-1)) < 2;
function noteOrder(at) {
  orderTimers.forEach(clearTimeout);
  cargoOrder = { at, within: lastPlace.within, found: [] };
  // The log is read once a second.
  orderTimers = [ORDER_NAMED_MS + 2000, ORDER_KEEP_MS + 1000].map((ms) => setTimeout(drawContracts, ms));
  drawContracts();
}
function addToOrder(id, objective, at) {
  if (!cargoOrder || !objective.startsWith('pickup_') || at < cargoOrder.at || at - cargoOrder.at > ORDER_NAMED_MS) return;
  if (!cargoOrder.found.includes(id)) cargoOrder.found.push(id);
}
const goodsOf = (stops) => [...new Set(stops.drops.map((s) => s.load?.commodity).filter(Boolean))];
/** What the ordered cargo is, or null if there is nothing to say: { found: [{ c, text }], mixed }. */
function comingUp() {
  const age = cargoOrder ? Date.now() - cargoOrder.at : Infinity;
  if (age > ORDER_KEEP_MS) return null;
  const found = cargoOrder.found.map((id) => contracts[id]).filter((c) => c && !c.ended).map((c) => {
    const stops = stopsOf(c);
    const to = [...new Set(stops.drops.filter((s) => s.state === 'active').map((s) => (s.place ? placeWords(s.place) : inText(unknownPlace([s])))))];
    return { c, goods: goodsOf(stops), text: `${goodsOf(stops).join(', ') || 'cargo'}${to.length ? ` → ${to.join(' + ')}` : ''}` };
  });
  if (found.length) {
    const goods = found.flatMap((f) => f.goods);
    return { found, mixed: new Set(goods).size < goods.length };
  }
  if (cargoOrder.found.length || age < ORDER_NAMED_MS + 1500) return null;
  // Perhaps the player's own goods. Worth a word only where a contract has a pickup.
  const here = [lastPlace.name, hereNow() ? where.place.name : null].filter(Boolean).map(plainName);
  const maybe = listedContracts().some(([, c]) => !c.ended && isCargoContract(c)
    && stopsOf(c).pickups.some((s) => s.place && here.includes(plainName(s.place.name))));
  return maybe ? { found, mixed: false } : null;
}
function drawOrder(parent, order) {
  parent.append('Coming up: ');
  if (order.found.length === 0) parent.append('contract not known');
  order.found.forEach(({ c, text }, i) => {
    if (i) parent.append(', ');
    drawLetter(parent, c);
    parent.append(text);
  });
}
const MIXED = 'Same goods for more than one contract: the deck cannot tell which box is whose.';
function drawComingUp() {
  const order = comingUp();
  const node = $('coming-up');
  setHidden(node, !order);
  const key = JSON.stringify(order && [order.mixed, order.found.map(({ c, text }) => [c.letter, text])]);
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  node.replaceChildren();
  node.title = '';
  if (!order) return;
  drawOrder(node, order);
  node.title = order.found.length === 0 ? 'The game\'s log did not name a contract for the cargo you ordered. It may be your own.'
    : `The cargo you ordered last, by the game's log:\n${order.found.map(({ c, text }) => `${c.letter ?? '–'}: ${text} (${titleOf(c)})`).join('\n')}${order.mixed ? `\n${MIXED}` : ''}`;
}
// What the telemetry says of a tracked contract's top objective is kept with the contract, since the
// game's log announces only some objectives and the telemetry goes silent once another is tracked.
const TOLD = 'told:';
const toldKey = (text) => TOLD + withoutProgress(text);
function rememberObjective(id, text) {
  const c = contracts[id];
  const now = Date.now();
  const same = Object.values(c.objectives).find((o) => withoutProgress(o.text) === withoutProgress(text));
  if (same) {
    if (same.state !== 'active' || same.text === text) return;
    Object.assign(same, { text, at: now });
  } else {
    // Only the drop-offs add up; of the rest, the newest is enough.
    if (!parseDelivery(text)) {
      for (const [key, o] of Object.entries(c.objectives)) if (key.startsWith(TOLD) && !parseDelivery(o.text)) delete c.objectives[key];
    }
    c.objectives[toldKey(text)] = { text, state: 'active', at: now, first: now };
  }
  c.at = Math.max(c.at, now);
  saveContracts();
}
// While one contract stays tracked: when its top objective gives way to another and its count of
// objectives done goes up, the one before is done.
let lastTop = { id: null, text: null, completed: 0 };
function followTop(id, text, completed) {
  if (id && id === lastTop.id && completed > lastTop.completed && lastTop.text && withoutProgress(lastTop.text) !== withoutProgress(text)) {
    const o = Object.values(contracts[id].objectives).find((x) => x.state === 'active' && withoutProgress(x.text) === withoutProgress(lastTop.text));
    if (o) {
      Object.assign(o, { state: 'complete', at: Date.now() });
      saveContracts();
    }
  }
  lastTop = { id, text, completed };
}
/** A drop-off that the telemetry told of has its id from the log now: what is kept by its key goes along. */
function renameStop(c, from, to) {
  const moved = (kept) => {
    if (!kept || kept[from] === undefined) return kept;
    const { [from]: value, ...rest } = kept;
    return { ...rest, [to]: rest[to] ?? value };
  };
  if (c.tags) c.tags = moved(c.tags);
  if (c.cargo?.places) c.cargo = { ...c.cargo, places: moved(c.cargo.places) };
}
// The game's own message that an objective is done has only an id. Its text is the one announced under
// that id, or what the telemetry told of a drop-off at the same place or of the contract's only one, or
// else just what kind of objective it was.
function finishObjective(id, objective, at) {
  const c = contracts[id];
  const o = c.objectives[objective];
  if (o) {
    if (at >= o.at && o.state === 'active') Object.assign(o, { state: 'complete', at });
    return;
  }
  const what = objective.startsWith('pickup_') ? 'Pick up the cargo' : objective.startsWith('dropoff_') ? 'Deliver the cargo' : null;
  if (!what) return;
  const places = { ...c.places, ...markedPlaces[id] };
  const only = [...Object.keys(places), ...Object.keys(c.objectives)].every((key) => !key.startsWith('dropoff_') || key === objective);
  const place = stopsOf({ ...c, places }).drops.find((d) => d.key === objective)?.place;
  const fits = (text) => only || (place && !place.either && plainName(place.name) === plainName(splitPlace(parseDelivery(text).to).name));
  const told = what.startsWith('Deliver') ? Object.entries(c.objectives).filter(([key, t]) => key.startsWith(TOLD) && parseDelivery(t.text) && fits(t.text)) : [];
  // The telemetry and the log tell of the same moment, in either order and a little apart.
  const justDone = told.filter(([, t]) => t.state === 'complete' && Math.abs(t.at - at) < 30_000);
  const open = told.filter(([, t]) => t.state === 'active' && t.at <= at + 5_000);
  const [key, known] = justDone[0] ?? (open.length === 1 ? open[0] : []);
  if (key) {
    delete c.objectives[key];
    renameStop(c, key, objective);
  }
  c.objectives[objective] = { text: known?.text ?? what, state: 'complete', at, first: known?.first ?? at };
}
// Deliveries to a drop-off since its amount was last told (c.parts: when, by the game's objective id).
// The game's message has no amount, so the deck can only say that the amount shown is out of date.
const TOLD_LAG_MS = 2000; // The telemetry tells of the same delivery a little apart.
function partsOf(c) {
  const stale = new Set();
  let unknown = false;
  const { drops } = stopsOf(c);
  for (const [objective, at] of Object.entries(c.parts ?? {})) {
    if (!Number.isFinite(at)) continue;
    const own = c.objectives[objective];
    const told = own ? [] : Object.entries(c.objectives).filter(([key, o]) => key.startsWith(TOLD) && o.state === 'active' && parseDelivery(o.text));
    const stop = drops.find((d) => d.key === objective);
    const fit = told.filter(([key]) => !stop || stop.textKey === key);
    const [key, o] = own ? [objective, own] : fit.length === 1 ? fit[0] : [];
    // No way to say which drop-off it was: nothing is missing if one was told of just now.
    if (!o) unknown ||= !told.some(([, t]) => at <= t.at + TOLD_LAG_MS);
    else if (o.state === 'active' && at > o.at + TOLD_LAG_MS) stale.add(key);
  }
  return { stale, unknown };
}
// Each login lists the contracts the game still has, or none. One from an earlier session that is not on
// the list was dropped by the game (abandoned, expired, lost with the server) without a notice.
function noteActiveContracts(notice) {
  const { since, missions } = notice;
  if (!Number.isFinite(notice.at_unix_ms) || !Number.isFinite(since) || !Array.isArray(missions)) return;
  const active = new Set(missions);
  for (const [id, c] of Object.entries(contracts)) {
    if (c.ended) continue;
    if (active.has(id)) c.at = Math.max(c.at, since);
    else if (c.at < since) c.ended = { outcome: GONE, at: notice.at_unix_ms };
  }
  saveContracts();
}
// Hauling contracts often have the same title, so each has a letter while it is listed: the first free
// one, in the order they were taken.
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
function giveLetters() {
  const all = Object.values(contracts).sort((a, b) => a.accepted - b.accepted);
  const used = new Set();
  for (const c of all) {
    if (!LETTERS.includes(c.letter || '?') || used.has(c.letter)) delete c.letter;
    else used.add(c.letter);
  }
  for (const c of all) {
    if (c.letter || c.ended || !isCargoContract(c)) continue;
    c.letter = [...LETTERS].find((l) => !used.has(l));
    if (!c.letter) return;
    used.add(c.letter);
  }
}
/** Ticks a cargo contract once the deck knows all its amounts: from the game, once it was tracked, or typed. Not one that the
 *  player has ticked or unticked before: that is their choice. */
function tickKnown() {
  for (const [id, c] of listedContracts()) {
    if (c.ended || typeof c.cargo?.plan === 'boolean' || !isCargoContract(c)) continue;
    const { loads, missing } = cargoOf(id, c);
    if (loads.length && !missing && stopsOf(c).drops.some((s) => s.state === 'active')) c.cargo = { ...c.cargo, plan: true };
  }
}
/** Whether cargo of a contract may be on board, or has been. */
const cargoBegun = (c) => Object.entries(c.objectives).some(([key, o]) => key.startsWith('pickup_') && o.state !== 'active')
  || Object.keys(c.called ?? {}).length > 0 || Object.keys(c.parts ?? {}).length > 0 || c.cargo?.aboard?.length > 0
  || Object.entries(c.objectives).some(([key, o]) => key.startsWith('dropoff_') && o.state !== 'active');
/** Numbers a contract's drop-offs and sorts them by number: A1, A2 where there are several, else just A.
 *  The numbers stay with the contract: the game's order changes as it tells more, but a box that was
 *  loaded as A2 has to stay A2. */
function tagDrops(c, drops) {
  const kept = c.tags ?? {};
  // What the telemetry told of and the log has an id for by now: its number is free again.
  const tags = Object.fromEntries(Object.entries(kept).filter(([key]) => !key.startsWith(TOLD) || c.objectives[key]));
  // A drop-off that only the telemetry told of can turn out to be one the log marks: it keeps its number.
  for (const s of drops) if (!tags[s.key] && tags[s.textKey]) tags[s.key] = tags[s.textKey];
  // The game counts them from 0 in their ids, in the mobiGlas's order: dropoff_…_0 is the first.
  const counted = (key) => (/^dropoff_(?:.*_)?\d{1,2}$/.test(key) ? Number(key.match(/\d+$/)[0]) + 1 : 0);
  // While nothing is on board, the numbers can still follow the game's order.
  const numbers = drops.map((s) => counted(s.key));
  if (!cargoBegun(c) && numbers.every(Boolean) && new Set(numbers).size === numbers.length) drops.forEach((s, i) => { tags[s.key] = numbers[i]; });
  for (const s of drops) {
    const n = counted(s.key);
    const taken = Object.values(tags);
    tags[s.key] ??= n && !taken.includes(n) ? n : Math.max(0, ...taken) + 1;
  }
  if (JSON.stringify(tags) !== JSON.stringify(kept)) c.tags = tags;
  drops.sort((a, b) => tags[a.key] - tags[b.key]);
  for (const s of drops) s.tag = c.letter ? `${c.letter}${drops.length > 1 ? tags[s.key] : ''}` : null;
}
/** A contract's letter, or the tag of one of its drop-offs. */
function drawLetter(parent, c, tag = c.letter, to = '') {
  if (!tag) return;
  const node = tintLoad(element('span', parent, tag), tag); // In colour in the Load master view: see style.css.
  node.className = 'letter';
  const words = tag === c.letter ? `Contract ${tag}` : `Drop-off ${tag}${to ? `, ${to}` : ''}`;
  node.title = `${words}: ${titleOf(c)}`;
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', words);
  return node;
}
let contractsTimer;
function saveContracts() {
  // A log read from its start brings many notices at once: save and draw once they stop.
  clearTimeout(contractsTimer);
  contractsTimer = setTimeout(() => {
    const now = Date.now();
    for (const [id, c] of Object.entries(contracts)) {
      if (markedPlaces[id]) c.places = { ...c.places, ...markedPlaces[id] };
      if (contractKinds[id]) c.definition = contractKinds[id];
      c.about = wikiContract(c) ?? c.about;
      // A drop-off the game names tells the name of its place.
      for (const [key, o] of Object.entries(c.objectives)) learnPlace(c.places?.[key], parseDelivery(o.text)?.to, false);
      if (c.ended ? now - c.ended.at >= ENDED_KEEP_MS : now - c.at >= STALE_MS) delete contracts[id];
    }
    giveLetters();
    tickKnown();
    if (contractsSaved) store(CONTRACTS_KEY, JSON.stringify(contracts));
    drawContracts();
  }, 150);
}
// Which listed contract the telemetry tracks: the one made from the same definition, or while that is
// unknown, with the same title (three hauling contracts can share one). If several fit, the one that
// has its top objective, else the only one with no drop-off known yet.
function findTracked(f) {
  let id = null;
  let objective = null;
  const title = mission(f)?.title;
  if (title) {
    const text = objectiveText(mission(f).objective);
    const { definition } = mission(f);
    const named = listedContracts().filter(([, c]) => c.title === title && !c.ended);
    const made = definition ? named.filter(([key]) => contractKinds[key] === definition) : [];
    const fit = made.length > 0 ? made : named.filter(([key]) => !definition || !contractKinds[key]);
    const only = (some) => (some.length === 1 ? some[0] : null);
    const has = (c) => Object.values(c.objectives).some((o) => withoutProgress(o.text) === withoutProgress(text));
    const match = only(fit) ?? (text ? only(fit.filter(([, c]) => has(c)))
      ?? (fit.some(([, c]) => has(c)) ? null : only(fit.filter(([, c]) => !Object.values(c.objectives).some((o) => parseDelivery(o.text))))) : null);
    if (match) {
      id = match[0];
      // The telemetry names the company of the tracked contract, with or without the wiki.
      if (mission(f).giver && match[1].giver !== mission(f).giver) {
        match[1].giver = mission(f).giver;
        saveContracts();
      }
      if (text) rememberObjective(id, text);
      objective = Object.entries(match[1].objectives).find(([, o]) => o.text === text)?.[0] ?? null;
    }
  }
  followTop(id, id ? objectiveText(mission(f).objective) ?? null : null, mission(f)?.completed ?? 0);
  if (id === trackedContract && objective === trackedObjective) return;
  trackedContract = id;
  trackedObjective = objective;
  drawContracts();
}
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
// ---- Cargo planner (cargo.js holds the sums). A cargo contract's details show the boxes of each drop-off;
// ticked contracts add up to a plan; with the FleetYards.net lookup on (Settings, off by default),
// the plan is packed into the chosen ship's cargo grids. The deck's only connection beyond this PC.
const SHIPS_KEY = 'ships-seen';
const SHIP_CARGO_KEY = 'ship-cargo';
const PLAN_SHIP_KEY = 'cargo-ship';
const SHIP_CARGO_FORMAT = 5; // Raised when the deck asks for more: older answers are asked for again.
const SHIP_CARGO_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const LOOKUP_RETRY_MS = 60 * 60 * 1000;
const LIMITS = [...BOX_SIZES].sort((a, b) => a - b);
const readObject = (key) => {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
};
let shipsSeen = readObject(SHIPS_KEY); // class name -> { name, manufacturer, at }, live ships only
let shipCargo = readObject(SHIP_CARGO_KEY); // class name -> { at, format, data } or { at, error }
let planShip = localStorage.getItem(PLAN_SHIP_KEY);
let currentShip = null; // { cls, name, manufacturer } of the ship in the newest frame
let lookingUp = null;

// ---- Star Citizen Wiki lookup (Settings, off by default): who a contract is for, its reputation, what
// to bring, its largest box, its pickup if the log does not tell, and which stations have a freight
// elevator or loading dock. Kept until the wiki has a new game version, which is asked at most once a
// day. Only for the player's own contracts, never for mock data or a replay. Its markers, stars, planets and moons are for prospect-data.js and places.js.
const WIKI_KEY = 'wiki';
const WIKI_FORMAT = 9; // Raised when the deck asks for more: answers kept in an older format are asked for again.
// Format 8 lacks the contracts' pickups, and 7 also the height in `local`, which listedAt can do without: in use until the wiki has answered.
const WIKI_FORMATS_USABLE = [7, 8];
const WIKI_CHECK_MS = 24 * 60 * 60 * 1000;
const WIKI_RETRY_MS = 60 * 60 * 1000;
const WIKI_PAUSE_MS = 1100; // The wiki allows 60 requests a minute.
const WIKI_CONTRACTS_MAX = 300;
let wiki = (() => {
  const saved = readObject(WIKI_KEY);
  const good = [WIKI_FORMAT, ...WIKI_FORMATS_USABLE].includes(saved.format) && typeof saved.version === 'string' && Number.isFinite(saved.at) && Array.isArray(saved.places)
    && saved.places.every((p) => typeof p?.name === 'string') && [saved.markers, saved.bodies].every((list) => Array.isArray(list)
      && list.every((p) => typeof p?.name === 'string' && typeof p.system === 'string' && [p.x, p.y, p.z].every(Number.isFinite)))
    && saved.bodies.every((b) => b.radius > 0 && b.blocks > 0) && saved.contracts && typeof saved.contracts === 'object';
  if (good && saved.format !== WIKI_FORMAT) saved.at = 0; // Asked for at the next chance.
  return good ? saved : { format: WIKI_FORMAT, version: null, at: 0, places: [], markers: [], bodies: [], contracts: {} };
})();
let wikiBusy = false;
let wikiTried = 0; // When it could not be reached: tried again after an hour, or when the setting is turned on.
const wikiFailed = {}; // When it last had no usable answer for one kind of contract, by definition.
const WIKI_FAILS_MAX = 2; // This many in a row: it is the wiki, not the contract.
const wikiOn = () => settings.wiki && contractsSaved;
/** What the wiki says of a contract. Each keeps its own copy (saveContracts), so a finished one still shows
 *  it once the wiki has a new game version. */
const wikiContract = (c) => (wikiOn() ? wiki.contracts[c.definition] ?? c.about ?? null : null);
/** An answer about a contract that tells all the deck asks for. Those from before have no `pickup`. Null: the wiki does not have it. */
const wikiWhole = (about) => about === null || (typeof about === 'object' && 'pickup' in about);
/** The listed contracts, finished ones too, that the wiki has not been asked about. */
const wikiMissing = () => listedContracts().map(([, c]) => c).filter((c) => c.definition && c.title && !(c.about && wikiWhole(c.about)) && !wikiWhole(wiki.contracts[c.definition])
  && !(Date.now() - wikiFailed[c.definition] < WIKI_RETRY_MS));

/** `lists`: also when no contract is listed, for a window that needs the wiki's positions. */
async function askWiki(lists = false) {
  if (!wikiOn() || wikiBusy || Date.now() - wikiTried < WIKI_RETRY_MS) return;
  if ((!lists && listedContracts().length === 0) || (Date.now() - wiki.at < WIKI_CHECK_MS && wikiMissing().length === 0)) return;
  wikiBusy = true;
  drawWikiNote();
  const keep = () => store(WIKI_KEY, JSON.stringify(wiki));
  try {
    if (Date.now() - wiki.at >= WIKI_CHECK_MS) {
      const version = await invoke('wiki_version');
      if (version !== wiki.version || wiki.format !== WIKI_FORMAT) {
        const places = await invoke('wiki_places');
        wiki = { format: WIKI_FORMAT, version, at: Date.now(), ...places, contracts: version === wiki.version ? wiki.contracts : {} };
      } else wiki.at = Date.now();
      keep();
      drawContracts();
    }
    let fails = 0;
    for (let next = wikiMissing()[0]; next && wikiOn(); next = wikiMissing()[0]) {
      try {
        const about = await invoke('wiki_contract', { definition: next.definition, title: next.title });
        wiki.contracts[next.definition] = about && { pickup: null, ...about }; // Whole in any case, or it would be asked for without end.
        fails = 0;
      } catch (error) {
        wikiFailed[next.definition] = Date.now();
        fails += 1;
        if (fails >= WIKI_FAILS_MAX) throw error;
        console.error('Wiki lookup of a contract failed', error);
        await new Promise((done) => { setTimeout(done, WIKI_PAUSE_MS); });
        continue;
      }
      const all = Object.entries(wiki.contracts);
      if (all.length > WIKI_CONTRACTS_MAX) wiki.contracts = Object.fromEntries(all.slice(-WIKI_CONTRACTS_MAX));
      keep();
      saveContracts();
      await new Promise((done) => { setTimeout(done, WIKI_PAUSE_MS); });
    }
    wikiTried = 0;
  } catch (error) {
    wikiTried = Date.now();
    console.error('Wiki lookup failed', error);
  }
  wikiBusy = false;
  drawWikiNote();
}
/** The line at the window's foot: where the details come from, or why there are none. */
function drawWikiNote() {
  const note = $('contracts-source');
  setHidden(note, !contractsSaved);
  const inRoute = deckLayout.isLarge('route');
  const version = wiki.version?.split('-')[0];
  const silent = listedContracts().filter(([, c]) => !c.about && Date.now() - wikiFailed[c.definition] < WIKI_RETRY_MS).length;
  setText(note, !settings.wiki ? 'For each contract\'s company, reputation and station facilities, turn on the Star Citizen Wiki lookup in Settings › General.'
    : wikiBusy && !version ? 'Asking the Star Citizen Wiki…'
    : Date.now() - wikiTried < WIKI_RETRY_MS ? `The Star Citizen Wiki could not be reached at ${clock.format(wikiTried)}. The deck tries again after an hour.${version ? ` Details shown are for game version ${version}.` : ''}`
    : silent ? `The Star Citizen Wiki gave no usable answer for ${plural(silent, 'contract')}. The deck asks again after an hour.`
    : version ? `${inRoute ? 'Distances (straight lines), reputation' : 'Company, reputation'}, facilities and some station names: Star Citizen Wiki (api.star-citizen.wiki), for game version ${version}. Facilities are listed for trading.`
    : '');
}

function noteShip(frame, waiting) {
  const ship = waiting ? null : frame.ship;
  const cls = ship?.class_name ?? null;
  if (cls && cls !== currentShip?.cls) {
    currentShip = { cls, name: ship.name, manufacturer: ship.manufacturer ?? '' };
    if (frame.source === 'LIVE') {
      shipsSeen[cls] = { name: ship.name, manufacturer: ship.manufacturer ?? '', at: Date.now() };
      store(SHIPS_KEY, JSON.stringify(shipsSeen));
    }
    drawContracts();
  }
}
// The ships to plan for: the one the player is in, then the ones flown before, newest first.
function shipOptions() {
  const seen = Object.entries(shipsSeen)
    .filter(([, s]) => typeof s?.name === 'string')
    .sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0))
    .map(([cls, s]) => ({ cls, name: s.name, manufacturer: s.manufacturer ?? '' }));
  return currentShip ? [currentShip, ...seen.filter((s) => s.cls !== currentShip.cls)] : seen;
}
const chosenShip = () => {
  const options = shipOptions();
  return options.find((s) => s.cls === planShip) ?? options[0] ?? null;
};

function setCargo(id, changes) {
  const c = contracts[id];
  if (!c) return;
  c.cargo = { ...c.cargo, ...changes };
  saveContracts();
}
const isCargoContract = (c) => /cargo|haul|shipment|freight/i.test(c.title)
  || Object.values(c.objectives).some((o) => parseDelivery(o.text)) || Boolean(c.cargo?.scu)
  || Object.keys(c.places ?? {}).length > 0;
// A contract's loads (one a drop-off) and their boxes. The SCU comes from its objectives
// (announced in the log, or remembered from when it was tracked), else what the player typed: for each
// drop-off, or for the whole contract. `missing`: how many drop-offs have no amount while others do.
function cargoOf(id, c) {
  const titled = boxLimitFromTitle(c.title);
  const chosen = LIMITS.includes(c.cargo?.limit) ? c.cargo.limit : null;
  const listed = wikiContract(c)?.max_box ?? null;
  const limit = chosen ?? (LIMITS.includes(listed) ? listed : null) ?? titled?.limit ?? null;
  const stops = stopsOf(c);
  const typedDrops = stops.drops.filter((s) => s.load?.typed);
  const known = typedDrops.length > 0 || Object.values(c.objectives).some((o) => parseDelivery(o.text));
  let loads = [...Object.values(c.objectives).filter((o) => o.state === 'active').map((o) => parseDelivery(o.text)),
    ...typedDrops.filter((s) => s.state === 'active').map((s) => s.load)].filter((d) => d?.left > 0);
  let source = 'game';
  const typed = Number(c.cargo?.scu);
  if (!known && Number.isFinite(typed) && typed > 0) {
    loads = [{ left: Math.round(typed), total: Math.round(typed), commodity: null, to: null }];
    source = 'you';
  }
  return {
    limit, source, loads, known, missing: known ? silentDrops(stops).length : 0,
    why: chosen ? 'Chosen by you' : LIMITS.includes(listed) ? 'From the Star Citizen Wiki' : titled ? `from the title: ${titled.why}` : 'not in the title: choose it from the mobiGlas',
    boxes: limit ? loads.map((l) => splitBoxes(l.left, limit)) : [],
  };
}

// ---- The Route view (route.js finds the order): the ticked contracts in the shortest order of stops, by
// the wiki's positions. A contract the deck cannot place, or whose amount it does not know, is left out
// and named, never guessed.
let where = { place: null, at: 0 }; // The last listed place the player was at.
let whereNames = '';
let chosenStart = null; // A place on the wiki's list, until the player is seen somewhere new.
const placeKey = (p) => `${p.system}|${p.name}`;
function noteWhere(names) {
  if (!wikiOn()) return;
  const now = names.join('|');
  if (now === whereNames && where.names === now) {
    where.at = Date.now();
    return;
  }
  if (now === whereNames && where.tried === wiki.version) return;
  whereNames = now;
  where.tried = wiki.version;
  // Outermost first: the innermost name on the wiki's list is the place. "Pyro System" gives the system.
  const system = (names[0] ?? '').toLowerCase().replace(/ system$/, '');
  // One that takes cargo first: a station rather than the clinic in it.
  const found = names.slice(1).reverse().map((name) => listedPlace({ name }, wiki.places, system)).filter(Boolean);
  const place = found.find(takesCargo) ?? found[0];
  if (!place) return;
  const before = where.place;
  const moved = !before || placeKey(before) !== placeKey(place);
  where = { place, at: Date.now(), names: now, tried: wiki.version };
  if (moved) {
    chosenStart = null;
    if (before) cargoOrder = null; // Left the elevator behind.
    leaveLoading(place);
  }
  drawContracts();
}
const hereNow = () => Boolean(where.place) && where.names === whereNames && Date.now() - where.at < 60_000;

function shipHolds(ship) {
  const cached = settings.fleetyards && ship ? shipCargo[ship.cls] : null;
  const holds = goodHolds(cached?.data); // An old answer serves until there is a new one.
  return holds.length ? holds.reduce((sum, h) => sum + h.x * h.y * h.z, 0) : null;
}
/** Whether the last answer about a ship is recent. One from before the deck asked for the docking size, for
 *  the places of the grids and ramps, or for the ship a version is of, counts as old. */
function shipIsFresh(ship) {
  const cached = shipCargo[ship.cls];
  return Boolean(cached && (cached.error || cached.format === SHIP_CARGO_FORMAT) && Date.now() - cached.at < (cached.error ? LOOKUP_RETRY_MS : SHIP_CARGO_KEEP_MS));
}
function refreshShip(ship) {
  if (settings.fleetyards && ship && !lookingUp && !shipIsFresh(ship)) lookUpShip(ship);
}
/** The docking size FleetYards gives for a ship, "XS" to "XL", or null. Not compared with the wiki's
 *  sizes of hangars and pads: whether the two sites count alike is not confirmed. */
const shipSize = (ship) => (settings.fleetyards && ship && shipCargo[ship.cls]?.data?.dock) || null;
const titleOf = (c) => c.title || 'Contract';
/** A contract's stops. The game often tells the amount for only one of several drop-offs: for the others,
 *  what the player typed (c.cargo.typed: SCU by the drop-off's id) counts until the game tells. */
function stopsOf(c) {
  const stops = contractStops(c, learnedPlaces, wikiOn() ? wiki.places : [], gatewayNames(Object.values(contracts)), wikiContract(c)?.pickup);
  tagDrops(c, stops.drops);
  if (canTypeDrops(stops)) {
    for (const stop of stops.drops) {
      const scu = c.cargo?.typed?.[stop.key];
      if (stop.load || !(scu > 0)) continue;
      const done = stop.state === 'complete' ? scu : 0;
      stop.load = { done, total: scu, left: scu - done, commodity: null, to: stop.place?.name ?? null, typed: true };
    }
  }
  return stops;
}
/** Not if the telemetry told of a drop-off that the deck cannot match with one the log marked: then one
 *  of those without an amount is that one, and it would count twice. */
const canTypeDrops = (stops) => !stops.drops.some((s) => s.key.startsWith(TOLD));
/** The drop-offs still to do without an amount. */
const silentDrops = (stops) => stops.drops.filter((s) => !s.load && s.state === 'active');
/** A stop's place in words, with how sure the deck is of it. */
const placeWords = (place) => `${place.near ? 'At or near ' : place.likely ? 'Likely ' : ''}${place.name}`;

const inText = (words) => words[0].toLowerCase() + words.slice(1);
/** "a", "a and b", "a, b and c". */
const listOf = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
/** A button that opens the contract's details, where its places can be chosen. */
function drawChoose(line, id, c) {
  const button = element('button', line, 'Choose place');
  button.type = 'button';
  button.className = 'choose';
  button.dataset.focus = `choose ${id}`;
  button.setAttribute('aria-label', `Choose the place for ${c.letter ? `${c.letter}, ` : ''}${titleOf(c)}`);
  button.addEventListener('click', () => {
    openContracts.add(id);
    showContractsTab('list');
    drawContracts();
    const pick = $('contracts-list').querySelector(`select[data-focus^="${CSS.escape(`place ${id} `)}"]`);
    pick?.scrollIntoView({ block: 'nearest' });
    pick?.focus();
  });
}
/** The contracts left out because a place is not known, in the Load master view. */
function drawUnplaced(pane, route) {
  for (const { id, c, why, choose } of route?.left ?? []) {
    if (!choose) continue;
    const line = element('p', pane, `${nameOf({ c })}: ${why}. `);
    line.className = 'warning';
    drawChoose(line, id, c);
  }
}

/** The ticked contracts that a route can hold, and the ones it can't, with why: { ready, left }. */
function routeLoads(capacity) {
  const ready = [];
  const left = [];
  for (const [id, c] of listedContracts()) {
    if (!c.cargo?.plan || c.ended || !isCargoContract(c)) continue;
    const stops = stopsOf(c);
    const info = cargoOf(id, c);
    const parts = partsOf(c);
    const marked = Array.isArray(c.cargo.aboard) ? c.cargo.aboard : [];
    const wanted = stops.pickups.filter((s) => s.state !== 'withdrawn');
    // Called up is as good as loaded: the game often leaves such a pickup open for good. Unless the player says otherwise.
    const pickups = wanted.filter((s) => s.state === 'active' && !marked.includes(s.key) && !takenUp(c, s.key));
    const drops = stops.drops.filter((s) => s.state === 'active');
    const out = (why) => left.push({ id, c, why });
    if (drops.length === 0) {
      if (!stops.drops.some((s) => s.state === 'complete')) out('its drop-off is not known yet');
      continue;
    }
    if (wanted.length === 0) { out('its pickup is not known yet'); continue; }
    const typed = info.source === 'you' ? info.loads[0].left : null;
    if (typed === null && !drops.every((s) => s.load)) {
      const silent = silentDrops(stops);
      out(info.known ? `the amount for ${placesText(silent, 'drop-offs', 'a drop-off')} is not known yet: enter it in the Contracts view` : 'its amount is not known yet');
      continue;
    }
    const all = [...pickups, ...drops];
    const nowhere = all.filter((s) => !s.place);
    if (nowhere.length) {
      const where = nowhere.map((s) => (pickups.includes(s) ? 'its pickup' : (stops.drops.length > 1 && s.tag) || 'its drop-off'));
      left.push({ id, c, why: `the deck does not know where ${listOf([...new Set(where)])} ${new Set(where).size === 1 ? 'is' : 'are'}`, choose: true });
      continue;
    }
    // Two gateways have the same name: the contract's other stops tell which one, if they are all in one system.
    const systems = new Set([...stops.pickups, ...stops.drops].map((s) => listedPlace(s.place, wiki.places)?.system).filter(Boolean));
    const system = systems.size === 1 ? [...systems][0] : null;
    const at = new Map(all.map((s) => [s, listedPlace(s.place, wiki.places, system)]));
    const lost = all.find((s) => !at.get(s));
    if (lost) { out(`the wiki gives no clear position for ${lost.place.name}`); continue; }
    // What the player typed is for all the drop-offs, also those already done.
    const whole = stops.drops.filter((s) => s.state !== 'withdrawn').length === 1;
    const amounts = drops.map((s) => (typed === null ? s.load.left : whole ? typed : null));
    const total = typed ?? amounts.reduce((sum, n) => sum + n, 0);
    if (capacity !== null && total > capacity) { out(`its ${total} SCU is more than the ship holds (${capacity} SCU)`); continue; }
    const done = stops.drops.some((s) => s.state === 'complete' || s.load?.done > 0) || Object.keys(c.parts ?? {}).length > 0;
    const taken = pickupAmounts(c, { stops, wanted, pickups, total, done });
    ready.push({
      ...taken,
      id, c, info, pickups, drops, at, amounts, total, marked,
      begun: pickups.length < wanted.length || pickups.some((s) => c.called?.[s.key]),
      of: wanted.length,
      loaded: wanted.filter((s) => !pickups.includes(s)),
      delivered: stops.drops.filter((s) => s.state === 'complete'),
      split: wanted.length > 1,
      partly: done && pickups.length > 0,
      stale: parts.stale.size > 0 || parts.unknown || (typed !== null && done),
      // The goods of an amount the player typed are not known.
      good: (!drops.some((s) => s.load?.typed) && goodsOf({ drops }).join(', ')) || 'cargo',
    });
  }
  return { ready, left };
}

/**
 * How much each pickup of a contract gives, where the player has said (c.cargo.got: SCU by the pickup's id).
 * The game never says. Only for contracts with one drop-off: else it would not be known where it goes.
 * { asks: whether to ask, wrong: whether the amounts do not add up, got: { key: scu }, rest: SCU at pickups
 * without an amount, open: how many those are, gives: for the route, restOn: whether some of the rest is on board, onBoard }.
 */
function pickupAmounts(c, { stops, wanted, pickups, total, done }) {
  const begun = pickups.length < wanted.length || pickups.some((s) => c.called?.[s.key]);
  const asks = wanted.length > 1 && !done && stops.drops.filter((s) => s.state !== 'withdrawn').length === 1;
  const plain = { asks, wrong: false, got: {}, rest: total, open: wanted.length, gives: pickups.map(() => null), restOn: begun, onBoard: begun ? total : 0 };
  if (!asks) return plain;
  const got = Object.fromEntries(wanted.map((s) => [s.key, Math.round(Number(c.cargo?.got?.[s.key]))]).filter(([, n]) => n > 0));
  const sum = Object.values(got).reduce((a, b) => a + b, 0);
  const open = wanted.filter((s) => !got[s.key]);
  if (sum === 0) return plain;
  if (sum > total || (open.length === 0 && sum !== total)) return { ...plain, wrong: true };
  const on = (s) => !pickups.includes(s) || Boolean(c.called?.[s.key]);
  const restOn = open.some(on);
  return {
    asks, wrong: false, got, rest: total - sum, open: open.length, restOn,
    gives: pickups.map((s) => (on(s) ? 0 : got[s.key] ?? null)),
    onBoard: wanted.filter(on).reduce((a, s) => a + (got[s.key] ?? 0), 0) + (restOn ? total - sum : 0),
  };
}

/** Whether a pickup's cargo was called up at the elevator, and the player has not said since that some is still there. */
const takenUp = (c, key) => Boolean(c.called?.[key]) && !(c.cargo?.still?.[key] >= c.called[key]);

// ---- Planning in the background (planner.js). A plan can take seconds, and the deck must not stand still for it.
// worked() gives the result if it is there. If not, it asks for it and throws a StillPlanning. Whoever asked says with
// whenPlanned() what to do again once the result is there: by then every result up to that point is kept.
const PLANS_KEPT = 200; // More than any one search needs, or that would never end.
const PLANNER_IDLE_MS = 60000;
const plans = new Map(); // Results by what they were made from, the last used at the end.
const planJobs = new Map(); // Asked for and not there yet: { key, what, input, again: Set of functions }.
let planner = null; // The worker, or null while there is nothing to do.
let planning = null; // The job it works on.
let noPlanner = typeof Worker === 'undefined'; // Then the page works things out itself.
let plannerIdle;
class StillPlanning {
  constructor(job) { this.job = job; }
}
function keepResult(key, made) {
  plans.delete(key);
  plans.set(key, made);
  if (plans.size > PLANS_KEPT) plans.delete(plans.keys().next().value);
}
/** `quick`: takes no time, so it is done here at once. */
function worked(what, input, quick = false) {
  const key = `${what} ${JSON.stringify(input)}`;
  if (!plans.has(key)) {
    if (!quick && !noPlanner) {
      if (!planJobs.has(key)) planJobs.set(key, { key, what, input, again: new Set() });
      throw new StillPlanning(planJobs.get(key));
    }
    keepResult(key, { result: planWork(what, input) });
  }
  const made = plans.get(key);
  keepResult(key, made);
  if (made.failed) throw new Error(`Planning failed: ${made.failed}`);
  return made.result;
}
/** After a StillPlanning: does `again` when that result is there. Any other error goes on. */
function whenPlanned(error, again) {
  if (!(error instanceof StillPlanning)) throw error;
  error.job.again.add(again);
}
/** Nothing to do again for `again` any more: things have changed since it asked. */
const forgetPlanning = (again) => { for (const job of planJobs.values()) job.again.delete(again); };
function stopPlanner() {
  clearTimeout(plannerIdle);
  planner?.terminate();
  planner = planning = null;
}
/** Drops what nobody waits for any more, and starts the next job. What is to be drawn goes before the search for other routes. */
function nextPlanning() {
  for (const job of planJobs.values()) {
    if (job.again.size) continue;
    planJobs.delete(job.key);
    if (planning === job) stopPlanner();
  }
  const first = [...planJobs.values()].find((job) => job.again.has(drawRoute));
  if (planning && first && !planning.again.has(drawRoute)) stopPlanner(); // It starts anew later.
  const job = first ?? planJobs.values().next().value;
  if (planning || !job) return;
  clearTimeout(plannerIdle);
  try {
    planner ??= startPlanner();
    planner.postMessage({ id: job.key, what: job.what, input: job.input });
    planning = job;
  } catch (error) {
    withoutPlanner(error);
  }
}
function startPlanner() {
  const worker = new Worker('planner.js');
  worker.addEventListener('message', ({ data: { id, ...made } }) => {
    if (planner !== worker || planning?.key !== id) return;
    const { again } = planning;
    planning = null;
    planJobs.delete(id);
    keepResult(id, made);
    plannerIdle = setTimeout(stopPlanner, PLANNER_IDLE_MS);
    for (const next of again) next();
    nextPlanning();
  });
  worker.addEventListener('error', (event) => { if (planner === worker) withoutPlanner(event); });
  return worker;
}
/** The worker does not start. Slower for the deck, but there is a plan. */
function withoutPlanner(error) {
  noteError(error, `No background planning: ${error?.message ?? 'the worker did not start'}`);
  noPlanner = true;
  stopPlanner();
  const again = new Set([...planJobs.values()].flatMap((job) => [...job.again]));
  planJobs.clear();
  for (const next of again) setTimeout(next);
}

/** The route for the ticked contracts, or null without the wiki's list. Worked out again only when
 *  something it depends on has changed. */
const planFor = (input) => worked('route', input, Boolean(input.order)); // A given order needs no search.
function currentRoute() {
  if (!wikiOn() || wiki.places.length === 0) return null;
  const ship = chosenShip();
  const capacity = shipHolds(ship);
  const { ready, left } = routeLoads(capacity);
  const start = chosenStart ?? where.place;
  const route = { ready, left, ship, capacity, start, places: [], plan: null };
  if (ready.length === 0) return route;
  const index = (place) => {
    const at = route.places.findIndex((p) => placeKey(p) === placeKey(place));
    return at < 0 ? route.places.push(place) - 1 : at;
  };
  const from = start ? index(start) : null;
  const loads = ready.map((r) => ({
    total: r.total,
    begun: r.begun,
    onBoard: r.onBoard,
    gives: r.gives,
    pickups: r.pickups.map((s) => index(r.at.get(s))),
    drops: r.drops.map((s, i) => ({ at: index(r.at.get(s)), amount: r.amounts[i] })),
  }));
  const legs = route.places.map((a) => route.places.map((b) => legBetween(a, b, wiki.places)));
  route.legs = legs;
  if (legs.some((row) => row.some((leg) => !leg))) route.plan = { error: 'apart' };
  else {
    route.input = { loads, metres: legs.map((row) => row.map((leg) => leg.metres)), start: from, capacity };
    route.plan = planFor(route.input);
    // A round trip is as long either way round. The way with less on board leaves more room to stack.
    while (route.plan.stops && capacity !== null) {
      const less = planFor({ ...route.input, capacity: fullestOf(route.plan) - 1 });
      if (!less.stops || less.metres > route.plan.metres + 1e6 || fullestOf(less) >= fullestOf(route.plan)) break;
      route.plan = less;
    }
    route.short = route.plan;
    keepPlan(route);
  }
  return route;
}

// The shortest route looks only at how much SCU is on board. Cargo that comes on late and leaves last can then
// stand in the way of the rest, so the player can choose another order instead. The deck never does by itself.
const ROUTE_CHOICE_KEY = 'route-choice';
/**
 * { ids: the contracts it was made for, kind: 'short', 'stack' or 'alone', order, alone, before }. It holds while these
 * are delivered. `order`: the stops as first planned, see orderOf. The route keeps to it once cargo is on board, so
 * that it does not change under the player's hands with every pickup and every place. `alone`: a contract's id.
 * `before`: { kind, order, alone } of the order the player had until then.
 */
let routeChoice = readObject(ROUTE_CHOICE_KEY);
let shownOrder = null; // The order as last drawn. Kept from the first pickup on.
const goodOrder = (order) => order === undefined || (Array.isArray(order) && order.every((s) => [s?.load, s?.unload].every((list) => Array.isArray(list) && list.every(Array.isArray))));
const choiceNow = (ready) => (goodOrder(routeChoice.order) && ['short', 'stack', 'alone'].includes(routeChoice.kind) && Array.isArray(routeChoice.ids) && ready.every((r) => routeChoice.ids.includes(r.id)) ? routeChoice : {});
function setRouteChoice(choice) {
  routeChoice = choice;
  store(ROUTE_CHOICE_KEY, JSON.stringify(choice));
}
function chooseRoute(route, kind, plan, alone) {
  const { ready } = route;
  const { order, before, ...now } = choiceNow(ready);
  const free = kind === 'short' && !ready.some((r) => r.begun); // Nothing loaded: the shortest from wherever the player is.
  setRouteChoice({
    ids: ready.map((r) => r.id), kind, alone, order: free ? undefined : orderOf(ready, plan),
    before: route.plan === route.short ? before : { kind: now.kind ?? 'short', alone: now.alone, order: order ?? orderOf(ready, route.plan) },
  });
  drawRoute();
}
/** A plan's stops by the contracts' and their stops' own ids: [{ load: [[id, key]], unload: [[id, key]] }]. */
const orderOf = (ready, plan) => plan.stops.map((s) => ({
  unload: s.unload.map(([c, i]) => [ready[c].id, ready[c].drops[i].key]),
  load: s.load.map(([c, i]) => [ready[c].id, ready[c].pickups[i].key]),
}));
/** The route in a kept order, as far as it is still to do, or null if that does not have all of it. */
function planInOrder(route, order) {
  const { ready, input } = route;
  if (!Array.isArray(order) || !input) return null;
  const tasks = order.flatMap((s) => [['drops', s.unload], ['pickups', s.load]].flatMap(([what, list]) => list.map(([id, key]) => {
    const c = ready.findIndex((r) => r.id === id);
    return [c, ready[c]?.[what].findIndex((x) => x.key === key) ?? -1, what === 'pickups'];
  }))).filter(([c, i]) => c >= 0 && i >= 0);
  const plan = planFor({ ...input, order: tasks });
  return plan.stops ? plan : null;
}
const samePlan = (a, b) => JSON.stringify(a.stops?.map((s) => [s.at, s.load, s.unload])) === JSON.stringify(b.stops?.map((s) => [s.at, s.load, s.unload]));
/** Keeps to the order the player chose or is flying, in place of the shortest. */
function keepPlan(route) {
  const plan = planInOrder(route, choiceNow(route.ready).order) ?? (route.ready.some((r) => r.begun) ? planInOrder(route, shownOrder) : null);
  route.kept = Boolean(plan);
  if (plan && !samePlan(plan, route.short)) route.plan = plan;
}
/** Notes the order drawn, and keeps it from the first pickup on. */
function keepShownOrder(route) {
  if (!route?.plan?.stops) return;
  const { ready, plan, kept } = route;
  shownOrder = orderOf(ready, plan);
  const choice = choiceNow(ready);
  if (contractsSaved && ready.some((r) => r.begun) && !(kept && choice.order)) setRouteChoice({ ...choice, ids: ready.map((r) => r.id), kind: choice.kind ?? 'short', order: shownOrder });
}
/** The SCU that has to be moved out of the way on a route, Infinity without a load plan, or 0 if that is not known. */
function inWayOn(route, plan) {
  const stowage = stowageFor({ ...route, plan });
  return stowage?.why === 'full' ? Infinity : stowage?.plan?.moved ?? 0;
}
const fullestOf = (plan) => Math.max(plan.held, ...plan.stops.map((s) => s.held));
/** The shortest plan with rules as for planRoute, but with the contracts' and stops' own ids. */
function planWith(route, { capacity, after = [] }) {
  const { ready, input } = route;
  const own = after.flatMap(([id, pickup, other, drop]) => {
    const c = ready.findIndex((r) => r.id === id);
    const o = ready.findIndex((r) => r.id === other);
    const i = ready[c]?.pickups.findIndex((s) => s.key === pickup) ?? -1;
    const j = ready[o]?.drops.findIndex((s) => s.key === drop) ?? -1;
    return i < 0 || j < 0 ? [] : [[c, i, o, j]];
  });
  return planFor({ ...input, ...(capacity ? { capacity: Math.min(capacity, input.capacity ?? Infinity) } : {}), ...(own.length ? { after: own } : {}) });
}
/** The rules that keep cargo from standing in the way at the first stop where some does on this route. */
function rulesFor({ plan, units }) {
  const { blocks = [] } = plan.steps.find((s) => s.blocks.length) ?? {}; // None if boxes only have to be moved to get others in.
  return blocks.flatMap(({ unit, of }) => {
    const { contract: r, pickups } = units[unit];
    return of.map((id) => units[id]).filter((u) => u.contract !== r)
      .flatMap((u) => pickups.flatMap((i) => u.drops.map((j) => [r.id, r.pickups[i].key, u.contract.id, u.contract.drops[j].key])));
  });
}
/**
 * Looks for the shortest route with less to move than `least`: by loading what stands in the way only after
 * the cargo behind it is delivered, and by having less and less on board at once.
 */
function findStackable(route, least) {
  let best = null;
  const better = (plan, moved) => moved < (best?.moved ?? least) || (best && moved === best.moved && plan.metres < best.plan.metres);
  const after = [];
  for (let plan = route.short, tries = 0; tries < 8; tries += 1) {
    const stowage = stowageFor({ ...route, plan });
    const rules = stowage?.plan?.moved ? rulesFor(stowage) : [];
    if (!rules.length) break;
    after.push(...rules);
    plan = planWith(route, { after });
    if (!plan.stops) break;
    const moved = inWayOn(route, plan);
    if (better(plan, moved)) best = { plan, moved };
    if (moved === 0) break;
  }
  let most = fullestOf(route.short);
  for (let tries = 0; tries < 5 && most > 1; tries += 1) {
    const plan = planWith(route, { capacity: most - 1 });
    if (!plan.stops || (best?.moved === 0 && plan.metres >= best.plan.metres)) break;
    const moved = inWayOn(route, plan);
    if (better(plan, moved)) best = { plan, moved };
    most = Math.min(most - 1, fullestOf(plan));
  }
  return best;
}
/** Looks for the shortest route that keeps one of the contracts apart from all others. */
function findAlone(route) {
  const found = [];
  for (const [i, r] of route.ready.entries()) {
    const plan = route.ready.length > 1 ? planFor({ ...route.input, alone: i }) : {};
    if (plan.stops) found.push({ plan, id: r.id });
  }
  let best = null;
  for (const one of found.sort((a, b) => a.plan.metres - b.plan.metres).slice(0, 4)) {
    const moved = inWayOn(route, one.plan);
    if (!best || moved < best.moved) best = { ...one, moved };
    if (best.moved === 0) break;
  }
  return best;
}
let others = { key: '' }; // The other routes, { key, stack, alone, done, look }, looked for in the background.
function otherRoutes(route, least) {
  const key = JSON.stringify([route.input, route.ship.cls, loadEnd(route.ship), loaderOf(route.ship), least, route.ready.map((r) => [r.id, r.info.limit, r.got, r.begun ? r.c.cargo.stow?.boxes : null])]);
  if (others.key === key) return others;
  stopLooking();
  const mine = { key, stack: null, alone: null, done: false };
  others = mine;
  mine.look = () => {
    if (others !== mine) return;
    try {
      mine.stack = findStackable(route, least);
      mine.alone = findAlone(route);
    } catch (error) {
      whenPlanned(error, mine.look);
      nextPlanning();
      return;
    }
    mine.done = true;
    drawRoute();
  };
  setTimeout(mine.look, 30);
  return mine;
}
function stopLooking() {
  forgetPlanning(others.look);
  others = { key: '' };
}
const moveWords = (stowage) => (stowage?.why === 'full' ? 'too full: boxes to move to get others in, or without a place' : !stowage?.plan ? '' : stowage.plan.moved ? `${plural(stowage.plan.moves, 'box', 'boxes')} to move (${stowage.plan.moved} SCU)` : 'nothing to move') + (stowage?.plan?.mixed ? ', boxes that look alike get mixed' : '');
/** The routes to choose from, if cargo is in the way on the player's or the shortest, or there is a shorter one:
 *  { words, offers: [{ what, name, way, title, alone, note, choose }], notes }, or null. Worked out before anything is drawn. */
function routeChoices(route) {
  if (!route?.short?.stops || !route.ship) return null;
  const { ready, plan, short } = route;
  const choice = choiceNow(ready);
  const lone = ready.find((r) => r.id === choice.alone);
  const kind = plan === short ? 'short' : choice.kind === 'alone' && lone ? 'alone' : choice.kind === 'stack' ? 'stack' : 'kept';
  const least = inWayOn(route, short);
  const mine = plan === short ? least : inWayOn(route, plan);
  const shorter = plan !== short && short.metres < plan.metres - 1e9;
  if (mine === 0 && !shorter && kind !== 'alone') return null;
  const found = least === 0 ? { done: true } : otherRoutes(route, least);
  const full = plan.over && plan.stops.find((s) => s.held > route.capacity);
  const words = full ? `In this order, up to ${full.held} SCU would be on board after ${stopPlace(route, full).name}, and the ${route.ship.name} holds ${route.capacity}. Choose what to do:`
    : mine === Infinity ? `${plan === short ? 'On the shortest route' : 'In this order'} the hold gets too full to load everything without moving other boxes first, or some find no place. The plan below says which. Choose what to do:`
      : mine ? `${plan === short ? 'On the shortest route' : 'In this order'}, some cargo comes on board in the way of cargo that leaves earlier. Choose what to do:`
        : kind === 'alone' ? 'You chose to keep one contract apart:'
          : least === Infinity ? 'There is a shorter route, but the hold gets too full on it to load everything without moving other boxes first:' : least ? 'There is a shorter route, but some cargo would be in the way on it:' : 'From here there is a shorter order than yours:';
  const offers = [];
  const offer = (what, name, way, title, alone) => {
    if (offers.some((o) => samePlan(o.way, way))) return;
    const note = `${gigametres(way.metres)} · ${way.over ? 'more than the ship holds' : moveWords(stowageFor({ ...route, plan: way })) || 'not known what is in the way'}`;
    offers.push({ what, name, way, title, alone, note, choose: () => chooseRoute(route, { short: 'short', alone: 'alone', before: choice.before?.kind }[what] ?? 'stack', way, alone) });
  };
  const aloneWords = (r) => [`${nameOf(r)} on its own`, `${nameOf(r)} is never on board together with another contract's cargo.`];
  offer('short', least && least !== Infinity ? 'Shortest, and move cargo' : 'Shortest', short, least ? 'The Load master lists the boxes to move at each stop.' : 'The shortest by distance, from where you are.');
  if (kind === 'stack') offer('stack', 'Another order of stops', plan, 'The order you chose. It stays as it is.');
  if (kind === 'kept') offer('kept', 'The order you are flying', plan, 'It stays as it is until you choose another, also when you load or unload something early.');
  if (kind === 'alone') offer('alone', aloneWords(lone)[0], plan, aloneWords(lone)[1], lone.id);
  const other = found.stack;
  // The one chosen earlier may not be the best any more, such as with amounts entered since.
  if (other && (plan === short || other.moved < mine || (other.moved === mine && other.plan.metres < plan.metres - 1e9))) offer(kind === 'stack' ? 'better' : 'stack', kind === 'stack' ? 'A better order of stops' : 'Another order of stops', other.plan, 'The shortest order the deck found with less to move.');
  const r = kind === 'alone' ? null : ready.find((x) => x.id === found.alone?.id);
  if (r) offer('alone', aloneWords(r)[0], found.alone.plan, aloneWords(r)[1], r.id);
  const before = planInOrder(route, choice.before?.order);
  if (before) offer('before', 'The order you had', before, 'The one you had before you chose another.', choice.before.alone);
  const notes = !found.done ? ['Looking for other orders…'] : offers.length === 1 ? ['The deck found no other order with less to move.'] : [];
  const unsure = ready.filter((x) => x.split && x.open > 1);
  if (unsure.length && (mine || least)) notes.push(`This is the worst case for ${unsure.map(nameOf).join(' and ')}: the game does not say how much is at each pickup, so the deck keeps room for all of it from the first.${unsure.some((x) => x.asks) ? ' Enter how much came up as you load it, here or in the Route view, and the plan uses that.' : ''}`);
  return { words, offers, notes };
}
function drawRouteChoices(pane, route) {
  if (route.waiting) element('p', pane, route.failed ? 'The deck could not work out what would be in the way on this route.' : 'Working out what would be in the way on this route…').className = 'quiet';
  if (!route.choices) return;
  const { words, offers, notes } = route.choices;
  const box = element('div', pane);
  box.className = 'choices';
  const title = element('p', box, words);
  title.id = `choices-${pane.id}`;
  const group = element('div', box);
  group.setAttribute('role', 'group');
  group.setAttribute('aria-labelledby', title.id);
  for (const offer of offers) {
    const button = element('button', group);
    button.type = 'button';
    button.dataset.focus = `choice ${offer.what}`;
    button.title = offer.title;
    button.setAttribute('aria-pressed', String(route.plan === offer.way));
    element('b', button, offer.name);
    element('span', button, offer.note);
    button.addEventListener('click', () => { if (route.plan !== offer.way) offer.choose(); });
  }
  for (const note of notes) element('p', box, note).className = 'quiet';
}

/** Where a contract's cargo still has to go: " → Gaslight". */
const boundFor = (r) => ` → ${[...new Set(r.drops.map((s) => s.place?.name ?? 'place not known'))].join(' + ') || 'place not known'}`;

/** The stops done so far of the contracts in the route, in the order they were done:
 *  [{ place, did: [{ what, text, contract, key }] }]. The game counts a pickup as done once the cargo is
 *  handed over, before it is in the ship: so it stays on the list until its contract is delivered. */
function stopsDone(ready) {
  const all = ready.flatMap((r) => [
    ...r.loaded.map((s) => ({
      what: 'Loaded', s, contract: r, key: r.marked.includes(s.key) ? s.key : null, open: s.state !== 'complete' && !r.marked.includes(s.key) ? s.key : null,
      text: `${r.got[s.key] ? `${r.got[s.key]} of ` : r.split ? 'part of ' : ''}${r.stale ? 'up to ' : ''}${r.total} SCU ${r.good}${boundFor(r)}`,
    })),
    ...r.delivered.map((s) => ({ what: 'Unloaded', s, contract: r, tag: s.tag, key: null, text: s.load ? `${s.load.total} SCU ${s.load.commodity ?? 'cargo'}` : r.good })),
  ]).map((d) => ({ ...d, at: (d.open ? d.contract.c.called[d.open] : undefined) ?? d.contract.c.objectives[d.s.key]?.at ?? d.contract.c.objectives[d.s.textKey]?.at ?? Infinity }));
  const done = [];
  for (const d of all.sort((a, b) => (a.at === b.at ? 0 : a.at - b.at))) {
    const last = done.at(-1);
    if (last && d.s.place && last.place?.name === d.s.place.name) last.did.push(d);
    else done.push({ place: d.s.place, did: [d] });
  }
  return done;
}

const lettersOf = (some) => [...new Set(some.map((r) => r.c.letter ?? titleOf(r.c)))].sort().join(' and ');
/** The contracts with cargo at a stop that the route does not load there: what it comes back for once
 *  there is room, and what is not in the route: [{ c, drops, later, note }]. `stop` is null for a place
 *  `here` that comes before the stops. */
function alsoHere(route, stop, here = null) {
  const { ready, plan } = route;
  if (!here) {
    const [c0, i0] = stop.unload[0] ?? stop.load[0];
    here = (stop.unload.length ? ready[c0].drops[i0] : ready[c0].pickups[i0]).place;
  }
  // `where` depends on how the deck knows the place, so the wiki's list settles it if they differ.
  const listed = (place) => listedPlace(place, wiki.places);
  const isHere = (s) => {
    if (!s.place || plainName(s.place.name) !== plainName(here.name)) return false;
    if (s.place.where === here.where || !s.place.where || !here.where) return true;
    const [a, b] = [listed(s.place), listed(here)];
    return Boolean(a && b) && placeKey(a) === placeKey(b);
  };
  const n = stop ? plan.stops.indexOf(stop) : -1;
  const found = [];
  for (const [id, c] of listedContracts()) {
    if (c.ended || !isCargoContract(c)) continue;
    const k = ready.findIndex((r) => r.id === id);
    if (k < 0) {
      const stops = stopsOf(c);
      const marked = Array.isArray(c.cargo?.aboard) ? c.cargo.aboard : [];
      if (stops.pickups.some((s) => s.state === 'active' && !marked.includes(s.key) && !takenUp(c, s.key) && isHere(s))) {
        found.push({ c, drops: stops.drops.filter((s) => s.state === 'active'), later: false, note: 'not in this route' });
      }
      continue;
    }
    const later = plan.stops.findIndex((s, j) => j > n && s.load.some(([o, i]) => o === k && isHere(ready[k].pickups[i])));
    if (later < 0) continue;
    // What is delivered before the route comes back.
    const gone = plan.stops.slice(Math.max(0, n), later).flatMap((s) => s.aboard.map((a) => a.contract))
      .filter((o) => !plan.stops[later].aboard.some((a) => a.contract === o)).map((o) => ready[o]);
    found.push({ ...ready[k], later: true, note: `to keep room: the route comes back${gone.length ? ` once ${lettersOf(gone)} ${new Set(gone).size > 1 ? 'are' : 'is'} delivered` : ' for it'}` });
  }
  return found;
}
/** What to do at a stop, in words: [{ what, text, note, key, contract }]. */
function stopActions(route, stop) {
  const { ready } = route;
  const others = alsoHere(route, stop);
  const about = (r) => (r.stale ? 'up to ' : '');
  return [
    ...stop.unload.map(([c, i]) => {
      const r = ready[c];
      const amount = r.amounts[i];
      return { what: 'Unload', contract: r, tag: r.drops[i].tag, text: amount === null ? `${r.good}, amount here not known` : `${about(r)}${amount} SCU ${r.drops[i].load?.commodity ?? r.good}` };
    }),
    ...stop.load.map(([c, i]) => {
      const r = ready[c];
      const called = r.c.called?.[r.pickups[i].key];
      const same = [...stop.load.filter(([o]) => o !== c).map(([o]) => ready[o]), ...others].filter((o) => goodsOf(o).some((g) => goodsOf(r).includes(g)));
      return {
        what: 'Load', contract: r, key: r.pickups[i].key,
        called: called ? `called up at ${clock.format(called)}: mark it once it is on board` : '',
        overlap: same.length && !called ? `Same goods as ${lettersOf(same)} here: bring up one contract at a time` : '',
        text: `${r.got[r.pickups[i].key] ? `${r.got[r.pickups[i].key]} of ` : r.split ? 'part of ' : ''}${about(r)}${r.total} SCU ${r.good}${boundFor(r)}`,
        note: r.partly ? 'partly delivered: the deck cannot tell if the rest is on board' : r.got[r.pickups[i].key] ? `one of ${r.of} pickups, amount entered by you` : r.split ? `one of ${r.of} pickups, amount here not given` : '',
      };
    }),
    ...others.map((o) => ({ what: o.later ? 'Leave' : 'Also', contract: o, text: `${goodsOf(o).join(', ') || 'cargo'}${boundFor(o)}`, note: o.note, leave: true })),
  ];
}
const stopPlace = (route, stop) => {
  const [c, i] = stop.unload[0] ?? stop.load[0];
  const r = route.ready[c];
  const own = (stop.unload.length ? r.drops[i] : r.pickups[i]).place;
  return { ...own, name: placeWords(own), facilities: own, system: route.places[stop.at].system };
};
const startName = (place) => `${place.name} (${place.system[0].toUpperCase()}${place.system.slice(1)})`;

const WAIT_SHOWN_MS = 250; // Shorter waits are not worth a word.
let waitingSince = null;
let waitTimer;
function drawRoute() {
  forgetPlanning(drawRoute);
  clearTimeout(waitTimer);
  const seen = (pane) => deckLayout.isLarge(pane.slice(5));
  let route;
  let stowage;
  try {
    route = currentRoute();
    keepShownOrder(route);
    stowage = currentStowage(route); // Also with the window closed: it notes where cargo goes as it is loaded.
    // The search for other orders takes long, so only for the large view, where they can be chosen.
    if (deckLayout.isLarge('route') || deckLayout.isLarge('load')) { if (route) route.choices = routeChoices(route); } else stopLooking();
  } catch (error) {
    if (!(error instanceof StillPlanning)) { drawNoPlan(error, route, seen); return; }
    whenPlanned(error, drawRoute);
    nextPlanning();
    waitingSince ??= performance.now();
    const left = waitingSince + WAIT_SHOWN_MS - performance.now();
    if (left > 0) waitTimer = setTimeout(drawRoute, left);
    else drawWaiting(route, seen);
    return;
  }
  nextPlanning();
  waitingSince = null;
  if (seen('pane-route')) drawRoutePane(route);
  if (deckLayout.needsLoad()) { // For the window, or for the modules that show the same stage.
    const load = $('load-view');
    keepFocus(load, () => buildLoad(load, route, stowage), () => load.querySelector('[data-focus]') ?? $('contracts-done'));
    endWaiting(load);
  }
  deckLayout.drawModules(route, stowage);
  drawNextStop(route);
  if (route && route.ready.length + route.left.length) refreshShip(route.ship);
}
function drawRoutePane(route) {
  const pane = $('route-view');
  keepFocus(pane, () => buildRoute(pane, route), () => pane.querySelector('[data-focus]') ?? $('contracts-done'));
  const panel = $('cargo-plan');
  keepFocus(panel, () => buildPlan(route), () => $('contracts-done'));
  endWaiting(pane);
}
/** While a plan is worked out: what is there already, and a word that the rest takes a moment. */
function drawWaiting(route, seen) {
  if (route) {
    drawNextStop(route);
    if (seen('pane-route')) drawRoutePane(Object.assign(route, { waiting: true }));
  }
  for (const [pane, view, what] of [['pane-route', 'route-view', 'route'], ['pane-load', 'load-view', 'load plan']]) {
    const node = $(view);
    if (!seen(pane) || node.dataset.waiting === '' || (route && what === 'route')) continue;
    const old = node.childElementCount > 0;
    const line = element('p', node, `Working out the ${what}. This can take a few seconds.${old ? ' Below is the one from before.' : ''}`);
    line.className = 'waiting';
    line.setAttribute('role', 'status');
    node.prepend(line);
    node.dataset.waiting = '';
  }
}
/** When planning failed, by a fault in the deck or in a ship's data: says so instead of waiting on. */
function drawNoPlan(error, route, seen) {
  noteError(error);
  nextPlanning();
  waitingSince = null;
  if (route) {
    drawNextStop(route);
    if (seen('pane-route')) drawRoutePane(Object.assign(route, { waiting: true, failed: true }));
  }
  for (const [pane, view, what] of [['pane-route', 'route-view', 'route'], ['pane-load', 'load-view', 'load plan']]) {
    if (!seen(pane) || (route && what === 'route')) continue;
    const node = $(view);
    keepFocus(node, () => {
      node.replaceChildren();
      drawShipChoice(node);
      element('p', node, `The deck could not work out this ${what}. Another ship or other contracts may work. What went wrong is in the crash log.`).className = 'warning';
    }, () => node.querySelector('[data-focus]') ?? $('contracts-done'));
    endWaiting(node);
  }
  if (route) refreshShip(route.ship);
}
function endWaiting(node) {
  delete node.dataset.waiting;
  node.querySelector(':scope > .waiting')?.remove();
}

function drawNextStop(route) {
  const next = settings.nextStop ? route?.plan?.stops?.[0] : null;
  const node = $('next-stop');
  setHidden(node, !next);
  if (!next) return;
  const place = stopPlace(route, next);
  const here = !chosenStart && hereNow();
  const arrived = here && next.leg === 0;
  const far = next.leg === null ? '' : arrived ? ' · here' : ` · ${gigametres(next.leg)}`;
  setText(node, `Next: ${place.name}${far}`);
  const from = next.leg === null || arrived ? '' : `${gigametres(next.leg)} in a straight line from ${route.start.name}${here || chosenStart ? '' : ', where you were last seen'}.\n`;
  const tip = `${from}${stopActions(route, next).map((a) => `${a.what} ${a.text}`).join('\n')}${route.capacity === null ? '\nHow much your ship holds is not known, so the route does not check for room.' : ''}`;
  if (node.title !== tip) node.title = tip;
}

/** A field for the SCU that one of several pickups gives, which the game does not say. */
function drawGot(line, r, key, name) {
  const label = element('label', line);
  label.className = 'got';
  label.title = 'How much this pickup gives: count it at the freight elevator. The game does not tell the deck.';
  const scu = element('input', label);
  scu.dataset.focus = `got ${r.id} ${key}`;
  scu.setAttribute('aria-label', `SCU of ${nameOf(r)} at ${name}`);
  Object.assign(scu, { type: 'number', min: '1', max: '100000', step: '1', placeholder: '?', defaultValue: r.c.cargo.got?.[key] ? String(r.c.cargo.got[key]) : '' });
  label.append(' SCU here');
  scu.addEventListener('change', () => {
    scu.defaultValue = scu.value; // Entered: the list may be drawn again.
    const amount = Math.round(Number(scu.value));
    const { stow } = r.c.cargo;
    // Where this and the rest were planned was for other amounts, but some of those places will do. What other pickups gave stays where it is.
    const mine = ([k]) => !k.includes('@') || k.endsWith(`@${key}`);
    const all = Object.entries(stow?.boxes ?? {});
    const was = all.filter(mine).flatMap(([, list]) => (Array.isArray(list) ? list : []));
    const boxes = Object.fromEntries(all.filter((entry) => !mine(entry)));
    setCargo(r.id, { got: { ...r.c.cargo.got, [key]: amount > 0 ? amount : undefined }, ...(stow ? { stow: { ...stow, boxes, was } } : {}) });
  });
}
/** A cargo in the route, with the contract it is for: its letter or its drop-off's tag, title and company. */
function drawCargo(line, { what, text, contract, tag, note, called, overlap }) {
  element('small', line, what);
  drawLetter(line, contract.c, tag);
  const words = element('span', line, text);
  words.className = 'cargo';
  element('small', words, [titleOf(contract.c), wikiContract(contract.c)?.giver, note, called].filter(Boolean).join(' · '));
  if (overlap) element('small', words, overlap).className = 'warning';
}

function buildRoute(pane, route) {
  pane.replaceChildren();
  const say = (text, className = 'quiet') => { element('p', pane, text).className = className; };
  if (!wikiOn()) {
    say(contractsSaved ? 'The route needs the Star Citizen Wiki lookup, for the distances. Turn it on in Settings › General.' : 'Routes are planned only for your own contracts, not for mock data or a replay.');
    return;
  }
  if (!route) {
    say(wikiBusy ? 'Asking the Star Citizen Wiki for its stations…' : 'The deck has no station positions from the Star Citizen Wiki yet.');
    return;
  }
  const opts = element('div', pane);
  opts.className = 'opts';
  const start = element('select', element('label', opts, 'Start '));
  start.dataset.focus = 'start';
  const seen = where.place;
  element('option', start, seen ? `${hereNow() ? 'Where you are' : `Last seen at ${clock.format(where.at)}`}: ${startName(seen)}` : 'Not known: at the best first stop').value = '';
  for (const system of [...new Set(wiki.places.map((p) => p.system))].sort()) {
    const group = element('optgroup', start);
    group.label = system[0].toUpperCase() + system.slice(1);
    for (const p of wiki.places.filter((x) => x.system === system && Number.isFinite(x.x) && takesCargo(x)).sort((a, b) => a.name.localeCompare(b.name))) {
      const option = element('option', group, p.name);
      option.value = placeKey(p);
      option.selected = Boolean(chosenStart) && placeKey(chosenStart) === placeKey(p);
    }
  }
  start.addEventListener('change', () => {
    chosenStart = wiki.places.find((p) => placeKey(p) === start.value) ?? null;
    drawRoute();
  });
  drawShipChoice(opts);

  const { ready, left, plan, capacity, ship } = route;
  const done = stopsDone(ready);
  if (ready.length === 0 && left.length === 0) {
    say('Tick cargo contracts in the Contracts view to plan a route.');
    return;
  }
  const order = comingUp();
  if (order) {
    const line = element('p', pane);
    line.className = 'coming';
    drawOrder(line, order);
    if (order.mixed) element('small', line, MIXED);
  }
  const all = ready.reduce((sum, r) => sum + r.total, 0);
  const over = capacity !== null && plan?.stops && plan.held > capacity;
  if (plan?.stops) {
    const sum = element('div', pane);
    sum.className = 'sum';
    const fact = (value, words) => {
      const node = element('span', sum);
      element('b', node, value);
      node.append(` ${words}`);
      return node;
    };
    const order = fact(gigametres(plan.metres), plan !== route.short ? (['stack', 'alone'].includes(choiceNow(ready).kind) ? 'the route you chose' : 'the order you are flying') : plan.exact ? 'shortest route' : 'shortest route found');
    order.title = plan !== route.short ? (route.short.stops ? `The shortest is ${gigametres(route.short.metres)}.` : 'The deck finds no order that keeps within what the ship holds.') : plan.exact ? 'The shortest by distance. Flying time can differ.' : 'There are too many orders to try them all, so a shorter one may exist.';
    fact(String(plan.stops.length), `${plan.stops.length === 1 ? 'stop' : 'stops'}${done.length ? ' left' : ''}`);
    const fullest = Math.max(plan.held, ...plan.stops.map((s) => s.held));
    if (over) fact(String(all), 'SCU left to deliver');
    else fact(`${ready.some((r) => r.split || r.stale) ? 'up to ' : ''}${fullest}`, capacity === null ? 'SCU at the fullest' : `of ${capacity} SCU at the fullest`);
    const known = ready.map((r) => wikiContract(r.c));
    if (known.every((k) => k?.reputation?.length)) {
      const totals = {};
      for (const { scope, amount } of known.flatMap((k) => k.reputation)) totals[scope] = (totals[scope] ?? 0) + amount;
      const [scope, amount] = Object.entries(totals).sort(([, a], [, b]) => b - a)[0];
      const node = fact(reputationText({ scope, amount }), 'reputation');
      node.title = Object.entries(totals).map(([s, n]) => reputationText({ scope: s, amount: n })).join('\n');
    }
    if (capacity === null) say(ship && lookingUp === ship.cls ? `Looking up how much the ${ship.name} holds on FleetYards.net…` : ship && settings.fleetyards ? `How much the ${ship.name} holds is not known, so the route does not check for room.` : 'What your ship holds is not known, so the route does not check for room. The FleetYards.net lookup in Settings › General tells it.');
    else if (over) {
      const started = ready.filter((r) => r.begun);
      say(`The ${plural(started.length, 'contract')} you have started ${started.length === 1 ? 'is' : 'are'} ${plan.held} SCU in all, ${plan.held - capacity} more than the ${ship.name} holds. The deck cannot tell how full it is now: go by the ship's own cargo figures, and deliver some before you load the rest.`, 'warning');
    } else if (all > capacity) say(`These ${plural(ready.length, 'contract')} are ${all} SCU in all and the ${ship.name} holds ${capacity}, so they will not all fit at once. The route delivers some before it loads others: at each stop, load only what it lists.`, 'warning');
    if (capacity !== null && !over && boxCount(packBoxes(fullestLoad(route).boxes, goodHolds(shipCargo[ship.cls].data)).left)) say(`${all > capacity ? 'At the fullest, the' : 'The'} SCU fit the ${ship.name}, but by the deck's estimate the boxes do not. See the cargo plan below.`, 'warning');
  } else if (plan) {
    say({
      many: 'These contracts have more than 30 pickups and drop-offs, too many for the deck to put in order. Untick some.',
      apart: 'The wiki does not list a way between two of the star systems, so there is no route for all of these. Untick some.',
      none: 'No order of these stops keeps within what the ship holds. Untick some, or choose a larger ship.',
    }[plan.error], 'warning');
  }
  for (const { id, c, why, choose } of left) {
    const line = element('p', pane, `Not in this route: ${c.letter ? `${c.letter}, ` : ''}${titleOf(c)}, because ${why}. `);
    line.className = 'warning';
    if (choose) drawChoose(line, id, c);
  }
  if (!plan?.stops && done.length === 0) return;
  for (const r of ready.filter((x) => x.wrong)) say(`The amounts you entered for the pickups of ${nameOf(r)} do not add up to its ${r.total} SCU, so they are not used.`, 'warning');
  drawRouteChoices(pane, route);
  const list = element('ol', pane);
  for (const { place, did } of done) {
    const item = element('li', list);
    item.className = 'done';
    const tick = element('span', item, '✓');
    tick.className = 'n';
    tick.setAttribute('aria-label', 'Done');
    const name = element('span', item, place ? placeWords(place) : UNKNOWN_PLACE);
    name.className = 'stop';
    if (place?.where) element('small', name, place.where);
    element('span', item, 'Done').className = 'leg';
    for (const d of did) {
      const line = element('div', item);
      line.className = 'do';
      drawCargo(line, { ...d, note: d.key ? 'marked by you' : d.open ? 'called up: the game has not ticked it off, which it often does not' : '' });
      if (d.what === 'Loaded' && d.contract.asks) drawGot(line, d.contract, d.s.key, place ? placeWords(place) : UNKNOWN_PLACE);
      if (d.open) {
        const back = element('button', line, 'Some is still there');
        back.type = 'button';
        back.title = 'Puts this pickup back on the route.';
        back.dataset.focus = `still ${d.contract.id} ${d.open}`;
        back.setAttribute('aria-label', `Some ${d.contract.good} of ${titleOf(d.contract.c)} is still at ${place ? placeWords(place) : UNKNOWN_PLACE}`);
        back.addEventListener('click', () => setCargo(d.contract.id, { still: { ...d.contract.c.cargo.still, [d.open]: Date.now() } }));
      }
      if (!d.key) continue;
      const undo = element('button', line, 'Not on board');
      undo.type = 'button';
      undo.dataset.focus = `undo ${d.contract.id} ${d.key}`;
      undo.setAttribute('aria-label', `${d.contract.good} of ${titleOf(d.contract.c)} is not on board`);
      undo.addEventListener('click', () => setCargo(d.contract.id, { aboard: d.contract.marked.filter((k) => k !== d.key) }));
    }
  }
  if (!plan?.stops) return;
  let before = route.start ? 0 : null;
  plan.stops.forEach((stop, i) => {
    const item = element('li', list);
    if (i === 0) item.className = 'next';
    element('span', item, String(i + 1)).className = 'n';
    const place = stopPlace(route, stop);
    const name = element('span', item, place.name);
    name.className = 'stop';
    element('small', name, place.where || startName(route.places[stop.at]).replace(/^.*\((.*)\)$/, '$1'));
    const jumps = before === null ? 0 : route.legs[before][stop.at].jumps;
    const leg = element('span', item, stop.leg === null ? 'Start here' : stop.leg === 0 ? (hereNow() && !chosenStart ? 'You are here' : 'At the start') : gigametres(stop.leg));
    leg.className = 'leg';
    if (jumps) element('small', leg, ` by ${jumps === 1 ? 'a jump point' : `${jumps} jump points`}`);
    before = stop.at;
    for (const action of stopActions(route, stop)) {
      const line = element('div', item);
      line.className = 'do';
      drawCargo(line, action);
      if (action.leave) line.classList.add('leave');
      if (action.what !== 'Load') continue;
      if (action.contract.asks) drawGot(line, action.contract, action.key, place.name);
      const mark = element('button', line, 'Mark on board');
      mark.type = 'button';
      mark.title = 'Mark this cargo as already on board. The deck notices most pickups by itself.';
      mark.dataset.focus = `aboard ${action.contract.id} ${action.key}`;
      mark.setAttribute('aria-label', `${action.contract.good} from ${place.name} is on board`);
      mark.addEventListener('click', () => setCargo(action.contract.id, { aboard: [...new Set([...action.contract.marked, action.key])] }));
    }
    const sure = stop.aboard.every((a) => a.sure && !route.ready[a.contract].stale);
    const hold = element('div', item, capacity !== null && stop.held > capacity ? 'How full the ship is after this stop is not known' : stop.held ? `${sure ? '' : 'Up to '}${stop.held} SCU on board after this stop` : 'Empty after this stop');
    hold.className = 'hold';
    const found = facilitiesOf(place.facilities, wiki.places.filter((p) => p.system === place.system));
    if (found && takesCargo(found) && !found.dock) {
      hold.append(' · ');
      element('span', hold, 'no loading dock listed').className = 'warning';
    }
    if (found?.pad && !found.hangar) hold.append(` · no hangar listed, pad ${found.pad}`);
  });
}

// ---- The Load master view (loadmaster.js finds the places): for each stop of the route, what to load in
// which order, where it goes, and what is in the way. The deck cannot see the hold. It takes cargo to be
// where the plan had it when it came on board, unless the player says it is elsewhere.
const LOAD_END_KEY = 'load-from';
let loadEnds = readObject(LOAD_END_KEY); // class name -> 'front', 'rear' or 'open', as the player chose
/** Which end a ship is loaded from, and who says so: see shipEnd in ships.js. */
const rampOf = (ship) => shipEnd(ship.cls, shipCargo[ship.cls]?.data, loadEnds[ship.cls], doorsOf(ship));
/** What is known of the door of each grid, for the ships where those differ, or null: see gridDoors in ships.js. For a ship with
 *  grids that loadRows can't make rows of, those of ownGrids. An answer from before the deck asked how such grids are turned does not do. */
function doorsOf(ship) {
  const { data, format } = shipCargo[ship.cls] ?? {};
  const holds = goodHolds(data);
  return gridDoors(ship.cls, data, holds) ?? (format === SHIP_CARGO_FORMAT && holds.length && !loadRows(holds, 'rear') ? ownGrids(holds) : null);
}
const LOADER_KEY = 'load-by';
let loaders = readObject(LOADER_KEY); // class name -> 'hand' or 'station', as the player chose
const loaderOf = (ship) => loadedBy(ship.cls, shipCargo[ship.cls]?.data, loaders[ship.cls]);
let endsShown = ''; // The ship for which the player asked to choose one end after all.
const loadEnd = (ship) => rampOf(ship).end;
/** The end to plan for. An open ship is filled from the front to the rear, without gaps. Boxes there can be
 *  reached from more sides, but others can still hold them in: what the plan puts in their way may need moving. */
const planEnd = (ship) => (loadEnd(ship) === 'open' ? 'rear' : loadEnd(ship));
let loadStop = { key: '', at: 0, loaded: false }; // The stop shown, and whether its loading or its unloading.

/**
 * The load plan for the route, or null if there is no route or ship to plan for:
 * { why } if there is no plan: 'end' (which end the ramp is at is not known), 'station' (its loader picks the grids), 'old' (the deck
 * needs newer data on the ship), 'limit', 'where'
 * (`unknown`: contracts on board, not known where), 'full' (only without `partly`); else { rows, units, plan }. A unit is one
 * contract's cargo for one drop-off: { contract, boxes, scu, good, to, tag }. If some of its boxes find no place, `boxes` and
 * `scu` are without them, `loose` is those as { size: count } and `whole` the SCU with them. `later`: the units still to load, `none` and `away`: for each stop the units to
 * load and to unload there of which no box has a place.
 */
function currentStowage(route) {
  const made = stowageFor(route, true);
  made?.note?.();
  return made;
}
/** The same, without noting anything: for any route. `partly`: a plan without the boxes that find no place, rather than none. */
function stowageFor(route, partly = false) {
  if (!route?.plan?.stops || !route.ship || route.capacity === null) return null;
  const { ready, ship } = route;
  const holds = goodHolds(shipCargo[ship.cls].data);
  const end = planEnd(ship);
  const doors = doorsOf(ship);
  if (doors?.own) return loaderOf(ship) === 'station' ? { why: 'station' } : stowageWith(route, 'doors', () => doors.rows, partly);
  if (!loadRows(holds, 'rear')) return { why: 'old' };
  if (!end) return { why: 'end' };
  if (end !== 'doors') return stowageWith(route, end, () => loadRows(holds, end), partly);
  const { grids } = doors;
  const plan = (all, part) => stowageWith(route, end, (cargo) => doorRows(holds, grids, wholeRooms(holds, grids, cargo, all)), part);
  const made = plan(false, false);
  // More rooms for 24 SCU boxes may give a plan after all, or leave less in the way or mixed up.
  const long = Object.values(made.units ?? {}).some((u) => u.boxes[24]);
  if (made.why === 'full') return plan(long, partly);
  if (!long || !(made.plan?.moved || made.plan?.mixed)) return made;
  const other = plan(true, false);
  return other.plan && (other.plan.moved - made.plan.moved || other.plan.mixed - made.plan.mixed) < 0 ? other : made;
}
/** The row a contract on board is in, as kept with it, or undefined. A ship's rows are others if each grid has its own door. */
const keptRow = (kept, end) => (kept && (kept.end === 'doors' || kept.doors === true) === (end === 'doors') ? kept.row : undefined);
/** The plan, with `note` to keep where the cargo goes. `rowsFor` gives the rows of grids for the cargo, see wholeRooms. */
function stowageWith(route, end, rowsFor, partly) {
  const { ready, ship } = route;
  const noLimit = ready.filter((r) => !r.info.limit);
  if (noLimit.length) return { why: 'limit', contracts: noLimit };

  const units = {};
  const stops = route.plan.stops.map(() => ({ load: [], unload: [] }));
  const ownOf = ready.map((r, c) => {
    const dropStop = (i) => route.plan.stops.findIndex((s) => s.unload.some(([o, k]) => o === c && k === i));
    const parts = r.amounts.every((n) => n !== null)
      ? r.drops.map((s, i) => ({ key: s.key, scu: r.amounts[i], good: s.load?.commodity ?? (s.load?.typed ? 'cargo' : r.good), to: s.place.name, tag: s.tag, stop: dropStop(i), drops: [i] }))
      : [{ key: 'all', scu: r.total, good: r.good, to: r.drops.map((s) => s.place.name).join(' + '), tag: r.c.letter, stop: Math.max(...r.drops.map((_, i) => dropStop(i))), drops: r.drops.map((_, i) => i) }];
    // `at`: the stop where it comes on board, or null if it is on board. `sure`: whether that is all of it.
    // `pickups`: where it may come on board, `drops`: where it goes, as the contract's own numbers.
    const loadStop = (i) => route.plan.stops.findIndex((s) => s.load.some(([o, k]) => o === c && k === i));
    const firstOf = (list) => Math.min(...list.map(loadStop));
    const each = r.pickups.map((_, i) => i);
    // `shares`: the stops that may each give a part of it.
    let own = parts.map((p) => ({ ...p, at: r.begun ? null : firstOf(each), sure: !r.split, pickups: r.begun ? [] : each, shares: r.begun ? [] : each.map(loadStop) }));
    if (Object.keys(r.got).length) {
      const [whole] = parts; // One drop-off: see pickupAmounts.
      const given = (key) => { const i = r.pickups.findIndex((s) => s.key === key); return i < 0 || r.gives[i] === 0 ? null : loadStop(i); };
      own = Object.entries(r.got).map(([key, scu]) => ({ ...whole, key: `${whole.key}@${key}`, kin: whole.key, scu, at: given(key), sure: true, pickups: each.filter((i) => r.pickups[i].key === key && r.gives[i] !== 0) }));
      const others = r.restOn ? [] : each.filter((i) => r.gives[i] === null);
      if (r.rest) own.push({ ...whole, scu: r.rest, at: r.restOn ? null : firstOf(others), sure: r.open === 1, pickups: others, shares: others.map(loadStop) });
    }
    return own.filter((p) => p.scu > 0).map((p) => ({ ...p, id: `${r.id} ${p.key}`, kin: `${r.id} ${p.kin ?? p.key}` }));
  });
  const out = [];
  const unknown = [];
  const settle = [];
  const fixed = {};
  const stowOf = (r) => (r.c.cargo.stow?.cls === ship.cls && r.c.cargo.stow.end === end ? r.c.cargo.stow : null);
  const started = new Set(ready.filter((r) => r.begun).map((r) => stowOf(r)?.plan).filter(Boolean)); // Plans that are being loaded.
  // The rows follow what is on board, and what the plan being loaded has for the rest.
  const placeOf = (r, u) => {
    const kept = (r.begun || started.has(stowOf(r)?.plan)) ? stowOf(r)?.boxes?.[u.key] : null;
    return { grids: Array.isArray(kept) ? kept.map((b) => String(b?.[0])) : null, sure: r.begun, row: r.begun && r.c.cargo.stow?.cls === ship.cls ? keptRow(r.c.cargo.stow, end) : undefined };
  };
  const leftOut = (r) => r.begun && r.c.cargo.stow?.cls === ship.cls && r.c.cargo.stow.out;
  const rows = rowsFor(ownOf.flatMap((own, c) => (leftOut(ready[c]) ? [] : own).map((u) => ({ boxes: splitBoxes(u.scu, ready[c].info.limit), at: u.at, stop: u.stop, ...placeOf(ready[c], u) }))));
  const aboard = [];
  const homeless = new Set();
  ready.forEach((r, c) => {
    const kept = r.c.cargo.stow?.cls === ship.cls ? r.c.cargo.stow : null;
    if (r.begun && kept?.out) { out.push(r); return; }
    for (const u of ownOf[c]) {
      units[u.id] = { contract: r, boxes: splitBoxes(u.scu, r.info.limit), scu: u.scu, good: u.good, to: u.to, tag: u.tag, stop: u.stop, sure: u.sure, drops: u.drops, pickups: u.pickups, kin: u.kin };
      stops[u.stop].unload.push(u.id);
    }
    const onto = ownOf[c].filter((u) => u.at === null);
    const later = ownOf[c].filter((u) => u.at !== null);
    for (const u of later) stops[u.at].load.push(u.id);
    if (started.has(stowOf(r)?.plan)) {
      const boxes = later.map((u) => keptBoxes(stowOf(r).boxes?.[u.key], u, rows, true));
      if (boxes.every(Boolean)) later.forEach((u, i) => { fixed[u.id] = boxes[i]; });
    }
    if (!onto.length) return;
    const row = rows.length === 1 ? 0 : keptRow(kept, end);
    if (!rows[row]) { unknown.push(r); return; }
    // Loaded sooner than planned: its place was meant for when other cargo is on board, or gone.
    const early = onto.filter((u) => Array.isArray(kept?.later) && kept.later.includes(u.key));
    for (const u of early) homeless.add(u.id);
    const listOf = (u) => (kept?.end === end && !early.includes(u) ? kept.boxes?.[u.key] : null);
    const boxes = onto.map((u) => keptBoxes(listOf(u), u, rows));
    // If there was no room for all of it, those that found a place.
    const some = onto.map((u, i) => (boxes[i] ? null : keptBoxes(listOf(u), u, rows, false, true)));
    // What is known by its pickup came first. A load whose place is taken by now needs another.
    const lists = onto.map((u, i) => ({ u, list: boxes[i] ?? some[i] })).filter(({ list }) => list).sort((a, b) => b.u.key.includes('@') - a.u.key.includes('@'));
    for (const { u, list } of lists) if (collide([...aboard, ...list])) homeless.add(u.id); else aboard.push(...list);
    const own = onto.filter((u, i) => !boxes[i] || homeless.has(u.id));
    if (own.length) settle.push({ r, row, hold: kept?.hold ?? null, own, order: kept?.order ?? 0 });
  });
  if (unknown.length) return { why: 'where', rows, contracts: unknown };
  // Cargo that has just come on board, or that the player has just placed: next to what is there already.
  const leaves = (id) => units[id].stop;
  const kin = (a, b) => units[a].kin === units[b].kin;
  const short = new Set(); // Contracts for which there is not enough room as it is: less of them may be on board.
  const settled = [];
  // What stood on cargo that has been delivered since is lower now.
  const soon = Object.entries(fixed).flatMap(([id, boxes]) => (stops[0]?.load.includes(id) ? boxes : []));
  const nowAt = (down) => {
    const other = down.filter((b) => !aboard.includes(b));
    if (!other.length) return;
    aboard.splice(0, aboard.length, ...down);
    for (const r of new Set(other.map((b) => units[b.unit].contract))) {
      const own = Object.groupBy(aboard.filter((b) => units[b.unit].contract === r), (b) => b.unit.slice(r.id.length + 1));
      const boxes = Object.fromEntries(Object.entries(own).map(([k, list]) => [k, list.map(shortBox)]));
      const stow = settled.findLast(([o]) => o === r)?.[1] ?? stowOf(r);
      settled.push([r, { ...stow, boxes: { ...stow.boxes, ...boxes } }]);
    }
  };
  nowAt(comeDown(aboard, soon).boxes);
  /** Only some of a unit's boxes have a place: the others are `loose`. */
  const onlyFor = (id, all) => {
    const u = units[id];
    const some = {};
    for (const b of all) some[b.size] = (some[b.size] ?? 0) + 1;
    const loose = Object.fromEntries(Object.entries(u.boxes).map(([size, n]) => [size, n - (some[size] ?? 0)]).filter(([, n]) => n > 0));
    Object.assign(u, { whole: u.scu, boxes: some, scu: boxScu(some), loose });
    short.add(u.contract);
  };
  /** Next to what is there, without a look at what is still to come. */
  const settleNear = (list) => {
    for (const { r, row, hold, own, order } of list.sort((a, b) => a.order - b.order)) {
      const boxes = { ...(settled.findLast(([o]) => o === r)?.[1] ?? stowOf(r))?.boxes };
      for (const u of [...own].sort((a, b) => b.stop - a.stop)) {
        // What found a place before, when there was no room for all of it, stays there. So does what the player put elsewhere.
        const had = aboard.filter((b) => b.unit === u.id);
        const rest = { ...units[u.id].boxes };
        for (const b of had) rest[b.size] = (rest[b.size] ?? 0) - 1;
        const stays = inPlace(r, u) && (had.length > 0 || boxes[u.key]?.length === 0);
        const put = stays ? { boxes: [], full: true } : [hold, null].flatMap((at) => ['', 'stop', 'all', 'any'].map((share) => putInto(rows, aboard, [{ unit: u.id, boxes: rest }], row, at, { share, leaves, kin }))).reduce((a, b) => (boxScuOf(b) > boxScuOf(a) ? b : a));
        if (!stays && put.full) {
          // Wherever there is still a place: it is on board, so it has to be somewhere.
          const more = { ...rest };
          for (const b of put.boxes) more[b.size] -= 1;
          const { boxes: others, left } = squeezeIn(rows, aboard, put.boxes, [{ unit: u.id, boxes: more }], leaves);
          Object.assign(put, { boxes: [...put.boxes, ...others], full: boxCount(left[0].boxes) > 0 });
        }
        aboard.push(...put.boxes);
        const all = [...had, ...put.boxes];
        boxes[u.key] = all.map(shortBox);
        if (put.full) onlyFor(u.id, all);
      }
      settled.push([r, { plan: stowOf(r)?.plan, cls: ship.cls, end, row, hold, order, boxes }]);
    }
  };
  /** Whether the player has said that all of it is in its place. */
  const inPlace = (r, u) => (u.key.includes('@') ? [u.key.slice(u.key.lastIndexOf('@') + 1)] : r.loaded.map((s) => s.key)).every((k) => r.c.cargo.stowed?.[k]);
  // Cargo that the deck planned and that has just come up, in an amount only known now, goes where it leaves room for the
  // rest of the route. So it is planned like the loads of a stop before the first one, if it can be in the places meant for it.
  const isNew = (r, u) => Boolean(stowOf(r)?.plan) && (homeless.has(u.id) || !Array.isArray(stowOf(r).boxes?.[u.key]));
  const only = (test) => settle.map((one) => ({ ...one, own: one.own.filter((u) => test(one.r, u)) })).filter(({ own }) => own.length);
  const fresh = only(isNew);
  settleNear(only((r, u) => !isNew(r, u)));
  const freshIds = fresh.flatMap(({ own }) => own.map((u) => u.id));
  const meant = [];
  const shuts = []; // Those that would stand in front of room the rest needs, in the places meant for them.
  for (const { r, own } of fresh) {
    for (const u of own) {
      const planned = keptBoxes(stowOf(r).was, u, rows, false, true);
      const there = planned && firstOf(planned, units[u.id].boxes, [...aboard, ...meant], rows);
      if (!there) continue;
      fixed[u.id] = there.found;
      meant.push(...there.found);
      if (there.shut) shuts.push(u.id);
    }
  }
  // What came up where the next loading is may still stand outside: then it is not in the way of that.
  const came = cameUpHere(route, units, [...new Set([...aboard.map((b) => b.unit), ...freshIds])], out);
  const outside = came?.pending ? came.fresh : [];
  const inputWith = (first) => ({ rows, ...(outside.length ? { outside, until: first.length } : {}), units: Object.fromEntries(Object.entries(units).map(([id, u]) => [id, { boxes: u.boxes, scu: u.scu, look: lookOf(u), kin: u.kin }])),
    stops: [...first, ...stops].map((s) => ({ ...s, load: s.load.filter((id) => units[id].scu > 0), unload: s.unload.filter((id) => units[id].scu > 0) })), aboard, fixed });
  const planWith = (first) => {
    const input = inputWith(first);
    const plan = worked('stowage', input);
    return plan ? { plan, loose: {} } : partly ? worked('partly', input) : null;
  };
  /** The input for the case that all pickups of a contract without an amount give as much. */
  const evenly = ({ stops: all, units: every, fixed: places, ...input }) => {
    const [evenStops, evenUnits] = [all.map((s) => ({ load: [...s.load], unload: [...s.unload] })), { ...every }];
    for (const [c, own] of ownOf.entries()) for (const { id, scu, stop, shares } of own) {
      if (!(shares?.length > 1) || !evenUnits[id]) continue;
      delete evenUnits[id];
      for (const s of evenStops) for (const list of [s.load, s.unload]) if (list.includes(id)) list.splice(list.indexOf(id), 1);
      shares.forEach((at, k) => {
        const part = Math.floor(scu / shares.length) + (k < scu % shares.length ? 1 : 0);
        if (!part) return;
        const name = `${id}#${k}`;
        evenUnits[name] = { ...every[id], boxes: splitBoxes(part, ready[c].info.limit), scu: part };
        evenStops[at + 1].load.push(name);
        evenStops[stop + 1].unload.push(name);
      });
    }
    return { ...input, stops: evenStops, units: evenUnits, fixed: Object.fromEntries(Object.entries(places).filter(([id]) => evenUnits[id])) };
  };
  let after = null; // What is on board with that cargo.
  if (freshIds.length) {
    const input = inputWith([{ load: freshIds, unload: [] }]);
    // The most that may come up decides, but if that does not go well, what is likely does.
    // Another place for those is better, if it leaves nothing to move.
    const anew = shuts.length ? worked('stowage', { ...input, fixed: Object.fromEntries(Object.entries(fixed).filter(([id]) => !shuts.includes(id))) }) : null;
    let best = anew?.moved === 0 ? anew : worked('stowage', input);
    if (best?.moved !== 0) best = worked('stowage', evenly(input)) ?? best ?? (partly ? worked('partly', evenly(input))?.plan : null);
    after = best?.steps[0].after ?? null;
    if (after && !freshIds.every((id) => after.reduce((sum, b) => sum + (b.unit === id ? b.size : 0), 0) === units[id].scu)) after = null;
  }
  if (after) {
    aboard.splice(0, aboard.length, ...after);
    for (const { r, own, order } of fresh) {
      const boxes = { ...(settled.findLast(([o]) => o === r)?.[1] ?? stowOf(r))?.boxes };
      for (const u of own) boxes[u.key] = after.filter((b) => b.unit === u.id).map(shortBox);
      const [first] = after.filter((b) => own.some((u) => u.id === b.unit));
      settled.push([r, { plan: stowOf(r).plan, cls: ship.cls, end, row: first?.row ?? stowOf(r).row, hold: first?.hold ?? stowOf(r).hold, order, boxes }]);
    }
  } else settleNear(fresh);
  for (const id of freshIds) delete fixed[id];
  // What stood across two loads, and has lost its hold with one of them, had to go somewhere else: as the plan for that stop said. Only
  // now that all on board has its place, for something may stand on what has just come up.
  nowAt(comeDownLevel(rows, aboard, leaves, soon, Object.values(fixed).flat()).boxes);
  const made = planWith([]);
  const plan = made?.plan ?? null;
  for (const [id, loose] of Object.entries(made?.loose ?? {})) onlyFor(id, Object.entries(units[id].boxes).flatMap(([size, n]) => new Array(n - (loose[size] ?? 0)).fill({ size: Number(size) })));
  const keep = () => {
    for (const [r, stow] of settled) r.c.cargo = { ...r.c.cargo, stow };
    if (settled.length && contractsSaved) store(CONTRACTS_KEY, JSON.stringify(contracts));
  };
  const onBoard = ready.filter((r) => r.begun && !out.includes(r));
  if (!plan) return { why: 'full', rows, units, aboard, onBoard, out, short: [...short] };
  const note = () => {
    keep();
    const noted = new Map();
    const at = Date.now();
    // Noted for when it comes on board. Kept with the contract, which is saved when that happens.
    // `later`: what is to be loaded only after another stop.
    plan.steps.flatMap((s, stop) => s.load.map((l) => ({ ...l, stop, own: s.after.filter((b) => b.unit === l.unit) }))).reverse().forEach(({ unit, row, hold, stop, own }, i, list) => {
      const r = units[unit].contract;
      const had = noted.get(r) ?? (r.begun ? stowOf(r) : null);
      noted.set(r, {
        ...(r.begun && had ? had : { cls: ship.cls, end, row, hold, order: list.length - i }),
        plan: fixed[unit] || (r.begun && had?.plan) ? stowOf(r).plan : at,
        boxes: { ...had?.boxes, [unit.slice(r.id.length + 1)]: own.map(shortBox) },
        later: [...noted.get(r)?.later ?? [], ...(stop > 0 ? [unit.slice(r.id.length + 1)] : [])],
      });
    });
    // Without a place for any of its boxes, too: once it is on board, the plan goes on without them.
    for (const r of ready) if (!r.begun && !noted.has(r)) noted.set(r, { cls: ship.cls, end, row: 0, hold: null, order: 0, plan: at, boxes: {}, later: [] });
    for (const [r, stow] of noted) r.c.cargo = { ...r.c.cargo, stow };
  };
  return { rows, units, plan, aboard, onBoard, out, note, short: [...short], later: stops.flatMap((s) => s.load), none: stops.map((s) => s.load.filter((id) => units[id].scu === 0)), away: stops.map((s) => s.unload.filter((id) => units[id].scu === 0)) };
}
/** What a load's boxes look like. If its goods are not known, most likely like the rest of its contract. */
const lookOf = ({ good, contract }) => {
  const known = goodsOf(contract);
  return good === 'cargo' && known.length === 1 ? known[0] : good;
};
/** A box as kept with its contract, and back: null if a list makes no sense for these rows or is not the whole load. */
const boxScuOf = (put) => put.boxes.reduce((sum, b) => sum + b.size, 0);
const shortBox = (b) => [b.hold, b.size, b.x, b.y, b.z, b.dx, b.dy, b.dz];
function keptBoxes(list, { id, scu }, rows, exact = false, some = false) {
  if (!Array.isArray(list)) return null;
  const boxes = list.map((kept) => {
    if (!Array.isArray(kept)) return null;
    const [index, size, x, y, z, dx, dy, dz] = kept;
    const row = rows.findIndex((r) => r.holds.some((h) => h.index === index));
    const hold = rows[row]?.holds.find((h) => h.index === index);
    const inside = (at, long, all) => Number.isInteger(at) && Number.isInteger(long) && at >= 0 && long > 0 && at + long <= all;
    return hold && dx * dy * dz === size && inside(x, dx, hold.x) && inside(y, dy, hold.y) && inside(z, dz, hold.z) ? { unit: id, row, hold: index, size, x, y, z, dx, dy, dz } : null;
  });
  // More than is left to deliver is fine: part of it was delivered, and the deck cannot see which boxes.
  if (!boxes.every(Boolean)) return null;
  const sum = boxes.reduce((n, b) => n + b.size, 0);
  return sum === scu || (!exact && sum > scu) || (some && sum > 0 && sum < scu) ? boxes : null;
}
/** The boxes of the load `id` that stand on boxes of the loads `under`, directly or on each other. */
function onTopOf(id, under, boxes) {
  const found = {};
  const base = boxes.filter((b) => under.includes(b.unit));
  for (const q of boxes.filter((b) => b.unit === id).sort((a, b) => a.z - b.z)) {
    if (!base.some((p) => p.hold === q.hold && q.z === p.z + p.dz && meet(p.x, p.dx, q.x, q.dx) && meet(p.y, p.dy, q.y, q.dy))) continue;
    base.push(q);
    found[q.size] = (found[q.size] ?? 0) + 1;
  }
  return found;
}
const nameOf = (r) => r.c.letter ?? titleOf(r.c);
/** One load's boxes in words: "the Checkmate boxes (A2)". */
const boxesOf = (unit) => `the ${unit.to} boxes (${unit.tag ?? titleOf(unit.contract.c)})`;
/** The same for several, each named once: a contract's pickups are units of their own. */
const allBoxesOf = (list) => [...new Set(list.map(boxesOf))].join(' and ');
const rowWords = (row) => ({ Hold: 'the hold', Left: 'left bay', Middle: 'middle bay', Right: 'right bay' }[row.name] ?? row.name.toLowerCase());

/** Where the boxes `own` are: "right bay, left side". */
const gridsText = (rows, own) => [...new Set(own.map((b) => b.hold))].map((index) => {
  const here = own.filter((b) => b.hold === index);
  const hold = rows[here[0].row].holds.find((h) => h.index === index);
  const [from, to] = [Math.min(...here.map((b) => b.x)), Math.max(...here.map((b) => b.x + b.dx))];
  const off = (from + to - hold.x) / 2;
  const [less, more] = hold.halves ?? (!hold.out ? ['left side', 'right side'] : hold.out === 'left' || hold.out === 'right' ? ['towards the front', 'towards the rear'] : ['left half', 'right half']);
  // A grid with doors on both sides, in one for boxes as wide as the room.
  const [near, far] = [Math.min(...here.map((b) => b.y)), Math.max(...here.map((b) => b.y + b.dy))];
  const across = !hold.whole ? '' : (far - near) / hold.y > 0.7 ? ', across the full width' : near + far < hold.y ? ', left side' : ', right side';
  return `${hold.words}${across}${(to - from) / hold.x > 0.7 ? '' : `, ${Math.abs(off) < 0.5 ? 'in the middle' : off < 0 ? less : more}`}`;
}).join(' and ');
/** The same with the doors they go through, if rooms have their own: "room 2, right side, through the right door". */
function waysText(rows, own) {
  if (rows[0].flat) {
    // A large load can be on many small grids.
    const names = [...new Set(own.map((b) => rows[b.row].holds.find((h) => h.index === b.hold).short))];
    return names.length < 3 ? gridsText(rows, own) : `${names.length} grids: ${names.join(', ')}`;
  }
  if (!rows[0].out) return gridsText(rows, own);
  const list = [...own].sort((a, b) => a.row - b.row);
  const wayOf = (b) => rows[b.row].holds[0].way[0];
  return [...new Set(list.map(wayOf))].map((words) => `${gridsText(rows, list.filter((b) => wayOf(b) === words))}, ${words}`).join('; ');
}

/** Asks or shows which bay a contract on board is in. */
function drawWhere(parent, r, rows, cls) {
  const label = element('label', parent);
  drawLetter(label, r.c);
  element('span', label, `${r.good}${r.c.letter ? '' : ` (${titleOf(r.c)})`} is in`);
  const pick = element('select', label);
  pick.dataset.focus = `where ${r.id}`;
  const kept = r.c.cargo.stow?.cls === cls ? r.c.cargo.stow : null;
  const end = rows[0].out ? 'doors' : null;
  const now = kept?.out ? 'out' : rows[keptRow(kept, end)] ? String(kept.row) : '';
  for (const [value, text] of [...(now ? [] : [['', 'choose…']]), ...rows.map((row, i) => [String(i), rowWords(row)]), ['out', 'several places: leave it out']]) {
    const option = element('option', pick, text);
    option.value = value;
    option.selected = value === now;
  }
  pick.addEventListener('change', () => {
    if (pick.value) setCargo(r.id, { stow: pick.value === 'out' ? { cls, out: true } : { cls, row: Number(pick.value), order: Date.now(), ...(end ? { doors: true } : {}) } });
  });
}

/**
 * What has come up at the place where the player is, and may not be in its place yet: { place, fresh, none, more, picked, pending }, or null if nothing has.
 * `aboard`: the units that count as on board, `fresh`: those of them that came up here. For the rest see loadingNow.
 */
function cameUpHere(route, units, aboard, out = [], later = []) {
  const { ready } = route;
  const listed = (place) => listedPlace(place, wiki.places);
  const samePlace = (p, q) => {
    const [a, b] = [listed(p), listed(q)];
    return a && b ? placeKey(a) === placeKey(b) : plainName(p.name) === plainName(q.name) && (!p.where || !q.where || p.where === q.where);
  };
  const timeOf = (r, s) => (s.state !== 'complete' && r.c.called?.[s.key]) || (r.c.objectives[s.key]?.at ?? r.c.objectives[s.textKey]?.at ?? 0);
  const events = ready.flatMap((r) => [
    ...r.loaded.filter((s) => !r.marked.includes(s.key)).map((s) => ({ r, s, load: true, at: timeOf(r, s) })),
    ...r.pickups.filter((s) => r.c.called?.[s.key]).map((s) => ({ r, s, load: true, at: r.c.called[s.key] })),
    ...r.delivered.map((s) => ({ r, s, load: false, at: timeOf(r, s) })),
  ]).filter((e) => e.s.place).sort((a, b) => b.at - a.at);
  if (!events.length) return null;
  const { place } = events[0].s;
  if (hereNow() && listed(place) && placeKey(where.place) !== placeKey(listed(place))) return null;
  const elsewhere = events.findIndex((e) => !samePlace(e.s.place, place));
  const picked = new Map();
  for (const { r, s, load } of elsewhere < 0 ? events : events.slice(0, elsewhere)) if (load && !out.includes(r)) picked.set(r, [...(picked.get(r) ?? []), s.key]);
  const fresh = [];
  const none = [];
  const more = new Set();
  const nowhere = Object.keys(units).filter((id) => units[id].scu === 0 && !later.some((list) => list.includes(id)));
  for (const [r, keys] of picked) {
    const open = keys.some((k) => !r.got[k]);
    const before = [...r.loaded, ...r.pickups.filter((s) => r.c.called?.[s.key])].some((s) => !keys.includes(s.key) && !r.got[s.key]);
    for (const id of new Set([...aboard, ...nowhere].filter((u) => units[u].contract === r))) {
      const from = id.includes('@') ? id.slice(id.lastIndexOf('@') + 1) : null;
      if (from ? keys.includes(from) : open && !before) (units[id].scu === 0 ? none : fresh).push(id);
      else if (!from && open) more.add(r);
    }
  }
  const [stop] = route.plan.stops;
  const pending = Boolean(stop?.load.length && !stop.unload.length && samePlace(ready[stop.load[0][0]].pickups[stop.load[0][1]].place, place));
  // With more to load here, what the player has put in its place before is no part of that any more.
  const inPlace = (id) => pending && picked.get(units[id].contract).every((k) => doneWith(units[id].contract.c, k));
  const still = fresh.filter((id) => !inPlace(id));
  if (!still.length && !none.length && !more.size) return null;
  return { place, fresh: still, none, more, picked, pending };
}
/**
 * The loading at the place where the player is, as one cargo step. The game counts a pickup as done when its cargo
 * comes up, long before that is in its place: so the step stays until the player says that it is, leaves, or
 * handles cargo elsewhere. { place, step, more, none, picked: [[contract, [pickup key]]], pending, stowed }, or null. `none`: units without a place for any box. `more`:
 * contracts of which some was on board before. `pending`: whether the route's first stop, for what has not been called
 * up yet, is part of it. `stowed`: the player has said that all is in its place, or has left.
 */
function loadingNow(route, { rows, units, plan, aboard, out = [], none: later = [] }) {
  const came = aboard && cameUpHere(route, units, aboard.map((b) => b.unit), out, later);
  if (!came) return null;
  const { ready } = route;
  const { place, fresh, none, more, picked } = came;
  const pending = Boolean(plan) && came.pending;
  const stop = plan && route.plan.stops[0];
  if (pending) for (const [c] of stop.load) more.add(ready[c]);
  const after = pending ? plan.steps[0].after : aboard;
  const before = aboard.filter((b) => !fresh.includes(b.unit));
  // In the order the plan had: what leaves last goes in first.
  const ids = [...fresh, ...(pending ? plan.steps[0].load.map((l) => l.unit) : [])].sort((a, b) => units[b].stop - units[a].stop || units[b].scu - units[a].scu);
  const holdOf = new Map(rows.flatMap((row) => row.holds.map((h) => [h.index, h])));
  const load = ids.map((unit, k) => {
    const own = after.filter((b) => b.unit === unit);
    return { unit, row: own[0].row, hold: own[0].hold, ...neighbours(own, [...before, ...after.filter((b) => ids.slice(0, k).includes(b.unit))], holdOf) };
  });
  const stowed = !pending && [...picked].every(([r, keys]) => keys.every((k) => doneWith(r.c, k)));
  return { place, step: { before, after, load, blocks: [] }, more, none: [...none, ...(pending ? later[0] : [])], picked: [...picked], pending, stowed };
}
/**
 * The player has left where cargo came up, by a jump or to another place, `here`: the loading there is over.
 * Noted for good: the deliveries that would show it are gone once their contract is complete. Not the same as `stowed`, where the
 * player has said that all is in its place: boxes the plan had no place for are tried again when room gets free.
 */
function leaveLoading(here = null) {
  for (const [id, c] of listedContracts()) {
    if (c.ended) continue;
    const left = stopsOf(c).pickups.filter((s) => {
      if (!s.place || doneWith(c, s.key) || !(s.state === 'complete' || takenUp(c, s.key))) return false;
      const at = here && listedPlace(s.place, wiki.places);
      return !here || Boolean(at && placeKey(at) !== placeKey(here));
    });
    if (left.length) setCargo(id, { left: { ...c.cargo?.left, ...Object.fromEntries(left.map((s) => [s.key, true])) } });
  }
}
let jumpSeen = false;
watchers.push((frame) => {
  if (frame.source !== 'LIVE') return;
  if (jumping(frame) && !jumpSeen) leaveLoading();
  jumpSeen = jumping(frame);
});
/** Whether the loading of a pickup's cargo is over: the player has said that it is in its place, or has left. */
const doneWith = (c, key) => Boolean(c.cargo?.stowed?.[key] || c.cargo?.left?.[key]);
/** Notes whether the cargo of these pickups is in its place. */
const setStowed = (picked, value) => {
  for (const [r, keys] of picked) {
    const cargo = contracts[r.id]?.cargo;
    const noted = (list, on) => ({ ...list, ...Object.fromEntries(keys.map((k) => [k, on])) });
    // To be shown again, it must not count as left either.
    setCargo(r.id, { stowed: noted(cargo?.stowed, value), ...(value ? {} : { left: noted(cargo?.left, false) }) });
  }
};

function buildLoad(pane, route, stowage) {
  pane.replaceChildren();
  const plan = buildLoadPlan(pane, route, stowage);
  drawDeliveries(pane, route, stowage, plan);
}

let deliveriesOpen = null; // As the player left the list, or null: open only if there is no plan below it.
/**
 * The deliveries of the ticked contracts: a table by stop and there by goods, with or without a route, a ship or a load plan.
 * `plan` is the element with the plan's stops, if there is one: then the list is one line above it until it is opened.
 */
function drawDeliveries(pane, route, stowage, plan) {
  const stops = new Map(); // By the stop's number in the route, or by its name.
  let lacking = 0;
  const planned = route?.plan?.stops;
  for (const [id, c] of listedContracts()) {
    if (!c.cargo?.plan || c.ended || !isCargoContract(c)) continue;
    const own = stopsOf(c);
    const info = cargoOf(id, c);
    const drops = own.drops.filter((s) => s.state === 'active');
    const n = planned ? route.ready.findIndex((r) => r.id === id) : -1;
    const typed = info.source === 'you' ? info.loads[0].left : null;
    const wanted = own.pickups.filter((s) => s.state !== 'withdrawn');
    const taken = wanted.filter((s) => s.state === 'complete' || (Array.isArray(c.cargo.aboard) && c.cargo.aboard.includes(s.key)) || takenUp(c, s.key)).length;
    const state = !taken ? 'Not loaded yet' : taken < wanted.length ? 'Partly on board' : 'On board';
    // An amount typed for the whole contract is not known by drop-off.
    const parts = typed === null ? drops.map((s, i) => ({ list: [s], numbers: [i], scu: s.load?.left, good: s.load?.commodity ?? 'cargo', tag: s.tag }))
      : [{ list: drops, numbers: drops.map((_, i) => i), scu: typed, good: 'cargo', tag: c.letter }];
    if (parts.some((p) => !p.scu) || !parts.length) lacking += 1;
    for (const { list, numbers, scu, good, tag } of parts) {
      if (!scu) continue;
      const at = n < 0 ? -1 : Math.max(...numbers.map((i) => planned.findIndex((s) => s.unload.some(([o, k]) => o === n && k === i))));
      const places = list.map((s) => (s.place ? placeWords(s.place) : unknownPlace([s])));
      const name = [...new Set(places)].join(' or ') || unknownPlace([]);
      // Two places not known need not be the same one.
      const key = at >= 0 ? at : list.length && list.every((s) => s.place) ? `${name}|${list[0].place.where ?? ''}` : `${id} ${list[0]?.key}`;
      if (!stops.has(key)) stops.set(key, { at, name: at < 0 || list.length > 1 ? name : stopPlace(route, planned[at]).name, where: list.length === 1 ? list[0].place?.where : '', loads: [] });
      const ids = stowage?.units ? Object.keys(stowage.units).filter((u) => stowage.units[u].contract.id === id && stowage.units[u].drops.some((i) => numbers.includes(i))) : [];
      const boxes = (stowage?.plan ? stowage.plan.steps[at]?.before : stowage?.aboard)?.filter((b) => ids.includes(b.unit)) ?? [];
      const loose = ids.reduce((sum, u) => addBoxes(sum, stowage.units[u].loose ?? {}), {});
      stops.get(key).loads.push({ c, tag, to: name, known: list.some((s) => s.place), scu, good, state, boxes: info.limit ? boxText(splitBoxes(scu, info.limit)) : 'largest box not known',
        place: [boxes.length ? waysText(stowage.rows, boxes) : '', boxCount(loose) ? `${boxText(loose)} without a place` : ''].filter(Boolean).join('; ') });
    }
  }
  if (!stops.size) return;
  const list = [...stops.values()].sort((a, b) => (a.at < 0) - (b.at < 0) || a.at - b.at || a.name.localeCompare(b.name));
  const sumOf = (loads) => loads.reduce((sum, l) => sum + l.scu, 0);
  const fold = document.createElement('details');
  fold.className = 'deliveries';
  fold.open = deliveriesOpen ?? !plan;
  const head = element('summary', fold, `Deliveries: ${sumOf(list.flatMap((s) => s.loads))} SCU to ${plural(list.length, 'place')}`);
  head.dataset.focus = 'deliveries';
  head.addEventListener('click', () => { deliveriesOpen = !fold.open; });
  const table = element('table', fold);
  const names = element('tr', element('thead', table));
  const placed = list.some(({ loads }) => loads.some((l) => l.place)); // Not with the station's loader, or without a plan.
  for (const word of ['Load', 'Cargo', 'Boxes', ...(placed ? ['Place in the ship'] : []), 'Status']) element('th', names, word).scope = 'col';
  for (const { at, name, where: near, loads } of list) {
    const body = element('tbody', table);
    const stop = element('th', element('tr', body));
    Object.assign(stop, { colSpan: placed ? 5 : 4, scope: 'rowgroup' });
    element('b', stop, loads[0].known ? `Deliver to ${name}` : name);
    if (near) element('small', stop, near);
    const goods = [...new Set(loads.map((l) => l.good))].sort();
    element('span', stop, `${sumOf(loads)} SCU${goods.length > 1 ? `: ${goods.map((g) => `${sumOf(loads.filter((l) => l.good === g))} ${g}`).join(', ')}` : ''}${at >= 0 ? ` · stop ${at + 1} of ${planned.length}` : planned ? ' · not in the route' : ''}`);
    for (const l of loads.sort((a, b) => a.good.localeCompare(b.good) || (a.tag ?? '').localeCompare(b.tag ?? ''))) {
      const row = element('tr', body);
      const tag = element('td', row);
      if (l.tag) drawLetter(tag, l.c, l.tag, l.to); else tag.textContent = titleOf(l.c);
      element('td', row, `${l.scu} SCU ${l.good}`);
      element('td', row, l.boxes);
      if (placed) element('td', row, l.place || 'Not known');
      element('td', row, l.state);
    }
  }
  const notes = [planned ? '' : 'By name, as there is no route.', lacking ? `${plural(lacking, 'ticked contract')} with an amount not known yet: that part is not listed.` : '',
    placed ? 'Places by the plan: the deck cannot see where boxes are.' : ''].filter(Boolean).join(' ');
  if (notes) element('p', fold, notes).className = 'quiet';
  if (plan) plan.before(fold); else pane.append(fold);
}

/** "a, b and c" */
const inWords = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
/** What has to be taken out for a while at a cargo step, by the first load that needs it: a map of [{ unit, boxes }]. */
function asideFor(step, rows) {
  const old = new Set(step.before.map((b) => b.unit));
  const stay = inPlaceOf(step.after.filter((b) => old.has(b.unit)), step.after.filter((b) => !old.has(b.unit)));
  const holdOf = new Map(rows.flatMap((row) => row.holds.map((h) => [h.index, h])));
  const [going, grids, found] = [new Map(), boxGrids(stay, holdOf), new Map()];
  for (const { unit } of step.load) {
    const first = clearFor(step.after.filter((b) => b.unit === unit), stay, holdOf, going, grids);
    if (first.length) found.set(unit, first);
  }
  return found;
}
/** The one warning above a plan for a ship too full to keep everything apart, or '' : what has no place, what is mixed, and where boxes may have to be moved. `loading`: see loadingNow. */
function tightWords(route, { plan, rows, units, none, short }, loading) {
  const loose = new Map();
  for (const u of Object.values(units)) if (u.loose) loose.set(u.contract, addBoxes(loose.get(u.contract) ?? {}, u.loose));
  const mixed = new Set();
  const there = plan.steps[0].before;
  const pairs = [...new Set(there.map((b) => b.unit))].map((unit) => ({ unit, among: notApart(unit, there) }));
  for (const { unit, among } of [...pairs, ...plan.steps.flatMap((s) => s.load)]) for (const o of among) {
    if (units[o].stop !== units[unit].stop) mixed.add([units[o], units[unit]].map((u) => u.tag ?? nameOf(u.contract)).sort().join(' with '));
  }
  const aside = plan.steps.map((s) => asideFor(s, rows).size > 0);
  const now = loading && asideFor(loading.step, rows).size > 0 ? [placeWords(loading.place)] : [];
  if (!loose.size && !mixed.size && !now.length && !aside.includes(true)) return '';
  const words = [];
  if (loose.size) {
    const all = [...loose.values()].reduce(addBoxes, {});
    const it = boxCount(all) === 1 ? 'it' : 'them';
    const holds = goodHolds(shipCargo[route.ship.cls].data);
    // Would all of it go in, if the hold was stacked anew? Asked for what is on board, and at each stop.
    const loads = plan.steps.map((s, i) => [...s.load.map((l) => l.unit), ...none[i]]);
    const aboard = Object.keys(units).filter((id) => !loads.some((l) => l.includes(id)));
    const fits = [[aboard, there], ...loads.map((l, i) => [l, plan.steps[i].after])].every(([ids, boxes]) => {
      const here = ids.filter((id) => units[id].loose);
      return !here.length || boxCount(packBoxes(here.reduce((sum, id) => addBoxes(sum, units[id].loose), countBoxes(boxes)), holds).left) === 0;
    });
    words.push(`The ${route.ship.name} gets too full on this route: no place for ${inWords([...loose].map(([r, boxes]) => `${boxText(boxes)} of ${nameOf(r)}`))}. ${fits ? `By the deck's estimate ${it === 'it' ? 'it fits' : 'they fit'} only if you stack what is on board anew. ` : ''}Put ${it} where you find room, ${route.choices?.offers.length > 1 ? 'choose another order above, ' : ''}or untick a contract. The plan goes on without ${it}.`);
    for (const r of short) if (r.split && r.open > 0) words.push(`${nameOf(r)} has ${r.of} pickups, so less of it may be on board${r.asks ? ': enter how much came up at each, below or in the Route view' : ''}.`);
  } else words.push(`The ${route.ship.name} gets too full on this route to ${mixed.size ? 'keep every load apart' : 'load everything without moving other boxes first'}.`);
  if (mixed.size) words.push(`Mixed or on top of each other, though for different stops: ${inWords([...mixed])}. Boxes show only their goods, not their contract.`);
  const at = [...now, ...plan.steps.flatMap((s, i) => (s.blocks.length || aside[i] ? [stopPlace(route, route.plan.stops[i]).name] : []))];
  if (at.length) words.push(`Some boxes may have to be moved and put back at ${inWords([...new Set(at)])}: the stops below say which.`);
  return words.join(' ');
}
const countBoxes = (list) => list.reduce((sum, b) => ({ ...sum, [b.size]: (sum[b.size] ?? 0) + 1 }), {});

/** The load plan, or why there is none. Gives the element with the plan's stops, if there is one. */
function buildLoadPlan(pane, route, stowage) {
  const say = (text, className = 'quiet') => { const p = element('p', pane, text); p.className = className; return p; };
  if (!settings.fleetyards || !wikiOn()) {
    say(contractsSaved ? 'The load master needs the FleetYards.net lookup, for the ship\'s cargo grids, and the Star Citizen Wiki lookup, for the route. Turn them on in Settings › General.'
      : 'Loads are planned only for your own contracts, not for mock data or a replay.');
    return null;
  }
  const opts = element('div', pane);
  opts.className = 'opts';
  drawShipChoice(opts);
  const ship = chosenShip();
  if (!ship) { say('Board a ship once while connected, and it can be chosen here.'); return null; }
  const doors = doorsOf(ship);
  const isOpen = loadEnd(ship) === 'open' || Boolean(doors?.own);
  const old = stowage?.why === 'old';
  const way = wayIn(ship.cls, shipCargo[ship.cls]?.data);
  if (doors?.own) {
    const by = element('div', opts);
    by.className = 'ends';
    by.setAttribute('role', 'group');
    by.setAttribute('aria-label', 'Who loads the ship');
    element('span', by, 'Loaded by');
    for (const [who, words] of [['hand', 'Hand'], ['station', 'The station']]) {
      const button = element('button', by, words);
      button.type = 'button';
      button.dataset.focus = `loader ${who}`;
      button.setAttribute('aria-pressed', String(loaderOf(ship) === who));
      button.addEventListener('click', () => {
        loaders = { ...loaders, [ship.cls]: who };
        store(LOADER_KEY, JSON.stringify(loaders));
        drawRoute();
      });
    }
    const note = gridNote(ship.cls, shipCargo[ship.cls]?.data);
    if (note) say(note);
    if (loaderOf(ship) === 'station') {
      say('The station\'s loader picks empty grids by itself, and the game does not tell the deck which. So there is no plan of what goes in which grid. If you load by hand, choose that above.');
      // As DPedestrian and other players found: 3 contracts work, more can break it until a patch (December 2026).
      const many = listedContracts().filter(([, c]) => c.cargo?.plan && !c.ended && isCargoContract(c)).length;
      if (many > 3) say(`${many} contracts are ticked. Players report that loading more than 3 at once can break the station's loader for you until a game patch.`, 'warning');
      drawUnplaced(pane, route);
      return null;
    }
    if (doors.note) say(doors.note);
  } else if (loadRows(goodHolds(shipCargo[ship.cls]?.data), 'rear')) {
    const ends = element('div', opts);
    ends.className = 'ends';
    ends.setAttribute('role', 'group');
    ends.setAttribute('aria-label', 'Where the ship is loaded from');
    element('span', ends, 'Load from');
    const { end: now, from } = rampOf(ship);
    // With a door for each grid there is nothing to choose, unless the deck is wrong about the ship.
    const asked = !doors || now !== 'doors' || endsShown === ship.cls;
    if (!asked) element('b', ends, doors.words);
    for (const [end, words] of asked ? [...(doors ? [['doors', 'Each grid\'s own door']] : []), ['front', 'Front'], ['rear', 'Rear'], ['open', 'Open, no ramp']] : []) {
      const button = element('button', ends, words);
      button.type = 'button';
      button.dataset.focus = `end ${end}`;
      button.setAttribute('aria-pressed', String(now === end));
      button.addEventListener('click', () => {
        loadEnds = { ...loadEnds, [ship.cls]: end };
        if (end === 'doors') delete loadEnds[ship.cls]; // As the deck has it, which is no choice of the player's.
        endsShown = '';
        store(LOAD_END_KEY, JSON.stringify(loadEnds));
        drawRoute();
      });
    }
    if (from) element('small', ends, from);
    if (!asked) {
      const button = element('button', ends, 'Choose one end instead');
      button.type = 'button';
      button.dataset.focus = 'end choose';
      button.title = 'If this is not how the ship is loaded in the game: plan all its grids from one end';
      button.addEventListener('click', () => { endsShown = ship.cls; drawRoute(); });
    }
    const note = gridNote(ship.cls, shipCargo[ship.cls]?.data);
    if (note) say(note);
  }
  if (old) { say(lookingUp === ship.cls ? `Looking up the ${ship.name} on FleetYards.net… (this can take up to a minute)` : `The deck needs newer data on the ${ship.name}'s cargo grids from FleetYards.net${shipCargo[ship.cls]?.error ? `: ${shipCargo[ship.cls].error}` : '.'}`); return null; }
  if (!route) {
    say(wikiBusy ? 'Asking the Star Citizen Wiki for its stations…' : 'The deck has no station positions from the Star Citizen Wiki yet, so it can plan no route, and no order to load in.');
    return null;
  }
  if (!route.plan?.stops) {
    drawUnplaced(pane, route);
    if (route.ready.length || !route.left.length || route.left.some((l) => !l.choose)) say(route.ready.length || route.left.length ? 'There is no route for the ticked contracts: the Route view says why.' : 'Tick cargo contracts in the Contracts view to plan a load.');
    return null;
  }
  if (!stowage) {
    say(lookingUp === ship.cls ? `Looking up the ${ship.name} on FleetYards.net… (this can take up to a minute)` : `The deck has no cargo grids for the ${ship.name}.`);
    return null;
  }
  drawUnplaced(pane, route);
  const others = route.left.filter((l) => !l.choose);
  if (others.length) say(`Not in the route, so not in this plan: ${others.map(nameOf).join(', ')}. The Route view says why.`, 'warning');
  const loose = listedContracts().filter(([, c]) => !c.cargo?.plan && !c.ended && isCargoContract(c)
    && (c.cargo?.aboard?.length || Object.keys(c.called ?? {}).length || stopsOf(c).pickups.some((s) => s.state === 'complete')));
  if (loose.length) say(`Not ticked, but some of it may be on board: ${loose.map(([, c]) => nameOf({ c })).join(', ')}. This plan keeps no room for it.`, 'warning');
  if (stowage.out?.length) say(`Left out: ${stowage.out.map(nameOf).join(', ')}. This plan keeps no room for it.`, 'warning');
  const { why, rows, units } = stowage;
  const whereIs = (list) => {
    const box = element('div', pane);
    box.className = 'opts';
    for (const r of list) drawWhere(box, r, rows, ship.cls);
  };
  if (why === 'end') { say(rampOf(ship).both ? `The ${ship.name} can be loaded from the front and from the rear. Choose the end you use, above.`
    : `Which end do you load the ${ship.name} from? Choose it above: the deck's sources do not say.`, 'warning'); return null; }
  if (why === 'limit') { say(`The largest box of ${stowage.contracts.map(nameOf).join(', ')} is not known. Choose it in the Contracts view.`, 'warning'); return null; }
  if (why === 'where') {
    say('Some cargo came on board without a plan. Where is it?', 'warning');
    whereIs(stowage.contracts);
    return null;
  }
  drawRouteChoices(pane, route);
  const loading = loadingNow(route, stowage);
  const tight = tightWords(route, stowage, loading?.stowed ? null : loading);
  if (tight) say(tight, 'warning');
  if (loading?.stowed) {
    const again = element('button', element('p', pane), `Show the loading at ${placeWords(loading.place)} again`);
    again.type = 'button';
    again.dataset.focus = 'stowed';
    again.addEventListener('click', () => setStowed(loading.picked, false));
  }
  const now = loading?.stowed ? null : loading;

  // The stops as listed: the loading going on first, then those of the route.
  const listed = route.plan.stops.map((stop, i) => ({ step: stowage.plan.steps[i], place: stopPlace(route, stop), more: new Set(stop.load.map(([c]) => route.ready[c])), key: placeKey(route.places[stop.at]), label: String(i + 1), none: stowage.none[i], away: stowage.away[i], leave: alsoHere(route, stop) }));
  const nowAt = now && listedPlace(now.place, wiki.places);
  const entries = now ? [{ step: now.step, place: { name: placeWords(now.place), where: now.place.where }, more: now.more, key: nowAt ? placeKey(nowAt) : now.place.name, label: now.pending ? '1' : '•', now: true, none: now.none, away: [], leave: now.pending ? listed[0].leave : alsoHere(route, null, now.place) }, ...listed.slice(now.pending ? 1 : 0)] : listed;
  const key = entries.map((e) => e.key).join('|');
  if (loadStop.key !== key) loadStop = { key, at: 0, loaded: false };
  // Cargo steps: unloading and loading at one stop are two.
  const unloadsAt = entries.map(({ step: s }) => s.before.some((p) => !s.after.some((q) => q.unit === p.unit)));
  const turns = entries.flatMap((e, at) => [...(unloadsAt[at] ? [{ at, loaded: false }] : []), ...(e.more.size || !unloadsAt[at] ? [{ at, loaded: true }] : [])]);
  const shown = Math.max(0, turns.findIndex((t) => t.at === loadStop.at && (t.loaded === loadStop.loaded || !unloadsAt[t.at])));
  const show = ({ at, loaded }) => { loadStop = { key, at, loaded }; drawRoute(); };
  const atStop = turns[shown].at;
  const boxes = (id) => boxText(units[id].boxes);
  const looseWords = (id) => (units[id].loose ? `${units[id].sure ? 'No' : 'If all of it comes up here, no'} place for ${boxText(units[id].loose)}: put ${boxCount(units[id].loose) === 1 ? 'it' : 'them'} where you find room, or choose another order` : '');
  const split = element('div', pane);
  split.className = 'split';
  const list = element('ol', split);
  entries.forEach((entry, i) => {
    const { step, place } = entry;
    const item = element('li', list);
    if (i === atStop) item.className = 'next';
    item.addEventListener('click', () => show(turns.find((t) => t.at === i)));
    const number = element('button', item, entry.label);
    number.type = 'button';
    number.className = 'n';
    number.dataset.focus = `stop ${i}`;
    number.setAttribute('aria-label', entry.now ? `Show the loading now, ${place.name}` : `Show stop ${entry.label}, ${place.name}`);
    if (i === atStop) number.setAttribute('aria-current', 'true');
    const name = element('span', item, place.name);
    name.className = 'stop';
    if (place.where) element('small', name, place.where);
    if (entry.now) element('small', name, 'Loading now').className = 'now';
    const parts = new Map();
    /** The lines of one cargo step, which shows its picture when clicked. */
    const partOf = (turn) => {
      if (parts.has(turn)) return parts.get(turn);
      const part = element('div', item);
      part.className = 'part';
      if (turn === turns[shown]) part.dataset.shown = '';
      part.addEventListener('click', (event) => { event.stopPropagation(); show(turn); });
      parts.set(turn, part);
      return part;
    };
    const line = (what, { contract, tag, to }, text, ...notes) => {
      const turn = turns.find((t) => t.at === i && t.loaded === (what.startsWith('Load') || what === 'Leave' || !unloadsAt[i])) ?? turns.find((t) => t.at === i);
      const row = element('div', partOf(turn));
      row.className = what === 'Leave' ? 'do leave' : 'do';
      element('small', row, what);
      drawLetter(row, contract.c, tag, to);
      const words = element('span', row, text);
      words.className = 'cargo';
      for (const [note, className = ''] of notes) if (note) element('small', words, note).className = className;
    };
    const waysOf = (id, boxes) => waysText(rows, boxes.filter((b) => b.unit === id));
    /** Whether a load is, or goes, in an inner grid while others of `there` are in the outer one of the same place: what to know then. */
    const behindOuter = (id, there) => {
      const inner = [...step.before, ...step.after].filter((b) => b.unit === id).map((b) => rows[b.row]).filter((row) => row.depth !== undefined);
      return there.some((b) => b.unit !== id && inner.some((row) => rows[b.row].pair === row.pair && rows[b.row].depth > row.depth))
        ? 'There is cargo in the outer grid: the ship\'s tractor turrets may not see this one well, so you may have to get out and move it by hand (reported by players)' : '';
    };
    /** Where cargo in the way is, if rooms have their own doors. */
    const inWayAt = ({ unit, of }) => {
      const there = step.before.filter((p) => rows[p.row].out && !rows[p.row].flat && p.unit === unit && step.before.some((q) => of.includes(q.unit) && q.row === p.row));
      return there.length ? ` in ${waysOf(unit, there)}` : '';
    };
    /** Where cargo that was in the way goes back. What stood across two loads finds no hold there any more, once one of them has left. */
    const backWords = ({ boxes: list, other = [], lower }) => {
      if (!other.length) return lower ? 'back, lower down in the same place' : 'back';
      const to = gridsText(rows, other);
      return other.length === boxCount(list) ? `somewhere else: ${to}` : `back, ${other.length} of them somewhere else: ${to}`;
    };
    for (const b of step.blocks) {
      const of = b.of.map((id) => boxesOf(units[id])).join(' and ');
      line(isOpen ? 'Maybe' : 'Move', units[b.unit], `${units[b.unit].good}, ${boxText(b.boxes)}`, [isOpen ? `May need moving, if it holds ${of} in` : `${b.beside ? `Locks ${of} in, with other cargo on the other side` : `In the way of ${of}`}${inWayAt(b)}: take ${boxCount(b.boxes) === 1 ? 'it' : 'them'} out first, then put ${boxCount(b.boxes) === 1 ? 'it' : 'them'} ${backWords(b)}`, 'warning']);
    }
    // What is in an outer grid first: then the ship's tractor turrets see the inner one.
    const outermost = (id) => Math.max(0, ...step.before.filter((b) => b.unit === id).map((b) => rows[b.row].depth ?? 0));
    const gone = Object.keys(units).filter((id) => step.before.some((p) => p.unit === id) && !step.after.some((p) => p.unit === id)).sort((a, b) => outermost(b) - outermost(a));
    const told = new Set();
    for (const [k, id] of gone.entries()) {
      const { contract: r } = units[id];
      const twins = [...new Set(gone.filter((o) => lookOf(units[o]) === lookOf(units[id]) && units[o].contract !== r).map((o) => units[o].contract))];
      const tell = twins.length && !told.has(lookOf(units[id]));
      if (tell) told.add(lookOf(units[id]));
      const stay = notApart(id, step.before).filter((o) => !gone.includes(o) && lookOf(units[o]) === lookOf(units[id]));
      line('Unload', units[id], `${units[id].whole ?? units[id].scu} SCU ${units[id].good}`, [`${boxes(id)} · ${waysOf(id, step.before)}`], [behindOuter(id, step.before.filter((b) => !gone.slice(0, k).includes(b.unit)))],
        [units[id].loose ? `And ${boxText(units[id].loose)} without a place in the plan, from where you put ${boxCount(units[id].loose) === 1 ? 'it' : 'them'}` : '', 'warning'],
        [stay.length ? `${allBoxesOf(stay.map((o) => units[o]))} look the same, or may, and stand among them. They stay on board` : '', 'warning'],
        [tell ? `${units[id].good} for ${[r, ...twins].map(nameOf).join(' and ')}: each box counts only for its own contract. A red exclamation mark on a box in the elevator's list means it is another's` : '', 'warning']);
    }
    for (const id of entry.away) line('Unload', units[id], `${units[id].whole} SCU ${units[id].good}`, [`${boxText(units[id].loose)} without a place in the plan, from where you put ${boxCount(units[id].loose) === 1 ? 'it' : 'them'}`, 'warning']);
    const warned = new Set(); // Once for each contract is enough.
    const aside = asideFor(step, rows);
    const outFirst = (list) => {
      const what = inWords(list.map((b) => `${boxText(b.boxes)} of ${boxesOf(units[b.unit])}`));
      const it = list.reduce((n, b) => n + boxCount(b.boxes), 0) === 1 ? 'it' : 'them';
      return isOpen ? `May need ${what} out first, if there is no other way to these places: then put ${it} back` : `First take ${what} out, and put ${it} back when all is loaded: there is no other way to these places`;
    };
    /** The side towards the door they share. */
    const sideTo = (id, behind) => rows[step.after.find((b) => b.unit === id && step.after.some((o) => o.unit === behind && o.row === b.row))?.row ?? 0].holds[0].way[1];
    /** The first grid a load is in, and how it stands to a load further in there, for grids planned by themselves. */
    const holdAt = (id) => { const b = step.after.find((o) => o.unit === id); return rows[b.row].holds.find((h) => h.index === b.hold); };
    const flatSide = (id, behind) => { const side = holdAt(id).way[1]; return side === 'next' ? `right next to ${boxesOf(units[behind])}, no gap` : `on the ${side} side of ${boxesOf(units[behind])}, no gap`; };
    step.load.forEach(({ unit: id, behind, among }, k) => {
      const { contract: r, scu, good, to, stop: last, sure } = units[id];
      const wait = waitFor(id, step.load.slice(k + 1).map((l) => l.unit), step.after, step.before, rows);
      const own = among.filter((u) => units[u].kin === units[id].kin); // Of the same contract, from an earlier pickup.
      const top = onTopOf(id, own, step.after);
      const [together, mixed] = [among.filter((u) => units[u].stop === last && !own.includes(u)), among.filter((u) => units[u].stop !== last)];
      const same = [...new Set(step.after.map((p) => units[p.unit].contract).filter((o) => o !== r && goodsOf(o).some((g) => goodsOf(r).includes(g))))];
      line(step.load.length > 1 ? `Load ${k + 1}` : 'Load', units[id], `${sure ? '' : 'part of '}${units[id].whole ?? scu} SCU ${good} → ${to}`,
        [`${boxes(id)} · ${waysOf(id, step.after)}, ${rows[0].flat ? (behind ? flatSide(id, behind) : holdAt(id).way[3])
          : isOpen ? (behind ? `right behind ${boxesOf(units[behind])}, no gap` : 'from the front, no gaps')
          : rows[0].out ? (behind ? `on the ${sideTo(id, behind)} side of ${boxesOf(units[behind])}` : 'as far in as it goes')
          : behind ? `on the ${way} side of ${boxesOf(units[behind])}` : among.length ? `as far from the ${way} as it goes` : `far end from the ${way}`}`],
        [behindOuter(id, step.after.filter((b) => !step.load.slice(k).some((l) => l.unit === b.unit)))],
        [aside.get(id) ? outFirst(aside.get(id)) : '', 'warning'],
        [looseWords(id), 'warning'],
        [own.length ? `Fills up the space around its other boxes: ${boxCount(top) === 0 ? 'next to them' : boxCount(top) === boxCount(units[id].boxes) ? 'on top of them' : `${boxText(top)} on top of them, the rest next to them`}` : ''],
        [together.length ? `Beside or on ${allBoxesOf(together.map((u) => units[u]))}, for the same stop` : ''],
        [mixed.length ? `Mixed in with ${allBoxesOf(mixed.map((u) => units[u]))}, for another stop: the deck found no way to keep them apart` : '', 'warning'],
        [wait.on.length ? `Keep ${boxText(wait.boxes)} until ${allBoxesOf(wait.on.map((u) => units[u]))} ${wait.on.length === 1 ? 'are' : 'are all'} in: ${wait.why === 'deep' ? `with ${boxCount(wait.boxes) === 1 ? 'it' : 'them'} in place, the space for those would be too deep between two stacks` : wait.why === 'front' ? `${boxCount(wait.boxes) === 1 ? 'it' : 'they'} would be in the way` : `${boxCount(wait.boxes) === 1 ? 'it stands' : 'they stand'} on those`}` : ''],
        [sure ? '' : `One of ${r.open} pickups${r.open < r.of ? ' without an amount' : ''}: keep the rest of its space free`],
        [same.length && !warned.has(r) ? `Same goods as ${lettersOf(same)}: the boxes look alike, so keep the contracts apart` : '', 'warning']);
      warned.add(r);
    });
    // Further pickups of a contract that is partly on board.
    for (const r of entry.more) {
      const own = Object.keys(units).filter((u) => units[u].contract === r);
      if (!own.some((u) => step.after.some((p) => p.unit === u)) || step.load.some((l) => units[l.unit].contract === r)) continue;
      line('Load', { contract: r, tag: r.c.letter }, `more of the ${r.total} SCU ${r.good}`, [`into the space kept for it · ${[...new Set(own.map((u) => waysOf(u, step.after)))].join(' and ')}`]);
    }
    for (const id of entry.none) line('Load', units[id], `${units[id].sure ? '' : 'part of '}${units[id].whole} SCU ${units[id].good} → ${units[id].to}`, [looseWords(id), 'warning']);
    for (const o of entry.leave) line('Leave', { contract: o, tag: o.c.letter }, `${goodsOf(o).join(', ') || 'cargo'}${boundFor(o)}`, [o.note]);
    for (const [r, keys] of entry.now ? now.picked.filter(([x]) => x.asks) : []) {
      for (const k of keys) {
        const row = element('div', item);
        row.className = 'stow';
        row.addEventListener('click', (event) => event.stopPropagation());
        drawLetter(row, r.c);
        drawGot(row, r, k, place.name);
        element('small', row, `How much of ${nameOf(r)} came up? The game does not say, and without it the plan keeps room for all ${r.total} SCU.`);
      }
    }
    if (entry.now && !now.pending) {
      const row = element('div', item);
      row.className = 'stow';
      const button = element('button', row, 'All in place');
      button.type = 'button';
      button.dataset.focus = 'stowed';
      button.addEventListener('click', (event) => { event.stopPropagation(); setStowed(now.picked, true); });
      element('small', row, 'The game counts it as loaded already. This stays here until you click, or leave.');
    }
  });

  const { loaded } = turns[shown];
  const { step, place, more } = entries[atStop];
  const view = element('div', split);
  view.className = 'view';
  element('h3', view, `${entries[atStop].now ? 'Loading now' : loaded ? 'After loading' : 'Unloading'} at ${place.name}`);
  const walk = element('div', view);
  walk.className = 'walk';
  for (const [text, by] of [['Previous', -1], ['Next', 1]]) {
    const button = element('button', walk, text);
    button.type = 'button';
    button.dataset.focus = `cargo step ${by}`;
    // Not disabled at the ends, so that it keeps the focus.
    button.setAttribute('aria-disabled', String(!turns[shown + by]));
    button.addEventListener('click', () => {
      if (!turns[shown + by]) return;
      show(turns[shown + by]);
      $('load-view').querySelector('.part[data-shown]')?.scrollIntoView({ block: 'nearest' });
    });
    if (by < 0) element('span', walk, `Cargo step ${shown + 1} of ${turns.length}`).setAttribute('aria-live', 'polite');
  }
  const picture = { rows, units, step, loaded, more, end: loadEnd(ship), way };
  // From above, or in 3D if the player chose that: see hold3d.js.
  if (!drawSolidHold(view, picture, { cls: ship.cls, hangs: hangsUnder(ship.cls, shipCargo[ship.cls].data), holds: goodHolds(shipCargo[ship.cls].data), around: loadEnds[ship.cls] && loadEnds[ship.cls] !== 'open' ? null : aroundBoxes(ship.cls, shipCargo[ship.cls].data) })) drawHold(view, picture);
  if (stowage.onBoard.length && rows.length > 1) {
    say('On board now, by the plan. Change it if you put it elsewhere:');
    whereIs(stowage.onBoard);
  }
  say('A plan, not a view of your hold: the deck cannot see where boxes are. Boxes are an estimate, largest allowed box first. Grids from FleetYards.net.');
  return split;
}

/** The areas that loads take in a grid, seen from above: [{ ids, x, dx, y, dy }]. Loads whose areas overlap have
 *  one together: they stand on or between each other. */
function blocksOf(boxes) {
  let areas = [...new Set(boxes.map((b) => b.unit))].map((id) => {
    const own = boxes.filter((b) => b.unit === id);
    return { ids: [id], x0: Math.min(...own.map((b) => b.x)), x1: Math.max(...own.map((b) => b.x + b.dx)), y0: Math.min(...own.map((b) => b.y)), y1: Math.max(...own.map((b) => b.y + b.dy)) };
  });
  for (let joined = true; joined;) {
    joined = false;
    for (const a of areas) {
      const b = areas.find((o) => o !== a && a.x0 < o.x1 && o.x0 < a.x1 && a.y0 < o.y1 && o.y0 < a.y1);
      if (!b) continue;
      areas = [...areas.filter((o) => o !== a && o !== b), { ids: [...a.ids, ...b.ids], x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1) }];
      joined = true;
      break;
    }
  }
  return areas.map(({ ids, x0, x1, y0, y1 }) => ({ ids, x: x0, dx: x1 - x0, y: y0, dy: y1 - y0 }));
}
/**
 * The rooms of a ship whose grids have doors of their own, one after the other from the front, each with its grids where they are and its
 * doors marked: { grids, widths, unit }, the element of each grid by its `index` and its part of the picture's width, and how many rem a cell is long. `used`: the
 * rows with cargo in them. A room without any is one line, so that a long ship fits.
 */
function drawRooms(parent, rows, used) {
  const rooms = [...new Set(rows.map((row) => row.room))].map((room) => rows.filter((row) => row.room === room));
  const isUsed = (own) => own.some((row) => used.has(rows.indexOf(row)));
  const spanOf = (own, axis) => {
    const list = own.flatMap((row) => row.holds);
    return [Math.min(...list.map((h) => h.at[axis])), Math.max(...list.map((h) => h.at[axis] + h.size[axis]))];
  };
  const cells = rooms.filter(isUsed).reduce((sum, own) => sum + spanOf(own, 1)[1] - spanOf(own, 1)[0], 0);
  const unit = Math.min(1.3, 24 / cells);
  const [grids, widths] = [new Map(), new Map()];
  for (const own of rooms) {
    const [name] = own[0].name.split(',');
    const room = element('div', parent);
    room.className = 'room';
    const doors = new Map(own.flatMap((row) => row.holds.flatMap((h) => (h.out === row.out ? [[row.out, h.way[2]]] : []))));
    if (!isUsed(own)) { room.dataset.empty = ''; element('h4', room, `${name} · empty`); continue; }
    element('h4', room, name);
    const list = own.flatMap((row) => row.holds);
    // Across, the free floor between grids is drawn narrow: it is the boxes that need the room.
    const edges = [...new Set(list.flatMap((h) => [h.at[0], h.at[0] + h.size[0]]))].sort((a, b) => a - b);
    let far = 0;
    const across = new Map(edges.map((edge, i) => {
      if (i) far += list.some((h) => h.at[0] < edge - 0.05 && h.at[0] + h.size[0] > edges[i - 1] + 0.05) ? edge - edges[i - 1] : Math.min(0.3, edge - edges[i - 1]);
      return [edge, far];
    }));
    const [front, rear] = spanOf(own, 1);
    for (const side of ['front', 'left', 'floor', 'right', 'rear']) {
      if (side !== 'floor') {
        if (doors.has(side)) { const door = element('p', room, doors.get(side)); door.className = 'door'; door.dataset.side = side; }
        continue;
      }
      const floor = element('div', room);
      floor.className = 'floor';
      floor.style.height = `${(rear - front) * unit}rem`;
      for (const h of list) {
        const grid = element('div', floor);
        grids.set(h.index, grid);
        widths.set(h.index, (across.get(h.at[0] + h.size[0]) - across.get(h.at[0])) / far);
        const [x0, x1] = [across.get(h.at[0]), across.get(h.at[0] + h.size[0])];
        Object.assign(grid.style, { left: `${x0 / far * 100}%`, width: `${(x1 - x0) / far * 100}%`, top: `${(h.at[1] - front) * unit}rem`, height: `${h.size[1] * unit}rem` });
      }
    }
  }
  return { grids, widths, unit };
}
/** The same for grids planned by themselves (ownGrids): those with cargo in `boxes`, each with its name and, where that is known, what is at its
 *  two ends. The others are named in one line. */
function drawFlatGrids(parent, rows, boxes) {
  const capital = (words) => `${words[0].toUpperCase()}${words.slice(1)}`;
  const used = rows.filter((_, r) => boxes.some((b) => b.row === r)); // Each has one grid.
  const narrow = used.every((row) => row.holds[0].x <= 4);
  parent.dataset.columns = narrow && used.length > 1 ? 2 : 1;
  const cells = used.reduce((sum, row) => sum + row.holds[0].y, 0) / parent.dataset.columns;
  const unit = Math.min(1.3, 30 / cells);
  const [grids, widths] = [new Map(), new Map()];
  for (const row of used) {
    const room = element('div', parent);
    room.className = 'flat';
    const [hold] = row.holds;
    const [, , far, , near] = hold.way;
    const edge = (words) => { if (words) element('p', room, words).className = 'edge'; };
    element('h4', room, capital(hold.words));
    edge(near);
    const grid = element('div', room);
    grids.set(hold.index, grid);
    widths.set(hold.index, 1 / parent.dataset.columns);
    // High enough to read what is in it, and for two loads on top of each other to show both. Not without end: a thin block is cut off, and its title tells the rest.
    const text = Math.max(...blocksOf(boxes.filter((b) => b.hold === hold.index)).map(({ ids, dy }) => (ids.length * (narrow ? 4.4 : 3.4) + 1) * hold.y / dy));
    grid.style.height = `${Math.max(hold.y * unit, Math.min(text, 16))}rem`;
    edge(far);
  }
  const empty = rows.filter((row) => !used.includes(row));
  if (empty.length) element('p', parent, `Empty: ${empty.map((row) => row.holds[0].short).join(', ')}`).className = 'quiet';
  return { grids, widths, unit };
}
/** How many boxes of a load are on top of each other at most. */
function layersOf(own) {
  const counts = new Map();
  for (const b of own) for (let x = b.x; x < b.x + b.dx; x += 1) for (let y = b.y; y < b.y + b.dy; y += 1) counts.set(`${b.hold} ${x} ${y}`, (counts.get(`${b.hold} ${x} ${y}`) ?? 0) + 1);
  return Math.max(0, ...counts.values());
}
/** The grids from above, front of the ship up, with a block for each load. */
function drawHold(parent, { rows, units, step, loaded, more, end, way }) {
  const mark = (where) => {
    const node = element('p', parent, where === end ? `${way === 'ramp' ? 'Ramp' : 'Opening'} · ${where} of the ship` : `${where === 'front' ? 'Front' : 'Rear'} of the ship`);
    node.className = where === end ? 'ramp' : 'quiet';
  };
  const { flat } = rows[0];
  if (flat) element('p', parent, 'Each grid by itself, laid flat and seen from above its boxes: not as it is on the ship.').className = 'quiet'; else mark('front');
  const bays = element('div', parent);
  bays.className = flat ? 'flats' : end === 'doors' ? 'rooms' : 'bays';
  const cells = Math.max(...rows.map((row) => row.holds.reduce((sum, h) => sum + h.y, 0)));
  const unit = Math.min(1.25, 24 / cells); // rem for one cell
  const boxes = loaded ? step.after : step.before;
  const drawn = flat ? drawFlatGrids(bays, rows, boxes) : end === 'doors' ? drawRooms(bays, rows, new Set(boxes.map((b) => b.row))) : null;
  for (const [r, row] of rows.entries()) {
    const bay = drawn ? null : element('div', bays);
    if (bay) bay.className = 'bay';
    if (bay && rows.length > 1) element('h4', bay, rows.length > 3 ? String(r + 1) : row.name).title = row.name;
    let beside = null;
    let rank = null;
    const ranks = [...new Set(row.holds.map((h) => h.rank))];
    for (const hold of (end === 'front' ? ranks.reverse() : ranks).flatMap((n) => row.holds.filter((h) => h.rank === n))) {
      if (bay && hold.rank !== rank) {
        beside = element('div', bay);
        beside.className = 'beside';
        rank = hold.rank;
      }
      const grid = drawn ? drawn.grids.get(hold.index) : element('div', beside);
      if (!grid) continue; // In a room with nothing in it.
      grid.className = 'grid';
      if (!drawn) {
        grid.style.flex = `${hold.x} 1 0`;
        grid.style.height = `${hold.y * unit}rem`;
      }
      grid.title = `${hold.x * hold.y * hold.z} SCU, boxes up to ${hold.max_box} SCU`;
      const here = boxes.filter((b) => b.hold === hold.index);
      const [wide, long] = hold.size ?? [hold.x, hold.y];
      const place = (node, { x, dx, y, dy }) => {
        node.style.left = `${x / wide * 100}%`;
        node.style.width = `${dx / wide * 100}%`;
        node.style[end === 'front' ? 'bottom' : 'top'] = `${y / long * 100}%`;
        node.style.height = `${dy / long * 100}%`;
      };
      // A load can be in several rooms, and in the way in only some of them.
      const isHere = ({ of }) => !drawn || step.before.some((b) => of.includes(b.unit) && b.row === r);
      const stateOf = (id) => (!loaded && step.blocks.some((b) => b.unit === id && isHere(b)) ? ['move', end === 'open' || rows[0].flat ? 'May need moving' : 'Move first']
        : !loaded && !step.after.some((b) => b.unit === id) ? ['out', 'Out now']
        : loaded && step.load.some((l) => l.unit === id) ? ['new', 'New here']
        : loaded && more.has(units[id].contract) ? ['new', 'More here'] : ['', '']);
      for (const { ids, ...seen } of blocksOf(here)) {
        const area = drawn ? inShip(hold, seen) : seen;
        const block = element('div', grid);
        block.className = 'block';
        place(block, area);
        if (ids.length === 1) tintLoad(block, units[ids[0]].tag);
        const states = ids.map(stateOf);
        const state = ['move', 'out', 'new'].find((s) => states.some(([own]) => own === s));
        if (state) block.dataset.state = state;
        if (drawn ? area.dx / wide * drawn.widths.get(hold.index) < 0.35 : area.dx / hold.x < 0.5) block.classList.add('narrow');
        if (area.dy * (drawn?.unit ?? unit) < 5.8 * ids.length) block.classList.add('short');
        // Laid flat, nothing else tells how the boxes are stacked.
        const highOf = (id) => { const n = flat ? layersOf(here.filter((b) => b.unit === id)) : 0; return n === 0 ? '' : n === 1 ? ', one layer' : `, up to ${n} on top of each other`; };
        const textOf = (id) => `${boxText(here.filter((b) => b.unit === id).reduce((sum, b) => addBoxes(sum, { [b.size]: 1 }), {}))}${highOf(id)}`;
        block.title = ids.map((id) => `${units[id].tag ?? titleOf(units[id].contract.c)}: ${units[id].good}, ${textOf(id)}, to ${units[id].to}`).join('\n');
        const oneState = states.every(([own]) => own === states[0][0]);
        ids.forEach((id, i) => {
          const load = element('div', block);
          if (ids.length > 1) tintLoad(load, units[id].tag);
          element('b', load, units[id].tag ?? '');
          element('span', load, `→ ${units[id].to}`);
          element('small', load, `${units[id].good}, ${textOf(id)}`);
          if (!oneState && states[i][1]) element('em', load, states[i][1]);
        });
        if (oneState && states[0][1]) element('em', block, states[0][1]);
      }
    }
  }
  if (!flat) mark('rear');
}

/** The boxes on board at the route's fullest, in the form of plannedLoad(). */
function fullestLoad(route) {
  const { plan, ready } = route;
  const plannedAt = (aboard, at) => ({ aboard, at, held: aboard.reduce((sum, a) => sum + a.held, 0) });
  const start = ready.flatMap((r, contract) => (r.begun ? [{ contract, held: r.onBoard, drops: r.drops.map((_, i) => i) }] : []));
  const full = [plannedAt(start, null), ...plan.stops.map((s) => plannedAt(s.aboard, s))].reduce((a, b) => (b.held > a.held ? b : a));
  const load = { contracts: full.aboard.length, scu: 0, boxes: {}, drops: new Set(), goods: {}, unknown: 0, noLimit: 0, after: full.at ? stopPlace(route, full.at).name : null };
  for (const { contract, held, drops } of full.aboard) {
    const r = ready[contract];
    if (!r.info.limit) { load.noLimit += 1; continue; }
    const amounts = drops.every((i) => r.amounts[i] !== null) ? drops.map((i) => r.amounts[i]) : [held];
    for (const amount of amounts) load.boxes = addBoxes(load.boxes, splitBoxes(amount, r.info.limit));
    drops.forEach((i) => {
      load.drops.add(r.drops[i].place.name);
      const good = r.drops[i].load?.commodity;
      if (good && r.amounts[i]) load.goods[good] = (load.goods[good] ?? 0) + r.amounts[i];
    });
    load.scu += held;
  }
  return load;
}

function plannedLoad() {
  const plan = { contracts: 0, scu: 0, boxes: {}, drops: new Set(), goods: {}, unknown: 0, partly: 0, noLimit: 0 };
  for (const [id, c] of listedContracts()) {
    if (!c.cargo?.plan || c.ended) continue;
    plan.contracts += 1;
    const info = cargoOf(id, c);
    if (info.missing) plan.partly += 1;
    if (info.loads.length === 0) { if (!info.known) plan.unknown += 1; continue; }
    if (!info.limit) { plan.noLimit += 1; continue; }
    info.loads.forEach((l, i) => {
      plan.boxes = addBoxes(plan.boxes, info.boxes[i]);
      plan.scu += l.left;
      if (l.to) plan.drops.add(l.to);
      if (l.commodity) plan.goods[l.commodity] = (plan.goods[l.commodity] ?? 0) + l.left;
    });
  }
  return plan;
}
/** A ship's grids, without any that make no sense. The most a real ship has is 25 grids, and 20 cells along one
 *  (December 2026): far more would only keep the planner busy, so such an answer is not used. */
const MOST_HOLDS = 200;
const MOST_CELLS = 200; // Along one side.
const goodHolds = (data) => (Array.isArray(data?.holds) && data.holds.length <= MOST_HOLDS ? data.holds.filter((h) => h
  && ['x', 'y', 'z'].every((k) => Number.isInteger(h[k]) && h[k] >= 1 && h[k] <= MOST_CELLS)
  && Number.isFinite(h.max_box) && h.max_box >= 0 && h.x * h.y * h.z <= 200000) : []);

async function lookUpShip(ship) {
  lookingUp = ship.cls;
  drawRoute();
  try {
    const data = await invoke('ship_cargo', { class_name: ship.cls, name: ship.name, manufacturer: ship.manufacturer });
    shipCargo[ship.cls] = { at: Date.now(), format: SHIP_CARGO_FORMAT, data };
  } catch (error) {
    shipCargo[ship.cls] = { ...shipCargo[ship.cls], at: Date.now(), error: String(error) };
  }
  lookingUp = null;
  store(SHIP_CARGO_KEY, JSON.stringify(shipCargo));
  drawRoute();
}

/** Like grids grouped: "8 × 384 SCU (boxes up to 32 SCU): 480 of 3072 SCU used · 8 × 192 SCU (…): empty". */
function gridSummary(holds) {
  const groups = new Map();
  for (const h of holds) {
    const key = `${h.scu}|${h.max_box}`;
    const g = groups.get(key) ?? { ...h, n: 0, used: 0 };
    g.n += 1;
    g.used += h.used;
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => {
    const full = g.used >= g.n * g.scu;
    const use = g.used === 0 ? 'empty' : full ? 'full' : `${g.used} of ${g.n * g.scu} SCU used`;
    return `${g.n > 1 ? `${g.n} × ` : ''}${g.scu} SCU (boxes up to ${g.max_box} SCU): ${use}`;
  }).join(' · ');
}

/** The ship to plan for. Only with the FleetYards lookup: nothing else tells what a ship holds. */
function drawShipChoice(parent) {
  const ship = chosenShip();
  if (!settings.fleetyards || !ship) return;
  const pick = element('select', element('label', parent, 'Ship '));
  pick.dataset.focus = 'ship';
  for (const s of shipOptions()) {
    const option = element('option', pick, s.name);
    option.value = s.cls;
    option.selected = s.cls === ship.cls;
  }
  pick.addEventListener('change', () => {
    planShip = pick.value;
    store(PLAN_SHIP_KEY, planShip);
    drawRoute();
  });
  if (shipSize(ship)) {
    const size = element('span', parent, `docking size ${shipSize(ship)}`);
    size.className = 'quiet ship-size';
    size.title = 'FleetYards.net\'s size for this ship. The hangar and pad sizes are from the Star Citizen Wiki, which may count them differently.';
  }
}
/** With a route, the boxes at its fullest; without one, the ticked contracts all at once. */
function buildPlan(route) {
  const panel = $('cargo-plan');
  const anyCargo = listedContracts().some(([, c]) => isCargoContract(c) && !c.ended);
  panel.hidden = !anyCargo;
  panel.replaceChildren();
  if (!anyCargo) return;
  const byRoute = Boolean(route?.plan?.stops);
  element('h3', panel, 'Cargo plan');
  if (!route) drawShipChoice(panel);
  const plan = byRoute ? fullestLoad(route) : plannedLoad();
  if (plan.contracts === 0) {
    element('p', panel, 'Tick cargo contracts to add up their boxes.').className = 'quiet';
    return;
  }
  const count = boxCount(plan.boxes);
  if (byRoute && route.capacity !== null && route.plan.held > route.capacity) element('p', panel, 'If all of what is left in the contracts you have started were on board at once:').className = 'quiet';
  else if (byRoute) element('p', panel, plan.after ? `At the route's fullest, after ${plan.after}:` : 'At the route\'s fullest, at the start:').className = 'quiet';
  else if (route) element('p', panel, 'All ticked contracts at once:').className = 'quiet';
  element('p', panel, `${plural(plan.contracts, 'contract')} · ${plan.scu} SCU in ${plural(count, 'box', 'boxes')} · ${plural(plan.drops.size, 'drop-off')}`).className = 'total';
  if (count) element('p', panel, `Boxes: ${boxText(plan.boxes)}`).className = 'boxes';
  const goods = Object.entries(plan.goods).sort(([, a], [, b]) => b - a).map(([name, scu]) => `${name} ${scu} SCU`);
  if (goods.length) element('p', panel, goods.join(', '));
  if (plan.unknown) element('p', panel, `${plural(plan.unknown, 'ticked contract')} without an SCU amount yet: not counted.`).className = 'warning';
  if (plan.partly) element('p', panel, `${plural(plan.partly, 'ticked contract')} with an amount missing for a drop-off: that part is not counted.`).className = 'warning';
  if (plan.noLimit) element('p', panel, `${plural(plan.noLimit, 'ticked contract')} without a box size: not counted.`).className = 'warning';
  element('p', panel, 'Boxes are an estimate: largest allowed box first, one load a drop-off.').className = 'quiet';
  if (!count) return;

  const fit = element('div', panel);
  fit.className = 'fit';
  if (!settings.fleetyards) {
    element('p', fit, 'To check this load against a ship\'s cargo grids, turn on the FleetYards.net lookup in Settings › General.').className = 'quiet';
    return;
  }
  const ship = chosenShip();
  if (!ship) {
    element('p', fit, 'Board a ship once while connected, and it can be chosen here.').className = 'quiet';
    return;
  }
  const cached = shipCargo[ship.cls];
  if (lookingUp === ship.cls) {
    element('p', fit, `Looking up the ${ship.name} on FleetYards.net… (this can take up to a minute)`).className = 'quiet';
    return;
  }
  if (!shipIsFresh(ship)) {
    refreshShip(ship);
    return;
  }
  if (cached.error) {
    element('p', fit, cached.error).className = 'warning';
    const again = element('button', fit, 'Try again');
    again.dataset.focus = 'retry';
    again.type = 'button';
    again.addEventListener('click', () => lookUpShip(ship));
    if (!cached.data) return;
  }
  const holds = goodHolds(cached.data);
  if (holds.length === 0) {
    element('p', fit, `FleetYards.net lists no cargo grid for the ${ship.name}.`).className = 'warning';
    return;
  }
  const result = packBoxes(plan.boxes, holds);
  const capacity = holds.reduce((sum, h) => sum + h.x * h.y * h.z, 0);
  const placed = boxScu(result.placed);
  const largest = Math.max(...holds.map((h) => h.max_box));
  if (boxCount(result.left) === 0) {
    const verdict = element('p', fit, `Fits: ${placed} of ${capacity} SCU used, ${capacity - placed} spare.`);
    verdict.className = 'verdict';
    setData(verdict, 'level', 'good');
  } else {
    const verdict = element('p', fit, `Does not fit: ${boxText(result.left)} ${boxCount(result.left) === 1 ? 'box' : 'boxes'} left over.`);
    verdict.className = 'verdict';
    setData(verdict, 'level', 'danger');
    const sizes = Object.keys(result.left).map(Number);
    const tooBig = sizes.filter((size) => size > largest);
    if (tooBig.length) {
      element('p', fit, `The largest box the ${ship.name} takes is ${largest} SCU, so ${tooBig.map((size) => `${size} SCU`).join(' and ')} boxes can't go on it.`);
    }
    if (tooBig.length < sizes.length) {
      const load = boxScu(plan.boxes);
      element('p', fit, load > capacity
        ? `This load is ${load} SCU: the ${ship.name} holds ${capacity} SCU.`
        : placed >= capacity
        ? `The grids are full (${capacity} SCU).`
        : `The ${capacity - placed} SCU still free is split into gaps too small for them.`);
    }
  }
  element('p', fit, `Grids: ${gridSummary(result.holds)}`).className = 'quiet';
  element('p', fit, `Grids from FleetYards.net${cached.error ? ', from an earlier lookup' : `, ${clock.format(cached.at)}`}. Boxes packed upright, largest first: the game may fit them differently.`).className = 'quiet';
  const note = gridNote(ship.cls, cached.data);
  if (note) element('p', fit, note).className = 'quiet';
}

const OUTCOMES = {
  complete: ['Complete', 'good'],
  failed: ['Failed', 'danger'],
  withdrawn: ['Withdrawn', ''],
  abandoned: ['Abandoned', ''],
  ended: ['Ended', ''],
  [GONE]: ['No longer in the game', ''],
};
function drawContracts() {
  const listed = listedContracts();
  const active = listed.filter(([, c]) => !c.ended).length;
  setText($('contracts-count'), String(active));
  $('contracts').title = `${active} active, ${listed.length - active} finished in the last hour`;
  const list = $('contracts-list');
  // A tick, box size or Dismiss keeps the keyboard focus through the redraw; after a Dismiss it goes
  // to the first contract left.
  keepFocus(list, () => drawContractList(list, listed), () => list.querySelector('[data-focus]') ?? $('contracts-done'));
  setHidden($('contracts-clear'), active === listed.length);
  drawRoute();
  drawComingUp();
  drawWikiNote();
  askWiki();
}
// The rows opened for their details, and whether the finished contracts are unfolded. Not saved.
const openContracts = new Set();
let finishedOpen = false;
const STOP_WORDS = { complete: 'Done', withdrawn: 'Withdrawn' };
const UNKNOWN_PLACE = 'Place not known';

/** What a contract's row says: { way, amount, progress, level }. */
function contractSummary(c, info, stops, parts) {
  const { pickups, drops, others } = stops;
  const now = others.find((o) => o.state === 'active') ?? others.at(-1);
  const summary = { way: null, amount: null, progress: null, level: '', goods: '' };
  if (pickups.length || drops.length) {
    const from = pickups.length ? placesText(pickups, 'pickups', unknownPlace(pickups)) : null;
    summary.way = [from, placesText(drops, 'drop-offs', inText(unknownPlace(drops)))];
  } else if (now) summary.progress = now.text;
  if (!isCargoContract(c)) return summary;
  const counted = drops.filter((d) => d.load && d.state !== 'withdrawn');
  const loads = counted.map((d) => d.load);
  const silent = silentDrops(stops).length;
  const total = loads.reduce((sum, l) => sum + l.total, 0);
  const done = counted.reduce((sum, d) => sum + (d.state === 'complete' ? d.load.total : d.load.done), 0);
  const goods = [...new Set(loads.map((l) => l.commodity ?? 'cargo'))];
  const good = goods.length === 1 ? goods[0] : goods.includes('cargo') ? 'cargo' : goods.length ? `${goods.length} goods` : '';
  summary.goods = goods.length > 1 ? goods.join(', ') : '';
  if (loads.length) {
    summary.amount = [String(total - done), `SCU${goods.length > 1 && good !== 'cargo' ? ',' : ''} ${good}${done ? ' left' : ''}${silent ? ' known so far' : ''}`];
    summary.progress = done ? `${done} of ${total} delivered` : 'none delivered';
    if (parts.stale.size || parts.unknown) Object.assign(summary, { progress: 'more delivered since', level: 'warning' });
    else if (silent) Object.assign(summary, { progress: `${plural(silent, 'drop-off')} without an amount`, level: 'warning' });
  } else if (info.source === 'you') summary.amount = [String(info.loads[0].left), 'SCU, entered by you'];
  else if (!c.ended) summary.amount = [null, 'Amount not known'];
  return summary;
}

function drawContractList(list, listed) {
  list.replaceChildren();
  const active = listed.filter(([, c]) => !c.ended);
  const ended = listed.filter(([, c]) => c.ended);
  for (const [id, c] of active) drawContract(element('li', list), id, c);
  if (listed.length === 0) element('li', list, 'No contracts yet. Those you take in the game are listed here.').className = 'none';
  if (ended.length === 0) return;
  const fold = element('details', element('li', list));
  fold.open = finishedOpen;
  const head = element('summary', fold, `${ended.length} finished in the last hour`);
  head.dataset.focus = 'finished';
  fold.addEventListener('toggle', () => { finishedOpen = fold.open; });
  const inner = element('ul', fold);
  for (const [id, c] of ended) drawContract(element('li', inner), id, c);
}

function drawContract(item, id, c) {
  const stops = stopsOf(c);
  const parts = c.ended ? { stale: new Set(), unknown: false } : partsOf(c);
  const info = cargoOf(id, c);
  const cargo = isCargoContract(c) && !c.ended;
  const summary = contractSummary(c, info, stops, parts);
  const title = c.title || 'Contract';
  const open = openContracts.has(id);
  if (id === trackedContract) item.dataset.tracked = '';
  if (c.ended) item.dataset.ended = '';

  const row = element('div', item);
  row.className = 'row';
  if (cargo) {
    const tick = element('input', row);
    Object.assign(tick, { type: 'checkbox', checked: Boolean(c.cargo?.plan), title: 'Add to the route' });
    tick.dataset.focus = `plan ${id}`;
    tick.setAttribute('aria-label', `Add ${title} to the route`);
    tick.addEventListener('change', () => setCargo(id, { plan: tick.checked }));
  }
  const way = element('strong', row);
  way.className = 'way';
  drawLetter(way, c);
  if (summary.way) {
    const [from, to] = summary.way;
    way.append(from ?? 'To', ' ');
    if (from) {
      const arrow = element('i', way, '→');
      arrow.setAttribute('aria-label', 'to');
      arrow.setAttribute('role', 'img');
      way.append(' ');
    }
    way.append(to);
  } else way.append(title);
  if (id === trackedContract) element('span', way, 'Tracked').className = 'tag';

  const amount = element('span', row);
  amount.className = 'amount';
  if (c.ended) {
    const [word, level] = OUTCOMES[c.ended.outcome] ?? [c.ended.outcome, ''];
    amount.textContent = word;
    setData(amount, 'level', level);
  } else if (summary.amount) {
    if (summary.amount[0]) element('b', amount, summary.amount[0]);
    else setData(amount, 'level', 'warning');
    amount.append(summary.amount[0] ? ' ' : '', summary.amount[1]);
    if (summary.goods) amount.title = summary.goods;
  }
  const toggle = element('button', row, open ? '▾' : '▸');
  toggle.type = 'button';
  toggle.className = 'open';
  toggle.dataset.focus = `open ${id}`;
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-label', `Details of ${title}`);
  toggle.addEventListener('click', () => {
    if (open) openContracts.delete(id);
    else openContracts.add(id);
    drawContracts();
  });
  const sub = element('span', row, summary.way ? title : summary.progress);
  sub.className = 'sub';
  const progress = element('span', row, c.ended ? clock.format(c.ended.at) : summary.way || cargo ? summary.progress : null);
  progress.className = 'progress';
  setData(progress, 'level', c.ended ? '' : summary.level);
  if (summary.level) progress.title = parts.stale.size || parts.unknown ? 'Track the contract in the mobiGlas to see the amounts.'
    : 'The game tells the deck only the first open objective of a tracked contract. The mobiGlas shows the others.';

  const silent = silentDrops(stops);
  if (cargo && info.source !== 'you' && silent.length && canTypeDrops(stops) && stops.drops.length > 1) drawTypedDrops(id, silent, item);
  else if (cargo && !info.known && info.source !== 'you') drawTypedScu(id, info, item);
  if (open) drawContractDetails(id, c, item, { stops, parts, info, cargo });
}

/** Where the cargo is in the ship stays known, but not in which boxes: the amount is another now. */
const sameBay = (id) => (contracts[id]?.cargo?.stow ? { stow: { ...contracts[id].cargo.stow, boxes: undefined } } : {});
/** A field for the SCU of one drop-off. */
function drawDropScu(id, stop, parent, name) {
  const scu = element('input', parent);
  scu.dataset.focus = `scu ${id} ${stop.key}`;
  scu.setAttribute('aria-label', `SCU for ${name}`);
  Object.assign(scu, { type: 'number', min: '1', max: '100000', step: '1', defaultValue: stop.load?.typed ? String(stop.load.total) : '' });
  scu.addEventListener('change', () => {
    scu.defaultValue = scu.value; // Entered: the list may be drawn again.
    const amount = Math.round(Number(scu.value));
    setCargo(id, { typed: { ...contracts[id]?.cargo?.typed, [stop.key]: amount > 0 ? amount : undefined }, ...sameBay(id) });
  });
}
/** The drop-offs without an amount, each with a field for it. */
function drawTypedDrops(id, silent, parent) {
  const line = element('div', parent);
  line.className = 'typed';
  element('span', line, 'The game has not told these amounts. Enter them from the mobiGlas:');
  silent.forEach((stop, i) => {
    const name = stop.place ? placeWords(stop.place) : `drop-off ${i + 1}, ${inText(unknownPlace([stop]))}`;
    const label = element('label', line);
    drawLetter(label, contracts[id], stop.tag, name);
    label.append(`${name} `);
    drawDropScu(id, stop, label, name);
    label.append(' SCU');
  });
}

function drawTypedScu(id, info, parent) {
  const line = element('label', parent, info.source === 'you' ? 'SCU ' : 'Track it once in the mobiGlas, or enter it: ');
  line.className = 'typed';
  const scu = element('input', line);
  scu.dataset.focus = `scu ${id}`;
  Object.assign(scu, { type: 'number', min: '1', max: '100000', step: '1', defaultValue: info.source === 'you' ? String(info.loads[0].left) : '' });
  scu.addEventListener('change', () => {
    scu.defaultValue = scu.value; // Entered: the list may be drawn again.
    setCargo(id, { scu: Number(scu.value) > 0 ? Math.round(Number(scu.value)) : null, ...sameBay(id) });
  });
  if (info.source !== 'you') line.append(' SCU');
}

function drawFacilities(node, place) {
  const found = facilitiesOf(place, wiki.places);
  const chips = element('span', node);
  chips.className = 'chips';
  if (!found) {
    element('small', chips, 'Facilities not known');
    return;
  }
  const chip = (text, level = '') => {
    const made = element('small', chips, text);
    made.className = 'chip';
    setData(made, 'level', level);
    made.title = `Star Citizen Wiki, listed for trading${found.of ? ` in ${found.of}` : ''}.`;
    return made;
  };
  if (takesCargo(found)) {
    chip(found.elevator ? 'Elevator' : 'No elevator listed', found.elevator ? '' : 'warning');
    chip(found.dock ? 'Loading dock' : 'No loading dock listed', found.dock ? '' : 'warning');
  } else element('small', chips, 'Elevator not known');
  if (found.hangar || found.pad) {
    chip(found.hangar ? `Hangar ${found.hangar}` : `Pad ${found.pad}`).title = `Star Citizen Wiki: ${[found.hangar && `hangar ${found.hangar}`, found.pad && `landing pad ${found.pad}`].filter(Boolean).join(', ')}${found.hangar ? '' : ', no hangar listed'}${found.of ? `, in ${found.of}` : ''}.`;
  }
}

/** For a stop whose place the deck does not know for sure: a list to choose it from, or the player's choice and a way back. */
function drawPlaceChoice(id, c, stop, parent, name) {
  const { place } = stop;
  const choose = (chosen) => setCargo(id, { places: { ...contracts[id]?.cargo?.places, [stop.textKey]: undefined, [stop.key]: chosen } });
  if (place?.chosen) {
    element('small', parent, 'Chosen by you').title = 'The game has not named this place.';
    if (c.ended || !(c.cargo?.places?.[stop.key] ?? c.cargo?.places?.[stop.textKey])) return;
    const undo = element('button', parent, 'Undo');
    undo.type = 'button';
    undo.className = 'choose';
    undo.dataset.focus = `place ${id} ${stop.key}`;
    undo.setAttribute('aria-label', `${name}: not ${place.name}`);
    undo.addEventListener('click', () => choose(undefined));
    return;
  }
  if (c.ended || stop.state === 'withdrawn' || (place && !place.near && !place.likely && !place.either)) return;
  const pick = element('select', parent);
  pick.className = 'choose';
  pick.dataset.focus = `place ${id} ${stop.key}`;
  pick.setAttribute('aria-label', `${name}: choose place`);
  element('option', pick, 'Choose place').value = '';
  const groups = placesToChoose(wikiOn() ? wiki.places : [], stop.system);
  for (const [system, places] of Object.entries(groups)) {
    const group = element('optgroup', pick);
    group.label = system;
    places.forEach((p, i) => { element('option', group, p.name).value = `${system} ${i}`; });
  }
  pick.addEventListener('change', () => {
    const [system, i] = pick.value.split(' ');
    if (groups[system]?.[i]) choose(groups[system][i]);
  });
}

function drawContractDetails(id, c, item, { stops, parts, info, cargo }) {
  const more = element('div', item);
  more.className = 'more';
  const list = element('ul', more);
  const line = (state, current) => {
    const node = element('li', list);
    node.dataset.state = state;
    if (current) node.dataset.current = '';
    const word = current ? 'Current' : STOP_WORDS[state];
    if (word) element('span', node, `${word}: `).className = 'visually-hidden';
    return node;
  };
  const drawStop = (stop, what) => {
    const node = line(stop.state, id === trackedContract && stop.textKey === trackedObjective);
    element('small', node, what).className = 'what';
    const place = element('span', node, stop.place ? placeWords(stop.place) : unknownPlace([stop]));
    place.className = 'place';
    if (what === 'Deliver' && stops.drops.length > 1) {
      const tag = drawLetter(place, c, stop.tag);
      if (tag) place.prepend(tag);
    }
    if (!stop.place) {
      place.classList.add('quiet');
      place.title = stop.system ? `The game's log names only the star system. The mobiGlas names the station.` : 'The deck has not seen the game name this place. The mobiGlas names it.';
    } else if (stop.place.near) place.title = 'Where you were when you finished a pickup here. The game has not named the place itself.';
    if (stop.place?.likely) place.title = 'Worked out from the position in the game\'s log, not named by the game. Check it in the mobiGlas.';
    if (stop.place?.byWiki) place.title = 'The Star Citizen Wiki names it for this kind of contract, not the game. Check it in the mobiGlas.';
    if (stop.place?.either) place.title = 'The game\'s log gives these two stations the same position, so the deck cannot tell which one it is. The mobiGlas names it.';
    if (stop.place?.where) element('small', place, stop.place.where);
    drawPlaceChoice(id, c, stop, place, `${what === 'Deliver' ? 'Drop-off' : 'Pickup'} ${stop.tag ?? ''}`.trim());
    if (wikiOn() && wiki.places.length && stop.place) drawFacilities(node, stop.place);
    if (!stop.load) return;
    const load = element('span', node, `${stop.state === 'complete' ? stop.load.total : stop.load.done} of ${stop.load.total} SCU ${stop.load.commodity ?? 'cargo'}`);
    load.className = 'load';
    if (c.ended || stop.state !== 'active') return;
    if (stop.load.typed) {
      load.replaceChildren();
      const label = element('label', load);
      label.className = 'typed';
      drawDropScu(id, stop, label, stop.place ? placeWords(stop.place) : 'this drop-off');
      label.append(' SCU');
      element('small', load, 'Entered by you');
    }
    if (parts.stale.has(stop.textKey) || parts.stale.has(stop.key)) {
      load.append(' or more');
      load.title = 'The game told of another delivery, but not how much. Track the contract in the mobiGlas to see it.';
    }
    if (info.limit && stop.load.left > 0) {
      const boxes = element('small', load, boxText(splitBoxes(stop.load.left, info.limit)));
      boxes.title = 'An estimate: largest allowed box first.';
    }
  };
  for (const stop of stops.pickups) drawStop(stop, 'Pick up');
  for (const stop of stops.drops) drawStop(stop, 'Deliver');
  for (const o of stops.others) element('span', line(o.state, id === trackedContract && o.key === trackedObjective), o.text).className = 'text';
  if (list.children.length === 0) {
    list.remove();
    element('p', more, 'No objectives announced yet.').className = 'quiet';
  }
  if (parts.unknown) element('p', more, 'Partly delivered. Track it in the mobiGlas to see how much.').className = 'quiet';

  const known = wikiContract(c);
  const giver = known?.giver || c.giver;
  const past = c.ended && isCargoContract(c);
  if (known || giver || past) {
    const facts = element('p', more);
    facts.className = 'facts';
    const fact = (label, value) => element('b', element('span', facts, `${label} `), value);
    if (giver) fact('For', giver);
    if (known?.reputation?.length) fact('Reputation', known.reputation.map(reputationText).join(', '));
    if (known?.tractor_beam) fact('Bring a', 'handheld tractor beam');
    if (past && info.source === 'you') fact('Amount', `${info.loads[0].left} SCU, entered by you`);
    if (past && info.limit) fact('Boxes up to', `${info.limit} SCU`).title = info.why;
    if (known?.illegal) element('b', facts, 'Illegal').dataset.level = 'warning';
    if (known?.by_title) facts.title = 'The wiki does not list this very contract. This is what all its contracts with this title have in common.';
    if (facts.children.length === 0) facts.remove();
  }
  const foot = element('div', more);
  foot.className = 'foot';
  if (cargo) {
    const label = element('label', foot, 'Boxes up to ');
    label.title = info.why;
    const pick = element('select', label);
    pick.dataset.focus = `limit ${id}`;
    if (!info.limit) element('option', pick, '?').value = '';
    for (const size of LIMITS) {
      const option = element('option', pick, `${size} SCU`);
      option.value = String(size);
      option.selected = size === info.limit;
    }
    pick.addEventListener('change', () => setCargo(id, { limit: Number(pick.value) || null }));
    if (info.source === 'you') {
      drawTypedScu(id, info, foot);
      if (info.boxes[0]) element('small', foot, boxText(info.boxes[0]));
    }
  }
  element('time', foot, `Taken ${clock.format(c.accepted)}`);
  const dismiss = element('button', foot, 'Dismiss');
  dismiss.type = 'button';
  dismiss.dataset.focus = `dismiss ${id}`;
  dismiss.setAttribute('aria-label', `Dismiss ${c.title || 'this contract'}`);
  dismiss.addEventListener('click', () => {
    openContracts.delete(id);
    delete contracts[id];
    saveContracts();
  });
}
const showContractsTab = (name) => deckLayout.openLarge(name);
for (const tab of $('contracts-tabs').children) tab.addEventListener('click', () => showContractsTab(tab.id.slice(4)));
$('contracts-tabs').addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const tabs = [...$('contracts-tabs').children];
  const step = e.key === 'ArrowRight' ? 1 : -1;
  const next = e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs.at(-1) : tabs[(tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length];
  next.click();
  next.focus();
});
$('contracts').addEventListener('click', () => {
  deckLayout.openLarge();
});
$('contracts-done').addEventListener('click', () => deckLayout.closeLarge());
$('contracts-clear').addEventListener('click', () => {
  for (const [id, c] of Object.entries(contracts)) if (c.ended) delete contracts[id];
  saveContracts();
});
drawContracts();

// ---- The incident log: who did what to the player, to look back on and to send with a bug report.
// From the game's log (crimes against the player, the player's ships destroyed or disabled, ships
// the player destroyed, restricted areas) and from the telemetry (downed, died, respawned, red
// alerts, missile warnings, CrimeStat). Kept 30 days, live ones only, like the contracts. Other
// players' names stay in it and in what the player copies or saves; recordings drop them.
const INCIDENTS_KEY = 'incidents';
const INCIDENTS_SEEN_KEY = 'incidents-seen';
const INCIDENT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_INCIDENT_ENTRIES = 3000;
const INCIDENT_GAP_MS = 3 * 60 * 1000; // Entries this close together tell one story.
const MAX_INCIDENTS_SHOWN = 200;
const FRESH_MS = 60000; // A log notice this new is news: a toast. Older ones are only listed.
const CONTEXT_MS = 10000; // A log notice this new gets the telemetry's place and ship.
const INCIDENT_KINDS = ['crime_against_you', 'vehicle_destroyed', 'restricted_area'];
let gameVersion = null; // { version, build }, from the head of the game's log.
// The Incidents button's badge, added to art.js's ICONS.
ICONS.badge ??= '<path d="M12 2.8 19.2 5.6v5.6c0 4.6-3 8.2-7.2 9.9-4.2-1.7-7.2-5.3-7.2-9.9V5.6z"/><path d="m12 7.6 1.3 2.7 2.9.4-2.1 2 .5 2.9-2.6-1.4-2.6 1.4.5-2.9-2.1-2 2.9-.4z"/>';

// Entries older than INCIDENT_KEEP_MS go, from what is loaded as well as from what is saved.
const youngEnough = (at, now = Date.now()) => now - at < INCIDENT_KEEP_MS;
const savedIncidents = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(INCIDENTS_KEY));
    const good = (e) => typeof e?.key === 'string' && typeof e.kind === 'string' && Number.isFinite(e.at) && youngEnough(e.at);
    return Array.isArray(saved) ? saved.filter(good).sort((a, b) => a.at - b.at) : [];
  } catch {
    return [];
  }
};
// Deleted entries, key -> the entry's time. The game's log is read again on every connection, so
// without this a deleted incident would come back. Kept as long as the entry would have been.
const INCIDENTS_DELETED_KEY = 'incidents-deleted';
const savedDeleted = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(INCIDENTS_DELETED_KEY));
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return new Map();
    return new Map(Object.entries(saved).filter(([, at]) => Number.isFinite(at) && youngEnough(at)));
  } catch {
    return new Map();
  }
};
let incidentsSaved = true; // False on mock data or a replay.
let incidents = [];
let incidentKeys = new Set(); // The keys in `incidents`, to find the same log read again at once.
let incidentsDeleted = savedDeleted();
const setIncidents = (list) => {
  incidents = list;
  incidentKeys = new Set(list.map((e) => e.key));
};
setIncidents(savedIncidents());
let incidentsSeen = Number(localStorage.getItem(INCIDENTS_SEEN_KEY)) || 0;
// Chosen before connecting, like the contracts: the log's first notices must land in the right list.
function useSavedIncidents(saved) {
  if (saved && incidentsSaved) return;
  if (incidentsDue !== null) { // Save what is waiting to be saved before the list is swapped.
    clearTimeout(incidentsTimer);
    flushIncidents();
  }
  incidentsSaved = saved;
  setIncidents(saved ? savedIncidents() : []);
  incidentsDeleted = saved ? savedDeleted() : new Map();
  fight = null;
  drawIncidents();
}
// Saved and drawn once changes stop for `wait` ms, and at the latest INCIDENT_SAVE_MAX_MS after the
// first unsaved one, so a long fight that keeps changing its entry is still saved now and then.
const INCIDENT_SAVE_MAX_MS = 5000;
let incidentsTimer;
let incidentsDue = null; // When the oldest unsaved change came, or null.
function saveIncidents(wait = 150) {
  const now = performance.now();
  incidentsDue ??= now;
  clearTimeout(incidentsTimer);
  incidentsTimer = setTimeout(flushIncidents, Math.max(0, Math.min(wait, incidentsDue + INCIDENT_SAVE_MAX_MS - now)));
}
function flushIncidents() {
  incidentsDue = null;
  const now = Date.now();
  setIncidents(incidents.filter((e) => youngEnough(e.at, now)).slice(-MAX_INCIDENT_ENTRIES));
  for (const [key, at] of incidentsDeleted) if (!youngEnough(at, now)) incidentsDeleted.delete(key);
  if (incidentsSaved) {
    store(INCIDENTS_KEY, JSON.stringify(incidents));
    store(INCIDENTS_DELETED_KEY, JSON.stringify(Object.fromEntries(incidentsDeleted)));
  }
  drawIncidents();
}
// Where the player was and what they flew, from the newest frame.
function incidentContext() {
  const f = latest;
  if (!f) return null;
  return {
    location: f.location ?? null,
    jurisdiction: f.pilot?.jurisdiction ?? null,
    ship: f.ship?.name ?? null,
    health: f.health ?? null,
    oxygen: f.oxygen ?? null,
    hull: f.ship?.health ?? null,
    shields: f.shields,
  };
}
function addIncident(entry) {
  // The same log read again, an entry the player deleted, or one too old to keep.
  if (incidentKeys.has(entry.key) || incidentsDeleted.has(entry.key) || !youngEnough(entry.at)) return null;
  const full = { version: gameVersion, ...entry };
  // In time order: new entries nearly always go last, so the place is found from the end.
  let at = incidents.length;
  while (at > 0 && incidents[at - 1].at > full.at) at -= 1;
  incidents.splice(at, 0, full);
  incidentKeys.add(full.key);
  saveIncidents();
  return full;
}
let telemetryCount = 0;
const addFromTelemetry = (kind, fields = {}) => {
  const at = Date.now();
  telemetryCount += 1;
  return addIncident({ key: `${kind}|${at}|${telemetryCount}`, kind, at, source: 'telemetry', context: incidentContext(), ...fields });
};

const tidyName = (name) => name.replace(/_\d{9,}$/, '').replaceAll('_', ' ');
const isEntity = (name) => /_\d{9,}$/.test(name);
const killerName = (name) => (isEntity(name) ? `${tidyName(name)} (game entity)` : name);
const REASONS = {
  Combat: 'in combat',
  Collision: 'in a collision',
  SelfDestruct: 'by self-destruct',
  ShipItemCritical: 'by a critical ship part',
  GameRules: 'by the game (such as despawn)',
  Ejection: 'after the crew ejected',
};

// The last 30 s of the telemetry, to tell what led up to being downed or dying.
const LEAD_UP_MS = 30000;
const SAMPLE_MS = 250;
let samples = [];
function sampleLeadUp(frame, waiting) {
  const now = Date.now();
  if (waiting) return;
  if (samples.length && now - samples[samples.length - 1].t < SAMPLE_MS) return;
  const hit = frame.ship?.conditions?.hit;
  samples.push({
    t: now,
    ship: frame.ship?.name ?? null,
    health: frame.health ?? null,
    oxygen: frame.oxygen ?? null,
    radiation: frame.environment?.radiation ?? null,
    hull: frame.ship?.health ?? null,
    hit: hit === 'minor' || hit === 'major',
    sink: frame.ship?.vertical_speed_ms ?? null,
  });
  samples = samples.filter((s) => now - s.t <= LEAD_UP_MS);
}
function leadUp() {
  const now = Date.now();
  const s = samples.filter((x) => now - x.t <= LEAD_UP_MS);
  if (s.length < 2) return null;
  const values = (key) => s.map((x) => x[key]).filter((v) => v != null);
  const low = (key) => (values(key).length ? Math.min(...values(key)) : null);
  const high = (key) => (values(key).length ? Math.max(...values(key)) : null);
  const firstLast = (key) => { const v = values(key); return v.length ? [v[0], v[v.length - 1]] : null; };
  let hits = 0;
  let injuries = 0;
  let hullDrop = 0;
  s.forEach((x, i) => {
    const before = s[i - 1];
    if (x.hit && !before?.hit) hits += 1;
    if (before?.health != null && x.health != null && before.health - x.health >= SUDDEN_HEALTH_DROP) injuries += 1;
    if (before?.hull != null && x.hull != null) hullDrop = Math.max(hullDrop, before.hull - x.hull);
  });
  const ship = [...s].reverse().find((x) => x.ship)?.ship ?? null;
  const oxygen = low('oxygen');
  const radiation = high('radiation');
  const fall = low('sink');
  let cause = 'No clear cause in the telemetry';
  if (hits > 0) cause = ship ? 'Your ship was under fire' : 'You were hit';
  else if (hullDrop >= 25) cause = 'Sudden hull loss with no hits: a collision or crash?';
  else if (oxygen === 0) cause = 'Oxygen ran out';
  else if (radiation != null && radiation >= 0.7) cause = 'High radiation';
  else if (injuries > 0) cause = 'Sudden injury with no hit light: shot on foot, a fall or an impact?';
  return {
    seconds: Math.round((s[s.length - 1].t - s[0].t) / 1000),
    cause, ship, hits, injuries, hull_drop: hullDrop,
    health: firstLast('health'), hull: firstLast('hull'), oxygen_low: oxygen, radiation_high: radiation,
    fastest_sink_ms: fall != null && fall < 0 ? -fall : null,
  };
}
function leadUpText(l) {
  if (!l) return '';
  const parts = [];
  if (l.hits) parts.push(plural(l.hits, 'hit'));
  if (l.health && l.health[0] !== l.health[1]) parts.push(`health ${l.health[0]} → ${l.health[1]}%`);
  if (l.hull && l.hull[0] !== l.hull[1]) parts.push(`hull ${l.hull[0]} → ${l.hull[1]}%`);
  if (l.oxygen_low != null && l.oxygen_low < 50) parts.push(`oxygen down to ${l.oxygen_low}%`);
  if (l.radiation_high != null && l.radiation_high >= 0.3) parts.push(`radiation up to ${two(l.radiation_high)}`);
  if (l.fastest_sink_ms != null && l.fastest_sink_ms >= 10) parts.push(`falling up to ${whole(l.fastest_sink_ms)} m/s`);
  const details = parts.join(', ');
  const stop = /[.?]$/.test(l.cause) ? '' : '.';
  return `Last ${l.seconds} s: ${l.cause}${details ? `${stop} ${details[0].toUpperCase()}${details.slice(1)}` : ''}`;
}

// A red alert is one entry, kept up to date while it lasts.
const FIGHT_SAVE_MS = 2000;
let fight = null;
let fightHitLit = false;
function noteFight(frame, waiting) {
  const ship = waiting ? null : frame.ship;
  const hit = ship?.conditions?.hit;
  const lit = hit === 'minor' || hit === 'major';
  if (combat.raised) {
    fight = addFromTelemetry('fire', {
      until: Date.now(), hits: 0, missiles: 0,
      shields_before: beforeFire?.shields ?? null, hull_before: beforeFire?.ship?.health ?? null,
      shields_low: frame.shields.slice(), hull_low: ship?.health ?? null,
    });
  }
  if (fight) {
    if (lit && !fightHitLit) { fight.hits += 1; fight.until = Date.now(); }
    if (combat.newMissile) fight.missiles += 1;
    if (!waiting) {
      fight.shields_low = fight.shields_low.map((v, i) => (frame.shields[i] == null ? v : v == null ? frame.shields[i] : Math.min(v, frame.shields[i])));
      if (ship?.health != null) fight.hull_low = fight.hull_low == null ? ship.health : Math.min(fight.hull_low, ship.health);
    }
    // Not every frame of a fight: a new hit or missile asks for a save a little later, and the
    // end of the alert at once. saveIncidents() also saves a long fight now and then.
    if ((lit && !fightHitLit) || combat.newMissile) saveIncidents(FIGHT_SAVE_MS);
    if (!combat.red) { saveIncidents(); fight = null; }
  } else if (combat.newMissile) {
    addFromTelemetry('missile');
  }
  fightHitLit = lit;
}

// Downed, died, respawned and CrimeStat, from the telemetry.
let downedAt = -Infinity;
let crimeSeen = null;
function noteLife(frame, changed) {
  if (changed) {
    if (frame.life === 'died') addFromTelemetry('died', { lead_up: leadUp() });
    else addFromTelemetry('respawned');
  }
  if (frame.downed && Date.now() - downedAt > 5000) {
    downedAt = Date.now();
    addFromTelemetry('downed', { lead_up: leadUp() });
  }
  const crime = frame.pilot?.crime_stat;
  if (crime != null && liveContext !== 'Menu') {
    if (crimeSeen != null && crime !== crimeSeen) addFromTelemetry('crimestat', { from: crimeSeen, to: crime });
    crimeSeen = crime;
  }
}

function noteIncident(notice) {
  const at = notice.at_unix_ms;
  if (!Number.isFinite(at)) return;
  // A made-up notice from mock data, still on its way when the player switched to the game.
  if (incidentsSaved && [notice.by, notice.vehicle].some((name) => name?.startsWith('Mock'))) return;
  const { kind, at_unix_ms: _, ...fields } = notice;
  const key = `${kind}|${at}|${notice.by ?? ''}|${notice.crime ?? notice.vehicle ?? notice.relocated}`;
  const context = Math.abs(Date.now() - at) < CONTEXT_MS ? incidentContext() : null;
  const added = addIncident({ key, kind, at, source: 'log', context, ...fields });
  if (!added || !connected || Date.now() - at > FRESH_MS) return;
  if (kind === 'crime_against_you') {
    toast(`crime ${key}`, `${notice.by} committed ${notice.crime} against you`, 'danger', 15000);
  } else if (kind === 'vehicle_destroyed' && notice.yours) {
    toast(`ship ${key}`, `${tidyName(notice.class)} ${notice.destroyed ? 'destroyed' : 'disabled'}${notice.by ? ` by ${killerName(notice.by)}` : ''}`, 'danger', 15000);
  }
}

// One line for an entry, as the list and the report show it.
function incidentText(e) {
  switch (e.kind) {
    case 'crime_against_you': return `${e.by} committed ${e.crime} against you`;
    case 'vehicle_destroyed': {
      const what = e.destroyed ? 'destroyed' : 'disabled';
      const how = REASONS[e.reason] ?? `(${e.reason})`;
      if (e.yours) return `Your ${tidyName(e.class)} was ${what} ${how}${e.by ? ` by ${killerName(e.by)}` : ''}`;
      const ship = tidyName(e.class);
      return `You ${what} ${/^[aeiou]/i.test(ship) ? 'an' : 'a'} ${ship} ${how}`;
    }
    case 'restricted_area': return e.relocated ? 'You were moved out of a restricted area' : 'Restricted area warning: vehicles will be impounded';
    case 'died': return 'You died';
    case 'downed': return 'You were downed';
    case 'respawned': return 'You respawned';
    case 'missile': return 'Missile warning';
    case 'crimestat': return `CrimeStat ${e.from} → ${e.to}`;
    case 'fire': {
      const parts = [`${plural(e.hits, 'hit')} over ${duration(Math.max(1, Math.round((e.until - e.at) / 1000)))}`];
      if (e.missiles) parts.push(plural(e.missiles, 'missile warning'));
      const before = e.shields_before ?? [];
      const faces = (e.shields_low ?? []).flatMap((v, i) => (before[i] != null && v != null && before[i] - v >= 2 ? [`${SHIELD_FACES[i]} shield ${before[i]} → ${v}%`] : []));
      parts.push(...faces);
      if (e.hull_before != null && e.hull_low != null && e.hull_low < e.hull_before) parts.push(`hull ${e.hull_before} → ${e.hull_low}%`);
      return `Under fire${e.context?.ship ? ` in ${e.context.ship}` : ''}: ${parts.join(', ')}`;
    }
    default: return e.kind;
  }
}
const againstYou = (e) => !(e.kind === 'vehicle_destroyed' && !e.yours);
// How much an entry says, for the incident's headline: the worst one names it.
const WEIGHT = (e) => ({
  died: 10, downed: 7, crime_against_you: e.crime === 'Homicide' ? 9 : 6, crimestat: 4, fire: 5, missile: 3,
  restricted_area: 2, respawned: 1, vehicle_destroyed: e.yours ? (e.destroyed ? 8 : 6) : 2,
}[e.kind] ?? 0);
function headline(entries) {
  const top = entries.reduce((a, b) => (WEIGHT(b) > WEIGHT(a) ? b : a));
  if (top.kind !== 'died' && top.kind !== 'downed') return incidentText(top);
  const word = top.kind === 'died' ? 'You died' : 'You were downed';
  // Only what happened close to it explains it: a crime a few minutes before may be another story.
  const near = (e, before, after) => e.at >= top.at - before && e.at <= top.at + after;
  const homicide = entries.find((e) => e.kind === 'crime_against_you' && e.crime === 'Homicide' && near(e, 60000, 30000));
  if (homicide) return `${word}: ${homicide.by} committed Homicide`;
  const ship = entries.find((e) => e.kind === 'vehicle_destroyed' && e.yours && e.destroyed && near(e, 60000, 30000));
  if (ship) return `${word}: ${incidentText(ship)}`;
  const crime = entries.findLast((e) => e.kind === 'crime_against_you' && near(e, 60000, 5000));
  if (crime) return `${word}: ${incidentText(crime)}`;
  return top.lead_up ? `${word}: ${top.lead_up.cause}` : word;
}
const entryEnd = (e) => e.until ?? e.at;
function groupedIncidents(all) {
  const shown = $('incidents-filter').value === 'all' ? incidents : incidents.filter(againstYou);
  const groups = [];
  for (const e of shown) {
    const last = groups[groups.length - 1];
    if (last && e.at - last.end <= INCIDENT_GAP_MS) {
      last.entries.push(e);
      last.end = Math.max(last.end, entryEnd(e));
    } else {
      groups.push({ entries: [e], start: e.at, end: entryEnd(e) });
    }
  }
  // A respawn alone, or a missile warning alone, is not worth an incident.
  const kept = groups.filter((g) => g.entries.some((e) => WEIGHT(e) >= 2 && !(e.kind === 'missile' && g.entries.length === 1)));
  kept.reverse(); // Newest first.
  return all ? kept : kept.slice(0, MAX_INCIDENTS_SHOWN);
}
const placeOf = (g) => {
  const c = g.entries.map((e) => e.context).find((x) => x?.location || x?.jurisdiction);
  return c ? [c.location, c.jurisdiction].filter(Boolean).join(' · ') : '';
};
const utc = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
const utcTime = (ms) => utc(ms).slice(11);
const timeOfDay = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const localStamp = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const versionText = (v) => (v ? `${v.version}${v.build ? `, build ${v.build}` : ''}` : 'not known');

function reportText(groups) {
  const lines = [
    'Pedestrian Flight Deck incident report',
    `Deck version: ${deckVersion ?? 'not known'}`,
    `Made ${utc(Date.now())} UTC. Times are UTC, local time in brackets.`,
    'Sources: [log] the game\'s Game.log notices, [telemetry] the game\'s telemetry, as the deck received them.',
  ];
  for (const g of groups) {
    lines.push('', `=== ${utc(g.start)} UTC (${localStamp.format(g.start)} local): ${headline(g.entries)}`);
    lines.push(`Game version: ${versionText(g.entries.find((e) => e.version)?.version ?? null)}`);
    const place = placeOf(g);
    if (place) lines.push(`Where: ${place}`);
    for (const e of g.entries) {
      lines.push(`${utcTime(e.at)}  [${e.source}] ${incidentText(e)}`);
      if (e.kind === 'vehicle_destroyed') {
        lines.push(`          as logged: vehicle ${e.vehicle}, reason ${e.reason}, killer ${e.by ?? (e.by_you ? 'you' : 'not named')}`);
      }
      if (e.lead_up) lines.push(`          ${leadUpText(e.lead_up)}`);
      const c = e.context;
      if (c && e.kind !== 'fire' && (c.ship || c.health != null)) {
        const state = [c.ship && `in ${c.ship}`, c.health != null && `health ${c.health}%`, c.hull != null && `hull ${c.hull}%`].filter(Boolean);
        if (state.length) lines.push(`          then: ${state.join(', ')}`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}
function reportJson(groups) {
  return JSON.stringify({
    app: 'Pedestrian Flight Deck',
    made_utc: new Date().toISOString(),
    note: 'Times are Unix milliseconds, UTC. source "log" is from Game.log, "telemetry" from the game telemetry.',
    incidents: groups.map((g) => ({
      start_utc: new Date(g.start).toISOString(),
      end_utc: new Date(g.end).toISOString(),
      headline: headline(g.entries),
      entries: g.entries.map((e) => ({ ...e, text: incidentText(e) })),
    })),
  }, null, 2);
}
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const box = element('textarea', document.body, text);
    box.select();
    document.execCommand('copy');
    box.remove();
  }
}
const reportStem = (groups) => `Incident report ${utc(groups[groups.length - 1]?.start ?? Date.now()).replaceAll(':', '-')} UTC`;
async function exportIncidents(groups, how) {
  const result = $('incidents-result');
  if (groups.length === 0) { setText(result, 'Nothing to export.'); return; }
  try {
    if (how === 'copy') {
      await copyText(reportText(groups));
      setText(result, `Copied ${plural(groups.length, 'incident')} as text.`);
    } else {
      const path = await invoke('save_incident_report', { stem: reportStem(groups), text: reportText(groups), json: reportJson(groups) });
      setText(result, `Saved to ${path}, with a .json copy beside it.`);
    }
  } catch (error) {
    setText(result, String(error));
  }
}

/**
 * The badge is the Incidents button and shows the CrimeStat, 0 to 5: green at 0, then amber, bold
 * amber, red from 3 (as in the game's own colours) and blinking from 4. The number shows from 1.
 * Without a reading (null) it is plain.
 */
const CRIME_LEVELS = ['good', 'warning', 'serious', 'danger', 'critical'];
let crimeShown = null;
let freshIncidents = 0;
function showCrimeStat(crime) {
  if (crime === crimeShown) return;
  crimeShown = crime;
  setData($('crimestat'), 'level', crime == null ? '' : CRIME_LEVELS[Math.min(crime, 4)]);
  setText($('crimestat-number'), crime ? String(crime) : '');
  nameBadge(freshIncidents);
}
function nameBadge(fresh) {
  freshIncidents = fresh;
  const name = ['Incidents', fresh && `${fresh} new`, crimeShown != null && `CrimeStat ${crimeShown}`].filter(Boolean).join(', ');
  $('incidents').title = name;
  $('incidents').setAttribute('aria-label', name);
}
const IMPORTANT = new Set(['died', 'downed', 'crime_against_you']);
const isNews = (e) => e.at > incidentsSeen && (IMPORTANT.has(e.kind) || (e.kind === 'vehicle_destroyed' && e.yours));
let deleteIncidentArmed = null; // [start, timer]: Delete needs a second click.
function drawIncidents() {
  const fresh = incidents.filter(isNews).length;
  setHidden($('incidents-new'), fresh === 0);
  setText($('incidents-new'), String(fresh));
  nameBadge(fresh);
  if (!$('incidents-dialog').open) return;
  // The list is redrawn on every save, during a fight too: a button keeps the keyboard focus.
  const list = $('incidents-list');
  keepFocus(list, () => drawIncidentList(list), () => list.querySelector('[data-focus]') ?? $('incidents-copy'));
}
function drawIncidentList(list) {
  const groups = groupedIncidents(false);
  list.replaceChildren();
  if (groups.length === 0) element('li', list, 'Nothing yet. Crimes against you, lost ships, deaths and red alerts are listed here.').className = 'none';
  for (const g of groups) {
    const item = element('li', list);
    const level = g.entries.some((e) => WEIGHT(e) >= 6) ? 'danger' : 'warning';
    setData(item, 'level', level);
    const head = element('div', item);
    head.className = 'head';
    element('strong', head, headline(g.entries));
    element('time', head, localStamp.format(g.start)).title = `${utc(g.start)} UTC`;
    const buttons = [['Copy', () => exportIncidents([g], 'copy')], ['Save', () => exportIncidents([g], 'save')]];
    for (const [label, act] of buttons) {
      const button = element('button', head, label);
      button.type = 'button';
      button.dataset.focus = `${label} ${g.start}`;
      button.addEventListener('click', act);
    }
    const remove = element('button', head, deleteIncidentArmed?.[0] === g.start ? 'Really delete?' : 'Delete');
    remove.type = 'button';
    remove.dataset.focus = `Delete ${g.start}`;
    remove.addEventListener('click', () => {
      if (deleteIncidentArmed?.[0] === g.start) {
        clearTimeout(deleteIncidentArmed[1]);
        deleteIncidentArmed = null;
        const gone = new Set(g.entries.map((e) => e.key));
        for (const e of g.entries) incidentsDeleted.set(e.key, e.at); // So reading the log again does not bring them back.
        setIncidents(incidents.filter((e) => !gone.has(e.key)));
        saveIncidents();
        return;
      }
      if (deleteIncidentArmed) clearTimeout(deleteIncidentArmed[1]);
      deleteIncidentArmed = [g.start, setTimeout(() => { deleteIncidentArmed = null; drawIncidents(); }, 3000)];
      drawIncidents();
    });
    const place = placeOf(g);
    if (place) element('p', item, place).className = 'where';
    const steps = element('ul', item);
    for (const e of g.entries) {
      const step = element('li', steps);
      step.dataset.kind = e.kind;
      element('time', step, timeOfDay.format(e.at)).title = `${utc(e.at)} UTC`;
      const text = element('span', step, incidentText(e));
      if (e.lead_up) element('small', text, leadUpText(e.lead_up));
      element('span', step, e.source).className = 'source';
    }
  }
}
$('crimestat').prepend(icon('badge'));
$('incidents').addEventListener('click', () => {
  incidentsSeen = Date.now();
  store(INCIDENTS_SEEN_KEY, String(incidentsSeen));
  setText($('incidents-result'), '');
  $('incidents-dialog').showModal();
  drawIncidents();
});
$('incidents-filter').addEventListener('change', drawIncidents);
$('incidents-copy').addEventListener('click', () => exportIncidents(groupedIncidents(true).reverse(), 'copy'));
$('incidents-save').addEventListener('click', () => exportIncidents(groupedIncidents(true).reverse(), 'save'));
drawIncidents();

function onNotice(notice) {
  if (CONTRACT_KINDS.includes(notice.kind)) {
    noteContract(notice);
  } else if (INCIDENT_KINDS.includes(notice.kind)) {
    noteIncident(notice);
  } else if (notice.kind === 'game_version') {
    gameVersion = { version: notice.version, build: notice.build ?? null };
  } else if (notice.kind === 'refinery_done') {
    // Kept even while the telemetry is away ("No recent data"): the job is done either way.
    setRefinery([...refinery, { station: notice.station, at: Date.now() }]);
    if (connected) toast(`refinery ${Date.now()}`, `Refinery job done at ${notice.station}`, 'good');
  } else if (!connected) {
    return; // A hangar notice is news only now, and the toasts' row shows only while connected.
  } else if (notice.kind === 'hangar_ready') {
    toast('hangar', 'Hangar ready', 'good', HANGAR_READY_MS); // Replaces the queue toast.
  } else if (notice.kind === 'hangar_queue') {
    toast('hangar', notice.place ? `Hangar queue: place ${notice.place}` : 'Joined hangar queue', '', HANGAR_QUEUE_MS);
  }
}
// What the banner last told a screen reader about: it is told of changes only (tellScreenReader).
let criticalSaid = new Set();
let warningsSaid = { gear: false, sink: false };
let eventSaid = null;
function drawBanner(frame, waiting) {
  const critical = waiting ? [] : CRITICAL.flatMap(([name, read, level, format]) => {
    const value = read(frame);
    return value != null && level(value) === 'critical' ? [[name, `${name} ${format(value)}`]] : [];
  });
  const found = critical.map(([, text]) => text);
  if (!waiting && ground.gear) found.unshift(`Landing gear, ${or(frame.ship.radar_altitude_m, metres)}`);
  setHidden($('critical'), found.length === 0);
  setText($('critical'), found.length ? `Critical: ${found.join(', ')}` : '');
  if ($('critical').title !== $('critical').textContent) $('critical').title = $('critical').textContent;
  setHidden($('event'), !event);
  setText($('event'), event?.[0] ?? '');
  if ($('event').title !== $('event').textContent) $('event').title = $('event').textContent;
  setData($('event'), 'level', event?.[1] ?? '');
  setHidden($('sink-rate'), waiting || !ground.sink);
  setHidden($('paused'), waiting || !frame.paused);
  deckLayout.tellUnseen(waiting);
  setHidden($('banner'), [$('critical'), $('event'), $('sink-rate'), $('paused'), $('unseen')].every((line) => line.hidden));
  tellBannerChanges(critical.map(([name]) => name), waiting);
}
// Names, not numbers: a reading that turns critical or stops being critical, a warning that starts,
// and a new event. Waiting clears what was said without a word, as everything is from before then.
function tellBannerChanges(names, waiting) {
  const now = new Set(names);
  if (!waiting) {
    const started = names.filter((name) => !criticalSaid.has(name));
    const ended = [...criticalSaid].filter((name) => !now.has(name));
    if (started.length) tellScreenReader(`Critical: ${started.join(', ')}`);
    if (ended.length) tellScreenReader(`${ended.join(', ')} no longer critical`);
    if (ground.gear && !warningsSaid.gear) tellScreenReader('Landing gear');
    if (ground.sink && !warningsSaid.sink) tellScreenReader('Sink rate');
    if (event && event[0] !== eventSaid) tellScreenReader(event[0]);
  }
  criticalSaid = now;
  warningsSaid = { gear: !waiting && ground.gear, sink: !waiting && ground.sink };
  eventSaid = event?.[0] ?? null;
}

// ---- For screen readers: one alert line, always in the page (#announcer), written only when
// something starts or ends, never with numbers that change every frame. A message said in the last
// ANNOUNCE_REPEAT_MS is not said again, and the messages of one moment are said together.
const ANNOUNCE_REPEAT_MS = 2500;
const announcedAt = new Map(); // Message -> when it was last said.
let announcing = [];
function tellScreenReader(message) {
  const now = performance.now();
  if (now - (announcedAt.get(message) ?? -Infinity) < ANNOUNCE_REPEAT_MS) return;
  announcedAt.set(message, now);
  announcing.push(message);
  if (announcing.length > 1) return;
  setTimeout(() => {
    $('announcer').textContent = announcing.join('. ');
    announcing = [];
  }, 100);
}

// The context tabs follow the game. A change must last SWITCH_DELAY_MS, so that a moment in
// between, such as leaving one seat for another, does not flash another layout. A tab that the
// player picks stays until the game's context changes.
const SWITCH_DELAY_MS = 750;
let liveContext = 'Menu';
let candidate = null;
let pinned = null;
function settle(next) {
  const now = performance.now();
  if (next === liveContext || liveContext === 'Menu') {
    liveContext = next;
    candidate = null;
    return;
  }
  if (candidate?.context !== next) candidate = { context: next, since: now };
  if (now - candidate.since >= SWITCH_DELAY_MS) {
    liveContext = next;
    candidate = null;
  }
}
function showContext() {
  if (pinned && pinned.from !== liveContext) pinned = null;
  setContext(deckLayout.editing()?.context ?? pinned?.view ?? liveContext);
  for (const item of $('contexts').children) {
    const live = Boolean(pinned) && item.dataset.mode === liveContext;
    item.classList.toggle('live', live);
    setHidden(item.querySelector('.visually-hidden'), !live);
    const held = Boolean(pinned) && item.dataset.mode === pinned.view;
    const tip = live ? 'You are here in the game. Select to follow the game again.'
      : held ? 'Held on this view until the game moves on. Select the one with the dot to follow the game again.' : '';
    if (item.firstElementChild.title !== tip) item.firstElementChild.title = tip;
  }
}
for (const item of $('contexts').children) {
  const button = item.firstElementChild;
  button.prepend(icon(item.dataset.icon));
  // The live marker's outline, in words.
  const here = element('span', button, ' (you are here)');
  here.className = 'visually-hidden';
  here.hidden = true;
  button.addEventListener('click', () => {
    if (liveContext === 'Menu') return;
    const mode = item.dataset.mode;
    if (deckLayout.editing()) { deckLayout.edit(mode); return; }
    if (mode === 'Fight') { deckLayout.enterFight(); return; }
    pinned = mode === liveContext ? null : { view: mode, from: liveContext };
    showContext();
  });
}

let shownContext;
function setContext(context) {
  deckLayout.show(context); // Also when only the master mode changed.
  if (context === shownContext) return;
  shownContext = context;
  document.body.dataset.context = context;
  for (const panel of document.querySelectorAll('[data-for]')) {
    panel.hidden = !panel.dataset.for.split(' ').includes(context);
  }
  for (const item of $('contexts').children) {
    if (item.dataset.mode === context) item.firstElementChild.setAttribute('aria-current', 'true');
    else item.firstElementChild.removeAttribute('aria-current');
  }
}

// What the deck says while it waits, by the game state.
const WAITING = {
  menu: 'In the main menu. The deck starts when you load into the game.',
  loading: 'The game is loading. The deck starts when it finishes.',
  in_game: 'In the game, waiting for player data.',
};
const WAITING_FOR_GAME = 'Connected. Waiting for the game to send its state.';

// Frames come 20 times a second. What must see every frame runs as each arrives: the call-outs,
// warnings and red alert with their sounds, the incident log and what it notes (deaths, the lead-up,
// ships), and the watchers. The page is drawn at the next screen refresh, from the newest frame
// only. A hidden (minimised) window gets no refreshes, so it does not draw; it draws once shown.
let frameToDraw = null; // [frame, waiting], or null when drawn
let drawRequest = 0;
function draw(frame) {
  settle(frame.context);
  deckLayout.noteMode(frame);
  // While waiting, the ship, place, mission and stats are from before, so hide them.
  const waiting = liveContext === 'Menu';
  watchTheGround(frame, waiting);
  watchTheFight(frame, waiting);
  deckLayout.watchFight({ red: settings.redAlert && combat.red, auto: settings.fightScreen, context: liveContext, died: frame.life === 'died' });
  sampleLeadUp(frame, waiting);
  noteShip(frame, waiting);
  noteEvents(frame);
  for (const watch of watchers) watch(frame);
  frameToDraw = [frame, waiting];
  drawRequest ||= requestAnimationFrame(drawNewest);
}
function drawNewest() {
  drawRequest = 0;
  if (!frameToDraw) return;
  const [frame, waiting] = frameToDraw;
  frameToDraw = null;
  deckWaiting = waiting;
  showContext();
  setText($('title'), (!waiting && (frame.ship?.name || frame.pilot?.name)) || 'Pedestrian Flight Deck');
  const maker = (!waiting && frame.ship?.manufacturer) || '';
  if ($('title').title !== maker) $('title').title = maker;
  const place = [frame.location, frame.pilot?.jurisdiction].filter(Boolean).join(' · ');
  setText($('location'), waiting ? '' : place);
  showCrimeStat(waiting ? null : frame.pilot?.crime_stat ?? null);
  showBalance(frame.balance);
  setHidden($('armistice'), waiting || !frame.armistice_zone);
  setHidden($('mock-tag'), frame.source === 'LIVE');
  setText($('mock-tag'), frame.source === 'REPLAY' ? 'Replaying' : 'Mock data');
  setText($('waiting'), WAITING[frame.game_state] ?? WAITING_FOR_GAME);
  for (const update of updaters) update(frame);
  drawBanner(frame, waiting);
}
// A frame still waiting to be drawn is dropped when the connection changes: it is from before.
function dropFrameToDraw() {
  cancelAnimationFrame(drawRequest);
  drawRequest = 0;
  frameToDraw = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !frameToDraw) return;
  cancelAnimationFrame(drawRequest);
  drawNewest();
});

// ---- Sound for the call-outs, warnings and red alert: off until the player turns it on. ----
// Tones are made here with Web Audio; no sound files. Spoken words use a voice installed on this
// PC only (localService), never an online voice, which would send the words away to be spoken.

const SOUND_KEY = 'ground-sound';
const SOUND_MODES = { off: 'Off', tones: 'Tones', voice: 'Voice' };
const savedSound = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(SOUND_KEY));
    const volume = Number.isFinite(saved?.volume) ? Math.min(100, Math.max(0, saved.volume)) : 70;
    const klaxon = typeof saved?.klaxon === 'boolean' ? saved.klaxon : true;
    const leave = typeof saved?.leave === 'boolean' ? saved.leave : true;
    const targets = typeof saved?.targets === 'boolean' ? saved.targets : true;
    return { mode: Object.hasOwn(SOUND_MODES, saved?.mode) ? saved.mode : 'off', volume, klaxon, leave, targets };
  } catch {
    return { mode: 'off', volume: 70, klaxon: true, leave: true, targets: true };
  }
};
let sound = savedSound();
let audio = null;
const audioContext = () => {
  audio ??= new AudioContext();
  if (audio.state === 'suspended') audio.resume();
  return audio;
};
// The page may start sound only after a click, so any click wakes it.
document.addEventListener('pointerdown', () => { if (sound.mode !== 'off' || ((sound.leave || sound.targets) && deckLayout.has('prospect'))) audioContext(); });

function beep(frequency, at, length, type = 'sine', to = frequency) {
  const gain = sound.volume / 100 * 0.4;
  if (gain <= 0) return;
  const context = audioContext();
  const start = context.currentTime + at;
  const oscillator = context.createOscillator();
  const envelope = context.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, start);
  if (to !== frequency) oscillator.frequency.linearRampToValueAtTime(to, start + length);
  envelope.gain.setValueAtTime(0, start);
  envelope.gain.linearRampToValueAtTime(gain, start + 0.01);
  envelope.gain.exponentialRampToValueAtTime(0.001, start + length);
  oscillator.connect(envelope).connect(context.destination);
  oscillator.start(start);
  oscillator.stop(start + length + 0.05);
}
// Higher as the ground comes closer; "Contact" falls.
const CHIME_HZ = { 100: 660, 50: 740, 40: 784, 30: 880, 20: 988, 10: 1109 };
const chime = (call) => {
  if (call === 'Contact') { beep(587, 0, 0.18); beep(440, 0.2, 0.35); } else beep(CHIME_HZ[call] ?? 880, 0, 0.18);
};
// Red alert: a short klaxon of two rising whoops. A missile: fast high pips.
const KLAXON_S = 1.3;
const klaxon = () => { beep(420, 0, 0.55, 'sawtooth', 880); beep(420, 0.65, 0.55, 'sawtooth', 880); };
const MISSILE_S = 0.9;
const pips = () => { for (let i = 0; i < 6; i += 1) beep(1320, i * 0.14, 0.08, 'square'); };
// Leave quantum (prospect.js): three notes up, twice. Nothing else in the deck rises like that.
const LEAVE_S = 1;
const threeUp = () => { for (const at of [0, 0.5]) [784, 988, 1319].forEach((hz, i) => beep(hz, at + i * 0.11, i === 2 ? 0.24 : 0.1, 'triangle')); };
const ALARM_S = 0.34;
const alarm = () => { beep(740, 0, 0.15, 'triangle'); beep(554, 0.17, 0.15, 'triangle'); };

const localVoice = () => speechSynthesis.getVoices().find((v) => v.localService && /^en\b/i.test(v.lang)) ?? null;
let speaking = null; // { utterance, warning }
function say(text, warning, after = false) {
  const voice = localVoice();
  if (!voice) return false;
  if (!warning && speaking?.warning && speechSynthesis.speaking) return true; // A height never cuts off a warning.
  if (!after) speechSynthesis.cancel(); // after: wait for what is being said.
  const utterance = new SpeechSynthesisUtterance(text);
  Object.assign(utterance, { voice, lang: voice.lang, rate: 1.15, volume: sound.volume / 100 });
  const current = { utterance, warning };
  utterance.onend = utterance.onerror = () => { if (speaking === current) speaking = null; };
  speaking = current;
  speechSynthesis.speak(utterance);
  return true;
}
function silence() {
  speaking = null;
  speechSynthesis.cancel();
}

function playCallout(call, mode = sound.mode) {
  if (mode === 'voice' && say(call, false)) return;
  if (mode !== 'off') chime(call);
}
function playWarning(words, mode = sound.mode) {
  if (mode === 'off') return;
  alarm();
  if (mode === 'voice') setTimeout(() => say(words, true), ALARM_S * 1000);
}
function playRedAlert(mode = sound.mode, test = false) {
  if (mode === 'off' || (!sound.klaxon && !test)) return;
  klaxon();
  if (mode === 'voice') setTimeout(() => say('Red alert', true), KLAXON_S * 1000);
}
function sayDamage(before, now, mode = sound.mode) {
  if (mode === 'voice' && sound.klaxon) say(['Taking fire', ...damageWords(before, now)].join('. '), true, true);
}
function playMissile(mode = sound.mode, test = false) {
  if (mode === 'off' || (!sound.klaxon && !test)) return;
  pips();
  if (mode === 'voice') setTimeout(() => say('Missile. Missile.', true), MISSILE_S * 1000);
}
/** Has a switch of its own, and sounds with the other sounds off too: the player planned that stop, and it lasts a second. */
function playLeave(mode = sound.mode) {
  if (!sound.leave) return;
  threeUp();
  if (mode === 'voice') setTimeout(() => say('Leave quantum', true), LEAVE_S * 1000);
}
/** The last three seconds before it, with the same switch. */
function playTick() {
  if (sound.leave) beep(784, 0, 0.07, 'triangle');
}
/** What the scanner may have found of the player's list (prospect.js). A switch of its own, as above. Spoken also when the
 *  deck plays tones, as a tone can't say which. Without a voice: two short notes. A warning being said goes first. */
function playTarget(words) {
  if (!sound.targets || say(words, false)) return;
  beep(880, 0, 0.09);
  beep(1175, 0.1, 0.18);
}
// A warning sounds when it comes on and again while it lasts, one at a time.
const WARNINGS = [['sink', 'Sink rate', 3000], ['gear', 'Landing gear', 4000]];
const WARNING_GAP_MS = 1500;
const warnedAt = { sink: -Infinity, gear: -Infinity };
let lastWarning = -Infinity;
function soundWarnings(state, now) {
  for (const [key, words, repeat] of WARNINGS) {
    if (!state[key]) { warnedAt[key] = -Infinity; continue; }
    if (now - warnedAt[key] < repeat || now - lastWarning < WARNING_GAP_MS) continue;
    warnedAt[key] = lastWarning = now;
    playWarning(words);
    return;
  }
}

function drawSound() {
  $('klaxon').checked = sound.klaxon;
  $('leave-sound').checked = sound.leave;
  $('target-sound').checked = sound.targets;
  for (const input of document.querySelectorAll('input[name="sound-mode"]')) input.checked = input.value === sound.mode;
  $('sound-volume').value = String(sound.volume);
  const voice = localVoice();
  setText($('sound-voice'), voice
    ? `Spoken by ${voice.name}, a voice installed on this PC.`
    : 'No English voice is installed on this PC, so spoken call-outs play as tones.');
}
function setSound(changes) {
  sound = { ...sound, ...changes };
  store(SOUND_KEY, JSON.stringify(sound));
  if (sound.mode !== 'voice') silence();
  drawSound();
}
// The Settings window: General, Alerts, Sound, Art and About tabs. Its header button is an icon only, to
// leave room for the connection status.
$('settings').append(icon('mode'));
function showSettingsTab(name) {
  for (const tab of $('settings-tabs').children) {
    const chosen = tab.id === `tab-${name}`;
    tab.setAttribute('aria-selected', String(chosen));
    tab.tabIndex = chosen ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !chosen;
  }
  if (name === 'about') markRelease(null); // About says it in words.
}
for (const tab of $('settings-tabs').children) {
  tab.addEventListener('click', () => showSettingsTab(tab.id.slice(4)));
}
$('settings-tabs').addEventListener('keydown', (e) => {
  const tabs = [...$('settings-tabs').children];
  const at = tabs.indexOf(document.activeElement);
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (at < 0 || !(step || e.key === 'Home' || e.key === 'End')) return;
  e.preventDefault(); // Home and End would scroll the pane.
  const next = step ? tabs[(at + step + tabs.length) % tabs.length] : e.key === 'Home' ? tabs[0] : tabs.at(-1);
  next.focus();
  next.click();
});
// About: the version comes from the backend (Cargo.toml), so it cannot drift from the build.
let deckVersion = null;
invoke('app_version').then((v) => {
  deckVersion = v;
  $('about-version').textContent = v;
}).catch((error) => console.warn('Could not read the version:', error));
// The deck did not close normally last time.
invoke('last_run').then((ended) => {
  if (!ended) return;
  setText($('crash-text'), ended === 'crashed' ? 'The deck crashed last time. Its crash log says where.'
    : 'The deck did not close normally last time: a crash, or something else ended it, such as Task Manager or a power cut.');
  $('crash-note').hidden = false;
}).catch((error) => console.warn('Could not ask how the deck last closed:', error));
$('crash-dismiss').addEventListener('click', () => { $('crash-note').hidden = true; });
for (const id of ['crash-open', 'log-open']) {
  $(id).addEventListener('click', async () => {
    try {
      await invoke('open_log_folder');
    } catch (error) {
      setText($(id === 'log-open' ? 'log-problem' : 'crash-text'), String(error));
    }
  });
}
// The credits' links: the page only says which site, and the backend has the addresses.
for (const link of document.querySelectorAll('[data-site]')) {
  link.addEventListener('click', async () => {
    setText($('site-problem'), '');
    try {
      await invoke('open_source_site', { site: link.dataset.site });
    } catch (error) {
      setText($('site-problem'), String(error));
    }
  });
}
$('about-copy').addEventListener('click', async () => {
  const address = $('about-address').textContent;
  let copied = false;
  try {
    await navigator.clipboard.writeText(address);
    copied = true;
  } catch {
    // No clipboard access: select the address so Ctrl+C copies it.
    getSelection().selectAllChildren($('about-address'));
  }
  $('about-copied').textContent = copied ? 'Copied' : 'Selected: press Ctrl+C to copy';
  setTimeout(() => { $('about-copied').textContent = ''; }, 4000);
});
// A newer version: the backend asks GitHub and hands back three numbers, never text or a link from
// the answer. The deck only tells; the address to get it from is the one in About.
const RELEASE_CHECKED_KEY = 'release-checked'; // When GitHub was last asked by itself, in ms.
const DAY_MS = 24 * 60 * 60 * 1000;
let releaseBusy = false;
// A dot on the Settings button, which then opens About. It stays until About has been seen.
let releaseUnseen = null;
function markRelease(version) {
  releaseUnseen = version;
  setHidden($('release-new'), !version);
  const label = version ? `Settings: version ${version} is available` : 'Settings';
  $('settings').title = label;
  $('settings').setAttribute('aria-label', label);
}
async function checkForRelease() {
  if (releaseBusy) return;
  releaseBusy = true;
  $('release-check').disabled = true;
  setText($('release-result'), 'Checking…');
  let result;
  try {
    const { version, newer } = await invoke('check_for_release');
    result = newer ? `Version ${version} is available, at the address above.` : 'You have the latest version.';
    const seen = $('settings-dialog').open && !$('pane-about').hidden;
    if (newer && !seen) markRelease(version);
  } catch (error) {
    console.warn('Could not check for a new version:', error);
    result = 'Could not check. You can look at the address above.';
  }
  setText($('release-result'), result);
  $('release-check').disabled = false;
  releaseBusy = false;
}
// Counts from the last try, failed or not. A time in the future (a changed clock) does not count.
function dailyReleaseCheck() {
  const since = Date.now() - Number(localStorage.getItem(RELEASE_CHECKED_KEY));
  if (!settings.releaseCheck || (since >= 0 && since < DAY_MS)) return;
  if (store(RELEASE_CHECKED_KEY, String(Date.now()))) checkForRelease();
}
$('release-check').addEventListener('click', checkForRelease);
const SETTING_BOXES = {
  'auto-connect': 'autoConnect', 'game-line': 'gameLine', 'red-alert-on': 'redAlert', 'fight-screen-on': 'fightScreen', 'hit-flash': 'hitFlash', 'fleetyards-lookup': 'fleetyards', 'wiki-lookup': 'wiki', 'next-stop-on': 'nextStop',
  'showlocation-on': 'showlocation', 'screen-position-on': 'screenPosition', 'screen-signature-on': 'screenSignature', // For places.js and prospect.js.
  'release-daily': 'releaseCheck', 'theme-follow': 'themeFollowsShip', 'theme-keep': 'themeKeepsShip', 'theme-own-backgrounds': 'tintOwnBackgrounds',
};
for (const [id, key] of Object.entries(SETTING_BOXES)) {
  $(id).addEventListener('change', () => {
    setSetting(key, $(id).checked);
    if (key === 'fleetyards' || key === 'nextStop') drawContracts();
    if (key === 'wiki') {
      wikiTried = 0;
      for (const definition of Object.keys(wikiFailed)) delete wikiFailed[definition];
      drawContracts();
    }
    if (key === 'releaseCheck') dailyReleaseCheck();
    if (key === 'showlocation' || key === 'screenPosition') runSpotReaders();
    if (key === 'screenPosition' || key === 'screenSignature') prospect.settingsChanged();
    if (['themeFollowsShip', 'themeKeepsShip', 'tintOwnBackgrounds'].includes(key)) applyColours();
    if (key === 'themeFollowsShip') $('theme-keep').disabled = !settings.themeFollowsShip;
  });
}
// Radio groups in Settings, by input name. Each applies as soon as it is picked.
const SETTING_RADIOS = { 'speed-unit': 'speedUnit', theme: 'theme', alerts: 'alertColours' };
for (const [name, key] of Object.entries(SETTING_RADIOS)) {
  for (const input of document.querySelectorAll(`input[name="${name}"]`)) {
    input.addEventListener('change', () => {
      setSetting(key, input.value);
      if (key === 'speedUnit') drawSpeed();
      else applyColours();
    });
  }
}
// Reset settings: every tab but Art, never contracts, incidents, places, recordings or art.
// The first click asks for a second within 4 s, so one stray click changes nothing.
let resetTimer;
$('settings-reset').addEventListener('click', () => {
  const button = $('settings-reset');
  if (!button.dataset.armed) {
    button.dataset.armed = 'yes';
    setText(button, 'Click again to reset all settings but Art');
    resetTimer = setTimeout(disarmReset, 4000);
    return;
  }
  disarmReset();
  localStorage.removeItem(SETTINGS_KEY);
  localStorage.removeItem(SOUND_KEY);
  settings = { ...SETTING_DEFAULTS };
  sound = savedSound();
  silence();
  drawSettings();
  drawContracts();
  runSpotReaders();
  prospect.settingsChanged();
});
// Settings > Art: the player's own art files, loaded at start and again on Reload art.
let artResults = [];
let artBusy = false;
// Turn all applies to every picture file, in use or not: a turn is only a saved setting for the
// file, and one that is fixed or comes into use later then points the same way as the rest.
const turnable = (art) => art.picture;
// The line of each model being drawn now, by file, to change in place: a new list would take away the
// keyboard's place in it. While all art loads there is one line for all.
const modelStepLines = new Map();
const ART_BUTTONS = ['art-reload', 'art-turn-all', 'art-reset-turns'];
function drawArtStatus(results) {
  artResults = results;
  if (artBusy) return;
  $('art-reload').disabled = false;
  $('art-turn-all').disabled = !results.some(turnable);
  $('art-reset-turns').disabled = !Object.values(pictureSides()).some((side) => Number.isInteger(side.turn) || Number.isInteger(side.view));
  const list = $('art-status');
  modelStepLines.clear();
  const underWay = new Map([...modelsUnderWay.values()].filter((model) => !model.failed).map((model) => [model.file, model]));
  list.replaceChildren(...(results.length ? results : [null]).map((art) => {
    const item = document.createElement('li');
    if (!art) {
      item.textContent = "None yet: the deck's own art is shown.";
      return item;
    }
    item.dataset.used = art.waiting ? 'waiting' : art.used ? 'yes' : 'no';
    const name = document.createElement('b');
    name.textContent = art.file;
    const note = document.createElement('small');
    // A picture in use says its turn in its note already; the others say it here.
    const side = art.picture && !art.used ? pictureSide(art.file, art.model).turn : 0;
    const text = side ? `${art.note}${/\.$/.test(art.note) ? ' Turned' : ', turned'} ${side * 90}°${/\.$/.test(art.note) ? '.' : ''}` : art.note;
    note.textContent = text.charAt(0).toUpperCase() + text.slice(1);
    item.append(name, note);
    if (underWay.has(art.file)) modelStepLine(item, art.file)(underWay.get(art.file));
    if (art.picture && art.used) {
      // Pictures can come in pointing the wrong way, a model seen from the wrong side, and an
      // image's background guessed wrong: these put it right, and are remembered for the file.
      // A model with colours of its own can also be shown in the deck's.
      const row = document.createElement('span');
      row.className = 'model-side';
      const buttons = [['turn', 'Turn', 'Turn it a quarter to the right']];
      if (art.model) buttons.unshift(['view', 'Other side', 'Show it from the next side']);
      if (art.removable) buttons.push(art.kept ? ['keep', 'Remove background', 'Take out its plain background'] : ['keep', 'Keep background', 'Show it with its background']);
      if (art.own) buttons.push(art.plain ? ['plain', 'Own colours', 'Show it in its own colours'] : ['plain', "Deck's colour", "Show it in the deck's colour, without its own"]);
      for (const [what, label, tip] of buttons) {
        const button = element('button', row, label);
        button.type = 'button';
        button.title = tip;
        button.setAttribute('aria-label', `${label}: ${art.file}`);
        button.addEventListener('click', () => {
          changePictureSide(art.file, art.model, what);
          reloadArt();
        });
      }
      item.append(row);
    }
    return item;
  }));
}
/**
 * A line that shows each step of a drawing, and lets a screen reader say one now and then only: the
 * share changes a few times a second. Without a `file` it is for all. Gives the function that changes it.
 */
function modelStepLine(item, file) {
  const line = element('small', item);
  const seen = element('span', line);
  seen.setAttribute('aria-hidden', 'true');
  const change = nowAndThen(seen, element('span', line));
  const show = file
    ? ({ text }) => change(`${text.charAt(0).toUpperCase()}${text.slice(1)}`)
    : (model) => change(`${model.file}: ${model.text}`);
  modelStepLines.set(file, show);
  return show;
}
// While art loads, the list says so and its buttons wait, so a click never looks lost.
let artLoading = Promise.resolve();
function reloadArt() {
  artBusy = true;
  for (const id of ART_BUTTONS) $(id).disabled = true;
  const waiting = document.createElement('li');
  waiting.textContent = 'Loading art…';
  $('art-status').replaceChildren(waiting);
  modelStepLines.clear();
  modelStepLine(waiting, null);
  artLoading = artLoading.then(loadUserArt).then((results) => results, (error) => {
    console.warn('art not loaded:', error);
    return [{ file: 'art folder', used: false, note: String(error) }];
  }).then((results) => {
    artBusy = false;
    drawArtStatus(results);
  });
  return artLoading;
}
// A ship picture loads when the player gets in a matching ship: show its new state.
onArtChange = () => drawArtStatus(artResults);
onModelStep = (model) => {
  // Its first step comes after the list was drawn, so its line is not there yet.
  if (artBusy) modelStepLines.get(null)?.(model);
  else if (modelStepLines.has(model.file)) modelStepLines.get(model.file)(model);
  else if (!model.failed) drawArtStatus(artResults);
  drawShipModel();
};
reloadArt();
$('art-reload').addEventListener('click', reloadArt);
// Turn all: a quarter to the right for every picture in use, on top of each one's own turn, for when
// a player's pictures all point the same wrong way.
$('art-turn-all').addEventListener('click', () => {
  for (const art of artResults) if (turnable(art)) changePictureSide(art.file, art.model, 'turn');
  reloadArt();
});
$('art-reset-turns').addEventListener('click', () => {
  resetPictureTurns();
  reloadArt();
});
// The file name for the ship the player is in, so they know what to call its picture.
{
  let shown;
  updaters.push((f) => {
    const [cls, name] = [f.ship?.class_name ?? null, f.ship?.name ?? null];
    if (`${cls}|${name}` === shown) return;
    shown = `${cls}|${name}`;
    const names = [...new Set([cls, name].filter(Boolean))].map((n) => `ships/${n}`);
    const start = (cls ?? name)?.split(/[_ ]/).slice(0, 2).join(cls ? '_' : ' ');
    setText($('art-ship'), names.length
      ? `This ship's picture: ${names.join(' or ')}, with .png, .jpg, .svg, .webp, .glb, .gltf, .obj or .stl. Capitals, spaces, - and _ don't matter.${start && start !== (cls ?? name) ? ` A shorter start, such as ships/${start}, covers every ship whose name starts that way.` : ''}`
      : 'In a ship or vehicle, this shows the file name for its own picture.');
  });
}
$('art-open').addEventListener('click', async () => {
  try {
    await invoke('open_art_folder');
  } catch (error) {
    drawArtStatus([{ file: 'art folder', used: false, note: String(error) }]);
  }
});
function disarmReset() {
  clearTimeout(resetTimer);
  delete $('settings-reset').dataset.armed;
  setText($('settings-reset'), 'Reset settings');
}
function drawSettings() {
  for (const [id, key] of Object.entries(SETTING_BOXES)) $(id).checked = settings[key];
  $('theme-keep').disabled = !settings.themeFollowsShip;
  for (const [name, key] of Object.entries(SETTING_RADIOS)) {
    for (const input of document.querySelectorAll(`input[name="${name}"]`)) input.checked = input.value === settings[key];
  }
  applyColours();
  drawSpeed();
  drawSound();
}
$('settings-dialog').addEventListener('close', disarmReset);
$('settings').addEventListener('click', () => {
  drawSettings();
  showSettingsTab(releaseUnseen ? 'about' : 'general');
  $('settings-dialog').showModal();
});
$('klaxon').addEventListener('change', () => setSound({ klaxon: $('klaxon').checked }));
$('leave-sound').addEventListener('change', () => {
  setSound({ leave: $('leave-sound').checked });
  playLeave(); // To hear what it is.
});
$('target-sound').addEventListener('change', () => {
  setSound({ targets: $('target-sound').checked });
  playTarget('Quantainium');
});
for (const input of document.querySelectorAll('input[name="sound-mode"]')) {
  input.addEventListener('change', () => setSound({ mode: input.value }));
}
$('sound-volume').addEventListener('input', () => setSound({ volume: Number($('sound-volume').value) }));
$('sound-test').addEventListener('click', () => {
  const mode = sound.mode === 'off' ? 'tones' : sound.mode; // Off still lets the player hear them.
  playCallout('50', mode);
  setTimeout(() => playWarning('Landing gear', mode), 1200);
});
$('sound-test-combat').addEventListener('click', () => {
  const mode = sound.mode === 'off' ? 'tones' : sound.mode;
  playRedAlert(mode, true);
  setTimeout(() => {
    if (mode === 'voice') say('Taking fire. Aft shield 87 percent', true, true);
    setTimeout(() => playMissile(mode, true), mode === 'voice' ? 3000 : 0);
  }, (mode === 'voice' ? DAMAGE_REPORT_MS / 1000 : KLAXON_S + 0.3) * 1000);
});
speechSynthesis.addEventListener('voiceschanged', drawSound);
drawSound();

// ---- Connection ----

let connected = false;
let editing = false; // The player asked for the connection form while connected.

function showPanels() {
  $('connect').hidden = connected && !editing;
  $('deck').hidden = $('mission').hidden = $('stats').hidden = $('actions').hidden = !connected || editing;
  // The button also carries the connection status, so it stays in view, unclickable, while not connected.
  $('change').disabled = !connected;
  $('change').title = connected && !editing ? 'Change connection' : '';
  setData($('change'), 'editing', editing ? 'on' : '');
  // Shown while the form is open; before that, it only tells screen readers what the button does.
  setText($('change-label'), !connected ? '' : editing ? 'Back to deck' : ', change connection');
}

// A failed connection arrives as "Disconnected: <error>" and the client keeps retrying. The header
// shows the short word only, so the buttons beside it never move; the error waits in a toast of its
// own, fixed at the bottom of the window, until the deck connects or the player stops.
const LINK_ERROR = /^Disconnected: (.+)$/s;
function showLinkProblem(status) {
  const problem = $('link-problem');
  const error = LINK_ERROR.exec(status)?.[1];
  if (error) {
    setText(problem, "Can't reach the game. Is it running, with Game Telemetry on? The deck keeps trying.");
    problem.title = error;
    problem.hidden = false;
  } else if (status !== 'Connecting') {
    problem.hidden = true; // Connecting comes between retries: keep the last error in place.
  }
}
function setStatus(status) {
  showLinkProblem(status);
  status = LINK_ERROR.test(status) ? 'Disconnected' : status;
  setText($('status'), status);
  setData($('change'), 'link', status === 'Connected' ? 'on' : status === 'Disconnected' ? 'off' : 'changing');
  const now = status === 'Connected';
  if (now === connected) return;
  connected = now;
  editing = false;
  liveContext = 'Menu'; // Never show old values as current.
  dropFrameToDraw();
  if (!now) for (const end of unlinked) end();
  deckWaiting = true;
  candidate = pinned = null;
  showContext();
  $('banner').hidden = true;
  showCrimeStat(null);
  lifeSeen = event = null;
  jump = newJump();
  watchGround = groundWatch();
  watchLow = lowFlightWatch();
  watchHeight = heightWatch();
  ground = { call: null, gear: false, sink: false };
  watchCombat = combatWatch();
  combat = { red: false, underFire: false, missile: false };
  latest = beforeFire = lastHealth = null;
  hitWasLit = false;
  clearTimeout(reportTimer);
  setData(document.body, 'combat', '');
  silence();
  $('stats').classList.add('empty');
  $('mission').classList.add('empty');
  setText($('title'), 'Pedestrian Flight Deck');
  setText($('waiting'), WAITING_FOR_GAME);
  setText($('location'), '');
  showBalance(null);
  $('armistice').hidden = $('mock-tag').hidden = true;
  if (connected) loadActions();
  else if ($('picker').open) $('picker').close();
  showPanels();
}

const listening = Promise.all([
  listen('telemetry-status', ({ payload }) => setStatus(payload)),
  listen('recording-ended', ({ payload }) => {
    setRecording(false);
    showResult(payload);
  }),
  listen('game-notice', ({ payload }) => onNotice(payload)),
  listen('telemetry-frame', ({ payload }) => {
    // After a page reload, frames arrive without a new status. Once connected, nothing to do.
    if (!connected) setStatus('Connected');
    draw(payload);
  }),
]);

/**
 * The balance, and beside it how much it has changed since the first balance of this connection.
 * The tooltip adds an hourly rate once ten minutes have passed; it is rewritten when the balance
 * changes or every 30 s, not every frame.
 */
let sessionStart = null;
let earnedTipAt = 0;
function showBalance(balance) {
  setText($('balance'), balance == null ? '' : `${whole(balance)} aUEC`);
  const now = Date.now();
  if (balance != null && sessionStart === null) sessionStart = { balance, at: now };
  const change = balance == null || sessionStart === null ? 0 : balance - sessionStart.balance;
  const text = change ? `${change > 0 ? '+' : '−'}${whole(Math.abs(change))}` : '';
  const changed = $('earned').textContent !== text;
  setText($('earned'), text);
  setData($('earned'), 'level', change > 0 ? 'good' : '');
  if (!changed && now - earnedTipAt < 30_000) return;
  earnedTipAt = now;
  const hours = sessionStart ? (now - sessionStart.at) / 3_600_000 : 0;
  const rate = hours >= 1 / 6 ? `, about ${whole(Math.round(change / hours / 100) * 100)} an hour` : '';
  const tip = change ? `${text} aUEC since connecting${rate}` : '';
  if ($('earned').title !== tip) $('earned').title = tip;
}

async function connect(req) {
  $('problem').textContent = '';
  sessionStart = null;
  try {
    await listening;
    useSavedContracts(!req.use_mock);
    useSavedIncidents(!req.use_mock);
    await invoke('connect_telemetry', { req }); // The outcome arrives as status events.
    useSavedRefinery(!req.use_mock);
    setRecording(false); // A new session ends the recording.
    editing = false;
    showPanels();
  } catch (error) {
    $('problem').textContent = String(error);
  }
}

// Offers the passphrase the game saved on this computer. It connects by itself only at startup,
// and only if the player turned on "Connect when the deck starts"; otherwise the player presses
// Connect, and can always paste a passphrase or use mock data.
async function findGamePassphrase(atStartup = false) {
  let channel = null;
  try {
    channel = await invoke('find_game_passphrase'); // Only the channel name, never the passphrase.
  } catch (error) {
    console.warn('Could not look for the game passphrase:', error);
  }
  $('from-game').disabled = !channel;
  $('from-game').checked = Boolean(channel);
  setText($('from-game-text'), channel
    ? `Use the passphrase saved by the game (${channel})`
    : 'No passphrase saved by the game was found. Paste it below.');
  usePassphraseBox();
  if (atStartup && channel && settings.autoConnect && !connected) {
    connect({ use_mock: false, passphrase_from_game: true });
  }
}

function usePassphraseBox() {
  $('passphrase').disabled = $('from-game').checked;
}

$('from-game').addEventListener('change', usePassphraseBox);
$('connect').addEventListener('submit', (event) => {
  event.preventDefault();
  const entered = $('passphrase').value;
  $('passphrase').value = ''; // Only the Rust backend keeps the passphrase.
  connect($('from-game').checked
    ? { use_mock: false, passphrase_from_game: true }
    : { use_mock: false, passphrase: entered });
});
findGamePassphrase(true);
$('mock').addEventListener('click', () => connect({ use_mock: true }));
$('change').addEventListener('click', () => {
  editing = !editing;
  showPanels();
  if (editing) {
    loadRecordings();
    findGamePassphrase(); // The player may have regenerated it in the game.
  }
});

// ---- Recording, in every build. Mock data and replay are for debug builds only. ----

let recordingTimer = null;

// The bar's two recording buttons are a red dot, which glows while recording, and a film strip.
ICONS.film ??= '<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><path d="M7.5 5v14M16.5 5v14M3.5 9h4M3.5 15h4M16.5 9h4M16.5 15h4"/>';
$('open-sessions').append(icon('film'));
function setRecording(on) {
  clearInterval(recordingTimer);
  recordingTimer = null;
  const name = on ? 'Stop recording' : 'Record session';
  $('record').setAttribute('aria-label', name);
  $('record').title = name;
  setData($('record'), 'recording', on ? 'on' : '');
  setText($('record-time'), '');
  if (!on) return;
  const started = Date.now();
  const tick = () => setText($('record-time'), duration((Date.now() - started) / 1000));
  tick();
  recordingTimer = setInterval(tick, 1000);
}

async function loadRecordings() {
  let dev = false;
  let recordings = [];
  try {
    dev = await invoke('is_dev_build');
    if (dev) recordings = await invoke('list_recordings');
  } catch (error) {
    console.warn('Could not list the recordings:', error);
  }
  $('mock').hidden = !dev;
  $('replay-row').hidden = !dev || recordings.length === 0;
  $('recordings').replaceChildren();
  for (const { id, bytes } of recordings) {
    const when = new Date(id * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    element('option', $('recordings'), `${when}, ${one(bytes / 1e6)} MB`).value = id;
  }
}

$('replay').addEventListener('click', () => {
  connect({ use_mock: true, recording: Number($('recordings').value) });
});
$('record').addEventListener('click', async () => {
  try {
    if (recordingTimer === null) {
      await invoke('start_recording');
      setRecording(true);
      showResult('Recording to this computer, including your balance and location.');
    } else {
      setRecording(false);
      // Where it went is on hover only: the path is long, and holds the Windows user name.
      showResult('Recording saved. See Recordings.', '', await invoke('stop_recording'));
    }
  } catch (error) {
    setRecording(false);
    showResult(String(error), 'danger');
  }
});

// The Recordings window: each recorded session with a summary of it, to delete or to find in its
// folder. Sharing a recording is up to the player.
const CONTEXT_NAMES = {
  flight: 'Flying', on_foot: 'On foot', eva: 'EVA', mining: 'Mining', salvage: 'Salvage',
  gunner: 'Gunner', menu: 'Menu or loading',
};
/**
 * The session's time split as one thin bar, a colour per part of the game, always in the same
 * order so sessions compare at a glance, with a legend in that order. The exact times are in the
 * "Time" line above it; hovering a part gives its time and share.
 */
const ACTIVITY_ORDER = ['flight', 'on_foot', 'eva', 'mining', 'salvage', 'gunner', 'menu'];
function activityBar(row, times) {
  // A summary row like the others, with no label, so the bar lines up under the times.
  row.className = 'activity';
  element('dt', row);
  const cell = element('dd', row);
  const parts = ACTIVITY_ORDER.filter((key) => (times[key] ?? 0) >= 1);
  const total = parts.reduce((sum, key) => sum + times[key], 0);
  const bar = element('p', cell);
  bar.setAttribute('role', 'img');
  const legend = element('ul', cell);
  const said = [];
  for (const key of parts) {
    const share = Math.round((100 * times[key]) / total);
    const text = `${CONTEXT_NAMES[key]} ${duration(times[key])}, ${share}%`;
    said.push(text);
    const part = element('i', bar);
    part.dataset.part = key;
    part.style.flexGrow = times[key];
    part.title = text;
    element('li', legend, CONTEXT_NAMES[key]).dataset.part = key;
  }
  bar.setAttribute('aria-label', `Time: ${said.join('; ')}`);
}

const sessionDate = (id) => new Date(id * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
let chosenSession = null;
let sessionPicked = false; // The player chose it, rather than the window opening on the newest.
function allowDelete() {
  $('delete-session').disabled = !sessionPicked;
  $('delete-session').title = sessionPicked ? '' : 'Choose a recording first';
}
let deleteArmed = null; // [id, timer]: Delete needs a second click.
function disarmDelete() {
  clearTimeout(deleteArmed?.[1]);
  deleteArmed = null;
  setText($('delete-session'), 'Delete');
  setData($('delete-session'), 'level', '');
}
/** Lists the recordings and shows the newest. Delete waits until the player picks one. */
async function drawSessions() {
  let sessions = [];
  try {
    sessions = await invoke('list_recordings');
  } catch (error) {
    setText($('sessions-problem'), String(error));
  }
  const list = $('session-list');
  list.replaceChildren();
  if (sessions.length === 0) element('li', list, 'No recordings yet. Use the red record button while connected.');
  for (const { id, bytes } of sessions) {
    const pick = element('button', element('li', list));
    pick.type = 'button';
    pick.dataset.id = id;
    element('span', pick, sessionDate(id));
    element('small', pick, `${one(bytes / 1e6)} MB`);
    pick.addEventListener('click', () => {
      sessionPicked = true;
      chooseSession(id);
    });
  }
  if (!sessions.some((s) => s.id === chosenSession)) chosenSession = null;
  sessionPicked = false;
  allowDelete();
  if (sessions.length === 0) {
    showSummary(null);
    return;
  }
  chooseSession(chosenSession ?? sessions[0].id);
  // The list is made after the window opens, so the keyboard starts on it and not on a button below.
  if ($('sessions').open) list.querySelector('[aria-pressed="true"]')?.focus();
}
async function chooseSession(id) {
  chosenSession = id;
  disarmDelete();
  setText($('sessions-problem'), '');
  for (const pick of $('session-list').querySelectorAll('button')) {
    pick.setAttribute('aria-pressed', String(Number(pick.dataset.id) === id));
  }
  allowDelete();
  $('session-summary').replaceChildren();
  element('p', $('session-summary'), 'Reading the recording…');
  try {
    const summary = await invoke('recording_summary', { id });
    if (chosenSession === id) showSummary(summary, id);
  } catch (error) {
    if (chosenSession !== id) return;
    $('session-summary').replaceChildren();
    element('p', $('session-summary'), String(error));
  }
}
function showSummary(summary, id) {
  const box = $('session-summary');
  box.replaceChildren();
  if (!summary) return;
  element('h3', box, `${sessionDate(id)}, ${duration(summary.length_s)} long`);
  const facts = element('dl', box);
  const fact = (label, value) => {
    if (value == null || value === '') return;
    const row = element('div', facts);
    element('dt', row, label);
    element('dd', row, value);
  };
  const time = Object.entries(summary.time_s).filter(([, s]) => s >= 1).sort((a, b) => b[1] - a[1]);
  fact('Time', time.map(([key, s]) => `${CONTEXT_NAMES[key] ?? key} ${duration(s)}`).join(', '));
  if (time.length > 1) activityBar(element('div', facts), summary.time_s);
  fact('Ships', summary.ships.join(', '));
  const places = summary.places;
  fact('Places', places.length > 8 ? `${places.slice(0, 8).join(', ')} and ${places.length - 8} more` : places.join(', '));
  if (summary.jumps.length) {
    const fuel = summary.jumps.reduce((sum, j) => sum + (j.quantum_fuel_used ?? 0), 0);
    fact('Quantum jumps', `${summary.jumps.length}${fuel ? `, ${fuel}% of a tank of quantum fuel` : ''}`);
  }
  if (summary.balance_start != null && summary.balance_end != null) {
    const change = summary.balance_end - summary.balance_start;
    const sign = change > 0 ? '+' : change < 0 ? '−' : '±';
    fact('Balance', `${whole(summary.balance_start)} → ${whole(summary.balance_end)} aUEC (${sign}${whole(Math.abs(change))})`);
  }
  fact('Lowest hull', or(summary.lowest_hull, percent));
  const harm = [[summary.downed, 'downed'], [summary.deaths, 'died'], [summary.respawns, 'respawned']]
    .filter(([n]) => n).map(([n, what]) => `${what} ${n === 1 ? 'once' : `${n} times`}`);
  fact('Downed and deaths', harm.length ? harm.join(', ') : 'None');
  if (summary.crime_stat_max) fact('Highest CrimeStat', String(summary.crime_stat_max));
  fact('Contracts', summary.contracts.map((c) => `${c.title} (${c.completed} of ${c.total})`).join(', '));
  if (summary.refinery_jobs.length) fact('Refinery jobs done', summary.refinery_jobs.join(', '));
  if (summary.hangar_requests) fact('Hangar requests', String(summary.hangar_requests));
  if (summary.crimes_against_you) fact('Crimes against you', String(summary.crimes_against_you));
  const ships = [[summary.ships_lost, 'yours lost'], [summary.ships_destroyed, 'destroyed by you']]
    .filter(([n]) => n).map(([n, word]) => `${n} ${word}`);
  if (ships.length) fact('Ships', ships.join(', '));
  element('h3', box, 'Timeline');
  const timeline = element('ol', box);
  timeline.className = 'timeline';
  if (summary.timeline.length === 0) element('li', timeline, 'Nothing to note.');
  for (const { at_s: at, text } of summary.timeline) {
    const row = element('li', timeline);
    element('time', row, duration(at));
    element('span', row, text);
  }
  if (summary.timeline_cut) element('p', box, 'The timeline is cut short here.');
}
$('open-sessions').addEventListener('click', async () => {
  setText($('sessions-problem'), '');
  $('sessions').showModal();
  await drawSessions();
});
$('sessions').addEventListener('close', disarmDelete);
$('open-folder').addEventListener('click', async () => {
  try {
    await invoke('open_recordings_folder');
  } catch (error) {
    setText($('sessions-problem'), String(error));
  }
});
$('delete-session').addEventListener('click', async () => {
  const id = chosenSession;
  if (id === null) return;
  if (deleteArmed?.[0] !== id) {
    disarmDelete();
    deleteArmed = [id, setTimeout(disarmDelete, 4000)];
    setText($('delete-session'), 'Click again to delete');
    setData($('delete-session'), 'level', 'danger');
    return;
  }
  disarmDelete();
  try {
    await invoke('delete_recording', { id });
    chosenSession = null;
    await drawSessions();
    loadRecordings(); // The replay list, in a debug build.
  } catch (error) {
    setText($('sessions-problem'), String(error));
  }
});

// ---- Actions. Only a click may trigger one: the SDK licence forbids automation. ----

// After a mouse or touch press, an action button gives up the keyboard focus, so a later Space or
// Enter in this window cannot press it again; keyboard players keep it. Enter held down would
// also repeat the press, so a repeated key never does.
const ACTION_BUTTONS = '#buttons .action:not(.group) button, #group-popup button, #mode-tabs button, [id$="-controls"] button';
document.addEventListener('click', (e) => {
  const button = e.target.closest?.(ACTION_BUTTONS);
  if (button && e.detail > 0) button.blur();
});
document.addEventListener('keydown', (e) => {
  if (e.repeat && e.target.closest?.(ACTION_BUTTONS)) e.preventDefault();
}, true);

let offered = [];
// The bar, in order: action names, and "group:<id>" for a group of buttons.
let pins = DEFAULT_PINS;
try {
  const saved = JSON.parse(localStorage.getItem(PINS_KEY));
  if (Array.isArray(saved)) pins = saved.filter((pin) => typeof pin === 'string');
} catch { /* Keep the defaults. */ }
// Groups of buttons: one button on the bar that opens the rest. Each action is in one place only,
// on the bar or in one group. [{ id, name, actions: [action names, in order] }]
const GROUPS_KEY = 'action-groups';
let buttonGroups = [];
try {
  const saved = JSON.parse(localStorage.getItem(GROUPS_KEY));
  if (Array.isArray(saved)) {
    buttonGroups = saved.filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string' && Array.isArray(g.actions))
      .map((g) => ({ id: g.id, name: g.name, actions: g.actions.filter((a) => typeof a === 'string') }));
  }
} catch { /* No groups. */ }
const GROUP_PREFIX = 'group:';
const groupOf = (pin) => (pin.startsWith(GROUP_PREFIX) ? buttonGroups.find((g) => GROUP_PREFIX + g.id === pin) : undefined);
// Where an action is: '' on the bar, a group's id, or null when it is not chosen.
function actionPlace(name) {
  if (pins.includes(name)) return '';
  return buttonGroups.find((g) => g.actions.includes(name))?.id ?? null;
}

// Clearer names for the documented actions.
const ACTION_NAMES = {
  v_toggle_landing_system: 'Landing gear', v_vtol_toggle: 'VTOL', v_lights: 'Lights',
  v_toggle_all_doors: 'Doors', v_toggle_all_doorlocks: 'Door locks',
  v_open_all_doors: 'Open doors', v_close_all_doors: 'Close doors',
  v_lock_all_doors: 'Lock doors', v_unlock_all_doors: 'Unlock doors',
  v_atc_request: 'ATC', v_atc_loading_area_request: 'ATC cargo',
  v_toggle_docking_request: 'Docking request', v_flightready: 'Flight ready', v_lights_on: 'Lights on', v_lights_off: 'Lights off',
  v_master_mode_set_scm: 'SCM mode', v_master_mode_set_stealth: 'Stealth mode',
  v_power_toggle: 'All power', v_power_toggle_shields: 'Shield power',
  v_power_toggle_weapons: 'Weapon power', v_power_toggle_thrusters: 'Engine power',
  v_invoke_ping: 'Ping',
  v_operator_mode_cycle_back: 'Previous mode', v_operator_mode_cycle_forward: 'Next mode',
  v_set_quantum_mode: 'Quantum mode', v_set_guns_mode: 'Guns mode', v_set_flight_mode: 'Flight mode',
  v_set_scan_mode: 'Scan mode', v_set_mining_mode: 'Mining mode', v_set_salvage_mode: 'Salvage mode',
  v_set_refuel_mode: 'Refuel mode', v_scanning_trigger_scan: 'Scan',
  v_dec_scan_focus_level: 'Focus −', v_inc_scan_focus_level: 'Focus +',
  v_toggle_mining_laser_type: 'Switch laser', v_mining_use_consumable1: 'Consumable 1',
  v_mining_use_consumable2: 'Consumable 2', v_mining_use_consumable3: 'Consumable 3',
  v_salvage_toggle_gimbal_mode: 'Gimbal', v_salvage_reset_gimbal: 'Reset gimbal',
  v_salvage_decrease_beam_spacing: 'Spacing −', v_salvage_increase_beam_spacing: 'Spacing +',
  v_salvage_toggle_beam_spacing_axis: 'Spacing axis', v_salvage_focus_all_heads: 'All heads',
  v_salvage_focus_left: 'Left head', v_salvage_focus_right: 'Right head',
  v_salvage_focus_fracture: 'Fracture', v_salvage_focus_disintegrate: 'Disintegrate',
  v_eject: 'Eject', v_self_destruct: 'Self destruct', v_emergency_exit: 'Emergency exit',
  v_jettison_volatile_cargo: 'Jettison cargo',
  player_emotes: 'Emotes', emote_atease: 'At ease',
};
// Actions that cannot be undone, and the power switches (shields or engines off in a fight would be
// hard to undo in time), fire only after the button is held for CONFIRM_MS, or clicked twice
// within CONFIRM_AGAIN_MS. A screen reader's browse mode sends a click only, so it cannot hold.
// The landing gear and the doors stay one press.
const CONFIRM_MS = 1500;
const CONFIRM_AGAIN_MS = 3000;
const HOLD_HINT = 'Hold, or click twice';
const needsConfirm = (name) => /eject|self_destruct|emergency_exit|jettison/.test(name)
  || /^v_power_toggle(_(shields|weapons|thrusters|engines))?$/.test(name);
function confirmByHolding(button, action) {
  const hint = element('small', button, HOLD_HINT);
  const name = readable(action.action_name);
  let timer = null; // The hold under way.
  let fired = false; // A hold fired: the click or key release that ends it is not a press too.
  let armed = null; // After a first click: the timer that disarms it.
  let keyAt = -Infinity; // When a key press was last counted as a click.
  let ownBlur = false; // The blur after a mouse click (see ACTION_BUTTONS) keeps it armed.
  const disarm = () => {
    clearTimeout(armed);
    armed = null;
    delete button.dataset.armed;
    setText(hint, HOLD_HINT);
  };
  const fire = () => {
    disarm();
    trigger(action);
  };
  const stop = () => {
    clearTimeout(timer);
    timer = null;
    button.classList.remove('arming');
  };
  const start = () => {
    if (timer) return;
    fired = false;
    button.classList.add('arming');
    timer = setTimeout(() => {
      stop();
      fired = true;
      fire();
    }, CONFIRM_MS);
  };
  // A click, or a short key press: the first arms the button, a second within CONFIRM_AGAIN_MS fires.
  // A second click sooner than REPEAT_GUARD_MS is a double click or a touch screen's bounce, as
  // trigger() has it, and not a second thought: it is ignored and the button stays armed.
  let armedAt = -Infinity;
  const press = () => {
    if (armed) {
      if (performance.now() - armedAt >= REPEAT_GUARD_MS) fire();
      return;
    }
    armedAt = performance.now();
    armed = setTimeout(disarm, CONFIRM_AGAIN_MS);
    button.dataset.armed = '';
    setText(hint, 'Click again to confirm');
    showResult(`${name}: click again to confirm, or hold the button`, 'warning');
  };
  button.addEventListener('pointerdown', (e) => { if (e.button === 0) start(); });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(type, stop);
  button.addEventListener('blur', () => {
    stop();
    if (!ownBlur) disarm();
  });
  const isPress = (e) => e.key === ' ' || e.key === 'Enter';
  // Key auto-repeat never counts: the document's keydown handler above blocks it as well.
  button.addEventListener('keydown', (e) => {
    if (!isPress(e)) return;
    e.preventDefault(); // No click from the key: its release is counted below.
    if (!e.repeat) start();
  });
  button.addEventListener('keyup', (e) => {
    if (!isPress(e) || (!timer && !fired)) return;
    const held = fired;
    stop();
    fired = false;
    if (held) return;
    keyAt = performance.now();
    press();
  });
  button.addEventListener('click', () => {
    if (fired) {
      fired = false;
      return;
    }
    if (performance.now() - keyAt < 100) return; // The key release already counted.
    press();
    // The document's handler blurs the button after a mouse click, in this same event.
    ownBlur = true;
    setTimeout(() => { ownBlur = false; });
  });
}
// Shown in the scan, mining and salvage views, if the game offers them. Jettisoning cargo and using a
// permanent modifier are left out, because a wrong click cannot be undone.
const MODE_CONTROLS = {
  'scan-controls': ['v_scanning_trigger_scan', 'v_dec_scan_focus_level', 'v_inc_scan_focus_level', 'v_invoke_ping'],
  'mining-controls': ['v_toggle_mining_laser_type', 'v_mining_use_consumable1',
    'v_mining_use_consumable2', 'v_mining_use_consumable3'],
  'salvage-controls': ['v_salvage_focus_all_heads', 'v_salvage_focus_left', 'v_salvage_focus_right',
    'v_salvage_focus_fracture', 'v_salvage_focus_disintegrate', 'v_salvage_decrease_beam_spacing',
    'v_salvage_increase_beam_spacing', 'v_salvage_toggle_beam_spacing_axis',
    'v_salvage_toggle_gimbal_mode', 'v_salvage_reset_gimbal'],
};
// The first match gives the icon.
const ACTION_ICONS = [
  [/landing/, 'gear'], [/doorlock|lock_door|lock_all_doors/, 'lock'], [/door/, 'door'], [/atc_|docking/, 'tower'],
  [/flightready/, 'power'], [/(?<!f)light/, 'light'], [/shield/, 'shield'], [/missile/, 'missile'], [/weapon|gun|gimbal/, 'weapon'],
  [/ping|radar|scan/, 'ping'], [/quantum|qt_|qdrive/, 'quantum'], [/mining/, 'mining'], [/salvage/, 'salvage'],
  [/thruster|engine|vtol/, 'engine'], [/cool/, 'cooler'], [/power/, 'power'],
  [/boost|afterburner/, 'boost'], [/master_mode|operator_mode/, 'mode'], [/ifcs|flight/, 'ship'],
];
// A control tower, for the ATC and docking requests, added to art.js's ICONS.
ICONS.tower ??= '<path d="M9 21.5 10 10h4l1 11.5M7.5 21.5h9M7 6.5h10l-1.5 3.5h-7zM12 6.5V3.5M9.5 3.5h5"/>';
// Four squares, for a group of buttons.
ICONS.group ??= '<rect x="4" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.2"/>';
// The emotes, each with a small drawing of what it does: a face for a feeling, a figure for a pose,
// a hand for a gesture. Added to art.js's ICONS as emote_<name>.
{
  const face = (inner) => `<circle cx="12" cy="12" r="9"/>${inner}`;
  const eyes = '<path d="M9 10h.01M15 10h.01"/>';
  const figure = (inner) => `<circle cx="12" cy="4.5" r="2"/>${inner}`;
  const hand = '<path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V11M11 11V5a1.5 1.5 0 0 1 3 0v6M14 11V6.5a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6c-2.6 0-3.8-1.4-5.4-4L4.4 14a1.5 1.5 0 0 1 2.5-1.6L8 14"/>';
  const bubble = '<path d="M4 5h16v10h-9l-4 4v-4H4z"/>';
  const EMOTES = {
    agree: '<path d="M5 12.5 9.5 17 19 7.5"/>',
    disagree: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    angry: face('<path d="M7.5 8.5 10.5 10M16.5 8.5 13.5 10M8.5 16.5q3.5-2.5 7 0"/>'),
    atease: figure('<path d="M12 6.5V14l-3 7M12 14l3 7M12 9l-3 4M12 9l3 4"/>'),
    attention: figure('<path d="M12 6.5V21M8.5 8.5v6M15.5 8.5v6M8.5 8.5h7"/>'),
    blah: `${bubble}<path d="M7 10q1.5-2 3 0t3 0 3 0"/>`,
    bored: face('<path d="M8 10h2.5M13.5 10H16M9 15.5h6"/>'),
    bow: '<circle cx="6.5" cy="8" r="2"/><path d="M8.5 9 15 11.5V21M15 21h-2.5M10.5 9.8 10 15"/>',
    burp: '<circle cx="11" cy="13" r="8"/><path d="M8.5 11h.01M13.5 11h.01"/><ellipse cx="11" cy="16" rx="2" ry="1.5"/><path d="M18.5 4.5 20 3M19.5 7.5h2"/>',
    cheer: figure('<path d="M12 6.5V15l-3 6M12 15l3 6M12 9 8 4.5M12 9l4-4.5"/>'),
    chicken: '<circle cx="9" cy="7" r="3"/><path d="M6 7.5 3.5 8.5 6 9.5M9 10c-1 4 1 8 6 8s6-4 5-8c-2 1-5 1-8-1M13 18v3M16 18v3"/>',
    clap: '<path d="M8 20l-3-7 4-6 3 4M16 20l3-7-4-6-3 4M12 3v2M7.5 4.5 9 6M16.5 4.5 15 6"/>',
    come: '<path d="M18 5v6a4 4 0 0 1-4 4H6M10 11l-4 4 4 4"/>',
    cry: face('<path d="M8 10q1.5 1 3 0M13 10q1.5 1 3 0M9 17q3-2 6 0M8.5 12.5q-1.5 2.5 0 3.5 1.5-1 0-3.5"/>'),
    dance: '<path d="M9 18V6l10-2v12"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="16" r="2"/>',
    failure: '<path d="M3 6l7 7 4-4 7 7M21 11v5h-5"/>',
    flex: '<path d="M6.5 7v10M17.5 7v10M3.5 9.5v5M20.5 9.5v5M6.5 12h11"/>',
    flirt: '<path d="M12 20s-8-5-8-10a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5-8 10-8 10z"/>',
    gasp: face(`${eyes}<circle cx="12" cy="15.5" r="2"/>`),
    gloat: face('<path d="M8 10h2.5M13.5 10H16M9 15q4 2 6-1.5"/>'),
    greet: hand,
    laugh: face('<path d="M7.5 10q1.5-1.5 3 0M13.5 10q1.5-1.5 3 0M8 13.5h8a4 4 0 0 1-8 0z"/>'),
    launch: '<path d="M12 3c3 2 4 6 4 10l-2 3h-4l-2-3c0-4 1-8 4-10zM8 13l-3 3 3 1M16 13l3 3-3 1M11 19.5l1 1.5 1-1.5"/><circle cx="12" cy="9.5" r="1.5"/>',
    point: '<path d="M3 11h12M11 7l4 4-4 4"/><circle cx="19" cy="11" r="2"/>',
    rude: `${bubble}<path d="M8 8l2 4 2-4 2 4 2-4"/>`,
    salute: '<circle cx="10" cy="6" r="2.5"/><path d="M10 8.5V15l-3 6M10 15l3 6M10 10.5h5l-2.5-5"/>',
    sit: '<circle cx="9" cy="4.5" r="2"/><path d="M9 7v6h6v7M9 9.5l4 2M5 13v7M5 16h10"/>',
    sleep: '<path d="M5 6h5l-5 6h5M13 11h4l-4 5h4M17 3h3l-3 4h3"/>',
    smell: '<path d="M7 20c-2-3 2-5 0-8s2-5 0-8M12 20c-2-3 2-5 0-8s2-5 0-8M17 20c-2-3 2-5 0-8s2-5 0-8"/>',
    taunt: face(`${eyes}<path d="M8.5 14h7M11 14v2a1.5 1.5 0 0 0 3 0v-2"/>`),
    threaten: '<rect x="6" y="8" width="11" height="8" rx="2"/><path d="M9.5 8v8M13 8v8M17 11h1.5a1.5 1.5 0 0 1 0 3H17M8 16v4h7v-4"/>',
    wait: '<path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9"/>',
    wave: `${hand}<path d="M18.5 3.5q2 1.5 2 4M20.5 2q3 2 3 6"/>`,
    whistle: '<circle cx="10" cy="13" r="7"/><path d="M8 11h.01M12 11h.01"/><circle cx="12" cy="15.5" r="1.2"/><path d="M18 9V3l3 1"/>',
  };
  for (const [name, drawing] of Object.entries(EMOTES)) ICONS[`emote_${name}`] ??= drawing;
}
const actionIcon = (name) => icon(name.startsWith('emote_') && ICONS[name] ? name
  : ACTION_ICONS.find(([pattern]) => pattern.test(name))?.[1] ?? 'action');

const readable = (name) => {
  if (ACTION_NAMES[name]) return ACTION_NAMES[name];
  const words = name.replace(/^[a-z]_/, '').replace(/^emote_/, '').replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

async function loadActions() {
  try {
    offered = await invoke('list_actions');
    showResult('');
  } catch (error) {
    offered = [];
    showResult(String(error), 'danger');
  }
  drawControls();
  drawButtons();
}

const RESULT_MS = 10000; // Then the row is free again. Errors stay until the next result.
let resultTimer = null;
function showResult(text, level = '', detail = text) {
  clearTimeout(resultTimer);
  if (text && level !== 'danger') resultTimer = setTimeout(showResult, RESULT_MS, '');
  $('result').title = detail;
  setText($('result'), text);
  setData($('result'), 'level', level);
}

// The same action again this soon is a double click or a touch screen's bounce, not a second
// press: one would undo a toggle such as the landing gear.
const REPEAT_GUARD_MS = 400;
const lastSent = new Map(); // Action name -> when it was last sent.
async function trigger(action, holdMs) {
  const now = performance.now();
  if (now - (lastSent.get(action.action_name) ?? -Infinity) < REPEAT_GUARD_MS) return;
  lastSent.set(action.action_name, now);
  const args = { action_name: action.action_name };
  if (holdMs) args.hold_ms = holdMs;
  try {
    await invoke('trigger_action', args);
    showResult(`${readable(action.action_name)}: sent`);
  } catch (error) {
    showResult(`${readable(action.action_name)}: ${error}`, 'danger');
  }
}

function drawControls() {
  for (const [tab, name] of modeTabs) tab.disabled = !offered.some((a) => a.action_name === name);
  for (const [id, names] of Object.entries(MODE_CONTROLS)) {
    $(id).replaceChildren();
    for (const name of names) {
      const action = offered.find((a) => a.action_name === name);
      if (!action) continue;
      const press = element('button', $(id), readable(name));
      press.type = 'button';
      press.title = name;
      // One press each. A held press (Ping and Scan can be held) stays on the Actions bar's button.
      press.addEventListener('click', () => trigger(action));
    }
  }
}

/** One action's button (and its hold button, if the game lets it be held) in `parent`. */
function addActionButton(parent, action) {
  const box = element('div', parent);
  box.className = action.holdable ? 'action holdable' : 'action';
  const press = element('button', box);
  press.append(actionIcon(action.action_name), readable(action.action_name));
  press.title = action.action_name;
  press.type = 'button';
  if (needsConfirm(action.action_name)) {
    box.className = 'action';
    press.classList.add('confirm');
    confirmByHolding(press, action);
    return;
  }
  press.addEventListener('click', () => trigger(action));
  if (action.holdable) {
    const hold = element('button', box);
    hold.append('Hold', document.createElement('br'), '1 s');
    hold.type = 'button';
    hold.setAttribute('aria-label', `Hold ${readable(action.action_name)} for 1 second`);
    hold.addEventListener('click', () => trigger(action, HOLD_MS));
  }
}
const offeredAction = (name) => offered.find((a) => a.action_name === name);
const offeredIn = (group) => group.actions.map(offeredAction).filter(Boolean);

let openGroup = null; // The id of the group whose buttons are open above the bar.
function drawButtons() {
  $('buttons').replaceChildren();
  $('choose').hidden = offered.length === 0;
  let shown = 0;
  for (const pin of pins) {
    const group = groupOf(pin);
    if (group) {
      // A group the ship offers none of is left out, as an action it does not offer is.
      if (offeredIn(group).length === 0) continue;
      const box = element('div', $('buttons'));
      box.className = 'action group';
      const button = element('button', box);
      button.type = 'button';
      button.dataset.group = group.id;
      button.append(icon('group'), group.name || 'Group', element('span', button, '▾'));
      button.setAttribute('aria-controls', 'group-popup');
      button.setAttribute('aria-expanded', String(openGroup === group.id));
      button.addEventListener('click', () => showGroup(openGroup === group.id ? null : group.id));
      shown++;
      continue;
    }
    const action = offeredAction(pin);
    if (!action) continue;
    addActionButton($('buttons'), action);
    shown++;
  }
  if (offered.length === 0) {
    element('p', $('buttons'), 'No actions available. Turn on Game Telemetry Actions in the game options, then reconnect.');
  } else if (shown === 0) {
    element('p', $('buttons'), 'Choose the actions you want as buttons here.');
  }
  fitButtons();
  drawGroup();
}
/**
 * The open group's buttons, in a box above the bar. It stays open for several presses, and closes
 * when its group button is pressed again, with Escape, or with a click anywhere outside it.
 */
function drawGroup() {
  const popup = $('group-popup');
  const group = buttonGroups.find((g) => g.id === openGroup);
  const actions = group ? offeredIn(group) : [];
  const button = $('buttons').querySelector(`[data-group="${openGroup}"]`);
  if (!group || actions.length === 0 || !button) {
    openGroup = null;
    popup.hidden = true;
    popup.replaceChildren();
    return;
  }
  popup.replaceChildren();
  popup.setAttribute('aria-label', group.name || 'Group');
  for (const action of actions) addActionButton(popup, action);
  // As wide as its buttons need, at the end of the bar its group button is nearer to.
  const right = button.offsetLeft + button.offsetWidth / 2 > $('buttons').offsetWidth / 2;
  popup.dataset.side = right ? 'right' : 'left';
  popup.style.setProperty('--columns', String(Math.min(actions.length, 6)));
  popup.hidden = false;
}
function showGroup(id, focus = true) {
  const was = openGroup;
  openGroup = id;
  for (const button of $('buttons').querySelectorAll('[data-group]')) {
    button.setAttribute('aria-expanded', String(button.dataset.group === id));
  }
  drawGroup();
  if (!focus) return;
  if (openGroup) $('group-popup').querySelector('button')?.focus();
  else $('buttons').querySelector(`[data-group="${was}"]`)?.focus();
}
document.addEventListener('pointerdown', (e) => {
  if (!openGroup || e.target.closest?.('#group-popup, [data-group]')) return;
  showGroup(null, false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && openGroup && !document.querySelector('dialog[open]')) showGroup(null);
});
/**
 * The tall buttons fit one row of short labels. More buttons than one row holds, or labels that
 * wrap and make the row taller: slim buttons (icon beside the label). On two rows the whole deck
 * is made a little smaller (style.css, .two-rows), so the panels above keep their room. Short
 * windows keep their one slim row, which scrolls.
 */
function fitButtons() {
  const box = $('buttons');
  box.classList.remove('compact', 'two-rows');
  const items = [...box.querySelectorAll('.action')];
  if (items.length === 0) return;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const rows = () => items.at(-1).offsetTop > items[0].offsetTop;
  if (rows() || items.some((item) => item.offsetHeight > 3.6 * rem)) box.classList.add('compact');
  if (rows() && !matchMedia('(max-height: 600px)').matches) box.classList.add('two-rows');
}
let fitQueued = false;
window.addEventListener('resize', () => {
  if (fitQueued) return;
  fitQueued = true;
  requestAnimationFrame(() => { fitQueued = false; fitButtons(); });
});

// A tick box or move button keeps the keyboard focus through the redraw. A move button that the
// move disabled (its action reached the top or the end) hands it to the other one of its row.
function drawChoices() {
  const choices = $('choices');
  keepFocus(choices, buildChoices, (had) => {
    const [, step, name] = had.split(' ');
    const other = [...choices.querySelectorAll('[data-focus]')].find((node) => node.dataset.focus === `move ${-step} ${name}`);
    return other ?? choices.querySelector('[data-focus]') ?? $('filter');
  });
}
function buildChoices() {
  const wanted = $('filter').value.trim().toLowerCase();
  const categories = new Map();
  for (const action of offered) {
    const text = `${readable(action.action_name)} ${action.action_name} ${action.category}`.toLowerCase();
    if (!text.includes(wanted)) continue;
    if (!categories.has(action.category)) categories.set(action.category, []);
    categories.get(action.category).push(action);
  }
  $('choices').replaceChildren();
  // Two views: "Choose" (the filter and every action, with tick boxes) and "Order"
  // (only the chosen buttons, with move buttons).
  for (const [id, view] of [['view-choose', 'choose'], ['view-order', 'order']]) {
    $(id).setAttribute('aria-selected', String(pickerView === view));
    $(id).tabIndex = pickerView === view ? 0 : -1;
    if (pickerView === view) $('choices').setAttribute('aria-labelledby', id);
  }
  $('filter-row').hidden = pickerView === 'order';
  if (pickerView === 'order') {
    drawPinOrder();
    return;
  }
  if (categories.size === 0) element('p', $('choices'), 'No actions match the filter.');
  for (const [category, actions] of categories) {
    const head = element('div', $('choices'));
    head.className = 'choice-head';
    element('h3', head, readable(category) || 'Other');
    // Every action shown under this heading, as a new group of its own (the emotes, say).
    const make = element('button', head, actions.length === 1 ? 'Make a group of it' : `Make a group of these ${actions.length}`);
    make.type = 'button';
    make.dataset.focus = `make 0 ${category}`;
    make.addEventListener('click', () => {
      const names = actions.map((a) => a.action_name);
      const group = newGroup(readable(category) || 'Group');
      group.actions = names;
      leaveOtherPlaces(names, group.id);
      saveChoices();
      tellScreenReader(`Group ${group.name} made, with ${names.length} buttons. The Order tab shows it.`);
    });
    for (const { action_name: name } of actions) {
      const row = element('div', $('choices'));
      row.className = 'choice';
      const label = element('label', row);
      const box = element('input', label);
      box.type = 'checkbox';
      box.dataset.focus = `pin 0 ${name}`;
      const place = actionPlace(name);
      box.checked = place !== null;
      label.append(actionIcon(name), readable(name));
      label.title = name;
      box.addEventListener('change', () => {
        leaveOtherPlaces([name], null);
        if (box.checked) pins = [...pins, name];
        saveChoices();
      });
      // A chosen action can go on the bar or into a group.
      if (place === null || buttonGroups.length === 0) continue;
      const where = element('select', row);
      where.dataset.focus = `place 0 ${name}`;
      where.setAttribute('aria-label', `Where ${readable(name)} goes`);
      element('option', where, 'On the bar').value = '';
      for (const g of buttonGroups) element('option', where, `In ${g.name || 'Group'}`).value = g.id;
      where.value = place;
      where.addEventListener('change', () => {
        leaveOtherPlaces([name], null);
        if (where.value === '') pins = [...pins, name];
        else buttonGroups.find((g) => g.id === where.value)?.actions.push(name);
        saveChoices();
      });
    }
  }
}

/** Takes the actions off the bar and out of every group but `keep`. */
function leaveOtherPlaces(names, keep) {
  pins = pins.filter((pin) => !names.includes(pin));
  for (const g of buttonGroups) if (g.id !== keep) g.actions = g.actions.filter((a) => !names.includes(a));
}
function newGroup(name) {
  const group = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, actions: [] };
  buttonGroups.push(group);
  pins = [...pins, GROUP_PREFIX + group.id];
  return group;
}
function storeGroups() {
  if (buttonGroups.length === 0) localStorage.removeItem(GROUPS_KEY);
  else store(GROUPS_KEY, JSON.stringify(buttonGroups));
}
function saveChoices() {
  store(PINS_KEY, JSON.stringify(pins));
  storeGroups();
  drawButtons();
  drawChoices();
}
/**
 * A button that does its work on a second click within CONFIRM_AGAIN_MS, so a slip does not undo
 * buttons and groups that took a while to put together.
 */
function clickTwice(button, armedText, work) {
  const text = button.textContent;
  let armed = null;
  const disarm = () => {
    clearTimeout(armed);
    armed = null;
    delete button.dataset.armed;
    button.textContent = text;
  };
  button.addEventListener('click', () => {
    if (armed) {
      disarm();
      work();
      return;
    }
    button.dataset.armed = '';
    button.textContent = armedText;
    armed = setTimeout(disarm, CONFIRM_AGAIN_MS);
  });
  button.addEventListener('blur', disarm);
}
/**
 * The move buttons of one row, first in the row, next to the name they move. They swap the entry
 * with its neighbour in `list` (the bar, or one group's buttons: a button never leaves its group
 * here), then save.
 */
function addMoveButtons(row, list, at, key, label) {
  for (const [step, text, arrow] of [[-1, 'earlier', '↑'], [1, 'later', '↓']]) {
    const move = element('button', row, arrow);
    move.type = 'button';
    move.dataset.focus = `move ${step} ${key}`;
    move.setAttribute('aria-label', `Move ${label} ${text}`);
    move.disabled = list[at + step] === undefined;
    move.addEventListener('click', () => {
      [list[at], list[at + step]] = [list[at + step], list[at]];
      saveChoices();
    });
  }
}
function addOrderRow(list, name, entries, at) {
  const row = element('li', list);
  if (!offeredAction(name)) {
    row.classList.add('absent');
    row.title = `${name}: not offered by this ship or seat`;
  }
  addMoveButtons(row, entries, at, name, readable(name));
  row.append(actionIcon(name), readable(name));
}
/**
 * "Order": the bar's buttons and groups in order, each with buttons to move it earlier or
 * later; under each group, its own buttons, which move only within it. An action this ship does
 * not offer stays in the list, dimmed, for the ships that do. Groups are named and removed here.
 */
function drawPinOrder() {
  const add = element('button', $('choices'), 'New group');
  add.type = 'button';
  add.dataset.focus = 'new 0 group';
  add.addEventListener('click', () => {
    const group = newGroup(`Group ${buttonGroups.length + 1}`);
    saveChoices();
    $('choices').querySelector(`[data-focus="name 0 ${group.id}"]`)?.select();
  });
  if (pins.length === 0) {
    element('p', $('choices'), 'No buttons chosen yet. Choose some first.');
    return;
  }
  const list = element('ol', $('choices'));
  list.className = 'pin-order';
  pins.forEach((pin, at) => {
    const group = groupOf(pin);
    if (!group) {
      addOrderRow(list, pin, pins, at);
      return;
    }
    const row = element('li', list);
    row.className = 'group-row';
    const head = element('div', row);
    head.className = 'group-head';
    addMoveButtons(head, pins, at, pin, `group ${group.name || 'Group'}`);
    head.append(icon('group'));
    const name = element('input', head);
    name.value = group.name;
    name.maxLength = 40;
    name.spellcheck = false;
    name.dataset.focus = `name 0 ${group.id}`;
    name.setAttribute('aria-label', 'Group name');
    // Typing renames the group on the bar at once; the list is redrawn only when the box is left.
    name.addEventListener('input', () => {
      group.name = name.value.trim();
      storeGroups();
      drawButtons();
    });
    name.addEventListener('change', drawChoices);
    const remove = element('button', head, 'Remove group');
    remove.type = 'button';
    remove.dataset.focus = `remove 0 ${group.id}`;
    remove.setAttribute('aria-label', `Remove group ${group.name || 'Group'} and its buttons`);
    clickTwice(remove, 'Click again to remove', () => {
      buttonGroups = buttonGroups.filter((g) => g !== group);
      pins = pins.filter((p) => p !== pin);
      saveChoices();
      tellScreenReader(`Group ${group.name || 'Group'} removed.`);
    });
    const inner = element('ol', row);
    inner.className = 'pin-order';
    if (group.actions.length === 0) element('li', inner, 'Empty. On the Choose tab, tick buttons and pick this group for them.').className = 'note';
    group.actions.forEach((name, i) => addOrderRow(inner, name, group.actions, i));
  });
}
// Back to the default buttons; the saved choice and any groups are removed, so later changes to
// the defaults apply.
clickTwice($('pins-default'), 'Click again to use defaults', () => {
  localStorage.removeItem(PINS_KEY);
  pins = [...DEFAULT_PINS];
  buttonGroups = [];
  storeGroups();
  showGroup(null, false);
  drawButtons();
  drawChoices();
});

let pickerView = 'choose';
for (const [id, view] of [['view-choose', 'choose'], ['view-order', 'order']]) {
  $(id).addEventListener('click', () => { pickerView = view; drawChoices(); });
}
$('picker-views').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  pickerView = pickerView === 'choose' ? 'order' : 'choose';
  drawChoices();
  $(pickerView === 'choose' ? 'view-choose' : 'view-order').focus();
});
$('choose').addEventListener('click', () => {
  $('filter').value = '';
  pickerView = 'choose';
  drawChoices();
  $('picker').showModal();
});
$('filter').addEventListener('input', drawChoices);

deckLayout.start();
setContext('Menu');
showPanels();
loadRecordings();
dailyReleaseCheck();
