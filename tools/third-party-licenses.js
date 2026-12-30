// Writes licenses/THIRD-PARTY.txt: every Rust crate built into the Windows app (normal
// dependencies only, not build tools or test helpers), with its licence and the licence texts
// its package ships. A dev tool; not part of the app. Run from the project folder:
//   cd src-tauri && cargo metadata --format-version 1 --filter-platform x86_64-pc-windows-msvc --locked > ../meta.json
//   node tools/third-party-licenses.js meta.json licenses/THIRD-PARTY.txt
// Also the code of others in ui/vendor, listed below by hand with its version and hash.
// The Star Citizen SDK's own licence and notice are in licenses/starcitizen-sdk.
'use strict';
const crypto = require('crypto');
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

// The decoders in ui/vendor: they unpack compressed 3D models (ui/modelworker.js). Each file must be the one
// named here, so that none is added or updated without its version, hash and licence.
const VENDOR = path.join(__dirname, '..', 'ui', 'vendor');
const SCRIPTS = [
  {
    file: 'draco_decoder_gltf.js',
    sha256: '920bfa417a9942aa8054c6a1b9ab3f71faf9ed61891cc4011002c97e7fac0e9a',
    name: 'Draco 1.5.9, decoder for glTF in JavaScript',
    licence: 'Apache-2.0',
    source: 'https://github.com/google/draco/blob/1.5.9/javascript/draco_decoder_gltf.js',
    note: 'Unmodified. Google made the file with Emscripten, whose runtime in it is under the MIT or NCSA licence.',
    texts: ['draco.txt', 'emscripten.txt'],
  },
  {
    file: 'meshopt_decoder.js',
    sha256: '7dce355e9aec3dc3898539abe028b4982b3e52867e0a9eb1fa243c85a84ff0a4',
    name: 'meshoptimizer 1.3, reference decoder in JavaScript',
    licence: 'MIT',
    source: 'https://github.com/zeux/meshoptimizer/blob/v1.3/js/meshopt_decoder_reference.js',
    note: 'Changed in a few lines, as its first lines say.',
    texts: ['meshoptimizer.txt'],
  },
];
const textOf = (file) => `--- ${file} ---\n${fs.readFileSync(path.join(TEXTS, file), 'utf8').replace(/\r\n/g, '\n').trim()}\n`;
const wrong = fs.readdirSync(VENDOR).filter((file) => {
  const known = SCRIPTS.find((s) => s.file === file);
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(VENDOR, file))).digest('hex') !== known?.sha256;
});
if (wrong.length) {
  console.error(`Not the files listed in SCRIPTS: ${wrong.join(', ')} in ui/vendor. Set the version, hash and licence there.`);
  process.exit(1);
}
const scripts = SCRIPTS.map((s) => [s.name, `Licence: ${s.licence}`, `Source: ${s.source}`, `File: ui/vendor/${s.file}, SHA-256 ${s.sha256}`, s.note, s.texts.map(textOf).join('\n')].join('\n'));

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
${SCRIPTS.map((s) => `- ${s.name} (${s.licence}), to unpack 3D models;\n  its licence follows the crate list.`).join('\n')}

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
fs.writeFileSync(outFile, header + summary.join('\n') + rule + [webview2, ...scripts, ...sections].join(rule));
const unstated = summary.filter((line) => line.endsWith('not stated'));
console.log(`${shipped.size} crates written to ${outFile}${unstated.length ? `; no licence stated: ${unstated.join(', ')}` : ''}`);
console.log(`${Object.keys(UPSTREAM_TEXT).length} crates use a text from tools/licence-texts`);
