'use strict';

// The asteroid belts for belts.js, and a drive to start with. The places to jump between and the planets in the
// way are not here: they come from the player's own wiki lookup (prospect-data.js).

// Bands: only these three. The survey's whole table needs the permission of those who made it.
const BELT_SURVEY = 'Survey by CaptSheppard, Cornerstone (cstone.space), game 3.16.1, March 2022';
const BANDS = [
  { id: 'halo-5', system: 'Stanton', name: 'Aaron Halo, Band 5', inner: 20230e6, outer: 20407e6, dense: 20320e6, above: 4990e3, below: 5006e3, source: BELT_SURVEY, note: 'The densest band' },
  { id: 'halo-4', system: 'Stanton', name: 'Aaron Halo, Band 4', inner: 20129e6, outer: 20230e6, dense: 20168e6, above: 2897e3, below: 2926e3, source: BELT_SURVEY, marker: 'Selo Station', note: 'Selo Station lies in it (Star Citizen Wiki, game 5.0.0)' },
  { id: 'halo-9', system: 'Stanton', name: 'Aaron Halo, Band 9', inner: 21046e6, outer: 21132e6, dense: 21082e6, above: 2389e3, below: 2411e3, source: BELT_SURVEY, note: 'CRU-L2 lies in it' },
];

// Belts without figures to stop by. `marker`: a place in it that has a marker of its own, so no timing is needed.
const BELT_WIKI = 'Star Citizen Wiki, game 5.0.0';
const OTHER_BELTS = [
  { id: 'halo-rest', system: 'Stanton', name: 'Aaron Halo, other bands', marker: null, note: 'Surveyed by Cornerstone (cstone.space)' },
  { id: 'glaciem', system: 'Nyx', name: 'Glaciem Ring', marker: 'Levski or a Glaciem transit point', note: 'About 15.0 million km from the star. Edges not known.', source: BELT_WIKI },
  { id: 'keeger', system: 'Nyx', name: 'Keeger Belt', marker: "a People's Service Station", note: 'About 48.0 million km from the star. Edges not known.', source: BELT_WIKI },
  { id: 'akiro', system: 'Pyro', name: 'Akiro Cluster', marker: 'Akiro Cluster itself', note: 'Listed as a quantum destination, without a position. Not checked in the game.', source: BELT_WIKI },
  { id: 'pyro-belts', system: 'Pyro', name: 'Pyro asteroid clusters', marker: 'one of the clusters', note: 'No ring is known in Pyro, only clusters about 60 km wide, listed as quantum destinations. Not checked in the game.', source: BELT_WIKI },
];

// Used until the deck has learnt the ship's own drive from a jump (learnDrive in belts.js). An example, not a real
// ship's drive: the shape is what recorded jumps show, the numbers are rounded.
const DRIVES = [
  { name: 'Example: mining ship, top speed 300,000 km/s', drive: { a1: 8e6, v1: 9e7, m: 0.014, top: 3e8 } },
];

if (typeof module !== 'undefined') module.exports = { BANDS, OTHER_BELTS, DRIVES };
