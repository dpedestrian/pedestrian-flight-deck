'use strict';

// Ground call-outs and the gear-up and sink-rate warnings, from the ground radar, the vertical
// speed, the gear and the landed flag; and the red alert at the end. All of it is our own: the
// game gives no such alerts. Pure logic, without the page, so that it can be checked against
// recordings outside the app.
//
// It goes by the ground radar, not the flight phase, which needs air and so never says "Low
// altitude" over an airless moon.

const CALLOUT_HEIGHTS = [100, 50, 40, 30, 20, 10]; // m above ground, highest first.
const CALLOUT_SINK_MS = 0.5; // A height is called only on the way down.
const CALLOUT_CONFIRM_FRAMES = 2; // The radar can jump for a frame or two; a crossing must hold.
// A height is called again only after a climb back above it, by 20% and 3 m, or after the ground
// has stayed that far below for 2 s (flying off a cliff edge): a hover that wobbles around a
// height, or a radar jump on the way down (one lasted 1 s), must not call it twice.
const rearmHeight = (h) => h * 1.2 + 3;
const CLIMB_MS = 0.5;
const REARM_HOLD_MS = 2000;
const CONTACT_AFTER_CALL_MS = 30000; // "Contact" only ends a descent that was called out.

const GEAR_WARN_M = 100;
const GEAR_WARN_SINK_MS = 1; // Hovering or climbing is no landing.
const GEAR_WARN_HOLD_MS = 3000; // A sink rate that wavers around the limit must not flicker it.
// Sink-rate limits by height, set above the fastest of the author's normal landings in 8 recordings
// (21.9, 20.3 and 12.9 m/s in these bands). No recording has a crash to say where harm begins.
const SINK_LIMITS = [[20, 15], [50, 22], [100, 25]]; // [below m, m/s down]
const SINK_HOLD_MS = 2000;
// Both warnings need a real descent: the vertical speed and the radar height have to agree, over more than
// a moment. A dip right after lift-off with the gear just up, one odd reading, or ground that falls away
// faster than the ship sinks, is none.
const DESCENT_MIN_M = 3; // By the vertical speed, less what the ship has climbed since.
const DESCENT_MAX_M = 10; // Counted up to here, so a climb of that much ends any descent.
const DESCENT_WINDOW_MS = 1000;
const DESCENT_MIN_WINDOW_MS = 400;

const sinkLimit = (height) => SINK_LIMITS.find(([below]) => height < below)?.[1] ?? null;

/**
 * Returns step(ship, now), to call once a frame with the frame's ship (null when there is none,
 * or while the deck waits) and a time in ms. Each step returns { call, gear, sink }: call is a
 * height ("100" … "10"), "Contact" or null; gear and sink say whether those warnings are on.
 */
function groundWatch() {
  // Heights called on this descent, or already passed when the ship was first seen (on the
  // ground, or in mid-air on connecting). Null until the first radar reading after a reset or
  // after the radar lost the ground.
  let called = null;
  let below = new Map(); // Height -> frames in a row below it, on the way down.
  let above = new Map(); // Height -> since when the ship has been above its re-arm height.
  let lastCall = -Infinity;
  let gearUntil = 0;
  let sinkUntil = 0;
  let sunk = 0; // m, see DESCENT_MIN_M.
  let heights = []; // [time, height] of the last second.
  const off = { call: null, gear: false, sink: false };
  const reset = () => {
    called = null;
    below = new Map();
    above = new Map();
    lastCall = -Infinity;
    gearUntil = sinkUntil = sunk = 0;
    heights = [];
  };
  reset();

  return function step(ship, now) {
    if (!ship) {
      reset();
      return off;
    }
    const height = ship.radar_altitude_m;
    const vs = ship.vertical_speed_ms ?? 0;
    if (ship.landed === true) {
      const contact = now - lastCall < CONTACT_AFTER_CALL_MS;
      reset();
      return contact ? { ...off, call: 'Contact' } : off;
    }

    let call = null;
    if (height == null) {
      // Out of the radar's range, so far from the ground: heights are armed again by the next
      // reading, which is how a climb out of range still re-arms them.
      called = null;
      below.clear();
      above.clear();
      heights = [];
      sunk = 0;
    } else {
      // Only the heights already passed: a first reading between a height and its re-arm height
      // is still above it, so that height is called on the way down. Re-arming keeps its margin.
      called ??= new Set(CALLOUT_HEIGHTS.filter((h) => height < h));
      for (const h of CALLOUT_HEIGHTS) {
        if (height <= rearmHeight(h)) above.delete(h);
        else if (!above.has(h)) above.set(h, now);
        if (above.has(h) && (vs > CLIMB_MS || now - above.get(h) >= REARM_HOLD_MS)) called.delete(h);
        if (!called.has(h) && height < h && vs < -CALLOUT_SINK_MS) {
          const frames = (below.get(h) ?? 0) + 1;
          below.set(h, frames);
          if (frames >= CALLOUT_CONFIRM_FRAMES) {
            called.add(h);
            below.delete(h);
            call = String(h); // When several heights pass at once, the lowest is said.
          }
        } else {
          below.delete(h);
        }
      }
    }
    if (call) lastCall = now;

    let closing = 0; // How fast the radar height falls, in m/s.
    if (height != null) {
      const before = heights.at(-1)?.[0] ?? now;
      sunk = Math.min(DESCENT_MAX_M, Math.max(0, sunk - (vs * Math.min(now - before, DESCENT_MIN_WINDOW_MS)) / 1000));
      heights.push([now, height]);
      heights = heights.filter(([at]) => now - at <= DESCENT_WINDOW_MS);
      const [at, from] = heights[0];
      if (now - at >= DESCENT_MIN_WINDOW_MS) closing = ((from - height) * 1000) / (now - at);
    }
    const descending = sunk >= DESCENT_MIN_M;

    const gearUnsafe = ship.gear != null && ship.gear !== 'Down' && ship.gear !== 'Lowering';
    if (!gearUnsafe) gearUntil = 0;
    else if (height != null && height < GEAR_WARN_M && vs < -GEAR_WARN_SINK_MS && descending && closing > GEAR_WARN_SINK_MS / 2) gearUntil = now + GEAR_WARN_HOLD_MS;

    const limit = height == null ? null : sinkLimit(height);
    if (limit != null && -vs > limit && descending && closing > limit / 2) sinkUntil = now + SINK_HOLD_MS;
    if (height == null || height >= GEAR_WARN_M * 1.5) sinkUntil = 0; // Left the ground behind.

    return { call, gear: now < gearUntil, sink: now < sinkUntil };
  };
}

// ---- The height to show. ----
// In flight the radar measures from the ship's underside, and reads about 0 at touchdown. On the
// ground it measures from the ship's body instead: a C2 jumps from 1 m to 16 m as it lands, and back
// as it takes off. The jump can come some frames before the landed flag, and end some after it.
const TOUCH_BELOW_M = 6;
const TOUCH_JUMP_M = 1.5; // More than the vertical speed explains, from one frame to the next.
const TOUCH_SPEED_MS = 6; // A jump while moving faster is a ledge, not a touchdown.
const TOUCH_DRIFT_M = 2;

/**
 * Returns step(ship, now, speed) -> the height above ground in m: 0 while the ship stands on the
 * ground, otherwise what the radar says; null without a reading.
 */
function heightWatch() {
  let last = null; // { now, height } as the radar gave it.
  let standing = null; // The radar's reading while the ship stands, or null in flight.
  return function step(ship, now, speed) {
    const height = ship?.radar_altitude_m ?? null;
    if (height === null) {
      last = standing = null;
      return null;
    }
    if (ship.kind !== 'spaceship') return height;
    const expected = last ? last.height + ((ship.vertical_speed_ms ?? 0) * (now - last.now)) / 1000 : height;
    const jump = height - expected;
    if (ship.landed === true) standing = height;
    else if (standing !== null) {
      // In flight again once the radar has jumped back, or has clearly left the reading it had.
      if (jump < -TOUCH_JUMP_M || Math.abs(height - standing) > TOUCH_DRIFT_M || (speed ?? 0) > TOUCH_SPEED_MS) standing = null;
    } else if (last && last.height < TOUCH_BELOW_M && jump > TOUCH_JUMP_M && (speed ?? 0) < TOUCH_SPEED_MS) standing = height;
    last = { now, height };
    return standing === null ? Math.max(0, height) : 0;
  };
}

// ---- Low flight: when to show the large height scale, and how soon the ship meets the ground. ----
const LOW_M = 1000;
const LOW_LEAVE_M = 1100; // A margin, so flying along the limit does not flip the view.
const LANDING_M = 100;
const LANDING_LEAVE_M = 120;
const LOW_AFTER_LANDING_MS = 10000;
const CLOSING_WINDOW_MS = 1000;
const CLOSING_MIN_MS = 0.5;
const TIME_SHOWN_S = 60;
// [seconds to the ground, m/s towards it]. The author's normal landings in 25 recordings closed at
// up to 21.9 m/s, often with little time left, so only faster than that counts. Slower but too
// fast for the height is the sink-rate warning's part.
const CLOSE_MIN_MS = 23;
const CLOSE_AMBER_S = 5;
const CLOSE_RED_S = 2.5;

/**
 * Returns step(ship, now, height) -> { low, top, rate, seconds, level }: low while the large
 * scale is to be shown, top is the top of that scale in m, rate is how fast the ground comes closer
 * in m/s, seconds until the ship meets it (null when it does not, or not soon), level is '',
 * 'amber' or 'red'. `height` is heightWatch()'s.
 *
 * The rate is the larger of the sink rate and the radar height's own fall, so ground that rises
 * under a level ship counts. The latter is a median, as the radar can jump for a frame or two.
 */
function lowFlightWatch() {
  const off = { low: false, top: LOW_M, rate: 0, seconds: null, level: '' };
  let low = false;
  let top = LOW_M;
  let falls = []; // [time, m/s] of the last second.
  let last = null;
  let flying = -Infinity;
  return function step(ship, now, height) {
    if (!ship || height == null || ship.kind !== 'spaceship') {
      low = false;
      falls = [];
      last = null;
      flying = -Infinity;
      return off;
    }
    const landed = ship.landed === true;
    if (!landed) flying = now;
    // Stays for a moment after touching down; a ship that was parked all along never shows it.
    low = height < (low ? LOW_LEAVE_M : LOW_M) && now - flying < LOW_AFTER_LANDING_MS;
    top = height < (top === LANDING_M ? LANDING_LEAVE_M : LANDING_M) ? LANDING_M : LOW_M;

    if (last && now > last.now) falls.push([now, (last.height - height) / ((now - last.now) / 1000)]);
    if (!last || now > last.now) last = { now, height };
    falls = falls.filter(([at]) => now - at <= CLOSING_WINDOW_MS);
    if (landed) return { ...off, low, top };
    const sorted = falls.map(([, fall]) => fall).sort((a, b) => a - b);
    const fall = sorted.length >= 5 ? sorted[sorted.length >> 1] : 0;
    const rate = Math.max(0, -(ship.vertical_speed_ms ?? 0), fall);
    const time = rate > CLOSING_MIN_MS ? height / rate : Infinity;
    const fast = rate > CLOSE_MIN_MS;
    return {
      low, top, rate,
      seconds: time < TIME_SHOWN_S ? time : null,
      level: fast && time < CLOSE_RED_S ? 'red' : fast && time < CLOSE_AMBER_S ? 'amber' : '',
    };
  };
}

// ---- Red alert, from the ship's HIT and MISL lights. ----
// In the author's one recorded fight the HIT light flashed for 1 to 2 s at each hit, with 2 to 35 s
// between hits; the MISL light came on twice, for about 3 s. So the alert stays up until neither
// light has been on for 45 s, and a missile light that went off for 5 s is a new missile.
const RED_ALERT_QUIET_MS = 45000;
const UNDER_FIRE_MS = 3000; // After the HIT light goes off, the alert still counts as under fire.
const MISSILE_REARM_MS = 5000;

/**
 * Returns step(ship, now) -> { red, underFire, missile, raised, newMissile }: red while the alert
 * is up (from a hit or a missile); underFire while hits land; missile while the MISL light is
 * on; raised in the frame of the first hit while the alert is up, even if a missile put it up;
 * newMissile in the frame a new missile is first seen. A null ship (no telemetry) lowers it.
 */
function combatWatch() {
  let lastHit = -Infinity;
  let lastActive = -Infinity;
  let missileOn = false;
  let missileOff = -Infinity;
  let red = false;
  let hitThisAlert = false;
  return (ship, now) => {
    if (ship === null) {
      red = missileOn = hitThisAlert = false;
      lastHit = lastActive = missileOff = -Infinity;
      return { red, underFire: false, missile: false, raised: false, newMissile: false };
    }
    const lit = (state) => state === 'minor' || state === 'major';
    const hit = lit(ship?.conditions?.hit);
    const missile = lit(ship?.conditions?.missile);
    if (hit) lastHit = now;
    if (hit || missile) lastActive = now;

    const newMissile = missile && !missileOn && now - missileOff >= MISSILE_REARM_MS;
    if (missileOn && !missile) missileOff = now;
    missileOn = missile;

    red = now - lastActive < RED_ALERT_QUIET_MS;
    if (!red) hitThisAlert = false;
    const raised = hit && !hitThisAlert;
    if (hit) hitThisAlert = true;
    return { red, underFire: now - lastHit < UNDER_FIRE_MS, missile, raised, newMissile };
  };
}

if (typeof module !== 'undefined') module.exports = { groundWatch, heightWatch, lowFlightWatch, combatWatch, CALLOUT_HEIGHTS };
