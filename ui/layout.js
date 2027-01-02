'use strict';
// What each screen of the deck shows, and where: the player arranges it, with "Arrange the deck".
//
// A panel is there once, and moves in the page as a whole, so everything that writes readings finds it by id as
// before. A place in a column holds one panel, or several that share it as tabs. What a screen has room for is
// worked out from the heights in PANELS, never from what is in the panels now, so nothing moves when a value does.
//
// Uses $, element, icon, store, setText, setHidden, setData, toast and drawContracts from app.js, once it runs.

const deckLayout = (() => {
  ICONS.fight ??= '<path d="M5 4l10.5 10.5M19 4L8.5 14.5M13 17l4-4M7 13l4 4M6 20l3-3M18 20l-3-3"/>'; // Two swords, for the tab.
  // Where a panel has something to say: 'ship' in any seat of a ship, 'pilot' in all but a gunner's, 'any' everywhere.
  // `room`: the height it needs, in rem, to show everything (a module: a few lines, it scrolls). `short`: the height
  // of its short form, if it has one; `auto`: the deck may take that by itself where there is no room for the whole.
  // `narrow`: the width it needs for that, where it is not NARROWEST.
  // `tight`: under so many rem of width a line breaks, and it needs so much more height. `tall`: so much more in a tall window.
  // `least`: the width under which something is cut. Two panels stand beside each other only if both have theirs.
  // `share`: how much of the height left over a module takes, against 1 for the others.
  // `asks`: the question it answers, for the list of panels to add.
  // `opens`: the tab of the Contracts window that a module for hauling is about.
  const PANELS = {
    flight: { name: 'Flight', asks: 'How fast, how high, sinking?', on: 'pilot', room: 16.4, least: 16, short: 8 },
    fuel: { name: 'Fuel and boost', asks: 'How far can I go, how long boost?', on: 'pilot', room: 11.3, least: 11, tight: [[13.5, 3.3], [19, 1.2]] },
    pilot: { name: 'Pilot', asks: 'Am I well? In short.', on: 'pilot', room: 6.7, least: 11, tight: [[16.5, 3.4]] },
    ship: { name: 'Ship status', asks: 'Hull, shields, gear and doors', on: 'ship', room: 18.8, least: 15.5, tight: [[22, 0.9]] },
    mode: { name: 'Game mode', asks: 'Jump, guns or scan, and the assists', on: 'pilot', room: 12.2, least: 21, narrow: 21, tight: [[34, 1.9]], tall: 1.5, short: 7.4 },
    systems: { name: 'Ship systems', asks: 'What is broken, or off?', on: 'ship', room: 21, least: 15.5, tight: [[16.5, 2.8]], short: 11.6, shortLeast: 20, auto: true },
    weapons: { name: 'Weapons', asks: 'Are they ready? Decoys and noise', on: 'ship', room: 13.2, least: 14.5, tight: [[16, 1.1]], short: 6.8, auto: true },
    prospect: { name: 'Jump and scan', asks: 'When do I stop, and what is that signal?', on: 'pilot', room: 13.5, least: 14, tight: [[19, 2]], short: 9.8, auto: true, share: 2 },
    vitals: { name: 'Vitals', asks: 'Health, oxygen, hunger, thirst', on: 'any', room: 20.5, least: 14, narrow: 18.5, tight: [[18.5, 0.3]] },
    player: { name: 'Player', asks: 'My body, and what it carries of harm', on: 'any', room: 21.6, least: 14, tight: [[24.5, 1.3]] },
    surroundings: { name: 'Surroundings', asks: 'Air, temperature, radiation', on: 'any', room: 14.8, least: 15, tight: [[16.5, 3.3]] },
    hold: { name: 'Hold', asks: 'What is where in the ship?', on: 'any', room: 16, least: 17, opens: 'load', share: 3 },
    stage: { name: 'This stop', asks: 'What do I do at this stop?', on: 'any', room: 9.6, least: 14, opens: 'load' },
    next: { name: 'Coming stops', asks: 'What comes on and off after it?', on: 'any', room: 12, least: 16, opens: 'load', share: 2 },
    route: { name: 'Route', asks: 'Where to, and how far?', on: 'any', room: 9, least: 15, opens: 'route' },
    contracts: { name: 'Contracts', asks: 'What have I taken on?', on: 'any', room: 9.5, least: 16, opens: 'list' },
    where: { name: 'Deliveries', asks: 'Which cargo is for which place?', on: 'any', room: 10, least: 18, opens: 'load' },
  };
  const WORK = Object.keys(PANELS).filter((id) => PANELS[id].opens);
  // Sizes of a panel: all of it, words and pictures, grows or shrinks. It is a wish. A large panel gets what room there is.
  const SIZES = { small: 0.85, normal: 1, large: 1.2, largest: 1.5 };
  const DECK_SIZES = { small: 0.85, normal: 1, large: 1.15 }; // The whole deck, in every screen.
  const SIZE_WORDS = { small: 'Small', normal: 'Normal', large: 'Large', largest: 'Largest' };
  const NARROWEST = 16.5; // The width in rem that a panel needs: narrower, its lines break and it gets higher. A larger panel in the same column has less of them.
  const SMALLEST_TEXT = 10; // Pixels for 1rem, as in style.css: nothing is made smaller than that.
  const TABS_LARGE = ['list', 'route', 'load'];
  const SIDES = ['left', 'centre', 'right'];
  const SIDE_WORDS = { left: 'left', centre: 'middle', right: 'right' };
  // A screen is a context of the game, and in flight also the master mode. Stealth and vehicles without one count as SCM.
  const SCREENS = { OnFoot: 'On foot', Eva: 'EVA', NAV: 'Flight, NAV', SCM: 'Flight, SCM', Mining: 'Mining', Salvage: 'Salvage', Gunner: 'Gunner', Fight: 'Fight' };
  // Lines over the full width that a screen can do without. The game line is not here: its one switch is in Settings.
  const LINES = { mission: 'Mission line', buttons: 'Action buttons' };
  const walking = { left: [['vitals']], centre: [['player']], right: [['surroundings']] };
  const flying = { left: [['flight'], ['fuel'], ['pilot']], centre: [['ship'], ['mode']], right: [['systems'], ['weapons']] };
  const DELIVERED = { OnFoot: walking, Eva: walking, NAV: flying, SCM: flying, Mining: flying, Salvage: flying, Gunner: { left: [['vitals']], centre: [['ship']], right: [['systems'], ['weapons']] },
    // Few panels, large, and where they are in flight, so the eye finds them.
    Fight: { left: [['flight'], ['fuel']], centre: [['ship']], right: [['weapons'], ['systems']], sizes: { flight: 'large', fuel: 'large', ship: 'largest', weapons: 'large' }, short: ['systems'], away: ['mission'] } };
  // Ready-made: each sets only the screens it names. The others stay as they are.
  const READY = {
    'Mining and salvage: jump and scan in every seat but the gunner\'s': Object.fromEntries(['NAV', 'SCM', 'Mining', 'Salvage'].map((name) => [name, 'flight, fuel, pilot | ship, mode | prospect, weapons+systems'])),
    'Quiet cruise: no systems or weapons in NAV': { NAV: 'flight, fuel, pilot | ship, mode |' },
    'Hauling: hold, stops and contracts in NAV, on foot and in EVA': { NAV: 'flight, fuel, pilot | ship, mode | hold, stage+next', OnFoot: 'vitals, contracts | hold | stage, next', Eva: 'vitals, contracts | hold | stage, next' },
  };
  const offered = (id, screen) => PANELS[id].on === 'any' || !['OnFoot', 'Eva'].includes(screen) && (PANELS[id].on === 'ship' || screen !== 'Gunner');

  // ---- What is saved: only what the player changed, so a screen left alone gets what later versions bring.
  const KEY = 'layouts';
  // No delivered screen shows these. Arrange marks them "new" until the player has been there.
  const LATEST = ['prospect'];
  const fresh = () => ({ screens: {}, pins: {}, large: {}, known: Object.keys(PANELS).filter((id) => !LATEST.includes(id)), deck: 'normal', hinted: false });
  /** A layout as this version can draw it: known panels, each once. */
  function clean(raw) {
    const seen = new Set();
    const list = (value) => (Array.isArray(value) ? value : []);
    const good = (id) => typeof id === 'string' && Object.hasOwn(PANELS, id) && !seen.has(id) && Boolean(seen.add(id));
    const made = {};
    for (const side of SIDES) made[side] = list(raw?.[side]).map((place) => list(place).filter(good)).filter((place) => place.length);
    made.front = list(raw?.front).filter((id) => seen.has(id));
    made.without = list(raw?.without).filter((id) => Object.hasOwn(PANELS, id));
    // Places where all panels are shown, not tabs. Told by their panels, as places have no name.
    const open = list(raw?.all);
    made.all = SIDES.flatMap((side) => made[side]).filter((place) => place.length > 1 && place.every((id) => open.includes(id))).flat();
    // Panels that the player gave a place of their own where the deck had made tabs: it doesn't join them again.
    made.own = SIDES.flatMap((side) => made[side]).filter((place) => place.length === 1 && list(raw?.own).includes(place[0])).flat();
    made.short = list(raw?.short).filter((id) => seen.has(id) && PANELS[id].short);
    made.away = list(raw?.away).filter((id) => Object.hasOwn(LINES, id));
    made.sizes = Object.fromEntries(Object.entries(raw?.sizes && typeof raw.sizes === 'object' ? raw.sizes : {}).filter(([id, size]) => seen.has(id) && size !== 'normal' && Object.hasOwn(SIZES, size)));
    made.wide = seen.has(raw?.wide) ? raw.wide : null; // One panel at most goes over two columns.
    return made;
  }
  function read(text) {
    const made = fresh();
    try {
      const saved = JSON.parse(text);
      for (const screen of Object.keys(SCREENS)) if (SIDES.some((side) => Array.isArray(saved?.screens?.[screen]?.[side]))) {
        const layout = clean(saved.screens[screen]);
        if (SIDES.some((side) => layout[side].length)) made.screens[screen] = layout; // One with no panel this version knows is as delivered: never an empty deck.
      }
      for (const [id, side] of Object.entries(saved?.pins ?? {})) if (Object.hasOwn(PANELS, id) && SIDES.includes(side)) made.pins[id] = side;
      for (const [screen, id] of Object.entries(saved?.large ?? {})) if (Object.hasOwn(SCREENS, screen) && TABS_LARGE.includes(id)) made.large[screen] = id;
      if (Array.isArray(saved?.known)) made.known = saved.known.filter((id) => typeof id === 'string');
      if (Object.hasOwn(DECK_SIZES, saved?.deck)) made.deck = saved.deck;
      made.hinted = saved?.hinted === true;
    } catch { /* As delivered. */ }
    return made;
  }
  let state = fresh();
  const save = () => store(KEY, JSON.stringify(state));

  /** What a screen shows: the player's own or the delivered layout, and what is pinned to every screen. */
  function layoutOf(screen) {
    const made = clean(state.screens[screen] ?? DELIVERED[screen]);
    const there = new Set(SIDES.flatMap((side) => made[side].flat()));
    for (const [id, side] of Object.entries(state.pins)) {
      if (there.has(id) || made.without.includes(id) || !offered(id, screen)) continue;
      made[side].push([id]);
      made.front.push(id);
    }
    return made;
  }

  // ---- Room. Each place wants a height; if they are more than the column has, neighbours share a place, as tabs, but
  // only where the player made no choice. What the player chose stays, and if that is too much, the column scrolls.
  // `how` is how the panels are drawn: { short: [ids], z: { id: zoom }, w: { id: width of the column in rem }, all: [keys], own: [ids] },
  // `all` being the places that show all their panels, beside each other where the width is enough, else below each other.
  const GAP = 0.75;
  const TABS = 2.3; // The row of tabs of a shared place.
  const keyOf = (place) => place.join('+');
  const isAll = (place, how) => place.length > 1 && how.all.includes(keyOf(place));
  const leastOf = (id, how) => ((how.short.includes(id) && PANELS[id].shortLeast) || PANELS[id].least) * (how.z[id] ?? 1);
  const needs = (id, how, width = how.w?.[id] ?? 99) => { const z = how.z[id] ?? 1; return z * (how.short.includes(id) ? PANELS[id].short : PANELS[id].room + Math.max((PANELS[id].tight ?? []).find(([w]) => width / z < w)?.[1] ?? 0, (tall && PANELS[id].tall) || 0)); };
  /** The rows of a place that shows all its panels: as many beside each other as have their least width. */
  function rowsOf(place, how) {
    const rows = [];
    let left = 0;
    for (const id of place) {
      const least = leastOf(id, how);
      if (rows.length && least + GAP <= left) { rows.at(-1).push(id); left -= least + GAP; } else { rows.push([id]); left = (how.w?.[id] ?? 99) - least; }
    }
    return rows;
  }
  function rowHeight(row, how) {
    const sum = row.reduce((n, id) => n + leastOf(id, how), 0);
    const width = (how.w?.[row[0]] ?? 99) - (row.length - 1) * GAP;
    return Math.max(...row.map((id) => needs(id, how, (width * leastOf(id, how)) / sum)));
  }
  function roomOf(place, how) {
    if (!isAll(place, how)) return Math.max(...place.map((id) => needs(id, how))) + (place.length > 1 ? TABS : 0);
    const rows = rowsOf(place, how);
    return rows.reduce((sum, row) => sum + rowHeight(row, how), 0) + (rows.length - 1) * GAP;
  }
  const heightOf = (places, how) => places.reduce((sum, place) => sum + roomOf(place, how), 0) + Math.max(0, places.length - 1) * GAP;
  const SLACK = 0.05;
  const LESS = [0.95, 0.9, 0.85]; // How much smaller the deck may draw panels by itself.
  const isDelivered = (screen, side, layout) => state.deck === 'normal' && !layout.short.length && !layout.wide && !Object.keys(layout.sizes).length && JSON.stringify(layout[side]) === JSON.stringify(DELIVERED[screen][side]);
  /** Lays out one column in the height there is, with no panel larger than normal. Too little: a short form; then all a
   *  little smaller, those the player wants large last; then both. Only then panels share a place, with tabs, the first
   *  one in front: those about which the player made no choice. What still doesn't fit then scrolls. */
  function fit(places, room, how, wish, small) {
    const over = (list, forms) => heightOf(list, forms) > room + SLACK;
    if (!places.length || !over(places, how)) return { places, how };
    const ids = places.flat();
    const can = ids.filter((id) => PANELS[id].auto && !how.short.includes(id)).reverse();
    const shorter = (list, forms = how) => ({ ...forms, short: [...forms.short, ...list] });
    const smaller = (list, z, forms = how) => ({ ...forms, z: { ...forms.z, ...Object.fromEntries(list.filter((id) => (forms.z[id] ?? 1) > z).map((id) => [id, z])) } });
    const rest = ids.filter((id) => (wish[id] ?? 1) <= 1);
    const less = (rest.length < ids.length && rest.length ? [rest, ids] : [ids]).flatMap((list) => LESS.filter((z) => z >= small - 0.001).map((z) => [list, z]));
    const ones = can.map((id) => [id]);
    const ways = [how, ...ones.map((list) => shorter(list)), ...less.map(([list, z]) => smaller(list, z)), ...ones.flatMap((one) => less.map(([list, z]) => smaller(list, z, shorter(one)))), shorter(can), ...less.map(([list, z]) => smaller(list, z, shorter(can)))];
    const way = ways.find((forms) => !over(places, forms));
    if (way) return { places, how: way };
    // Of all ways to join those that may be, the one that leaves most panels in sight; of those, the one that joins
    // furthest down. None is enough: all of them share one place.
    const least = ways.at(-1);
    const free = places.flatMap((place, i) => (isAll(place, how) || (place.length === 1 && how.own.includes(place[0])) ? [] : [i]));
    const all = (1 << Math.max(0, free.length - 1)) - 1;
    const join = (joins) => {
      const made = places.map((place) => [...place]);
      let head = free[0];
      free.forEach((i, n) => { if (n && joins & 1 << (n - 1)) { made[head].push(...made[i]); made[i] = []; } else head = i; });
      return made.filter((place) => place.length);
    };
    let best = null;
    let seen = 0;
    for (let joins = 0; joins <= all; joins++) {
      const made = join(joins);
      const sight = made.reduce((n, place) => n + (isAll(place, least) ? place.length : 1), 0);
      if (sight >= seen && !over(made, least)) { best = made; seen = sight; }
    }
    best ??= join(all);
    // With the tabs there may be room again for normal sizes.
    return { places: best, how: ways.find((forms) => !over(best, forms)) ?? least };
  }
  /** Gives the panels the player wants larger what height is left. Too little: the others in the column go small, if that
   *  helps. Still too little: they grow less. It never hides a panel, or puts one behind a tab. */
  function enlarge(places, room, how, wish, small) {
    const ids = places.flat().filter((id) => (wish[id] ?? 1) > 1);
    if (!ids.length) return how;
    const grown = (forms, part) => ({ ...forms, z: { ...forms.z, ...Object.fromEntries(ids.map((id) => [id, 1 + (wish[id] - 1) * part])) } });
    const most = (forms) => { for (let part = 10; part > 0; part--) if (heightOf(places, grown(forms, part / 10)) <= room) return part / 10; return 0; };
    const plain = most(how);
    const given = (forms, part) => (part ? grown(forms, part) : forms);
    if (plain === 1 || small === 1) return given(how, plain);
    const rest = places.flat().filter((id) => !ids.includes(id) && !how.z[id]);
    const less = { ...how, z: { ...how.z, ...Object.fromEntries(rest.map((id) => [id, small])) } };
    const part = most(less);
    return part > plain ? grown(less, part) : given(how, plain);
  }
  const names = (ids) => ids.map((id) => PANELS[id].name).join(', ').replace(/, ([^,]*)$/, ' and $1');

  // ---- Drawing
  let screen = null; // The one shown now, a key of SCREENS, or null while the deck waits for the game.
  let context = 'Menu';
  let seatDrawn = 'Menu';
  const fight = { on: false, waits: false, red: false, taken: false, left: false, calmSince: 0, seated: false }; // The fight screen: watchFight.
  let flightMode = 'NAV'; // The last master mode seen, for the Flight screen held open while on foot.
  let editing = null; // { screen, chosen: panel id or null, undo: [texts], note }
  let drawnAs = ''; // What is drawn, to draw only changes.
  let drawnLarge = null;
  let drawnScreen = null;
  let deckRoom = 0; // The columns' height in rem, not counting the editor's own.
  let tall = false;
  let rootPx = 16;
  let deckWide = 86; // The columns' width in rem, all together.
  let squeezed = ''; // What lack of room did to the layout, in words.
  const nodes = Object.fromEntries(Object.keys(PANELS).map((id) => [id, document.querySelector(`[data-panel="${id}"]`)]));
  const node = (id) => nodes[id]; // Kept, as a panel is out of the page for a moment while it moves.
  const banner = document.getElementById('banner');
  const largeNow = () => (screen && !editing ? state.large[screen] ?? null : null);

  function measure() {
    const deck = $('deck');
    if (!deck.clientHeight || editing) return;
    rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize);
    deckRoom = deck.clientHeight / rootPx;
    deckWide = deck.clientWidth / rootPx;
    tall = matchMedia('(max-aspect-ratio: 11/10)').matches;
  }
  /** The panel at the front of a shared place. */
  const frontOf = (place, layout) => (editing && place.includes(editing.chosen) ? editing.chosen : layout.front.findLast((id) => place.includes(id)) ?? place[0]);

  /** Works out what a layout comes to in this window. Draws nothing, so it also tells what a change would do. */
  function work(layout) {
    const large = largeNow();
    const seat = (id) => offered(id, screen) && !(screen === 'Fight' && !editing && context === 'Gunner' && PANELS[id].on === 'pilot');
    const wanted = Object.fromEntries(SIDES.map((side) => [side, layout[side].map((place) => place.filter(seat)).filter((place) => place.length)]));
    const shownAll = SIDES.flatMap((side) => wanted[side]).filter((place) => place.length > 1 && place.every((id) => layout.all.includes(id))).map(keyOf);
    // A panel over two columns stands above the two; in a tall window the middle column has the full width already.
    const home = !large && SIDES.find((side) => wanted[side].some((place) => place.includes(layout.wide)));
    const wide = home && wanted[home].find((place) => place.includes(layout.wide));
    const total = deckRoom || 36;
    const small = Math.max(SIZES.small, Math.min(1, SMALLEST_TEXT / rootPx));
    const plan = (withWide) => {
      const lists = Object.fromEntries(SIDES.map((side) => [side, wanted[side].filter((place) => !withWide || place !== wide)]));
      if (withWide && tall) lists.centre.unshift(wide);
      const across = withWide && !tall;
      const pair = across ? (home === 'left' ? ['left', 'centre'] : ['centre', 'right']) : [];
      // How wide each column is, by the grid's own rules, and so how large its panels can be.
      const here = SIDES.filter((side) => lists[side].length || across || (editing && !tall));
      const parts = { left: 1, centre: here.length === 3 ? 1.35 : here.includes('left') !== here.includes('right') ? 2.35 : 1, right: 1 };
      const sum = here.reduce((n, side) => n + parts[side], 0);
      const width = (side) => (tall ? (side === 'centre' || !lists.left.length || !lists.right.length ? deckWide : deckWide / 2) : (deckWide * parts[side]) / sum);
      const wides = Object.fromEntries(SIDES.flatMap((side) => lists[side].flat().map((id) => [id, width(side)])));
      if (across) for (const id of wide) wides[id] = width(pair[0]) + width(pair[1]);
      const wishOf = (id) => {
        const z = SIZES[layout.sizes[id]] ?? 1;
        return z > 1 ? Math.max(1, Math.min(z, wides[id] / (PANELS[id].narrow ?? NARROWEST))) : z < 1 ? small : 1;
      };
      const wish = Object.fromEntries(Object.keys(wides).map((id) => [id, wishOf(id)]));
      let how = { short: layout.short, all: shownAll, own: layout.own, w: wides, z: Object.fromEntries(Object.entries(wish).filter(([, z]) => z < 1)) };
      const made = {};
      const auto = []; // Tabs that the deck made, for lack of room.
      let fits = true;
      let room = total;
      const wideRoom = across ? roomOf(wide, how) : 0;
      const rooms = {};
      // Tall windows have the middle column on top and the others below it, so they share the height.
      for (const side of tall ? ['centre', 'left', 'right'] : SIDES) {
        if (tall && side === 'centre') {
          const below = Math.max(heightOf(lists.left, how), heightOf(lists.right, how));
          rooms.centre = below ? total - Math.min(total / 2, below) - GAP : total;
        } else rooms[side] = pair.includes(side) ? total - wideRoom - GAP : room;
        if (isDelivered(screen, side, layout)) made[side] = lists[side];
        else {
          const laid = fit(lists[side], rooms[side], how, wish, small);
          made[side] = laid.places;
          how = laid.how;
          auto.push(...laid.places.filter((place) => place.length > 1 && !lists[side].some((list) => keyOf(list) === keyOf(place))).map(keyOf));
          if ((!across || pair.includes(side)) && heightOf(laid.places, how) > rooms[side] + SLACK) fits = false;
        }
        if (tall && side === 'centre') room = total - (large ? total * 0.5 : lists.centre.length ? Math.max(heightOf(made.centre, how), total * 0.5) : 0) - GAP;
      }
      // What is left over goes to the panels that are wanted larger: the wide one first.
      let below = across ? Math.max(0, ...pair.map((side) => heightOf(made[side], how))) : 0;
      if (across) {
        how = enlarge([wide], total - (below ? below + GAP : 0), how, wish, 1);
        for (const side of pair) rooms[side] = total - roomOf(wide, how) - GAP;
      } else if (tall && lists.centre.length) rooms.centre = total - Math.max(0, heightOf(made.left, how), heightOf(made.right, how)) - GAP;
      for (const side of tall ? ['centre', 'left', 'right'] : SIDES) {
        if (tall && side !== 'centre') rooms[side] = total - (large ? total * 0.5 : made.centre.length ? heightOf(made.centre, how) : 0) - GAP;
        how = enlarge(made[side], rooms[side], how, wish, small);
      }
      below = across ? Math.max(0, ...pair.map((side) => heightOf(made[side], how))) : 0;
      // What the player chose can be more than there is room for. Then the column scrolls. In a tall window the upper and
      // the lower part each have half of the height, or what the other one leaves.
      let top = null;
      if (tall && large) rooms.left = rooms.right = total * 0.5 - GAP;
      else if (tall && made.centre.length && (made.left.length || made.right.length)) {
        const [upper, lower, room] = [heightOf(made.centre, how), Math.max(heightOf(made.left, how), heightOf(made.right, how)), total - GAP];
        top = upper + lower <= room || upper <= room / 2 ? upper : Math.max(room - lower, room / 2);
        Object.assign(rooms, { centre: Math.max(top, room - lower), left: room - top, right: room - top });
      } else if (tall) Object.assign(rooms, { left: total, centre: total, right: total });
      const over = Object.fromEntries(SIDES.map((side) => [side, large && side !== 'left' && !(tall && side === 'right') ? 0 : Math.max(0, heightOf(made[side], how) - rooms[side])]));
      const scrolls = SIDES.filter((side) => over[side] > (isDelivered(screen, side, layout) ? 1 : SLACK));
      const rows = !scrolls.length || across ? '' : !tall ? 'minmax(0, 1fr)' : large ? 'minmax(0, 1fr) minmax(0, 1fr)' : top === null ? 'minmax(0, 1fr)' : `minmax(0, ${top.toFixed(2)}fr) minmax(0, ${(total - GAP - top).toFixed(2)}fr)`;
      return { made, how, auto, fits, across, pair, below, scrolls, rows, over: scrolls.reduce((n, side) => n + over[side], 0) };
    };
    let laid = plan(Boolean(wide));
    const words = [];
    if (wide && !laid.fits) { laid = plan(false); words.push('No room over two columns.'); }
    const { made, how, auto, across, scrolls } = laid;
    const all = Object.keys(how.w);
    const shortened = how.short.filter((id) => !layout.short.includes(id));
    const less = all.filter((id) => (how.z[id] ?? 1) < Math.min(1, Math.max(small, SIZES[layout.sizes[id]] ?? 1)) - 0.01);
    const cut = Object.entries(layout.sizes).filter(([id, size]) => SIZES[size] > 1 && offered(id, screen) && (how.z[id] ?? 1) < SIZES[size] - 0.01).map(([id]) => id);
    // Short, and only the first of them: it stands behind what the player just did, and the screen itself shows the rest.
    if (scrolls.length) words.push(scrolls.length > 1 ? `${scrolls.length > 2 ? 'All' : 'Two'} columns scroll.` : `The ${SIDE_WORDS[scrolls[0]]} column scrolls.`);
    if (auto.length) words.push('Some panels are tabs.');
    else if (shortened.length || less.length) words.push('Some panels are smaller.');
    if (cut.length) words.push('No room for larger.');
    const text = words[0] ?? '';
    const places = [...SIDES.flatMap((side) => made[side]), ...(across ? [wide] : [])];
    const hidden = auto.reduce((n, key) => n + key.split('+').length - 1, 0); // Behind tabs that the deck made.
    return { ...laid, large, wide, total, wanted, text, less, places, hidden };
  }
  const drawnCalls = []; // Panels that draw themselves hear when the screen was drawn: they may be seen now.
  /** Draws the screen. One of the player's that can't be drawn, whatever the reason, gives way to the delivered one. */
  function draw(force = false) {
    if (!screen) return;
    try { drawScreen(force); } catch (error) {
      if (!state.screens[screen] && !Object.keys(state.pins).length) throw error;
      console.error('This layout could not be drawn:', error);
      delete state.screens[screen];
      state.pins = {};
      drawnAs = '';
      drawScreen(true);
    }
    for (const tell of drawnCalls) tell();
  }
  function drawScreen(force) {
    const layout = layoutOf(screen);
    const { made: there, how, auto, across, pair, below, large, wide, total, text, scrolls, rows } = work(layout);
    squeezed = text;
    // Another width can also change which panels stand beside each other, and how high they are.
    const shape = SIDES.flatMap((side) => there[side]).map((place) => [isAll(place, how) ? rowsOf(place, how) : 0, isAll(place, how) || scrolls.length ? Math.round(roomOf(place, how) * 10) : 0]);
    const key = JSON.stringify([screen, there, shape, across && [wide, Math.round(total * 10)], how.short, how.z, how.all, auto, scrolls, rows, layout.front, layout.away, large, editing && [editing.chosen, editing.screen], tall]);
    if (key === drawnAs && !force) return;
    const was = shownPanels();
    drawnAs = key;
    const focused = document.activeElement?.closest?.('#deck') ? document.activeElement : null;

    const used = new Set();
    const stood = drawnScreen === screen ? SIDES.map((side) => $(`column-${side}`).scrollTop) : [0, 0, 0];
    drawnScreen = screen;
    for (const side of SIDES) {
      const column = $(`column-${side}`);
      const over = scrolls.includes(side);
      column.replaceChildren(...there[side].map((place) => makePlace(place, layout, used, how, auto)));
      column.hidden = !there[side].length && !editing;
      column.classList.toggle('vacant', !there[side].length);
      // Something in each column takes the height that is left.
      const grows = there[side].some((place) => place.some((id) => PANELS[id].opens || node(id).classList.contains('grow')));
      for (const child of column.children) child.classList.toggle('fill', !grows && !over && child === column.lastElementChild);
      column.classList.toggle('scrolls', over && !editing);
      if (editing) column.append(makeFoot(side, there[side].filter((place) => auto.includes(keyOf(place))), over));
      else if (over) column.append(makeMore(side));
    }
    $('column-wide').replaceChildren(...(across ? [makePlace(wide, layout, used, how, auto)] : []));
    $('column-wide').hidden = !across;
    $('column-wide').firstElementChild?.classList.add('fill');
    for (const id of Object.keys(PANELS)) {
      setData(node(id), 'form', how.short.includes(id) ? 'short' : '');
      const z = how.z[id] ?? 1;
      node(id).style.zoom = z === 1 ? '' : z;
      node(id).style.setProperty('--zoom', z);
    }
    if (large) {
      for (const tab of $('contracts-tabs').children) {
        const on = tab.id === `tab-${large}`;
        tab.setAttribute('aria-selected', String(on));
        tab.tabIndex = on ? 0 : -1;
        $(tab.getAttribute('aria-controls')).hidden = !on;
      }
    }
    setHidden($('large'), !large);
    for (const id of Object.keys(PANELS)) if (!used.has(id)) { release(node(id)); $('panels').append(node(id)); }
    const main = $('deck');
    setData(main, 'large', large ? 'on' : '');
    spread(main, { across, pair, there, below, total, tallest: across && roomOf(wide, { ...how, z: {} }) });
    if (!across) main.style.gridTemplateRows = editing ? '' : rows;
    setData(main, 'columns', editing ? 'left centre right' : SIDES.filter((side) => there[side].length).join(' '));
    setData(document.body, 'away', editing ? '' : layout.away.join(' '));
    placeBanner(large);
    SIDES.forEach((side, i) => { $(`column-${side}`).scrollTop = stood[i]; });
    lookBelow();
    if (editing) drawEditor(layout);
    if (focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
    if (WORK.some((id) => was.includes(id) !== shownPanels().includes(id)) || drawnLarge !== large) { drawnLarge = large; drawContracts(); }
  }
  /** The grid for a panel over two columns: it stands above the two, beside the third. */
  function spread(main, { across, pair, there, below, total, tallest }) {
    const style = main.style;
    if (!across) { style.gridTemplate = ''; for (const side of [...SIDES, 'wide']) $(`column-${side}`).style.gridArea = ''; return; }
    const other = SIDES.find((side) => !pair.includes(side));
    const has = (side) => editing || there[side].length;
    const under = pair.filter(has);
    const cells = under.length === 2 ? under : under.length ? [under[0], under[0]] : ['wide', 'wide'];
    const row = (two) => `"${(!has(other) ? two : other === 'left' ? [other, ...two] : [...two, other]).join(' ')}"`;
    // The height left over: most of it for the wide one, as that is the one wanted large.
    const spare = Math.max(0, total - GAP - below - tallest);
    const low = below + spare * 0.25;
    const widths = SIDES.filter((side) => side !== other || has(other)).map((side) => (side === 'centre' ? '1.35fr' : '1fr')).join(' ');
    style.gridTemplate = `${row(['wide', 'wide'])} minmax(0, ${(total - GAP - low).toFixed(2)}fr) ${under.length ? `${row(cells)} minmax(0, ${low.toFixed(2)}fr) ` : ''}/ ${widths}`;
    for (const side of [...SIDES, 'wide']) $(`column-${side}`).style.gridArea = side;
  }
  /** Takes off what a shared place put on a panel. */
  function release(panel) {
    panel.inert = false;
    panel.classList.remove('behind', 'fill');
    panel.querySelector(':scope > .handles')?.remove();
    panel.querySelector(':scope > .panel-tools')?.remove();
  }
  function makePlace(place, layout, used, how, auto) {
    for (const id of place) { used.add(id); release(node(id)); }
    if (place.length === 1) {
      const panel = node(place[0]);
      panel.style.setProperty('--room', `${PANELS[place[0]].room}rem`);
      panel.style.setProperty('--share', PANELS[place[0]].share ?? 1);
      panel.style.setProperty('--need', `${(needs(place[0], how) / (how.z[place[0]] ?? 1)).toFixed(2)}rem`);
      if (PANELS[place[0]].opens && !editing) addEnlarge(panel, place[0]);
      if (editing) panel.append(makeHandles(place));
      return panel;
    }
    if (isAll(place, how)) return makeOpen(place, layout, how);
    // Shared: a frame with tabs. The panels behind keep their size there, so that the place keeps its height.
    const frame = document.createElement('div');
    frame.className = 'shared panel-frame';
    // Not only as high as what is in the panels: one with a share has no height of its own, and would get what the others leave it.
    frame.classList.toggle('grow', place.some((id) => PANELS[id].opens || PANELS[id].share || node(id).classList.contains('grow')));
    frame.style.setProperty('--room', `${roomOf(place, how)}rem`);
    frame.style.setProperty('--share', Math.max(...place.map((id) => PANELS[id].share ?? 1)));
    const front = frontOf(place, layout);
    const row = element('div', frame);
    row.className = 'shared-head';
    const tabs = element('div', row);
    tabs.className = 'shared-tabs';
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Panels that share this place');
    for (const id of place) {
      const tab = element('button', tabs);
      tab.type = 'button';
      tab.dataset.tab = id;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(id === front));
      tab.tabIndex = id === front ? 0 : -1;
      element('span', tab, PANELS[id].name);
      tab.addEventListener('click', () => toFront(id, place));
    }
    tabs.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      toFront(place[(place.indexOf(frontOf(place, layoutOf(screen))) + step + place.length) % place.length], place);
      document.querySelector('.shared-tabs [aria-selected="true"]:focus, #deck')?.focus?.();
    });
    if (PANELS[front].opens && !editing) addEnlarge(row, front);
    for (const id of place) {
      const panel = node(id);
      panel.classList.toggle('behind', id !== front);
      panel.inert = id !== front;
      frame.append(panel);
    }
    // The rows of handles there, each at least 9.5rem wide as in layout.css.
    frame.style.setProperty('--grips', Math.ceil(place.length / Math.max(1, Math.floor(((how.w[place[0]] ?? 25) - 2.7) / 9.75))));
    if (editing) frame.append(makeTabHandles(place, front, auto.includes(keyOf(place))));
    return frame;
  }
  /** A place that shows all its panels: rows of them, as many beside each other as there is width for. */
  function makeOpen(place, layout, how) {
    const box = document.createElement('div');
    box.className = 'open';
    box.classList.toggle('grow', place.some((id) => PANELS[id].opens || node(id).classList.contains('grow')));
    box.style.setProperty('--room', `${roomOf(place, how)}rem`);
    box.style.setProperty('--share', Math.max(...place.map((id) => PANELS[id].share ?? 1)));
    if (editing) box.append(makeChoice(place, true, false));
    for (const row of rowsOf(place, how)) {
      const line = element('div', box);
      line.className = 'open-row';
      line.style.gridTemplateColumns = row.map((id) => `minmax(0, ${leastOf(id, how).toFixed(2)}fr)`).join(' ');
      line.style.flex = editing ? `${rowHeight(row, how).toFixed(2)} 1 0` : `1 1 ${rowHeight(row, how).toFixed(2)}rem`;
      for (const id of row) {
        const panel = node(id);
        if (PANELS[id].opens && !editing) addEnlarge(panel, id);
        if (editing) panel.append(makeHandles([id]));
        line.append(panel);
      }
    }
    return box;
  }
  /** Brings a panel to the front of its shared place, and remembers it for this screen. */
  function toFront(id, place) {
    const layout = layoutOf(screen);
    layout.front = [...layout.front.filter((x) => !place.includes(x)), id];
    state.screens[screen] = layout;
    save();
    draw();
    document.querySelector(`[data-tab="${id}"]`)?.focus({ preventScroll: true });
  }
  function addEnlarge(parent, id) {
    const tools = element('div', parent);
    tools.className = 'panel-tools';
    const button = element('button', tools);
    button.type = 'button';
    button.append(icon('enlarge'));
    button.title = `${PANELS[id].name}: open the Contracts window, with all details and settings`;
    button.setAttribute('aria-label', button.title);
    button.addEventListener('click', () => openLarge(PANELS[id].opens));
  }
  /** The line with alerts sits in the title row of whatever is at the top of the middle, or of the large view. */
  function placeBanner(large) {
    const top = large ? $('large') : ['wide', 'centre', 'left', 'right'].map((side) => $(`column-${side}`).querySelector(':scope > :is(.panel, .shared, .open)')).find(Boolean);
    if (!top) { $('deck').append(banner); setData(banner, 'spot', ''); return; }
    for (const old of document.querySelectorAll('.tells')) old.classList.remove('tells');
    // In a column that scrolls it stays at the top of what is in sight.
    const column = top.closest('.column.scrolls');
    let on = top;
    if (column) { on = document.createElement('div'); on.className = 'hang'; column.prepend(on); }
    on.classList.add('tells');
    setData(banner, 'spot', top.classList.contains('open') ? 'open' : large || top.classList.contains('shared') ? 'side' : PANELS[top.dataset.panel]?.opens ? 'side' : '');
    if (column) setData(banner, 'spot', 'hang');
    if (large) $('large').querySelector('.large-head').after(banner);
    else if (top.matches('.window') && !column) top.querySelector('h2').after(banner);
    else on.append(banner);
  }
  const inFront = (id) => { const panel = node(id); return !panel.closest('#panels, [hidden]') && !panel.classList.contains('behind') && !($('deck').dataset.large === 'on' && panel.closest(tall ? '#column-centre' : '#column-centre, #column-right')); };
  function shownPanels() {
    const list = screen ? Object.keys(PANELS).filter(inFront) : [];
    return list;
  }

  // ---- A column that scrolls. It names what is out of sight, and an alert there is told as one behind a tab.
  const outOfSight = new Set();
  function makeMore(side) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'more';
    button.addEventListener('click', () => {
      const column = $(`column-${side}`);
      const { below } = seenIn(column);
      if (!below.length) { column.scrollTop = 0; return; }
      // The first panel that isn't wholly in sight comes to the top; one that is higher than the column, by a page.
      const [first] = below;
      const by = node(first).getBoundingClientRect().top - column.getBoundingClientRect().top;
      column.scrollTop += by > 8 ? by : (column.clientHeight - button.offsetHeight) * 0.8;
    });
    return button;
  }
  /** The panels of a column that are not wholly in sight. */
  function seenIn(column) {
    const area = column.getBoundingClientRect();
    const end = column.querySelector(':scope > .more')?.getBoundingClientRect().top ?? area.bottom;
    const above = [];
    const below = [];
    for (const panel of column.querySelectorAll('[data-panel]:not(.behind)')) {
      const r = panel.getBoundingClientRect();
      if (!r.height) continue;
      if (r.bottom > end + 3) below.push(panel.dataset.panel); else if (r.top < area.top - 3) above.push(panel.dataset.panel);
    }
    return { above, below };
  }
  function lookBelow() {
    outOfSight.clear();
    for (const column of document.querySelectorAll('.column.scrolls')) {
      const { above, below } = seenIn(column);
      for (const id of [...above, ...below]) outOfSight.add(id);
      const button = column.querySelector(':scope > .more');
      const words = below.length ? `↓ ${names(below)}` : `↑ ${names(above)}`;
      setText(button, words);
      const label = below.length ? `More below: ${names(below)}` : `Back to the top: ${names(above)}`;
      if (button.title !== label) { button.title = label; button.setAttribute('aria-label', label); }
    }
  }

  // ---- The modules for hauling. Each answers one question. They all follow the stage that the load master shows
  // (loadStop in app.js): stepping on in one of them moves the others and the Contracts window with them.
  // The load plan is built as for the window, in #load-view; the hold and the stage's lines come from there.
  const NONE = 'No cargo contracts yet. Those you take in the game are planned here.';
  function drawModules(route, stowage) {
    if (!screen) return;
    const shown = WORK.filter(inFront);
    if (!shown.length) return;
    // Not while the player types an amount in one of them: as keepFocus in app.js.
    if (shown.some((id) => stillEntering($(`module-${id}`)))) { heldDraws.set($('module-stage'), () => { heldDraws.delete($('module-stage')); drawRoute(); }); heldTimer ??= setTimeout(drawHeld, 500); return; }
    const from = document.activeElement?.closest?.('.module-body');
    const key = from && document.activeElement.dataset.focus;
    const look = $('load-view');
    const items = [...look.querySelectorAll('.split > ol > li')];
    // The stops ahead: as the load master has them (with a loading that is going on), else as the route does.
    const plan = route?.plan?.stops ?? [];
    const stops = items.length ? items.map((item) => ({ name: item.querySelector('.stop').firstChild.textContent, now: Boolean(item.querySelector('.stop .now')), label: item.querySelector('.n').textContent,
      acts: [...item.querySelectorAll('.do')].map((row) => ({ what: row.firstChild.textContent.replace(/ \d+$/, ''), tag: row.querySelector('.letter') })) }))
      : plan.map((stop, i) => ({ name: stopPlace(route, stop).name, label: String(i + 1), acts: stopActions(route, stop).map((act) => ({ what: act.what, tag: act.contract.c.letter && drawLetter(document.createElement('span'), act.contract.c, act.tag ?? act.contract.c.letter) })) }));
    const at = Math.max(0, Math.min(items.length ? items.findIndex((item) => item.classList.contains('next')) : loadStop.at, stops.length - 1));
    const go = (i) => { loadStop = { ...loadStop, at: i, loaded: false }; drawRoute(); };
    // Without the words of a button in it: there is none here to press.
    const wordsOf = (p) => [...p.childNodes].filter((n) => n.nodeName !== 'BUTTON').map((n) => n.textContent).join('').trim();
    const why = (stops.length ? '' : [...look.querySelectorAll(':scope > p')].map(wordsOf).find(Boolean)) || (listedContracts().some(([, c]) => !c.ended && isCargoContract(c)) ? 'There is no route yet: open the Contracts window to see why.' : NONE);
    const parts = { route, stowage, look, items, plan, stops, at, go, why };
    for (const id of shown) {
      const body = $(`module-${id}`);
      body.replaceChildren();
      setText($(`note-${id}`), '');
      MODULES[id](body, parts);
    }
    if (from && !from.contains(document.activeElement)) [...from.querySelectorAll('[data-focus]')].find((x) => x.dataset.focus === key)?.focus({ preventScroll: true });
  }
  const empty = (body, text) => { element('p', body, text).className = 'nothing'; };
  /** A list of stops, each of which shows its stage when pressed. `rest` fills a row. */
  function stopList(body, { stops, at, go }, rest) {
    const list = element('ol', body);
    list.className = 'stops';
    stops.forEach((stop, i) => {
      const item = element('li', list);
      const button = element('button', item);
      button.type = 'button';
      button.dataset.focus = `stage ${i}`;
      if (i === at) button.setAttribute('aria-current', 'step');
      const n = element('span', button, stop.label);
      n.className = 'n';
      const name = element('b', button, stop.name);
      name.className = 'name';
      rest(button, stop, i);
      button.addEventListener('click', () => go(i));
    });
    // Only the list of stops is scrolled. scrollIntoView would take the whole column along.
    const here = list.querySelector('[aria-current]')?.getBoundingClientRect();
    const view = body.getBoundingClientRect();
    if (here && here.bottom > view.bottom) body.scrollTop += here.bottom - view.bottom; else if (here && here.top < view.top) body.scrollTop -= view.top - here.top;
  }
  const MODULES = {
    // What is in the ship, and where does it stand at this stage?
    hold(body, { look, stops, why, at }) {
      body.className = 'module-body load-look';
      if (largeNow() === 'load') { empty(body, 'The Contracts window shows the hold now.'); return; }
      const view = look.querySelector('.view');
      if (!view) { empty(body, why); return; }
      const walk = view.querySelector('.walk');
      const [back, count, next] = walk.children;
      setText($('note-hold'), count.textContent.replace('Cargo step', 'step'));
      count.textContent = view.querySelector('h3').textContent;
      for (const [button, sign, label] of [[back, '‹', 'Previous cargo step'], [next, '›', 'Next cargo step']]) { button.textContent = sign; button.setAttribute('aria-label', label); }
      body.append(view);
    },
    // What do I do here, and where does it go?
    stage(body, { look, items, stops, at, go, route, why }) {
      body.className = 'module-body load-look';
      if (!stops.length) { empty(body, why); return; }
      const head = element('p', body);
      head.className = 'stage-name';
      element('b', head, stops[at].name);
      element('small', head, `stop ${at + 1} of ${stops.length}`);
      if (stops[at].now) element('span', head, 'Loading now').className = 'now';
      if (at > 0) {
        const back = element('button', head, 'Back to now');
        back.type = 'button';
        back.dataset.focus = 'stage now';
        back.addEventListener('click', () => go(0));
      }
      const lines = element('ul', body);
      if (items.length) {
        // The window keeps its own lines while it is open, so there it is a copy, without controls.
        const open = largeNow() === 'load';
        for (const row of items[at].querySelectorAll('.do, .stow')) {
          const line = element('li', lines);
          line.append(open ? row.cloneNode(true) : row);
          if (open) for (const control of line.querySelectorAll('input, button')) control.remove();
        }
      } else for (const act of stopActions(route, route.plan.stops[at])) {
        const row = element('div', element('li', lines));
        row.className = 'do';
        drawCargo(row, act);
      }
      const trouble = [...look.querySelectorAll(':scope > .warning')].map((p) => p.textContent);
      if (trouble.length) element('p', body, trouble[0]).className = 'trouble';
    },
    // What comes on board and off at the stops ahead?
    next(body, parts) {
      if (!parts.stops.length) { empty(body, parts.why); return; }
      const same = parts.plan.length === parts.stops.length;
      stopList(body, parts, (row, stop, i) => {
        const cargo = element('span', row);
        cargo.className = 'cargo-tags';
        for (const what of new Set(stop.acts.map((act) => act.what))) {
          const group = element('span', cargo, `${what} `);
          for (const act of stop.acts.filter((x) => x.what === what)) if (act.tag) group.append(act.tag.cloneNode(true));
        }
        if (same) element('span', row, parts.plan[i].held ? `${whole(parts.plan[i].held)} SCU after` : 'empty after').className = 'far';
      });
    },
    // Where to, and how far?
    route(body, parts) {
      const { route, plan } = parts;
      if (!plan.length) { empty(body, parts.why); return; }
      setText($('note-route'), `${gigametres(route.plan.metres)}, ${plural(plan.length, 'stop')}`);
      const now = parts.stops[parts.at]?.name;
      const stops = plan.map((stop, i) => ({ name: stopPlace(route, stop).name, label: String(i + 1), leg: stop.leg }));
      const first = parts.stops.length - plan.length; // A loading that is going on comes before the first stop.
      stopList(body, { stops, at: Math.max(0, first > 0 ? parts.at - first : stops.findIndex((s, i) => i === parts.at && s.name === now)), go: (i) => parts.go(i + Math.max(0, first)) }, (row, stop) => {
        element('span', row, stop.leg === null ? 'start' : stop.leg === 0 ? 'here' : gigametres(stop.leg)).className = 'far';
      });
    },
    // What have I taken on, and how far is it?
    contracts(body) {
      const listed = listedContracts().filter(([, c]) => !c.ended);
      if (!listed.length) { empty(body, 'No contracts yet. Those you take in the game are listed here.'); return; }
      setText($('note-contracts'), `${listed.length} active`);
      const list = element('ul', body);
      list.className = 'taken';
      for (const [id, c] of listed) {
        const stops = stopsOf(c);
        const { way, amount, progress, level } = contractSummary(c, cargoOf(id, c), stops, partsOf(c));
        const button = element('button', element('li', list));
        button.type = 'button';
        button.dataset.focus = `contract ${id}`;
        const name = element('b', button);
        name.className = 'name';
        drawLetter(name, c);
        name.append(way ? way.filter(Boolean).join(' → ') : c.title || 'Contract');
        element('span', button, amount ? amount.filter(Boolean).join(' ') : '').className = 'much';
        const done = element('span', button, progress ?? '');
        done.className = 'far';
        setData(done, 'level', level);
        button.addEventListener('click', () => { openContracts.add(id); openLarge('list'); });
      }
    },
    // Which cargo is for which place?
    where(body, { look, why }) {
      const table = look.querySelector('.deliveries table');
      if (!table) { empty(body, why); return; }
      body.className = 'module-body load-look';
      const box = element('div', body);
      box.className = 'deliveries';
      box.append(table.cloneNode(true));
    },
  };

  // ---- Alerts of what is not in sight. Critical readings have their own words in the banner, wherever they are.
  // The ship's alert lights and the jump's come up here as long as they are on; a warning light in a list of
  // systems, which the player may have put away on purpose, for UNSEEN_MS when it comes on. A tab keeps a mark.
  const UNSEEN_MS = 10000;
  const unseen = new Map(); // panel id -> when its warning came on
  let toldAt = -Infinity;
  let lastWaiting = true; // As the last frame said.
  function tellUnseen(waiting) {
    const now = performance.now();
    lastWaiting = waiting;
    if (now - toldAt < 250) return;
    toldAt = now;
    const words = [];
    let level = '';
    const worse = (l) => { if (['', 'warning', 'serious', 'danger', 'critical'].indexOf(l) > ['', 'warning', 'serious', 'danger', 'critical'].indexOf(level)) level = l; };
    lookBelow();
    const lights = {};
    for (const id of waiting || !screen ? [] : Object.keys(PANELS)) {
      if (!offered(id, screen) || PANELS[id].opens) continue;
      const panel = node(id);
      const seen = inFront(id) && !outOfSight.has(id);
      const lit = id === 'prospect' ? panel.dataset.sayLevel ?? '' : panel.classList.contains('empty') ? '' : ['danger', 'critical', 'serious'].find((l) => panel.querySelector(`[data-level="${l}"]:not([hidden], #banner *)`)) ?? '';
      const tab = document.querySelector(`[data-tab="${id}"]`);
      if (tab) {
        setData(tab, 'lit', seen ? '' : lit);
        const tip = !seen && lit ? `${PANELS[id].name}: a warning is on` : '';
        if (tab.title !== tip) tab.title = tip;
      }
      if (!seen && lit) lights[id] = lit;
      if (seen || !lit) unseen.delete(id);
      else if (!unseen.has(id)) unseen.set(id, now);
      if (seen) continue;
      if (id === 'ship') {
        for (const item of $('alerts').children) if (!item.hidden) { words.push(item.textContent); worse(item.dataset.level); }
      } else if (id === 'prospect') {
        if (lit) { words.push(panel.dataset.say); worse(lit); }
      } else if (id === 'mode') {
        if (!$('qt-alert').hidden) { words.push($('qt-alert').textContent); worse($('qt-alert').dataset.level); }
      } else if (id === 'systems' && lit && now - unseen.get(id) < UNSEEN_MS) {
        words.push(...[...$('systems').querySelectorAll('[data-level="serious"] span:first-of-type')].map((x) => `${x.textContent}: warning`));
        worse('serious');
      }
    }
    for (const button of document.querySelectorAll('.column > .more')) {
      const lit = [...button.parentElement.querySelectorAll('[data-panel]')].map((panel) => lights[panel.dataset.panel]);
      setData(button, 'lit', ['critical', 'danger', 'serious'].find((l) => lit.includes(l)) ?? '');
    }
    setHidden($('unseen'), !words.length);
    setText($('unseen'), words.join(', '));
    setData($('unseen'), 'level', level);
    if ($('unseen').title !== words.join(', ')) $('unseen').title = words.join(', ');
  }

  // ---- The Contracts window: no longer over the deck, but in place of the middle and right column. The left one stays.
  function openLarge(id = 'list') {
    if (!screen || editing) return;
    const was = state.large[screen];
    state.large[screen] = id;
    save();
    draw();
    if (!was) $('contracts-tabs').querySelector('[aria-selected="true"]').focus();
  }
  function closeLarge() {
    if (!screen || !state.large[screen]) return;
    delete state.large[screen];
    save();
    draw();
    $('contracts').focus();
  }

  // ---- The fight screen: the player's own panels for a fight. Red alert opens it, and only the player closes it.
  // It changes at most once for each alert, and never while the player arranges the deck. Nothing is sent to the game.
  const CALM_MS = 15000; // After the player left it, an alert opens it again only once there was none for this long.
  /** Called with every frame. `red`: the deck's red alert is on. `context`: where the player is, settled. */
  function watchFight({ red, auto, context: at, died }) {
    const now = performance.now();
    const seated = !['OnFoot', 'Eva', 'Menu'].includes(at);
    if (red && !fight.red) fight.taken = false;
    if (red) fight.calmSince = null; else fight.calmSince ??= now;
    if (fight.left && fight.calmSince !== null && now - fight.calmSince >= CALM_MS) fight.left = false;
    if (fight.on) {
      if (died || at === 'Menu') fight.on = fight.waits = false;
      else if (fight.seated && !seated) { if (red) fight.waits = true; else fight.on = false; } // Got out of the ship.
      else if (fight.waits && (seated || !red)) { fight.waits = false; fight.on = seated; }
    } else if (red && auto && seated && !died && !fight.taken && !fight.left && !editing) startFight();
    if (red && fight.on) fight.taken = true;
    fight.red = red;
    fight.seated = seated;
  }
  function startFight() {
    fight.on = true;
    fight.waits = false;
    delete state.large.Fight; // A Contracts window left open there must not hide the shields in the next one.
    tellScreenReader('Fight screen');
  }
  /** By hand, from the tabs. It works anywhere, as the other tabs do. */
  function enterFight() {
    if (fight.on || !screen || editing) return;
    startFight();
    showContext();
    $('fight-leave').focus({ preventScroll: true });
  }
  function leaveFight() {
    Object.assign(fight, { on: false, waits: false, left: true, taken: true, calmSince: fight.red ? null : performance.now() });
    showContext();
    $('contexts').querySelector('[aria-current]')?.focus({ preventScroll: true });
  }
  function drawFightBar() {
    const on = fight.on && !editing;
    setHidden($('fight-bar'), !on);
    setHidden($('contexts'), on);
    setData($('fight-bar'), 'state', fight.red ? 'red' : '');
    setText($('fight-words'), fight.waits ? 'Red alert. Fight screen: back in your ship' : fight.red ? 'Red alert' : fight.taken ? 'Alert over. Fight screen stays' : 'Fight screen');
    setData(document.body, 'fight', on && !fight.waits ? 'on' : '');
    if (!$('arrange-hint').hidden && (on || !screen || fight.red)) setHidden($('arrange-hint'), true);
    else if (!state.hinted && screen && !on && !fight.red && !editing) setHidden($('arrange-hint'), false);
  }
  const markTab = (name) => { for (const item of $('contexts').children) if (item.dataset.mode === name) item.firstElementChild.setAttribute('aria-current', 'true'); else item.firstElementChild.removeAttribute('aria-current'); };
  /** Points at Arrange, until the player used it or put the hint away. */
  function hint(show) {
    if (!show && !state.hinted) { state.hinted = true; save(); }
    setHidden($('arrange-hint'), !show);
  }

  // ---- Arranging
  const LAST = 50; // Steps back.
  const findIn = (layout, id) => { for (const side of SIDES) for (const [at, place] of layout[side].entries()) if (place.includes(id)) return { side, at, place }; return null; };
  /** One change by the player: `change` edits a copy of the screen's layout, or the whole state. Can be undone. */
  function alter(note, change) {
    editing.undo = [...editing.undo, JSON.stringify(state)].slice(-LAST);
    const layout = layoutOf(screen);
    const whole = change(layout) === state;
    if (!whole) state.screens[screen] = clean(layout);
    applyDeck();
    editing.note = note;
    save();
    draw(true);
    say([note, squeezed].filter(Boolean).join(' '));
  }
  const say = (text) => { const p = $('arranger').querySelector('.said'); if (p) p.textContent = text; };
  function take(layout, id) {
    for (const side of SIDES) layout[side] = layout[side].map((place) => place.filter((x) => x !== id)).filter((place) => place.length);
    layout.without = layout.without.filter((x) => x !== id);
    layout.all = layout.all.filter((x) => x !== id);
    layout.own = layout.own.filter((x) => x !== id);
  }
  /** Puts a panel into a column, by another one of it. `how`: 'before' or 'after' its place; or into its place: 'tabs',
   *  or 'first' and 'last', beside that panel, all shown. A place keeps showing its panels as it did. */
  function put(layout, id, side, how, other) {
    if (id === other) return;
    take(layout, id);
    layout.front = [...layout.front.filter((x) => x !== id), id];
    const at = layout[side].findIndex((place) => place.includes(other));
    if (at < 0) { layout[side].push([id]); return; }
    if (how === 'before' || how === 'after') { layout[side].splice(at + (how === 'after'), 0, [id]); return; }
    const place = layout[side][at];
    const open = place.length > 1 ? place.every((x) => layout.all.includes(x)) : how !== 'tabs';
    place.splice(how === 'first' ? place.indexOf(other) : how === 'last' ? place.indexOf(other) + 1 : place.length, 0, id);
    if (open) layout.all = [...new Set([...layout.all, ...place])];
    layout.own = layout.own.filter((x) => !place.includes(x));
  }
  /** The place as it is drawn: panels that share one, also if only the deck put them together. */
  const drawnWith = (layout, id) => { const { places, how } = work(layout); const place = places.find((list) => list.includes(id)) ?? [id]; return { place, open: isAll(place, how) }; };
  /** What the player puts into a column is to be seen there: the deck makes no tabs in it, it scrolls if it must. */
  function keepShown(layout, side) {
    const singles = layout[side].filter((place) => place.length === 1).flat();
    if (work(clean(layout)).auto.some((key) => key.split('+').some((id) => singles.includes(id)))) layout.own = [...new Set([...layout.own, ...singles])];
  }
  /** Puts a panel down where the player wants it. Where the deck had put it behind a tab, that is a choice. */
  function setDown(layout, id, side, how, other) {
    const now = layoutOf(screen);
    const had = findIn(now, id) && drawnWith(now, id);
    const chosen = now.own.includes(id) || (had && had.place.length > 1 && !had.open);
    put(layout, id, side, how, other);
    if (findIn(layout, id).place.length > 1) return;
    if (chosen) layout.own = [...layout.own, id];
    keepShown(layout, side);
  }
  function add(id, side = null) {
    // The column with the most room left, the right one if equal.
    const layout = layoutOf(screen);
    const how = { short: layout.short, all: [], z: {} };
    const best = side ?? [...SIDES].reverse().sort((a, b) => heightOf(layout[a], how) - heightOf(layout[b], how))[0];
    editing.chosen = null; // So the bar goes on offering what can be added.
    alter(`Added ${SIDE_WORDS[best] === 'middle' ? 'in' : 'on'} the ${SIDE_WORDS[best]}.`, (l) => { put(l, id, best); keepShown(l, best); });
    document.querySelector(`[data-handle="${id}"] .grip`)?.focus(); // The button that was pressed may be gone.
  }
  function hide(id) {
    editing.chosen = null;
    alter(`${PANELS[id].name} is not shown on this screen.`, (l) => { take(l, id); if (state.pins[id]) l.without = [...new Set([...l.without, id])]; });
  }
  function move(id, way) {
    const { side, at, place } = findIn(layoutOf(screen), id);
    if (way === 'left' || way === 'right') {
      const to = SIDES[SIDES.indexOf(side) + (way === 'left' ? -1 : 1)];
      if (!to) return;
      alter(`${PANELS[id].name} moved to the ${SIDE_WORDS[to]}.`, (l) => { const next = l[to][Math.min(at, l[to].length - 1)]?.[0]; setDown(l, id, to, at >= l[to].length ? 'after' : 'before', next); });
      return;
    }
    const step = way === 'up' ? -1 : 1;
    if (place.length > 1) { alter(`${PANELS[id].name} has its own place.`, (l) => setDown(l, id, side, step < 0 ? 'before' : 'after', place.find((x) => x !== id))); return; }
    const next = layoutOf(screen)[side][at + step]?.[0];
    if (next) alter(`${PANELS[id].name} moved ${way}.`, (l) => setDown(l, id, side, step < 0 ? 'before' : 'after', next));
  }
  /** What the deck would do with a changed copy of this screen's layout, without drawing it. */
  function tryOut(change) {
    const layout = layoutOf(screen);
    change(layout);
    const next = clean(layout);
    return { next, ...work(next) };
  }
  function share(id) {
    const { side, at, place } = findIn(layoutOf(screen), id);
    if (place.length > 1) { move(id, 'down'); return; }
    if (drawnWith(layoutOf(screen), id).place.length > 1) { alter(`${PANELS[id].name} has its own place.`, (l) => { l.own = [...l.own, id]; }); return; }
    const above = at > 0;
    const other = (above ? layoutOf(screen)[side][at - 1] : layoutOf(screen)[side][at + 1])?.at(above ? -1 : 0);
    if (!other) return;
    // All shown if both then stay in sight, else tabs. The player can change it.
    const tried = tryOut((l) => put(l, id, side, above ? 'last' : 'first', other));
    const open = !tried.auto.length && !tried.scrolls.length;
    alter(`${PANELS[id].name} and ${PANELS[other].name} share a place, ${open ? 'both shown' : 'as tabs'}.`, (l) => put(l, id, side, open ? (above ? 'last' : 'first') : 'tabs', other));
  }
  /** Tabs, or all panels of a place shown. The panels may be separate ones that the deck put together: now they are one place. */
  function gather(layout, ids, on) {
    const side = SIDES.find((name) => layout[name].flat().includes(ids[0]));
    const has = (place) => place.some((id) => ids.includes(id));
    const at = layout[side].findIndex(has);
    const place = [...new Set([...ids, ...layout[side].filter(has).flat()])];
    layout[side] = layout[side].flatMap((list, i) => (i === at ? [place] : has(list) ? [] : [list]));
    layout.own = layout.own.filter((id) => !place.includes(id));
    layout.all = [...layout.all.filter((id) => !place.includes(id)), ...(on ? place : [])];
  }
  const showAll = (place, on) => alter(`${names(place)}: ${on ? 'all shown' : 'tabs'}, as you chose.`, (l) => gather(l, place, on));
  /** What would bring a panel out from behind tabs that the deck made, or keep a column from scrolling: tried, and only
   *  what works. The best first. */
  function helps(side) {
    const layout = layoutOf(screen);
    const was = work(layout);
    const column = layout[side].flat();
    const singles = layout[side].filter((place) => place.length === 1).flat();
    const tries = [];
    if (was.scrolls.includes(side)) {
      for (const place of layout[side]) if (isAll(place, was.how)) tries.push([1, `Tabs for ${names(place)}`, (l) => gather(l, place, false)]);
      if (layout.own.some((id) => column.includes(id))) tries.push([1, 'Let the deck make tabs here again', (l) => { l.own = l.own.filter((id) => !column.includes(id)); }]);
    }
    singles.forEach((a, i) => singles.slice(i + 1).forEach((b) => tries.push([2, `Show ${PANELS[a].name} and ${PANELS[b].name} beside each other`, (l) => put(l, b, side, 'last', a), [a, b]])));
    for (const id of column) for (const to of SIDES) if (to !== side) tries.push([3, `Move ${PANELS[id].name} to the ${SIDE_WORDS[to]}`, (l) => put(l, id, to)]);
    for (const id of column) if (PANELS[id].short && !layout.short.includes(id)) tries.push([4, `Short form of ${PANELS[id].name}`, (l) => { l.short = [...l.short, id]; }]);
    for (const id of column) tries.push([5, `Hide ${PANELS[id].name}`, (l) => take(l, id)]);
    const count = {};
    const less = (now) => now.over < was.over - 0.1;
    return tries.map(([kind, words, change, pair]) => ({ kind, words, change, pair, now: tryOut(change) }))
      .filter(({ kind, now }) => (kind === 1 ? less(now) : (less(now) && now.hidden <= was.hidden) || (now.hidden < was.hidden && now.over <= was.over + 0.05)))
      .filter(({ now, pair }) => !pair || now.places.some((place) => isAll(place, now.how) && rowsOf(place, now.how).some((row) => pair.every((id) => row.includes(id)))))
      .sort((a, b) => a.now.over - b.now.over || a.now.hidden - b.now.hidden || a.kind - b.kind || a.now.less.length - b.now.less.length)
      .filter(({ kind }) => (count[kind] = (count[kind] ?? 0) + 1) <= 2).slice(0, 6)
      .map(({ words, change, now }) => [words, () => alter(`${words}: done.`, change), `${now.over ? 'Better, but not enough alone' : now.auto.length ? (was.over ? 'Then nothing scrolls, with tabs' : 'Better, but not enough alone') : 'Then everything fits'}${now.less.length ? '; some panels a little smaller' : ''}`]);
  }
  function resize(id, step) {
    const steps = Object.keys(SIZES);
    const next = steps[steps.indexOf(layoutOf(screen).sizes[id] ?? 'normal') + step];
    if (next) alter(`${PANELS[id].name}: ${SIZE_WORDS[next].toLowerCase()}.`, (l) => { l.sizes = { ...l.sizes, [id]: next }; });
  }
  function widen(id) {
    const on = layoutOf(screen).wide === id;
    alter(`${PANELS[id].name}: ${on ? 'one column' : 'over two columns'}.`, (l) => { l.wide = on ? null : id; });
  }
  function resizeDeck(step) {
    const steps = Object.keys(DECK_SIZES);
    const next = steps[steps.indexOf(state.deck) + step];
    if (!next) return;
    alter(`The whole deck: ${SIZE_WORDS[next].toLowerCase()}, on every screen.`, () => { state.deck = next; return state; });
  }
  /** Sets the deck's size. While arranging, its room can't be measured, so that is worked out from the last time. */
  function applyDeck() {
    const root = document.documentElement;
    if (Number(root.style.getPropertyValue('--deck-scale') || 1) === DECK_SIZES[state.deck]) return;
    root.style.setProperty('--deck-scale', DECK_SIZES[state.deck]);
    if (!editing) return;
    const BARS = 17.6; // All above and below the columns, in rem.
    const now = parseFloat(getComputedStyle(root).fontSize);
    deckRoom = ((deckRoom + BARS) * rootPx) / now - BARS;
    deckWide = (deckWide * rootPx) / now;
    rootPx = now;
  }
  /** − size +, as buttons. */
  function stepper(parent, label, size, steps, act) {
    const box = element('span', parent);
    box.className = 'stepper';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', label);
    const at = steps.indexOf(size);
    editButton(box, '−', () => act(-1), { label: `${label}: smaller`, off: at === 0 });
    element('span', box, SIZE_WORDS[size]).className = 'size';
    editButton(box, '+', () => act(1), { label: `${label}: larger`, off: at === steps.length - 1 });
    return box;
  }
  /** In each column, below its panels: what can be added here. */
  function makeAdder(side, full) {
    const box = document.createElement('div');
    box.className = 'adder';
    const away = Object.keys(PANELS).filter((id) => offered(id, screen) && !findIn(layoutOf(screen), id));
    if (away.length) menu(box, full ? '+ Add' : `+ Add to the ${SIDE_WORDS[side]} column`, away.map((id) => [`${PANELS[id].name}${state.known.includes(id) ? '' : ', new'}`, () => add(id, side), PANELS[id].asks]), `Add a panel to the ${SIDE_WORDS[side]} column`, side);
    return box;
  }
  /** The end of a column while arranging: the button to add and, when it is too full, that in short with what helps. */
  function makeFoot(side, joined, over) {
    const foot = document.createElement('div');
    foot.className = 'foot';
    foot.append(makeAdder(side, joined.length || over));
    if (joined.length || over) {
      const note = element('div', foot);
      note.className = 'full-note';
      const tabs = joined.map((place) => `${names(place)} share tabs`).join(', ');
      note.title = over ? `Too much for this column: it scrolls${tabs ? `. ${tabs}` : ''}` : `${HERE[side]} is full: ${tabs}`;
      element('p', note, over ? 'Full: scrolls' : 'Full: tabs').setAttribute('aria-label', note.title);
      menu(note, 'What helps?', () => { const list = helps(side); return list.length ? list : [['Too full for one step', () => {}, 'Move or hide two panels of this column']]; }, `What helps in the ${SIDE_WORDS[side]} column`, `-${side}`);
    }
    return foot;
  }
  function pin(id) {
    if (state.pins[id]) {
      alter(`${PANELS[id].name} stays on this screen only.`, () => {
        const here = layoutOf(screen);
        delete state.pins[id];
        for (const [name, layout] of Object.entries(state.screens)) if (name !== screen) take(layout, id);
        state.screens[screen] = here;
        return state;
      });
      return;
    }
    alter(`${PANELS[id].name} is now on every screen${PANELS[id].on === 'any' ? '' : ' of a ship'}. Move or hide it on one screen, and the others keep it.`, () => {
      state.pins[id] = findIn(layoutOf(screen), id).side;
      for (const layout of Object.values(state.screens)) layout.without = layout.without.filter((x) => x !== id);
      return state;
    });
  }
  const editButton = (parent, words, act, { label = '', off = false, pressed = null, ic = '' } = {}) => {
    const button = element('button', parent);
    button.type = 'button';
    if (ic) button.append(icon(ic));
    if (words) button.append(words);
    if (label) { button.title = label; button.setAttribute('aria-label', label); }
    if (pressed !== null) button.setAttribute('aria-pressed', String(pressed));
    button.disabled = off;
    button.addEventListener('click', act);
    return button;
  };
  const pick = (id) => { if (dragged) return; editing.chosen = editing.chosen === id ? null : id; draw(true); document.querySelector(`[data-handle="${id}"] .grip`)?.focus(); };
  function makeHandle(id, box) {
    const cell = element('div', box);
    cell.className = 'handle';
    cell.dataset.handle = id;
    const grip = editButton(cell, '', () => pick(id),
      { pressed: editing.chosen === id, label: `${PANELS[id].name}${state.pins[id] ? ', on every screen' : ''}. Arrow keys move it, plus and minus resize it, Delete hides it.` });
    grip.className = 'grip';
    element('span', grip, PANELS[id].name);
    if (state.pins[id]) element('small', grip, 'on every screen');
    grip.addEventListener('keydown', (e) => {
      const way = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[e.key];
      if (['+', '=', '-'].includes(e.key) && !e.ctrlKey) { e.preventDefault(); editing.chosen = id; resize(id, e.key === '-' ? -1 : 1); document.querySelector(`[data-handle="${id}"] .grip`)?.focus(); return; }
      if (!way && e.key !== 'Delete') return;
      e.preventDefault();
      if (way) { editing.chosen = id; move(id, way); document.querySelector(`[data-handle="${id}"] .grip`)?.focus(); } else hide(id);
    });
    grip.addEventListener('pointerdown', (e) => startDrag(e, id));
    editButton(cell, '', () => hide(id), { label: `Hide ${PANELS[id].name} on this screen`, ic: 'close' }).className = 'put-away';
    return cell;
  }
  function addCorner(parent, id) {
    const corner = element('span', parent);
    corner.className = 'corner';
    corner.setAttribute('aria-hidden', 'true'); // For a mouse or a finger only: the buttons below do the same.
    corner.addEventListener('pointerdown', (e) => startPull(e, id));
  }
  function makeHandles([id]) {
    const box = document.createElement('div');
    box.className = 'handles';
    addCorner(makeHandle(id, box), id);
    return box;
  }
  /** Tabs, or all shown: the player's choice for a place with several panels. `forced`: the deck made the tabs. */
  function makeChoice(place, open, forced) {
    const bar = document.createElement('div');
    bar.className = 'choice';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', `How ${names(place)} share their place`);
    editButton(bar, 'Tabs', () => showAll(place, false), { pressed: !open, label: forced ? 'Tabs, made by the deck as the column is full. Press to keep them' : 'Tabs: one at a time' }).classList.toggle('by-deck', forced);
    editButton(bar, 'Show all', () => showAll(place, true), { pressed: open, label: 'Show all, beside each other if there is width' });
    return bar;
  }
  /** Over a place with tabs. The handles stand where the tabs are, and the panel in front has the rest. So it looks like
   *  tabs, and not like panels beside each other. */
  function makeTabHandles(place, front, forced) {
    const box = document.createElement('div');
    box.className = 'handles tabbed';
    box.append(makeChoice(place, false, forced));
    const row = element('div', box);
    row.className = 'tab-grips';
    for (const id of place) makeHandle(id, row).classList.toggle('in-front', id === front);
    const body = element('div', box);
    body.className = 'tab-body';
    body.setAttribute('aria-hidden', 'true'); // The same as the handle of the panel in front, only larger.
    element('span', body, `${PANELS[front].name}, in front`);
    body.addEventListener('pointerdown', (e) => { if (!e.target.closest('.corner')) startDrag(e, front); });
    body.addEventListener('click', () => pick(front));
    addCorner(body, front);
    return box;
  }

  // Dragging, with a mouse or a finger. Near the upper or lower edge of a place the panel goes above or below it. In
  // the middle it goes into the place: beside the panel there if dropped at its left or right, else as a tab.
  let dragged = false;
  const HERE = { left: 'Left column', centre: 'Middle column', right: 'Right column' };
  /** What dropping a panel there comes to, in words, tried out before it is done. */
  function foretell(id, { side, how, other }) {
    const old = layoutOf(screen);
    const { next, how: drawn, auto, places, less, scrolls } = tryOut((l) => setDown(l, id, side, how, other));
    if (['left', 'centre', 'right', 'all', 'own'].every((part) => JSON.stringify(next[part]) === JSON.stringify(old[part]))) return { words: 'It is here already', same: true };
    const was = work(old);
    const place = places.find((list) => list.includes(id));
    const mates = place.filter((x) => x !== id);
    const open = isAll(place, drawn);
    let words = other ? `${how === 'before' ? 'Above' : 'Below'} ${names(findIn(old, other).place.filter((x) => x !== id))}` : 'Into this column';
    if (mates.length) {
      const row = open ? rowsOf(place, drawn).find((list) => list.includes(id)) : [];
      words = !open ? `Tabs with ${names(mates)}` : row.length > 1 ? `Beside ${names(row.filter((x) => x !== id))}` : `Shown with ${names(mates)}, too narrow for beside`;
    }
    // Only panels that were in sight before.
    const others = auto.filter((key) => !key.split('+').includes(id) && !was.auto.some((old) => key.split('+').every((x) => old.split('+').includes(x))));
    const fresh = scrolls.filter((name) => !was.scrolls.includes(name));
    const parts = [words, ...others.map((key) => `${names(key.split('+'))} become tabs`)];
    if (fresh.length) parts.push(`The ${fresh.map((name) => SIDE_WORDS[name]).join(' and ')} column will scroll`);
    else if (scrolls.includes(side)) parts.push(`The ${SIDE_WORDS[side]} column still scrolls`);
    if (parts.length > 1) return { words: parts.join('. '), bad: true, scrolls: scrolls.includes(side) };
    return { words: less.length && !was.less.length ? `${words}, all a little smaller` : words };
  }
  /** Names the three columns while something is dragged, and says which have room for it. */
  function nameColumns(id) {
    const home = findIn(layoutOf(screen), id)?.side;
    // Below the others, or else beside one of them, with no new tabs in that column.
    const fits = (side, change) => { const { auto, scrolls } = tryOut(change); return !scrolls.includes(side) && !auto.some((key) => key.split('+').some((x) => x === id || layoutOf(screen)[side].flat().includes(x))); };
    const room = (side) => {
      if (fits(side, (l) => setDown(l, id, side))) return 'Has room';
      const mate = layoutOf(screen)[side].filter((place) => place.length === 1).flat().find((x) => x !== id && foretell(id, { side, how: 'last', other: x }).words.startsWith('Beside') && fits(side, (l) => put(l, id, side, 'last', x)));
      return mate ? `Has room beside ${PANELS[mate].name}` : null;
    };
    return SIDES.map((side) => {
      const area = $(`column-${side}`).getBoundingClientRect();
      const box = element('div', document.body);
      box.className = 'area';
      box.dataset.side = side;
      Object.assign(box.style, { left: `${area.left}px`, top: `${area.top}px`, width: `${area.width}px`, height: `${area.height}px` });
      const label = element('p', box);
      element('b', label, tall && side === 'centre' ? 'Middle column: on top, full width' : tall ? `${HERE[side]}: below` : HERE[side]);
      const has = side === home ? `${PANELS[id].name} is here` : room(side);
      element('small', label, has ?? (tryOut((l) => setDown(l, id, side)).scrolls.includes(side) ? 'Full: it will scroll' : 'Full: something will be tabs'));
      box.classList.toggle('full', !has);
      return box;
    });
  }
  function startDrag(down, id) {
    if (down.button) return;
    dragged = false;
    const from = down.currentTarget;
    let ghost = null;
    let drop = null;
    let areas = [];
    let told = '';
    let foretold = {};
    const mark = document.createElement('div');
    mark.className = 'drop-mark';
    const text = element('span', mark);
    const inside = (e, r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    const over = (e) => {
      if (!ghost && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 8) return;
      if (!ghost) {
        dragged = true;
        from.setPointerCapture?.(down.pointerId);
        areas = nameColumns(id);
        ghost = element('div', document.body, PANELS[id].name);
        ghost.className = 'ghost';
        document.body.append(mark);
        document.body.classList.add('dragging');
      }
      // Above a finger, so that it can be read.
      ghost.style.translate = `${e.clientX + 12}px ${e.clientY + (e.pointerType === 'touch' ? -70 : 14)}px`;
      drop = null;
      const layout = layoutOf(screen);
      const home = SIDES.find((side) => layout[side].some((place) => place.includes(layout.wide)));
      const column = [...SIDES.map((side) => [side, $(`column-${side}`)]), [home, $('column-wide')]].filter(([, c]) => !c.hidden).find(([, c]) => inside(e, c.getBoundingClientRect()));
      mark.hidden = !column;
      for (const area of areas) area.classList.toggle('over', area.dataset.side === column?.[0]);
      if (!column) return;
      const [side, node] = column;
      const foot = node.querySelector(':scope > .foot'); // Over what scrolls below it.
      const box = foot && e.clientY >= foot.getBoundingClientRect().top ? foot : [...node.children].find((c) => e.clientY <= c.getBoundingClientRect().bottom + 4) ?? node.lastElementChild;
      const r = (box ?? node).getBoundingClientRect();
      const inBox = [...(box?.querySelectorAll('[data-handle]') ?? [])].map((x) => x.dataset.handle);
      let lies = r;
      if (!inBox.length) drop = { side, how: 'after', other: layout[side].at(-1)?.find((x) => x !== id) ?? layout[side].at(-2)?.[0] };
      else {
        const part = (e.clientY - r.top) / r.height;
        // The panel under the pointer, in a place that shows all; else any but the dragged one.
        const over = box.classList.contains('open') ? inBox.map((x) => [x, nodes[x].getBoundingClientRect()]).sort(([, a], [, b]) => Math.hypot(e.clientX - (a.left + a.right) / 2, e.clientY - (a.top + a.bottom) / 2) - Math.hypot(e.clientX - (b.left + b.right) / 2, e.clientY - (b.top + b.bottom) / 2))[0] : null;
        const tabs = box.classList.contains('shared');
        const edge = Math.min(0.3, 60 / r.height);
        const at = over?.[1] ?? r;
        const across = (e.clientX - at.left) / at.width;
        const how = part < edge ? 'before' : part > 1 - edge ? 'after' : tabs || (across > 0.3 && across < 0.7) ? 'tabs' : across <= 0.3 ? 'first' : 'last';
        const others = inBox.filter((x) => x !== id);
        const other = over && over[0] !== id && how !== 'before' && how !== 'after' ? over[0] : how === 'after' ? others.at(-1) : others[0];
        if (!other || (tabs && how === 'tabs' && others.length < inBox.length)) drop = null; // Over itself.
        else drop = { side, how, other };
        if (over && how !== 'before' && how !== 'after') lies = over[1];
      }
      // Worked out once for each spot, not for each pixel.
      const spotKey = JSON.stringify(drop);
      const says = drop ? (foretold.key === spotKey ? foretold.says : foretell(id, drop)) : { words: 'It is here already', same: true };
      if (drop) foretold = { key: spotKey, says };
      if (says.same) drop = null;
      const how = drop?.how ?? '';
      mark.dataset.how = how;
      mark.classList.toggle('bad', Boolean(says.bad));
      if (text.textContent !== says.words) text.textContent = told = says.words;
      const [w, h] = [lies.width, lies.height];
      const spot = { before: [lies.left, lies.top - 5, w, 6], after: [lies.left, inBox.length ? lies.bottom : lies.top - 5, w, 6], first: [lies.left, lies.top, w / 2, h], last: [lies.left + w / 2, lies.top, w / 2, h] }[how] ?? [lies.left, lies.top, w, h];
      Object.assign(mark.style, { left: `${spot[0]}px`, top: `${spot[1]}px`, width: `${spot[2]}px`, height: `${spot[3]}px` });
      // The words stay in the window, whatever the mark is on, and clear of the name that is dragged.
      text.style.translate = '';
      const t = text.getBoundingClientRect();
      const g = ghost.getBoundingClientRect();
      const x = Math.max(6 - t.left, Math.min(0, innerWidth - 6 - t.right));
      let y = Math.max(6 - t.top, Math.min(0, innerHeight - 6 - t.bottom));
      if (t.left + x < g.right && t.right + x > g.left && t.top + y < g.bottom + 6 && t.bottom + y > g.top - 6) y = g.top - 6 - t.bottom;
      text.style.translate = `${x}px ${y}px`;
    };
    const stop = () => {
      removeEventListener('pointermove', over);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', stop);
      ghost?.remove();
      mark.remove();
      for (const area of areas) area.remove();
      document.body.classList.remove('dragging');
      setTimeout(() => { dragged = false; });
    };
    const end = () => {
      const [to, began] = [drop, ghost];
      stop();
      if (!began) return;
      if (!to) { say(`${PANELS[id].name} stays as it was.`); return; }
      editing.chosen = id;
      alter(`${PANELS[id].name}: ${told[0].toLowerCase()}${told.slice(1)}.`, (l) => setDown(l, id, to.side, to.how, to.other));
    };
    addEventListener('pointermove', over);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', stop);
  }

  // Pulling a corner steps through the same sizes as the buttons, so the result fits every window.
  const PULL_PX = 45; // For each size.
  function startPull(down, id) {
    if (down.button) return;
    down.preventDefault();
    down.stopPropagation();
    const steps = Object.keys(SIZES);
    const { sizes, wide } = layoutOf(screen);
    const from = steps.indexOf(sizes[id] ?? 'normal');
    const label = element('div', document.body);
    label.className = 'ghost';
    let to = null;
    const at = (e) => {
      const [x, y] = [e.clientX - down.clientX, e.clientY - down.clientY];
      const across = !tall && x > $('deck').clientWidth / 5 ? id : !tall && x < -$('deck').clientWidth / 5 && wide === id ? null : wide;
      to = { size: steps[Math.max(0, Math.min(steps.length - 1, from + Math.round((across === wide ? (x + y) / 2 : y) / PULL_PX)))], wide: across };
      label.textContent = `${SIZE_WORDS[to.size]}${to.wide === id ? ', two columns' : ''}`;
      label.style.translate = `${e.clientX - 60}px ${e.clientY - 60}px`;
    };
    const stop = () => { removeEventListener('pointermove', at); removeEventListener('pointerup', end); removeEventListener('pointercancel', stop); label.remove(); };
    const end = () => {
      stop();
      if (!to || (to.size === steps[from] && to.wide === wide)) return;
      editing.chosen = id;
      alter(`${PANELS[id].name}: ${SIZE_WORDS[to.size].toLowerCase()}${to.wide === id ? ', over two columns' : ''}.`, (l) => { l.sizes = { ...l.sizes, [id]: to.size }; l.wide = to.wide; });
    };
    at(down);
    addEventListener('pointermove', at);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', stop);
  }

  function menu(parent, words, items, label, key = '') {
    const box = document.createElement('div');
    box.className = 'arrange-menu';
    box.popover = 'auto';
    box.id = `menu-${words.toLowerCase().replace(/\W+/g, '-')}${key}`;
    const button = editButton(parent, key ? words : `${words} ▾`, () => {}, { label });
    button.popoverTargetElement = box;
    const fill = (list) => { for (const [text, act, more] of list) { const item = editButton(box, text, () => { box.hidePopover(); act(); }); if (more) element('small', item, more); } };
    if (typeof items === 'function') box.addEventListener('beforetoggle', (e) => { if (e.newState === 'open') { box.replaceChildren(); fill(items()); } }); else fill(items);
    parent.append(box);
    box.addEventListener('toggle', (e) => {
      if (e.newState !== 'open') return;
      const r = button.getBoundingClientRect();
      Object.assign(box.style, { left: `${Math.max(8, Math.min(r.left, innerWidth - box.offsetWidth - 8))}px`, top: `${Math.max(8, Math.min(r.top - box.offsetHeight - 6, innerHeight - box.offsetHeight - 8))}px` });
    });
    return box;
  }
  function drawEditor(layout) {
    const bar = $('arranger');
    const had = bar.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    const said = bar.querySelector('.said')?.textContent ?? '';
    bar.replaceChildren();
    const first = element('div', bar);
    first.className = 'arrange-row';
    const label = element('label', first, 'Screen ');
    const select = element('select', label);
    for (const [name, words] of Object.entries(SCREENS)) Object.assign(element('option', select, `${words}${state.screens[name] ? ' (yours)' : ''}`), { value: name, selected: name === screen });
    select.addEventListener('change', () => edit(select.value));
    editButton(first, 'Undo', undo, { off: !editing.undo.length });
    menu(first, 'Ready-made', [...(state.screens[screen] ? [[`${SCREENS[screen]}, as delivered`, () => alter('This screen is as delivered.', () => { delete state.screens[screen]; return state; })]] : []), ...Object.entries(READY).map(([name, screens]) => [name, () => ready(name, screens)]), ['Your layouts as text: keep, share or paste', shareText]], 'Layouts to start from');
    menu(first, 'Copy to', [['All screens in a ship', () => copyTo(['NAV', 'SCM', 'Mining', 'Salvage'])], ...Object.entries(SCREENS).filter(([name]) => name !== screen).map(([name, words]) => [words, () => copyTo([name])])], 'Use this layout for another screen');
    editButton(first, 'Reset layout', () => ready('As delivered', null), { off: isAsDelivered(), label: 'Reset layout: every screen as the deck came. Undo brings yours back' });
    menu(first, 'Lines', Object.entries(LINES).map(([line, words]) => {
      const off = layout.away.includes(line);
      return [`${off ? 'Show' : 'Hide'} the ${words.toLowerCase()}`, () => alter(`${words}: ${off ? 'shown' : 'away on this screen'}.`, (l) => { l.away = off ? l.away.filter((x) => x !== line) : [...l.away, line]; })];
    }), 'Lines over the full width: show or hide them on this screen');
    const whole = element('label', first, 'Whole deck');
    whole.className = 'whole';
    stepper(whole, 'Whole deck', state.deck, Object.keys(DECK_SIZES), resizeDeck);
    const p = element('p', first, said);
    p.className = 'said';
    p.setAttribute('role', 'status');
    editButton(first, 'Done', finish).className = 'primary';

    const second = element('div', bar);
    second.className = 'arrange-row';
    const id = editing.chosen;
    const place = id && findIn(layout, id);
    if (place) {
      element('b', second, PANELS[id].name);
      const drawn = drawnWith(layout, id);
      const shares = drawn.place.length > 1;
      const at = SIDES.indexOf(place.side);
      for (const [sign, way, off] of [['←', 'left', at === 0], ['→', 'right', at === 2], ['↑', 'up', place.at === 0 && place.place.length === 1], ['↓', 'down', place.at === layout[place.side].length - 1 && place.place.length === 1]]) editButton(second, sign, () => move(id, way), { label: `Move ${way}`, off }).className = 'arrow';
      editButton(second, shares ? 'Own place' : 'Share a place', () => share(id), { off: layout[place.side].length === 1 && !shares, label: shares ? 'Give it a place of its own' : 'Share a place with the panel above' });
      if (shares) second.append(makeChoice(drawn.place, drawn.open, place.place.length !== drawn.place.length));
      if (PANELS[id].short) editButton(second, 'Short form', () => alter(`${PANELS[id].name}: ${layout.short.includes(id) ? 'whole again' : 'short form'}.`, (l) => { l.short = l.short.includes(id) ? l.short.filter((x) => x !== id) : [...l.short, id]; }), { pressed: layout.short.includes(id) });
      stepper(second, `Size of ${PANELS[id].name}`, layout.sizes[id] ?? 'normal', Object.keys(SIZES), (step) => resize(id, step));
      editButton(second, 'Two columns', () => widen(id), { pressed: layout.wide === id, off: tall, label: tall ? 'Two columns: only in a wide window' : 'Over two columns' });
      editButton(second, 'On every screen', () => pin(id), { pressed: Boolean(state.pins[id]), ic: 'pin' }).className = 'to-all';
      editButton(second, 'Hide', () => hide(id), { ic: 'close' });
    } else {
      const away = Object.keys(PANELS).filter((x) => offered(x, screen) && !findIn(layout, x));
      element('span', second, away.length ? 'Add a panel:' : 'Every panel is shown.').className = 'hint';
      for (const x of away) {
        const chip = editButton(second, PANELS[x].name, () => { if (!dragged) add(x); }, { label: `Show ${PANELS[x].name} on this screen` });
        chip.className = 'chip';
        chip.prepend('+ ');
        if (!state.known.includes(x)) element('small', chip, ' new');
        chip.addEventListener('pointerdown', (e) => startDrag(e, x));
      }
    }
    for (const button of bar.querySelectorAll('button, select')) button.dataset.key = button.textContent || button.title;
    if (had !== null) ([...bar.querySelectorAll('button, select')].find((x) => x.dataset.key === had && !x.disabled) ?? bar.querySelector('.primary')).focus();
  }
  const isAsDelivered = () => !Object.keys(state.screens).length && !Object.keys(state.pins).length && state.deck === 'normal';
  // The same from Settings, without arranging: a second press takes it back.
  let before = null;
  function drawReset() {
    setText($('layout-reset'), before ? 'Undo reset' : 'Reset layout');
    $('layout-reset').disabled = !before && isAsDelivered();
  }
  function resetOrUndo() {
    if (before) { state = read(before); before = null; } else {
      before = JSON.stringify(state);
      Object.assign(state, { screens: {}, pins: {}, large: {}, deck: 'normal' });
    }
    save();
    applyDeck();
    drawReset();
    if (screen) { measure(); draw(true); }
  }
  function undo() {
    if (!editing.undo.length) return;
    state = read(editing.undo.at(-1));
    applyDeck();
    editing.undo = editing.undo.slice(0, -1);
    editing.chosen = null;
    save();
    draw(true);
    say('One step back.');
  }
  function ready(name, screens) {
    editing.chosen = null;
    alter(screens ? `${name.split(':')[0]}: set for ${Object.keys(screens).map((s) => SCREENS[s]).join(', ')}.` : 'Every screen is as delivered.', () => {
      if (!screens) Object.assign(state, { screens: {}, pins: {}, large: {}, deck: 'normal' });
      for (const [key, line] of Object.entries(screens ?? {})) state.screens[key] = fromLine(line);
      return state;
    });
  }
  function copyTo(names) {
    const from = layoutOf(screen);
    alter(`Copied to ${names.filter((n) => n !== screen).map((n) => SCREENS[n]).join(', ')}.`, () => {
      for (const name of names) if (name !== screen) state.screens[name] = clean(from);
      return state;
    });
  }
  function edit(name) {
    const next = name === 'Flight' ? flightMode : name;
    if (!Object.hasOwn(SCREENS, next)) return;
    if (!editing) measure();
    editing ??= { undo: [], chosen: null };
    Object.assign(editing, { screen: next, chosen: null });
    const bar = $('arranger');
    if (bar.hidden) { bar.style.minHeight = `${$('actions').offsetHeight}px`; bar.hidden = false; }
    document.body.classList.add('arranging');
    setContext(next === 'NAV' || next === 'SCM' || next === 'Fight' ? 'Flight' : next);
    hint(false);
    drawFightBar();
    markTab(next === 'NAV' || next === 'SCM' ? 'Flight' : next);
    draw(true);
  }
  function finish() {
    editing = null;
    $('arranger').hidden = true;
    document.body.classList.remove('arranging');
    state.known = Object.keys(PANELS);
    save();
    showContext();
    markTab(document.body.dataset.context);
    draw(true);
    $('arrange').focus();
  }

  // ---- As text, one line a screen, to keep or to share: "NAV: flight, fuel, pilot | ship, mode | route, load+contracts".
  const HEAD = 'Pedestrian Flight Deck layouts, version 1';
  const toLine = (l) => `${SIDES.map((side) => l[side].map((place) => place.join(place.length > 1 && place.every((id) => l.all.includes(id)) ? '&' : '+')).join(', ')).join(' | ')}${l.away.length ? ` (without ${l.away.join(', ')})` : ''}${l.own.length ? ` (own place: ${l.own.join(', ')})` : ''}${l.short.length ? ` (short: ${l.short.join(', ')})` : ''}${Object.keys(l.sizes).length ? ` (size: ${Object.entries(l.sizes).map(([id, size]) => `${id} ${size}`).join(', ')})` : ''}${l.wide ? ` (two columns: ${l.wide})` : ''}`;
  function fromLine(line) {
    const [columns] = line.split('(');
    const named = (word) => new RegExp(`\\(${word} ([^)]*)\\)`).exec(line)?.[1].split(',').map((x) => x.trim());
    const parts = columns.split('|').map((column) => column.split(',').map((place) => place.split(/[+&]/).map((id) => id.trim()).filter(Boolean)).filter((place) => place.length));
    return clean({ left: parts[0], centre: parts[1], right: parts[2], all: columns.split(/[|,]/).filter((place) => place.includes('&')).flatMap((place) => place.split(/[+&]/).map((id) => id.trim())), away: named('without'), own: named('own place:'), short: named('short:'), sizes: Object.fromEntries((named('size:') ?? []).map((x) => x.split(' '))), wide: named('two columns:')?.[0] });
  }
  const toText = () => [HEAD, ...(state.deck === 'normal' ? [] : [`Whole deck: ${state.deck}`]), ...Object.entries(state.screens).map(([name, l]) => `${name}: ${toLine(l)}`), ...(Object.keys(state.pins).length ? [`On every screen: ${Object.entries(state.pins).map(([id, side]) => `${id} ${SIDE_WORDS[side]}`).join(', ')}`] : [])].join('\n');
  function fromText(text) {
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines[0] !== HEAD) return null;
    const made = fresh();
    for (const line of lines.slice(1)) {
      const at = line.indexOf(':');
      const [name, rest] = [line.slice(0, at), line.slice(at + 1)];
      if (name === 'Whole deck') { if (Object.hasOwn(DECK_SIZES, rest.trim())) made.deck = rest.trim(); } else if (name === 'On every screen') { for (const [id, word] of rest.split(',').map((x) => x.trim().split(' '))) { const side = SIDES.find((s) => SIDE_WORDS[s] === word); if (Object.hasOwn(PANELS, id) && side) made.pins[id] = side; } } else if (Object.hasOwn(SCREENS, name)) { const layout = fromLine(rest); if (SIDES.some((side) => layout[side].length)) made.screens[name] = layout; } // As in read(): never an empty deck.
    }
    return made;
  }
  function shareText() {
    const box = element('dialog', document.body);
    box.className = 'layout-text';
    element('h2', box, 'Your layouts as text');
    element('p', box, 'Copy it to keep or share it, or paste another and choose Use this. It holds only which panels go where.').className = 'note';
    const text = element('textarea', box);
    text.value = toText();
    text.setAttribute('aria-label', 'Layouts');
    const problem = element('p', box);
    problem.setAttribute('role', 'alert');
    const row = element('div', box);
    row.className = 'arrange-row';
    editButton(row, 'Copy', () => { text.select(); document.execCommand('copy'); problem.textContent = 'Copied.'; });
    editButton(row, 'Use this', () => {
      const made = fromText(text.value);
      if (made) made.hinted = true;
      if (!made) { problem.textContent = `This is not a layout: its first line has to be "${HEAD}".`; return; }
      box.close();
      alter('Layouts taken from the text.', () => { Object.assign(state, made, { known: state.known }); return state; });
    });
    editButton(row, 'Close', () => box.close()).className = 'primary';
    box.addEventListener('close', () => box.remove());
    box.showModal();
  }

  return {
    shows: (id) => screen !== null && inFront(id),
    /** Whether the panel is on this screen, also behind a tab or under the Contracts window. */
    has: (id) => screen !== null && Boolean(node(id).closest('.column')),
    isLarge: (id) => largeNow() === id,
    needsLoad: () => largeNow() === 'load' || ['hold', 'stage', 'next', 'where'].some((id) => screen !== null && inFront(id)),
    onDrawn: (tell) => drawnCalls.push(tell),
    drawModules,
    openLarge,
    closeLarge,
    editing: () => editing && { context: ['NAV', 'SCM', 'Fight'].includes(editing.screen) ? 'Flight' : editing.screen },
    edit,
    finish,
    tellUnseen,
    watchFight,
    enterFight,
    noteMode(frame) { const mode = frame.ship?.master_mode; if (frame.context === 'Flight' && frame.ship) flightMode = mode === 'NAV' ? 'NAV' : 'SCM'; },
    /** Shows the screen for a context. Called with every frame drawn, so it does nothing if it is that one already. */
    show(next) {
      context = next;
      const now = editing ? editing.screen : next === 'Menu' ? null : fight.on && !fight.waits ? 'Fight' : next === 'Flight' ? flightMode : next;
      const same = now === screen && !(now === 'Fight' && seatDrawn !== context);
      seatDrawn = context;
      screen = now;
      drawFightBar();
      if (same) return;
      for (const side of SIDES) if (!screen) $(`column-${side}`).hidden = true;
      if (!screen) { setHidden($('large'), true); drawnAs = ''; return; }
      measure();
      draw();
    },
    start() {
      state = read(localStorage.getItem(KEY));
      state.large = {}; // The Contracts window is closed when the deck starts, as ever.
      applyDeck();
      $('fight-leave').addEventListener('click', leaveFight);
      $('hint-close').addEventListener('click', () => hint(false));
      $('hint-go').addEventListener('click', () => $('arrange').click());
      $('arrange-from-settings').addEventListener('click', () => { $('settings-dialog').close(); $('arrange').click(); });
      $('layout-reset').addEventListener('click', resetOrUndo);
      $('settings').addEventListener('click', () => { before = null; drawReset(); }); // Undo as long as the window is open.
      ICONS.enlarge ??= '<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>';
      ICONS.arrange ??= '<rect x="3.5" y="4" width="7" height="9.5" rx="1.2"/><rect x="3.5" y="16.5" width="7" height="3.5" rx="1.2"/><rect x="13.5" y="4" width="7" height="3.5" rx="1.2"/><rect x="13.5" y="10.5" width="7" height="9.5" rx="1.2"/>';
      ICONS.pin ??= '<path d="M9 3.5h6l-1 6 3 3.5H7l3-3.5zM12 13v7.5"/>';
      ICONS.close ??= '<path d="M6 6l12 12M18 6L6 18"/>';
      $('arrange').prepend(icon('arrange'));
      $('arrange').addEventListener('click', () => { if (editing) finish(); else if (screen) edit(screen); });
      addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open], :popover-open')) {
          if (editing?.chosen) { editing.chosen = null; draw(true); } else if (editing) finish(); else if (e.target.closest?.('#large')) closeLarge();
        } else if (editing && e.key === 'z' && e.ctrlKey && !e.target.matches('textarea')) { e.preventDefault(); undo(); }
      });
      for (const side of SIDES) $(`column-${side}`).addEventListener('scroll', () => { if (!editing) { toldAt = -Infinity; tellUnseen(lastWaiting); } }, { passive: true }); // At once, not with the next frame.
      // The window's shape, or a line that comes or goes, can change what there is room for.
      let queued = false;
      new ResizeObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; if (screen && !editing) { measure(); draw(); } });
      }).observe($('deck'));
    },
    /** For tests. */
    now: () => ({ screen, layout: screen && layoutOf(screen), drawn: drawnAs, room: deckRoom, large: largeNow() }),
  };
})();
