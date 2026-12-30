// Checks every colour theme and alert-colour set in ui/style.css: text contrast on the panels and
// dialogs, dark text on accent and alert colours, and that the alert colours stay apart from each
// other and from the theme's fill and group colours (shields, picture, health, fuel), with normal vision and simulated colour blindness (Machado 2009).
// Also the colours of loads (--load-*), which all themes share: text on them, and that they stay apart from each other and from the alert colours.
// Run from the project folder: node tools/check-themes.js ui/style.css. A dev tool; not part of the app.
const fs = require('fs');
const css = fs.readFileSync(process.argv[2], 'utf8');
const block = (sel) => { const i = css.indexOf(sel + ' {'); if (i < 0) throw sel; return css.slice(i, css.indexOf('}', i)); };
const vars = (text) => Object.fromEntries([...text.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const rgb = (v) => { v = v.trim(); if (v.startsWith('#')) { const h = v.slice(1); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); } return v.split(/\s+/).map(Number); };
const themes = { blue: vars(block(':root, [data-theme="blue"]')) };
for (const n of ['yellow', 'green', 'amber', 'teal', 'contrast', 'dark', 'vivid']) themes[n] = vars(block(`[data-theme="${n}"]`));
for (const n of Object.keys(themes)) themes[n] = { ...themes.blue, ...themes[n] }; // :root always matches the blue block
const GROUPS = ['shield', 'craft', 'vital', 'fuel']; // each is the fill unless the theme sets it
for (const T of Object.values(themes)) for (const g of GROUPS) if (!T[g + '-rgb'] || T[g + '-rgb'].startsWith('var(')) T[g + '-rgb'] = T['fill-rgb'];
const alertSets = { standard: "std", redgreen: "rg", blueyellow: "by" };
const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const unlin = (c) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const lum = (c) => { const [r, g, b] = c.map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const M = { // Machado et al. 2009, severity 1.0, on linear RGB
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
};
const sim = (c, m) => { if (!m) return c; const l = c.map(lin); return m.map((row) => unlin(Math.min(1, Math.max(0, row[0] * l[0] + row[1] * l[1] + row[2] * l[2])))); };
const oklab = (c) => {
  const [r, g, b] = c.map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
};
const dE = (a, b, m) => { const [p, q] = [oklab(sim(a, m)), oklab(sim(b, m))]; return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
let fails = 0, warns = 0;
const out = [];
for (const [tn, T] of Object.entries(themes)) {
  for (const [an, A] of Object.entries(alertSets)) {
    const panel = rgb(T.panel), surface = rgb(T.surface);
    const al = { warning: rgb(T[A + "-warning"]), danger: rgb(T[A + "-danger"]), good: rgb(T[A + "-good"]) };
    const lines = [];
    const need = (label, value, min, soft) => { if (value < min) { lines.push(`${soft ? 'WARN' : 'FAIL'} ${label} ${value.toFixed(1)} < ${min}`); soft ? warns++ : fails++; } };
    for (const bg of [['panel', panel], ['dialog', surface]]) {
      need(`ink on ${bg[0]}`, contrast(rgb(T.ink), bg[1]), 7);
      need(`quiet on ${bg[0]}`, contrast(rgb(T.quiet), bg[1]), 4.5);
      need(`dim on ${bg[0]}`, contrast(rgb(T.dim), bg[1]), 3);
      need(`accent on ${bg[0]}`, contrast(rgb(T.accent), bg[1]), 3);
      for (const [k, c] of Object.entries(al)) need(`${k} text on ${bg[0]}`, contrast(c, bg[1]), 4.5);
    }
    need('fill on panel', contrast(rgb(T.fill), panel), 3);
    for (const g of GROUPS) need(`${g} on panel`, contrast(rgb(T[g + '-rgb']), panel), 3);
    need('dark text on accent', contrast(rgb(T['on-accent']), rgb(T.accent)), 4.5);
    for (const [k, c] of Object.entries(al)) need(`dark text on ${k}`, contrast(rgb(T['on-accent']), c), 4.5);
    // Separation: the alert colours from each other and from the fill (bars, shields, ship outline).
    // A group colour turns to warning or danger at those levels, so it must stay apart from both.
    const set = { fill: rgb(T.fill), ...al, ...Object.fromEntries(GROUPS.map((g) => [g, rgb(T[g + '-rgb'])])) };
    const pairs = [['warning', 'danger'], ['warning', 'good'], ['danger', 'good'], ['fill', 'warning'], ['fill', 'danger'], ['fill', 'good'],
      ...GROUPS.flatMap((g) => [[g, 'warning'], [g, 'danger']])];
    const visions = an === 'redgreen' ? [['normal'], ['deutan', M.deutan], ['protan', M.protan]]
      : an === 'blueyellow' ? [['normal'], ['tritan', M.tritan]] : [['normal']];
    for (const [vn, m] of visions) {
      for (const [a, b] of pairs) {
        const d = dE(set[a], set[b], m);
        if (vn === 'normal') need(`${a}/${b} apart (normal)`, d, 15);
        else need(`${a}/${b} apart (${vn})`, d, 8, d >= 6);
      }
    }
    out.push(`${tn.padEnd(9)} ${an.padEnd(11)} ${lines.length ? lines.join('; ') : 'ok'}`);
  }
}
{
  const load = Object.fromEntries(Object.entries(vars(css)).filter(([k]) => k.startsWith('load-')).map(([k, v]) => [k.slice(5), rgb(v)]));
  const { light, dark, ...all } = load;
  const names = Object.keys(all);
  const lines = [];
  const need = (label, value, min, soft) => { if (value < min) { lines.push(`${soft ? 'WARN' : 'FAIL'} ${label} ${value.toFixed(1)} < ${min}`); soft ? warns++ : fails++; } };
  const blind = Object.entries(M);
  for (const n of names) need(`text on load ${n}`, contrast(all[n], n === 'rest' || n.endsWith('-1') ? dark : light), 4.5);
  names.forEach((a, i) => names.slice(i + 1).forEach((b) => {
    const kin = a[0] === b[0]; // Two shades of one contract. The first three are the furthest apart.
    const far = [a, b].every((n) => Number(n.slice(2)) <= 3);
    need(`load ${a}/${b} apart (normal)`, dE(all[a], all[b]), kin ? (far ? 10 : 5) : 15);
    for (const [vn, m] of blind) { const d = dE(all[a], all[b], m); need(`load ${a}/${b} apart (${vn})`, d, kin ? (far ? 10 : 5) : 8, !kin && d >= 6); }
  }));
  const alerts = new Set(Object.values(themes).flatMap((T) => Object.values(alertSets).flatMap((s) => ['warning', 'danger', 'good'].map((k) => `${s} ${T[`${s}-${k}`]}`))));
  for (const alert of alerts) {
    const [set, colour] = [alert.slice(0, 2), rgb(alert.slice(alert.indexOf(' ') + 1))];
    for (const n of names) {
      // The grey is as light as the alert colours, but has no colour.
      need(`load ${n} apart from alert ${alert} (normal)`, dE(all[n], colour), n === 'rest' ? 10 : 15);
      for (const [vn, m] of set === 'rg' ? blind.slice(0, 2) : set === 'by' ? blind.slice(2) : []) { const d = dE(all[n], colour, m); need(`load ${n} apart from alert ${alert} (${vn})`, d, 6); }
    }
  }
  out.push(`loads ${String(names.length).padStart(3)} colours  ${lines.length ? lines.join('; ') : 'ok'}`);
}
console.log(out.join('\n'));
console.log(`\n${fails} fail, ${warns} warn (6 to 8 under colour blindness: allowed only with words or blinking as well)`);
process.exitCode = fails ? 1 : 0;
