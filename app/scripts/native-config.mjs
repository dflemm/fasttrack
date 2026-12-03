// Writes the store and ad settings from ../site.json into the generated Android and iOS projects.
// Run by "npm run sync" (and safe to run again at any time): it only adds what is missing or updates its own lines.
//   Android: the AdMob app id (the app will not start without one once the ads plugin is installed), and a
//            launch mode that lets Google Play's purchase screen return to the game.
//   iOS:     the AdMob app id, the tracking question's wording, and the ad network id, in Info.plist.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
let store = {};
try { store = JSON.parse(readFileSync(join(app, '..', 'site.json'), 'utf8')).store || {}; } catch (e) { console.log('native-config: no site.json found, using test values'); }
// Google's public sample app ids. They show test ads only, and let the app run before you have your own.
const TEST = { android: 'ca-app-pub-3940256099942544~3347511713', ios: 'ca-app-pub-3940256099942544~1458002511' };
const okId = (v) => typeof v === 'string' && /^ca-app-pub-\d{16}~\d{6,12}$/.test(v);
const ids = { android: okId(store.admobAndroidAppId) ? store.admobAndroidAppId : TEST.android, ios: okId(store.admobIosAppId) ? store.admobIosAppId : TEST.ios };
for (const k of ['admobAndroidAppId', 'admobIosAppId']) if (store[k] && !okId(store[k])) console.log(`native-config: ${k} in site.json does not look like an AdMob APP id (ca-app-pub-...~...). Using Google's test id instead.`);

// ---------- Android ----------
const manifest = join(app, 'android/app/src/main/AndroidManifest.xml'), strings = join(app, 'android/app/src/main/res/values/strings.xml');
if (existsSync(manifest) && existsSync(strings)) {
  let m = readFileSync(manifest, 'utf8'), s = readFileSync(strings, 'utf8');
  if (!m.includes('com.google.android.gms.ads.APPLICATION_ID')) {
    m = m.replace(/(<application\b[^>]*>)/, `$1\n        <meta-data android:name="com.google.android.gms.ads.APPLICATION_ID" android:value="@string/admob_app_id" />`);
  }
  // Google Play's purchase screen needs the game's screen to be "singleTop" (or standard); Capacitor's default is singleTask.
  m = m.replace(/android:launchMode="singleTask"/, 'android:launchMode="singleTop"');
  const line = `    <string name="admob_app_id">${ids.android}</string>`;
  s = /<string name="admob_app_id">[^<]*<\/string>/.test(s) ? s.replace(/[ \t]*<string name="admob_app_id">[^<]*<\/string>/, line) : s.replace('</resources>', line + '\n</resources>');
  writeFileSync(manifest, m); writeFileSync(strings, s);
  console.log(`native-config: Android set up (AdMob app id ${ids.android === TEST.android ? "Google's test id" : ids.android}).`);
} else console.log('native-config: no Android project yet (run "npx cap add android" first).');

// ---------- iOS ----------
const plist = join(app, 'ios/App/App/Info.plist');
if (existsSync(plist)) {
  let p = readFileSync(plist, 'utf8');
  const set = (key, xml) => {
    const re = new RegExp(`\\s*<key>${key}</key>\\s*(<string>[^<]*</string>|<array>[\\s\\S]*?</array>|<true/>|<false/>)`);
    p = re.test(p) ? p.replace(re, `\n\t<key>${key}</key>\n\t${xml}`) : p.replace(/<\/dict>\s*<\/plist>\s*$/, `\t<key>${key}</key>\n\t${xml}\n</dict>\n</plist>\n`);
  };
  set('GADApplicationIdentifier', `<string>${ids.ios}</string>`);
  set('NSUserTrackingUsageDescription', '<string>This lets the ads shown after a game be more relevant to you. The game works the same either way.</string>');
  if (!p.includes('SKAdNetworkItems')) set('SKAdNetworkItems', '<array>\n\t\t<dict>\n\t\t\t<key>SKAdNetworkIdentifier</key>\n\t\t\t<string>cstr6suwn9.skadnetwork</string>\n\t\t</dict>\n\t</array>');
  writeFileSync(plist, p);
  console.log(`native-config: iOS set up (AdMob app id ${ids.ios === TEST.ios ? "Google's test id" : ids.ios}).`);
} else console.log('native-config: no iOS project yet (run "npx cap add ios" on a Mac first).');
