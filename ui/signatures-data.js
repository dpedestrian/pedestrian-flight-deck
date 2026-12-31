'use strict';

// The known signature types for signatures.js, one row each. Values: SC_Signature_Scanner by Mallachi (Diftic) on
// GitHub, MIT licence (licenses/signature-values.txt), read out of game 4.7 (March 2026). Compared on 2026-12-30 with GrimHEX (game 4.10.3),
// Prospector Index (UEX data, 4.10), StarVein, SCUplift (5.0.0) and Citizen Starter Guide (5.0): the 26 ship ores
// are the same in all six. Not yet checked in the game for the deck.
// Where things occur: the game's own moon texts by way of the Star Citizen Wiki (5.0.0), GrimHEX for the belts, and
// an undated list of the wiki for the Aaron Halo. These lists are incomplete: not listed does not mean not there.

const MIT_TABLE = 'SC_Signature_Scanner (MIT), game 4.7';
const FIVE = 'six sources agree, game 4.7 to 5.0';

const AREAS = [
  { id: 'halo', name: 'Aaron Halo', source: 'GrimHEX 4.10.3; Star Citizen Wiki, undated' }, { id: 'glaciem', name: 'Glaciem Ring', source: 'GrimHEX 4.10.3' },
  { id: 'keeger', name: 'Keeger Belt', source: 'GrimHEX 4.10.3' }, { id: 'akiro', name: 'Akiro Cluster', source: 'GrimHEX 4.10.3' },
  ...['Hurston', 'Aberdeen', 'Arial', 'Ita', 'Magda', 'Cellin', 'Daymar', 'Yela', 'Lyria', 'Wala', 'microTech', 'Calliope', 'Clio', 'Euterpe'].map((name) => ({ id: name.toLowerCase(), name, source: 'Star Citizen Wiki 5.0.0' })),
];

const EVERY_MOON = 'hurston aberdeen arial ita magda cellin daymar yela lyria wala microtech calliope clio euterpe';
const ore = (name, value, where = '', id = name.toLowerCase()) => ({ id, name, group: 'ship', value, source: FIVE, version: '4.7 to 5.0', sure: 'agreed', also: [], place: 'both', where: where ? where.split(' ') : null, note: null });
const gem = (name, group, where, note) => ({ id: `${group}-${name.toLowerCase()}`, name, group, value: group === 'hand' ? 3000 : 4000, source: MIT_TABLE, version: '4.7', sure: 'agreed', also: [], place: 'ground', where: where ? where.split(' ') : null, note });
const HAND = 'Every hand-mined deposit reads 3,000: the number does not tell which gem.';
const ROC = 'Every vehicle-mined deposit reads 4,000: the number does not tell which gem.';
const hullPiece = (size, value, like) => ({ id: `hull-${size}`, name: `Hull piece, ${size}`, group: 'salvage', value, source: MIT_TABLE, version: '4.7', sure: 'differs', also: [], place: 'space', where: null, note: `From wrecks of ships like the ${like}. GrimHEX gives 2,000 for all debris.` });

const TYPES = [
  ore('Quantainium', 3170, `halo ${EVERY_MOON}`), ore('Stileron', 3185, 'akiro'), ore('Savrilium', 3200, 'glaciem keeger'),
  ore('Ouratite', 3370, 'hurston aberdeen arial'), ore('Riccite', 3385, 'akiro'), ore('Lindinium', 3400, 'glaciem keeger'),
  ore('Beryl', 3540, 'halo wala'), ore('Taranite', 3555, 'cellin yela clio euterpe'), ore('Borase', 3570, 'halo'), ore('Gold', 3585, 'halo'),
  ore('Bexalite', 3600, 'glaciem keeger'), ore('Laranite', 3825, 'halo lyria wala'), ore('Aslarite', 3840, 'halo ita magda'),
  ore('Titanium', 3855, 'halo aberdeen daymar magda'), ore('Tungsten', 3870, 'halo'), ore('Agricium', 3885, 'halo cellin daymar yela'),
  ore('Torite', 3900, 'glaciem keeger akiro'), ore('Hephaestanite', 4180, 'halo arial microtech calliope'), ore('Tin', 4195, 'hurston arial ita'),
  ore('Quartz', 4210, 'cellin daymar yela'), ore('Corundum', 4225, 'halo arial'), ore('Copper', 4240, 'halo lyria clio euterpe'),
  ore('Silicon', 4255, 'halo daymar yela'), ore('Iron', 4270, 'lyria wala microtech calliope'), ore('Aluminum', 4285, 'halo hurston aberdeen arial ita magda'),
  ore('Ice', 4300, 'microtech calliope clio euterpe'),
  // From before game 4.7. Kept because one site still gives them for 4.10; the other says they were removed.
  ...[['C', 4700], ['E', 4900], ['I', 4000], ['M', 4850], ['P', 4750], ['Q', 4870], ['S', 4720]].map(([letter, value]) => ({ id: `asteroid-${letter.toLowerCase()}`, name: `Asteroid type ${letter}`, group: 'ship', value, source: 'Prospector Index, 4.10', version: '4.10', sure: 'doubtful', also: [], place: 'both', where: null, note: 'SC_Signature_Scanner says that game 4.7 removed the asteroid types.' })),
  gem('Beradom', 'vehicle', '', ROC), gem('Feynmaline', 'vehicle', '', ROC), gem('Glacosite', 'vehicle', 'yela', ROC),
  { ...gem('Other', 'vehicle', '', ROC), id: 'vehicle-other', name: 'Any other large deposit' },
  gem('Aphorite', 'hand', EVERY_MOON, HAND), gem('Dolivine', 'hand', EVERY_MOON, HAND), gem('Hadanite', 'hand', 'hurston aberdeen arial ita magda cellin daymar yela', HAND),
  gem('Janalite', 'hand', 'hurston aberdeen arial ita magda cellin daymar lyria wala microtech calliope clio euterpe', `${HAND} Mostly in caves.`),
  gem('Carinite', 'hand', '', HAND), gem('Jaclium', 'hand', '', HAND), gem('Sadaryx', 'hand', '', HAND), gem('Saldynium', 'hand', '', HAND),
  { ...gem('Plants', 'hand', '', 'Plants to harvest. Same value as a salvage panel, but on the ground.'), name: 'Plants to harvest', value: 2000 },
  ...['Flowstone', 'Vlk pearls', 'Irradiated vlk pearls'].map((name) => ({ id: name.toLowerCase().replaceAll(' ', '-'), name, group: 'hand', value: null, silent: true, source: MIT_TABLE, version: '4.7', sure: 'single', also: [], place: 'ground', where: null, note: 'The source says the scanner never shows it.' })),
  { id: 'panel', name: 'Salvage panels', group: 'salvage', value: 2000, source: 'SC_Signature_Scanner 4.7, Prospector Index 4.10, players\' guides 4.0 to 4.8', version: '4.7 to 4.10', sure: 'agreed', also: [], place: 'space', where: ['halo', 'yela'], note: '2,000 for each panel. Places from players\' guides.' },
  hullPiece('small', 1700, 'Avenger'), hullPiece('medium', 1850, 'Ares Inferno'), hullPiece('large', 2400, 'C2 Hercules'), hullPiece('capital', 3000, '890 Jump'),
  { id: 'wreck', name: 'Whole abandoned ship', group: 'salvage', value: null, silent: false, source: null, version: null, sure: 'single', also: [], place: 'both', where: null, note: 'No source gives values. It depends on the ship.' },
];

if (typeof module !== 'undefined') module.exports = { AREAS, TYPES };
