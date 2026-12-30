'use strict';

// Works out routes and load plans on a thread of its own, so that the deck does not stand still meanwhile.
// app.js sends { id, what, input } and gets { id, result } or { id, failed } back, see planWork in loadmaster.js.
//
// The game needs the processor more than a plan does. So this never uses more than one thread, and rests in between:
// the planners call breathe() as they go.

importScripts('cargo.js', 'route.js', 'loadmaster.js');

const WORK_MS = 12;
const REST_MS = 12; // Windows may make it a little longer.

/** Something to wait on: a thread can only rest on shared memory, which a page like this one gets in no other way. */
const resting = (() => {
  try {
    return new Int32Array(new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer);
  } catch {
    return null; // Works all the same, without the rests.
  }
})();
let since = 0;
globalThis.breathe = () => {
  if (performance.now() - since < WORK_MS) return;
  if (resting) Atomics.wait(resting, 0, 0, REST_MS);
  since = performance.now();
};

addEventListener('message', ({ data: { id, what, input } }) => {
  since = performance.now();
  try {
    postMessage({ id, result: planWork(what, input) });
  } catch (error) {
    postMessage({ id, failed: String(error?.stack ?? error) });
  }
});
