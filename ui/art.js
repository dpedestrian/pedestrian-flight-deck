'use strict';

// Original artwork. The SDK licence does not cover the game's own icons or images.

/** Line icons on a 24x24 grid (render with fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"). */
const ICONS = {
  person: '<circle cx="12" cy="5.5" r="2.5"/><path d="M6.5 19.5v-2a5.5 5.5 0 0 1 11 0v2"/>',
  helmet: '<path d="M4.5 13.5a7.5 7.5 0 0 1 15 0V16a3.5 3.5 0 0 1-3.5 3.5h-8A3.5 3.5 0 0 1 4.5 16z"/><path d="M7.5 12.5c0-1.5 1.2-2.5 2.7-2.5h3.6c1.5 0 2.7 1 2.7 2.5S15.2 15.5 12 15.5s-4.5-1.5-4.5-3z"/>',
  ship: '<path d="M12 2.5 15 11l6 5.5v2l-6.5-1.5L13 21h-2l-1.5-3.5L3 18.5v-2L9 11z"/>',
  mining: '<path d="M12 3l5.5 4.5-1.5 8L12 21l-4-5.5-1.5-8z"/><path d="M6.5 8h11M12 3v18"/>',
  salvage: '<path d="M4 5h7l2.5 3.5H4zM13.5 8.5 20 17M9.5 8.5 13 19.5M10.5 20.5h10"/>',
  heart: '<path d="M12 20S4.5 15 4.5 9.5a4.2 4.2 0 0 1 7.5-2.6A4.2 4.2 0 0 1 19.5 9.5C19.5 15 12 20 12 20z"/>',
  pulse: '<path d="M2.5 12.5H7l2.2-6.5 3.6 13 2.4-6.5h6.3"/>',
  oxygen: '<circle cx="9.2" cy="11.5" r="5.2"/><path d="M16.5 15.5a2 2 0 0 1 3.8.8c0 1.6-3.8 2.2-3.8 4.4h4"/>',
  food: '<path d="M7 3.5v17M4.5 3.5v4.5a2.5 2.5 0 0 0 5 0v-4.5M17.5 3.5v17M17.5 3.5c-2.6 1.2-3.5 4-3.5 7 0 2 1.4 3 3.5 3"/>',
  drop: '<path d="M12 3s6.5 6.8 6.5 11.2a6.5 6.5 0 0 1-13 0C5.5 9.8 12 3 12 3z"/>',
  thermometer: '<path d="M9.5 14.2V6a2.5 2.5 0 0 1 5 0v8.2a4.5 4.5 0 1 1-5 0z"/><path d="M12 9.5v7"/>',
  air: '<path d="M3.5 9h10.5a2.8 2.8 0 1 0-2.8-2.8M3.5 13h14a2.8 2.8 0 1 1-2.8 2.8M3.5 17h7.5a2.2 2.2 0 1 1-2.2 2.2"/>',
  radiation: '<circle cx="12" cy="12" r="1.8"/><path d="M9.6 7.9 7.5 4.3a8.8 8.8 0 0 1 9 0l-2.1 3.6a5 5 0 0 0-4.8 0zM7.1 12H3a8.8 8.8 0 0 0 4.5 7.8l2.1-3.6A5 5 0 0 1 7.1 12zM16.9 12H21a8.8 8.8 0 0 1-4.5 7.8l-2.1-3.6A5 5 0 0 0 16.9 12z"/>',
  pressure: '<path d="M4.2 18a8.8 8.8 0 1 1 15.6 0"/><path d="M12 14.5l4-5M3.5 18h17"/>',
  gravity: '<path d="M12 3.5v12M7.8 11.2 12 15.5l4.2-4.3M4.5 20h15"/>',
  fuel: '<path d="M5.5 20.5V5.5A2 2 0 0 1 7.5 3.5h5a2 2 0 0 1 2 2v15M3.5 20.5h13M5.5 10.5h9M14.5 12h1.8a1.7 1.7 0 0 1 1.7 1.7v2.3a1.5 1.5 0 0 0 3 0V9.5l-2.5-2.5"/>',
  quantum: '<ellipse cx="12" cy="12" rx="9.5" ry="3.8"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(120 12 12)"/>',
  boost: '<path d="m6 11.5 6-6 6 6M6 18.5l6-6 6 6"/>',
  power: '<path d="M13.5 2.5 5.5 13.5h5.8l-1 8 8-11h-5.8z"/>',
  engine: '<path d="M8.5 4h7l2 7h-11zM7.5 11l-1 3.5h11l-1-3.5M9.5 17l-1 3.5M12 17v3.5M14.5 17l1 3.5"/>',
  weapon: '<circle cx="12" cy="12" r="6"/><path d="M12 3v4.5M12 16.5V21M3 12h4.5M16.5 12H21"/>',
  shield: '<path d="M12 3.2 19 6v5.4c0 4.4-2.8 7.6-7 9.1-4.2-1.5-7-4.7-7-9.1V6z"/>',
  cooler: '<path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.8 4.8 12 7l2.2-2.2M9.8 19.2 12 17l2.2 2.2"/>',
  radar: '<path d="M12 12l6.2-6.2A8.8 8.8 0 1 0 20.8 12"/><path d="M14.8 12a2.8 2.8 0 1 1-2.8-2.8"/>',
  gear: '<path d="M12 3.5v8M8.5 3.5h7M12 11.5l-4.2 3.8M12 11.5l4.2 3.8"/><circle cx="7" cy="18" r="2.8"/><circle cx="17" cy="18" r="2.8"/>',
  door: '<path d="M6.5 20.5V4.5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16M4 20.5h16M14.5 12v1.8"/>',
  lock: '<rect x="5.5" y="11" width="13" height="9" rx="2"/><path d="M8.5 11V8.2a3.5 3.5 0 0 1 7 0V11"/>',
  light: '<path d="M10.5 5.5c-3.8 0-6.5 2.9-6.5 6.5s2.7 6.5 6.5 6.5c1.4-1.8 2-4 2-6.5s-.6-4.7-2-6.5zM15.5 8.5l4.5-1.5M16 12h4.8M15.5 15.5l4.5 1.5"/>',
  missile: '<path d="M20.2 3.8c-3.8.2-6.5 1.6-8.9 4L6.5 12.6l4.9 4.9 4.8-4.8c2.4-2.4 3.8-5.1 4-8.9zM6.5 12.6l-3 .4 1.8-3.6 3.6-.5M11.4 17.5l-.4 3 3.6-1.8.5-3.6M6.8 17.2l-2.8 2.8"/>',
  hit: '<path d="M12 3l1.7 5.1 4.8-2.6-2.6 4.8L21 12l-5.1 1.7 2.6 4.8-4.8-2.6L12 21l-1.7-5.1-4.8 2.6 2.6-4.8L3 12l5.1-1.7-2.6-4.8 4.8 2.6z"/>',
  proximity: '<path d="M12 4.2 20.2 19H3.8zM12 9.5v4.8M12 17v.3"/>',
  ping: '<circle cx="12" cy="12" r="1.5"/><path d="M8.3 15.7a5.2 5.2 0 0 1 0-7.4M15.7 8.3a5.2 5.2 0 0 1 0 7.4M5.5 18.5a9.2 9.2 0 0 1 0-13M18.5 5.5a9.2 9.2 0 0 1 0 13"/>',
  mode: '<path d="M4 7.5h9.5M17.5 7.5H20M4 16.5h2.5M10.5 16.5H20"/><circle cx="15.5" cy="7.5" r="2"/><circle cx="8.5" cy="16.5" r="2"/>',
  place: '<path d="M12 20.5s6.5-6 6.5-11a6.5 6.5 0 0 0-13 0c0 5 6.5 11 6.5 11z"/><circle cx="12" cy="9.5" r="2.3"/>',
  action: '<rect x="4.5" y="4.5" width="15" height="15" rx="3.5"/><circle cx="12" cy="12" r="2.8"/>',
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name] ?? ICONS.action;
  return svg;
}

// Right-hand halves, centred on x = 0; `mirrored` draws the left.
const mirrored = (half) => `<g>${half}</g><g transform="scale(-1 1)">${half}</g>`;

/** Generic vehicles seen from above, nose up, about 200 units tall.
 *  Later shapes cover earlier ones. style.css shades each part by its class: far, near, glass, detail. */
const VEHICLES = {
  spaceship: mirrored(`
    <!-- Wing and engine nacelle -->
    <path class="far" d="M18 -22L34 -28 40 -12 72 26 82 54 75 60 66 52 44 48 22 36z"/>
    <path class="far" d="M16 46l14 -4 4 10 -4 24 -12 -4z"/>
    <!-- Wingtip pods -->
    <path class="far" d="M68 18l8 6 2 10 -5 18 -7 -2V22z"/>
    <path class="far" d="M72 26l8 -6 4 4 -2 24 -6 2z"/>
    <!-- Fuselage and canard -->
    <path class="near" d="M0 -100L6 -92 10 -72 18 -48 20 -28 24 -8 26 12 24 44 18 64 12 78 0 84z"/>
    <path class="near" d="M12 -68l12 12 -4 12 -9 -10z"/>
    <!-- Canopy -->
    <path class="glass" d="M0 -78l5 10 2 22 -7 12z"/>
    <path class="glass" d="M0 -34l6 6 -6 8z"/>
    <!-- Panel lines -->
    <path class="detail" d="M0 -58h6M0 -42h8M0 -24h10M0 24l16 4M0 46l14 2M0 66l12 -2M18 -22l-4 18 2 36M24 -8l8 12 2 22M34 -14l34 40 -12 10M42 22l30 26M22 42l4 20M73 28v20M78 28v16"/>`),

  ground: mirrored(`
    <!-- Wheels, front to rear -->
    <path class="far" d="M26 -76h16l4 6v30l-4 6H26v-8l4 -6v-14l-4 -6z"/>
    <path class="far" d="M28 -24h16l4 6v30l-4 6H28v-8l4 -6V-10l-4 -6z"/>
    <path class="far" d="M26 28h16l4 6v30l-4 6H26v-8l4 -6V42l-4 -6z"/>
    <!-- Chassis and front bumper -->
    <path class="near" d="M0 -86h14l11 12v32l2 22v44l-2 20v32l-7 8H0z"/>
    <path class="near" d="M0 -92h10l4 6H0z"/>
    <!-- Windshield and roof glass -->
    <path class="glass" d="M0 -62h16l3 18 -4 10H0z"/>
    <path class="glass" d="M0 -30h14l-3 14H0z"/>
    <!-- Panel and wheel lines -->
    <path class="detail" d="M0 -80h14M0 -72h18M0 -38h16M0 0h24M0 28h22M0 52h22M0 70h18M12 -80l6 22v70l3 42M6 -42v26M10 -36v16M27 -55h11M27 -50h11M29 -3h11M29 2h11M27 48h11M27 53h11"/>`),

  gravlev: mirrored(`
    <!-- Front pod and rear pod -->
    <path class="far" d="M12 -70l14 6 -2 24 -8 8 -5 -10z"/>
    <path class="far" d="M14 16l14 -2 6 12 -4 32 -15 -4 -3 -18z"/>
    <!-- Front vane and rear fin -->
    <path class="far" d="M20 -60l16 6 -4 8 -14 -4z"/>
    <path class="far" d="M22 32l16 2 -2 10 -18 -2z"/>
    <!-- Fuselage and nose panel -->
    <path class="near" d="M0 -98l7 14 4 26 3 40 2 30 2 36 -3 24 -7 16H0z"/>
    <path class="near" d="M0 -86l4 2 2 16 -6 4z"/>
    <!-- Console screen -->
    <path class="glass" d="M0 -54l9 4 -2 16 -7 4z"/>
    <!-- Vents, handlebars and panel lines -->
    <path class="detail" d="M0 -78h7M0 -68h9M0 -24h12M0 0h14M0 22h16M0 60h12M0 76h8M6 -50l6 12v58l3 28M4 -20l6 4v26l3 26M14 -12l10 -6 2 4M14 -4l12 -4v4M12 28h12M14 46l12 -2"/>`),

  boat: mirrored(`
    <!-- Side chine and stern fin -->
    <path class="far" d="M12 -54l12 18 4 24 2 30 -4 26 -10 24v-20l6 -34 -2 -32z"/>
    <path class="far" d="M16 54l8 6v14l-10 4z"/>
    <!-- Hull and foredeck -->
    <path class="near" d="M0 -100l8 16 8 22 6 30 2 40v40l-3 24 -7 14H0z"/>
    <path class="near" d="M0 -92l5 10 5 18 4 20 -14 4z"/>
    <!-- Windshield and inner glass -->
    <path class="glass" d="M0 -34l12 2 4 20 -2 18H0z"/>
    <path class="glass" d="M0 -12l11 2 -2 14H0z"/>
    <!-- Deck lines -->
    <path class="detail" d="M0 -70l6 8M0 -58l10 8M0 -46l13 6M0 16h20M0 32h18M0 54h16M0 74h14M12 -36l6 42v40l-6 22M6 18v50M10 22v42"/>`),
};

/** The player, about 200 units tall (mirrored across X = 0). */
const FIGURES = {
  OnFoot: `<g>
    ${mirrored(`
      <!-- Body -->
      <path class="near" d="M0 -68h7l2 7 17 6c6 2 8 7 9 13l7 50-8 2-10-38-1 24 3 40-3 58H9L6 42 0 12"/>
      <!-- Shoulder, forearm and knee plates -->
      <path class="far" d="M8 -57h8l8 5-3 9-13-4z"/>
      <path class="far" d="M32 -24l5 18-5 2-4-18z"/>
      <path class="far" d="M11 47h10l1 15H12z"/>
      <!-- Suit lines -->
      <path class="detail" d="M0 -38h15M0 -8h18M11 45h11"/>
    `)}
    <!-- Head and visor: whole shapes, so outside mirrored() -->
    <circle class="near" cx="0" cy="-84" r="13"/>
    <path class="glass" d="M-9 -88c3-3 6-4 9-4s6 1 9 4c2 2 2 6 0 8-3 2-6 3-9 3s-6-1-9-3c-2-2-2-6 0-8z"/>
  </g>`,

  Eva: `<g>
    ${mirrored(`
      <!-- Backpack, behind the body -->
      <path class="far" d="M14 -62h22v44H14z"/>
      <!-- Body -->
      <path class="near" d="M0 -66h13l17 7c7 3 9 8 10 15l9 46c1 6-10 8-12 2l-9-32-1 20 5 46-1 42 3 14H10L7 42 0 14"/>
      <!-- Shoulder and knee plates -->
      <path class="far" d="M12 -57l14 5 -3 9 -11-4z"/>
      <path class="far" d="M11 48h12l2 15H12z"/>
      <!-- Suit lines -->
      <path class="detail" d="M0 -40h13v18H0M0 -6h22M10 46h16M33 -11l9-2"/>
    `)}
    <!-- Head and visor: whole shapes, so outside mirrored() -->
    <circle class="near" cx="0" cy="-82" r="19"/>
    <path class="glass" d="M-13 -84c0-8 5-11 13-11s13 3 13 11-5 12-13 12-13-4-13-12z"/>
  </g>`,
};
