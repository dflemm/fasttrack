// Bundles the rules engine and inlines it into the preview page.
import { buildSync } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = buildSync({
  entryPoints: [join(root, 'engine/src/engine.ts')], bundle: true, format: 'iife', globalName: 'FT',
  minify: true, write: false, target: 'es2019',
});
// Home-screen and tab icons are embedded so the single page carries them. Make them with preview/make_icons.py.
const icon = (name) => { const f = join(root, 'icons', name); return existsSync(f) ? 'data:image/png;base64,' + readFileSync(f).toString('base64') : 'data:,'; };
const esc = (x) => x.replace(/<\/script/g, '<\\/script');
const js = esc(out.outputFiles[0].text);
// PeerJS (MIT) makes the direct browser-to-browser connection for games with friends.
const peer = esc(buildSync({
  stdin: { contents: "import { Peer } from 'peerjs'; window.Peer = Peer;", resolveDir: root }, bundle: true, format: 'iife',
  minify: true, write: false, target: 'es2019', legalComments: 'none',
}).outputFiles[0].text);
const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC'; // shown at the bottom of Options
const html = readFileSync(join(root, 'preview/template.html'), 'utf8').replace('/*ENGINE*/', () => js).replace('/*PEER*/', () => peer)
  .replace('/*ICON64*/', () => icon('icon-64.png')).replace('/*ICON180*/', () => icon('icon-180.png')).replace('/*BUILD*/', () => stamp);
// The same stamp goes to the server, which reports it at /health, so you can see at a glance that both halves are up to date.
writeFileSync(join(root, 'server/build.txt'), stamp + '\n');
// The same rules engine, as a module the game server imports.
buildSync({ entryPoints: [join(root, 'engine/src/engine.ts')], bundle: true, format: 'esm', platform: 'node', target: 'node20', outfile: join(root, 'server/engine.mjs') });
mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist/index.html'), html);
// The published copy (GitHub Pages, and the page the game server itself serves) is pointed at your game server.
// The address comes from site.json in the repository root; dist/index.html stays serverless for the preview.
let serverUrl = '', store = {};
try { const site = JSON.parse(readFileSync(join(root, 'site.json'), 'utf8')); serverUrl = String(site.serverUrl || ''); store = site.store && typeof site.store === 'object' ? site.store : {}; } catch (e) {}
// Store and ad settings for the phone apps. Only the public keys and ad unit ids go into the page; nothing here is secret.
const storeConfig = {};
for (const k of ['revenuecatAndroidKey', 'revenuecatIosKey', 'admobAndroidInterstitial', 'admobIosInterstitial']) if (typeof store[k] === 'string' && /^[\w~\/-]{0,120}$/.test(store[k]) && store[k]) storeConfig[k] = store[k];
storeConfig.testAds = store.testAds !== false;
if (serverUrl && !/^(same|https:\/\/[a-z0-9.-]+(:\d+)?)$/i.test(serverUrl)) throw new Error('site.json: serverUrl must look like https://your-app.fly.dev');
const marker = "const SERVER_URL = '';";
if (!html.includes(marker)) throw new Error('SERVER_URL line not found in template');
const storeMarker = 'const STORE_CONFIG = {};';
if (!html.includes(storeMarker)) throw new Error('STORE_CONFIG line not found in template');
writeFileSync(join(root, 'index.html'), html.replace(marker, () => `const SERVER_URL = ${JSON.stringify(serverUrl)};`).replace(storeMarker, () => `const STORE_CONFIG = ${JSON.stringify(storeConfig)};`));
if (serverUrl) console.log('index.html uses the game server at', serverUrl);
console.log('dist/index.html', (html.length / 1024).toFixed(1) + ' KB');
