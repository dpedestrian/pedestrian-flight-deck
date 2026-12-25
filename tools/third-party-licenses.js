// Writes licenses/THIRD-PARTY.txt: every Rust crate built into the Windows app (normal
// dependencies only, not build tools or test helpers), with its licence and the licence texts
// its package ships. A dev tool; not part of the app. Run from the project folder:
//   cd src-tauri && cargo metadata --format-version 1 --filter-platform x86_64-pc-windows-msvc --locked > ../meta.json
//   node tools/third-party-licenses.js meta.json licenses/THIRD-PARTY.txt
// The Star Citizen SDK's own licence and notice are in licenses/starcitizen-sdk.
'use strict';
const fs = require('fs');
const path = require('path');

const [metaFile, outFile] = process.argv.slice(2);
const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8').replace(/^\uFEFF/, ''));
const packages = new Map(meta.packages.map((p) => [p.id, p]));
const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));

// Walk the normal (shipped) dependencies from the app itself.
const shipped = new Set();
const queue = [meta.resolve.root];
while (queue.length) {
  const id = queue.pop();
  if (shipped.has(id)) continue;
  shipped.add(id);
  for (const dep of nodes.get(id)?.deps ?? []) {
    if (dep.dep_kinds.some((k) => k.kind === null)) queue.push(dep.pkg);
  }
}
shipped.delete(meta.resolve.root);

// Crates whose package ships no licence file: the text from their repository, kept in
// tools/licence-texts. A new crate without one stops this tool, so the list is never silently short.
const TEXTS = path.join(__dirname, 'licence-texts');
const UPSTREAM_TEXT = {
  'alloc-stdlib': 'alloc-no-stdlib.txt', // github.com/dropbox/rust-alloc-no-stdlib
  'tonic-prost': 'tonic.txt', // github.com/hyperium/tonic
  'webview2-com': 'webview2-rs.txt', // github.com/wravery/webview2-rs
  'webview2-com-macros': 'webview2-rs.txt',
  'webview2-com-sys': 'webview2-rs.txt',
};
const textFor = (p) => UPSTREAM_TEXT[p.name] ?? (p.license === 'MPL-2.0' ? 'MPL-2.0.txt' : null);
const missing = [];
const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense|copyright)([-._].*)?$/i;
const sections = [];
const summary = [];
for (const id of [...shipped].sort((a, b) => {
  const [x, y] = [packages.get(a), packages.get(b)];
  return x.name.localeCompare(y.name) || x.version.localeCompare(y.version);
})) {
  const p = packages.get(id);
  if (p.source?.includes('github.com/cig-oss/starcitizen-sdk')) {
    summary.push(`${p.name} ${p.version}: ${p.license ?? 'Star Citizen SDK licence'}, see licenses/starcitizen-sdk`);
    continue;
  }
  const folder = path.dirname(p.manifest_path);
  const files = fs.readdirSync(folder).filter((f) => LICENSE_FILE.test(f) && fs.statSync(path.join(folder, f)).isFile()).sort();
  const paths = files.map((file) => path.join(folder, file));
  if (p.license_file) {
    const own = path.resolve(folder, p.license_file);
    if (!paths.includes(own) && fs.existsSync(own)) paths.push(own);
  }
  const licence = p.license ?? (p.license_file ? `see ${path.basename(p.license_file)}` : 'not stated');
  summary.push(`${p.name} ${p.version}: ${licence}`);
  if (!paths.length && textFor(p)) paths.push(path.join(TEXTS, textFor(p)));
  if (!paths.length) missing.push(`${p.name} ${p.version}`);
  const texts = paths.map((file) => `--- ${path.basename(file)} ---\n${fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim()}\n`);
  sections.push([
    `${p.name} ${p.version}`,
    `Licence: ${licence}`,
    p.repository ? `Source: ${p.repository}` : null,
    texts.join('\n'),
  ].filter(Boolean).join('\n'));
}

const header = `Third-party software in Pedestrian Flight Deck

Pedestrian Flight Deck is built with the Rust crates listed below. Each is used under its own
licence, as named; where a crate offers a choice (such as "MIT OR Apache-2.0"), any of the
licences may apply. The licence texts the crates ship follow the list.

The Star Citizen SDK's licence and notice are in licenses/starcitizen-sdk.

Also built in:
- The Rust standard library (MIT OR Apache-2.0), https://github.com/rust-lang/rust
- Microsoft's WebView2 loader (WebView2LoaderStatic.lib, from the Microsoft.Web.WebView2 SDK,
  linked in by webview2-com-sys); its licence follows the crate list. The WebView2 runtime itself
  is part of Windows and is not shipped with the app.

The source code of the crates under the Mozilla Public License 2.0 (MPL-2.0) is available from
crates.io and from the repositories listed with them below. The app uses them unmodified.

${summary.length} crates:

`;
const rule = `\n${'='.repeat(78)}\n\n`;
fs.mkdirSync(path.dirname(outFile), { recursive: true });
if (missing.length) {
  console.error(`No licence text for: ${missing.join(', ')}. Add the text from the crate's repository to tools/licence-texts and map it in UPSTREAM_TEXT.`);
  process.exit(1);
}
const webview2 = `Microsoft WebView2 SDK (WebView2LoaderStatic.lib)
Source: https://www.nuget.org/packages/Microsoft.Web.WebView2
--- LICENSE.txt ---
${fs.readFileSync(path.join(TEXTS, 'microsoft-webview2.txt'), 'utf8').replace(/\r\n/g, '\n').trim()}
`;
fs.writeFileSync(outFile, header + summary.join('\n') + rule + [webview2, ...sections].join(rule));
const unstated = summary.filter((line) => line.endsWith('not stated'));
console.log(`${shipped.size} crates written to ${outFile}${unstated.length ? `; no licence stated: ${unstated.join(', ')}` : ''}`);
console.log(`${Object.keys(UPSTREAM_TEXT).length} crates use a text from tools/licence-texts`);
