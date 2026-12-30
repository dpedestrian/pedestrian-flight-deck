'use strict';

// 3D models from the player's art folder (GLB, glTF, OBJ, STL), drawn once from above into a flat
// picture. No 3D engine runs while the deck is open: after this, a model is just an image, like a PNG
// picture. modelworker.js draws it, on a thread of its own that ends afterwards, one model at a time.
//
// The finished picture is kept in the window's own storage (IndexedDB, not the art folder), one for
// each file, so a model is read and drawn again only when its file, side, turn or colours change.

/** The sides a model can be seen from: the model axis that points at the viewer. Drawn by VIEW_AXES in modelworker.js. */
const MODEL_VIEWS = ['+Y', '-Y', '+Z', '-Z', '+X', '-X'];
// The longer side of the picture. A ship is about half as high as the window, so this is sharp on a 4K screen too.
const MODEL_PICTURE_SIZE = 1024;
// The largest model takes 10 to 20 seconds. One that is not done by now never will be.
const MODEL_MAX_MS = 120_000;
// Goes up when modelworker.js draws differently, so that pictures kept by an older deck are drawn again.
const MODEL_DRAWING = 1;

/**
 * How a model is first shown: seen from +Y with -Z up in the picture, or an STL, which is usually
 * Z-up, from +Z with +Y up. The glTF rule is another one: Y-up, but with the front along +Z. The deck
 * does not follow it, because all 123 real ship models it was tried with have the nose along -Z, and
 * the rule would show them upside down. The player can change both in Settings > Art.
 */
const modelDefault = (type) => ({ view: type === 'stl' ? 2 : 0, turn: 0 });

/**
 * What the drawing is doing, for the player: `step` is one of these, `share` (0 to 1) how many of the
 * triangles are drawn, or null while their number isn't known. No step has a share of its own: the
 * decoder doesn't say how far it is with a large part, so `triangles` then says how large it is.
 */
const MODEL_STEPS = {
  waiting: 'waiting for another model',
  reading: 'reading the file',
  unpacking: 'unpacking the shape',
  textures: 'reading textures',
  drawing: 'drawing',
  finishing: 'finishing the picture',
};
const modelProgressText = ({ step, share, triangles, again }) => {
  const once = again ? ' once more' : '';
  if (triangles >= 1_000_000) return `unpacking ${(triangles / 1_000_000).toFixed(1)} million triangles${once}`;
  const percent = Math.floor((share ?? 0) * 100);
  const drawn = !percent || step === 'finishing' ? '' : step === 'drawing' ? `, ${percent}%` : `, ${percent}% drawn`;
  return `${MODEL_STEPS[step]}${once}${drawn}`;
};
const MODEL_TELL_MS = 300; // between two steps shown, so that the deck changes a few times a second at most

/**
 * A model file as a picture: `{ url, triangles, own, plain, textures, missing }`, see drawModel in
 * modelworker.js. `readBytes` reads the file, if it has to be drawn; `tell` then hears how far it is, see
 * MODEL_STEPS. Throws an Error for the player.
 */
async function modelPicture(art, { view, turn, plain }, readBytes, tell) {
  const made = [MODEL_DRAWING, MODEL_PICTURE_SIZE, art.stamp, view, turn, plain].join('|');
  const kept = art.stamp ? await keptModels('readonly', (store) => store.get(modelKey(art.file))) : null;
  if (kept?.made === made && kept.url?.startsWith('data:image/')) return kept;
  const { blob, ...rest } = await drawnModel(art.model, { view, turn, plain }, readBytes, tell);
  const picture = { ...rest, made, url: await dataUrl(blob, blob.type) }; // dataUrl() is pictures.js's
  if (art.stamp) await keptModels('readwrite', (store) => store.put(picture, modelKey(art.file)));
  return picture;
}

// ---- Drawing, one model after the other

let modelQueue = Promise.resolve();
let modelRound = 0; // goes up when the models still to be drawn are no longer wanted
let stopModel = null; // ends the drawing that is going on
function drawnModel(type, how, readBytes, tell) {
  const round = modelRound;
  const steps = slowed(tell, MODEL_TELL_MS);
  steps.tell({ step: 'waiting' });
  const drawing = modelQueue.then(async () => {
    const wanted = () => { if (round !== modelRound) throw new Error('no longer needed'); };
    wanted();
    steps.tell({ step: 'reading' });
    const bytes = await readBytes();
    wanted();
    return modelWork({ bytes, type, size: MODEL_PICTURE_SIZE, ...how }, steps.tell);
  }).finally(steps.stop);
  modelQueue = drawing.catch(() => {});
  return drawing;
}
/** Passes on the newest value at most every `ms`, the last one too, until it is stopped. */
function slowed(tell, ms) {
  let [timer, newest] = [null, null];
  const next = () => {
    timer = null;
    if (!newest) return;
    tell(newest);
    newest = null;
    timer = setTimeout(next, ms);
  };
  return {
    tell: (value) => { newest = value; timer ??= setTimeout(next, 0); },
    stop: () => { clearTimeout(timer); newest = null; timer = 0; }, // 0: nothing starts it again
  };
}
function modelWork(job, tell) {
  return new Promise((done, fail) => {
    const worker = new Worker('modelworker.js'); // Fails the promise if there are none.
    const end = (settle, value) => {
      clearTimeout(timer);
      worker.terminate(); // which gives all its memory back
      stopModel = null;
      settle(value);
    };
    stopModel = () => end(fail, new Error('no longer needed'));
    const timer = setTimeout(() => end(fail, new Error(`it took longer than ${MODEL_MAX_MS / 60_000} minutes to draw. Use a lighter version of the model`)), MODEL_MAX_MS);
    worker.addEventListener('message', ({ data }) => {
      if (data.progress) tell(data.progress);
      else if (data.done) end(done, data.done);
      else end(fail, new Error(data.failed));
    });
    worker.addEventListener('error', (event) => {
      event.preventDefault();
      end(fail, new Error(`it could not be drawn: ${event.message || 'the drawing did not start'}`));
    });
    worker.postMessage(job, [job.bytes]); // Handed over, not copied.
  });
}
/** Ends the drawing going on and drops those waiting: the art is about to load again. */
function dropModels() {
  modelRound += 1;
  stopModel?.();
}

// ---- Finished pictures. Nothing here may fail for the player: without them, a model is drawn again.

const modelKey = (file) => file.toLowerCase();
let modelStore = null;
/** Does one thing with the store of finished pictures. Gives its result, or null if that did not work. */
async function keptModels(mode, what) {
  try {
    modelStore ??= new Promise((done, fail) => {
      const opening = indexedDB.open('model-pictures', 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore('pictures');
      opening.onsuccess = () => done(opening.result);
      opening.onerror = () => fail(opening.error);
    });
    const transaction = (await modelStore).transaction('pictures', mode);
    return await new Promise((done, fail) => {
      const asked = what(transaction.objectStore('pictures'));
      transaction.oncomplete = () => done(asked?.result ?? null);
      transaction.onabort = transaction.onerror = () => fail(transaction.error);
    });
  } catch (error) {
    console.warn('finished model pictures:', error);
    return null;
  }
}
/** Throws away the pictures of files that are no longer in the art folder. */
async function forgetModels(files) {
  const here = new Set(files.map(modelKey));
  const gone = (await keptModels('readonly', (store) => store.getAllKeys()) ?? []).filter((key) => !here.has(key));
  if (gone.length) await keptModels('readwrite', (store) => { for (const key of gone) store.delete(key); });
}
