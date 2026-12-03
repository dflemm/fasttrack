# Setup checklist

Everything here is something only you can do: create an account, generate a key, or paste a value.
Work top to bottom. Each step says where the value goes.

There are three places values go:

- **Server settings**: environment variables on your host. The full list with comments is in `server/.env.example`.
- **Game page settings**: three lines near the top of the script in `preview/template.html`
  (`SERVER_URL`, `GOOGLE_CLIENT_ID`, `APPLE_SERVICE_ID`). After changing them run `node preview/build.mjs`.
- **App settings**: `app/capacitor.config.json`.

## 1. Put the server online

1. Pick a host that runs Node 22 (or a Docker container), supports WebSockets, gives you HTTPS, and offers a
   **persistent disk**. Render, Fly.io and Railway are examples.
2. Deploy this repository. With Docker, use `server/Dockerfile`. Without Docker: run `npm install` in `server/`,
   then `npm start`.
3. Attach a persistent disk and point `DB_FILE` at it (for example `/data/fasttrack.db`). Without this,
   accounts are lost on every redeploy.
4. Server settings to enter:
   - `SESSION_SECRET`: 40 or more random characters. Keep it private.
   - `TRUST_PROXY=1`: set this on any normal host (they all put a proxy in front of your server), so limits apply per visitor.
   - `ALLOWED_ORIGINS`: your web address plus `capacitor://localhost,https://localhost` for the phone apps.
5. Open `https://YOUR-SERVER/health`. You should see `{"ok":true,...}`.
6. Game page settings: set `SERVER_URL` to `https://YOUR-SERVER`, rebuild, and upload `index.html` to GitHub.

The home screen now shows Quick match, My games, and Account and friends. Rooms no longer depend on
browser-to-browser connections.

**Scaling.** One server instance holds live games in memory and accounts in one database file, which is
enough for several thousand people playing at once. Past that you move the database to Postgres
(only `server/db.mjs` changes) and run several instances. Take backups of the database file from day one.

## 2. Email sign-in

1. Sign up with an email sending service and verify the address or domain you will send from.
2. Server settings: `SMTP_URL` and `MAIL_FROM`.

Until this is set, codes are only printed in the server log, so nobody can sign in by email.

## 3. Sign in with Apple (you already have the developer account)

In the Apple Developer site, under Certificates, Identifiers & Profiles:

1. **App ID**: create one with your bundle ID (for example `com.yourname.fasttrack`). Turn on
   **Sign in with Apple** and **Push Notifications**.
2. **Services ID** (for the web version and Android): create one (for example `com.yourname.fasttrack.web`),
   enable Sign in with Apple on it, and add your web address as a domain and return URL.
3. **Key**: create one with **Sign in with Apple** and **Apple Push Notifications service** enabled.
   Download the `.p8` file (you can only download it once) and note the **Key ID**. Your **Team ID** is on
   the Membership page.
4. Server settings:
   - `APPLE_CLIENT_IDS`: bundle ID and Services ID, comma separated
   - `APPLE_TEAM_ID`, `APPLE_KEY_ID`
   - `APPLE_PRIVATE_KEY`: the contents of the `.p8` file on one line, with `\n` where the line breaks were
   - `APPLE_BUNDLE_ID`: the bundle ID (used for notifications)
5. Game page settings: `APPLE_SERVICE_ID` = the Services ID.
6. App settings: `appId` in `app/capacitor.config.json` = the bundle ID.

## 4. Google sign-in

1. Create a Google Cloud project and set up the OAuth consent screen.
2. Create three OAuth client IDs: **Web application** (add your web address as an authorized origin),
   **iOS** (your bundle ID), and **Android** (package name plus the SHA-1 of your signing key).
3. Server settings: `GOOGLE_CLIENT_IDS` = all three, comma separated.
4. Game page settings: `GOOGLE_CLIENT_ID` = the **Web application** one.
5. iOS needs the reversed iOS client ID added as a URL scheme in Xcode; the social login plugin's guide
   shows where.

## 5. Android notifications

1. Create a Firebase project and add an Android app with your package name.
2. Download `google-services.json` and put it in `app/android/app/` (after step 6 creates that folder).
3. In Firebase project settings, Service accounts, generate a new private key.
4. Server settings: `FCM_SERVICE_ACCOUNT` = that JSON file's contents on one line.

## 6. Build the phone apps

You need a Mac with Xcode for iOS, and Android Studio for Android.

```
node preview/build.mjs       # in the repository root, after the game page settings are filled in
cd app
npm install
npx cap add ios
npx cap add android
npm run ios                  # opens Xcode
npm run android              # opens Android Studio
```

The app icon and launch screen artwork (the board seen from above) are in `app/assets/`. Capacitor's assets
tool turns them into every size both stores need: in `app/`, run `npx @capacitor/assets generate` after adding
the platforms. If its options have changed, check that tool's README.

In Xcode: choose your team, then add the **Sign in with Apple** and **Push Notifications** capabilities.
Run on your phone, then Archive and upload to TestFlight.

In Android Studio: build a signed app bundle and upload it to a closed testing track in Play Console.

## 7. Store listings

- Create the Google Play developer account. A new personal account must run a closed test with
  12 testers for 14 days before it can publish.
- Both stores need a privacy policy at a public address. `legal/privacy-policy-template.md` is a starting
  draft; have a lawyer review it, especially if children may play.
- Google also needs a web page where someone can ask for account deletion. `legal/delete-account.html` is
  ready to host; put your contact email in it.
- Fill in the data-collection forms: the game collects a display name and, for signed-in players, an email
  address or an Apple/Google account identifier, plus a notification token.
- Clear the name "Fast Track" with a trademark search or attorney before submitting.
- Screenshots, icon, description and age rating.

## 8. Promo codes for friends and family

A promo code gives one player every premium feature (all boards, and no ads once ads exist).

1. Server settings: `ADMIN_KEY` = a private password of 20 or more characters. Keep it to yourself.
2. Open `https://YOUR-SERVER/admin`, type that key, write who the code is for, and press **Create a code**.
3. Send the code (it looks like `FT-ABCD-EFGH`). They open the game, go to **Account**, **Premium**, and enter it.

Each code works once and stays with that player's account. The page lists every code and who used it, and
**Cancel** takes premium away again. Ask people to sign in (email, Apple or Google) so the code follows them
to a new phone; a code used as a guest moves into their account when they sign in.

## 9. Store purchases and ads (Android and iPhone apps)

The code is in place and switched off. Nothing changes for players until the settings below are filled in.
Start with Android; the same steps with the Apple names apply to iPhone later.

**What players get**
- A **Store** button on the home screen with two one-time purchases: *Premium boards* (every ★ board and
  Custom colors) and *Remove ads*, plus **Restore purchases**.
- One full-screen ad after a finished game against bots or a quick match. Never after a friends' room,
  pass and play or the tutorial, and never for anyone who bought Remove ads or used a promo code.
- Purchases are recorded against the account on your server, so they follow a signed-in player to any device,
  including the web page (which shows what they own but cannot sell).

**A. Google Play**
1. In Play Console, create the app, then set up a payments profile (Setup, Payments profile).
2. Upload a first build to the *Internal testing* track. In-app products cannot be created before a build exists.
3. Monetize, Products, In-app products: create two **one-time** products with exactly these ids:
   `premium_boards` and `remove_ads`. Set prices and activate them.
4. Setup, License testing: add your own Google account so test purchases are free.

**B. RevenueCat** (checks purchases with Google and Apple so your server does not have to)
1. Create a project, add a *Play Store* app with your package name, and upload the Google service account
   credentials it asks for (its guide walks through creating them; they can take a day to become active).
2. Products: import `premium_boards` and `remove_ads`.
3. Entitlements: create two entitlements with the **same ids**, `premium_boards` and `remove_ads`, and attach
   the matching product to each.
4. Copy two keys: the **public Android SDK key** (starts `goog_`) and a **secret API key** (starts `sk_`).
5. Integrations, Webhooks: add `https://YOUR-SERVER/store/webhook` and make up a long Authorization value.
   This lets refunds reach your server even when the player's app is closed.

**C. AdMob**
1. Create an account, add the Android app, and create one **Interstitial** ad unit.
2. Copy the **app id** (has a `~` in it) and the **ad unit id** (has a `/` in it).
3. Privacy & messaging: create the European consent message (and the US states one if offered).
4. Publish an `app-ads.txt` file on your website when AdMob asks for it.

**D. Fill in the settings**
1. In `site.json` (top of the repository), fill in the `store` section:
   - `revenuecatAndroidKey`: the `goog_...` key
   - `admobAndroidAppId`: the id with `~`
   - `admobAndroidInterstitial`: the id with `/`
   - `testAds`: leave `true` while testing. **Set it to `false` only for the build you release.**
     Tapping your own live ads can get an AdMob account suspended.
2. In Fly's Secrets add `REVENUECAT_SECRET` (the `sk_...` key) and `REVENUECAT_WEBHOOK_AUTH` (the value from B5).
   **Adding `REVENUECAT_SECRET` is the switch that opens the store**: from then on the ★ boards are locked
   for everyone who has not bought them or used a promo code, on the web as well as in the apps.
3. Rebuild and sync:
   ```
   node preview/build.mjs
   cd app
   npm install
   npm run sync        # also writes the AdMob app id into the Android and iOS projects
   npm run android     # opens Android Studio
   ```

**E. Test on a real Android phone** (purchases do not work in an emulator without Google Play)
- Install the build from the Internal testing track, signed in to Google Play with your license-tester account.
- Home screen shows the Store button; ★ boards are greyed out when starting a game.
- Finish a game against bots: a Google test ad appears after the result.
- Buy Premium boards with the test card Google offers: the boards unlock, and the Store row says "Yours".
- Buy Remove ads: no ad after the next game.
- Delete and reinstall the app, tap Restore purchases: both come back.
- Open the web page signed in to the same account: both show as yours there too.

**iPhone later**: create the same two products in App Store Connect as *non-consumable*, add an App Store app
in RevenueCat (it needs an In-App Purchase key), add the iOS app and ad unit in AdMob, fill in the three iOS
values in `site.json`, and add the **In-App Purchase** capability in Xcode. `npm run sync` writes the AdMob id
and the tracking-permission wording into the iOS project.

**Rules to know**
- Before release, update the privacy policy and both stores' data-safety forms to say the app shows ads
  and uses an advertising id.
- Google Play has extra rules for apps aimed at children. If you list the game for under-13s, ads must be
  set up for that; ask before choosing that audience.

## What has and has not been tested

Tested here with real browsers against a local server: guest accounts, email sign-in (in test mode, where
the code is shown instead of emailed), rooms, invites by code, rejoining, quick match, friends, My games,
at-your-own-pace rooms, and account deletion.

Written but not testable without your accounts: Google and Apple sign-in, sending real email,
notifications on iOS and Android, and the iOS and Android builds themselves. Expect some fixing when you
first run these with real keys.
- **Store purchases and ads**: tested against stand-ins for RevenueCat and for the two app plugins (`preview/store_test.py`), and the native setup script was run on a generated Android project. Never run on a real phone, against the real stores, or built with Android Studio or Xcode.

