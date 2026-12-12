# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Sale Scout is a price-tracking app with two independently-deployed halves:

- **Flutter client** (repo root, `lib/`) — built and served as a **web PWA**. Deployed to Firebase Hosting (project `sale-scout-ff2a5`, live at https://sale-scout-ff2a5.web.app).
- **Node/Express scraper API** (`sale_scout_api/`) — a separate service deployed to Render at `https://sale-scout-api.onrender.com`. This base URL is **hardcoded** in `lib/main.dart`; there is no env/config indirection on the client side.

The two communicate over plain HTTP GET requests. The client owns all state (in Firestore); the API is stateless except for sending FCM pushes.

## New app: `scout/` (Dec 2026) — this is what's live on Firebase Hosting

`scout/` replaces the Flutter client and the Render API. The Flutter code and `sale_scout_api/` are kept for reference but are no longer deployed by anything here.

- `scout/public/` — the web app (single `index.html`, Firebase JS SDK compat 10.12.2). Served at https://sale-scout-ff2a5.web.app. Theme: olive drab + coyote tan, matching the Time Trace range app.
- `scout/functions/` — Firebase Functions (2nd gen, Node 22, codebase `scout`):
  - `search` → `/api/search?q=` (hosting rewrite). Requires a Firebase ID token. Google Shopping via SerpAPI (`SERPAPI_KEY` Firebase secret). Results cached 30 min in `searchCache/{sha1}`.
  - `scanNow` → `POST /api/scan`. Re-checks the caller's items.
  - `hourlyScan` — every 12 hours (name kept from when it was hourly), scans every user with `scoutCount > 0`, writes alerts, sends FCM push to `scoutTokens`.
  - `search.js` (scoring, ported from `sale_scout_api/server.js`) and `scan.js` (drop detection) are pure and testable without Firebase.
- Major stores: `search.js` `isMajor()` (MAJOR set + brand's own store). `sortDeals` ranks major+confident first; the app shows them on top and folds the rest under "Other sellers" unless the user turns off Settings → Only show major stores (`scoutAllStores`).
- Barcode scanner: app loads html5-qrcode 2.3.8 (jsdelivr) on demand; falls back to photo (`scanFile`) or typed digits. Server treats 8–14 digit queries as barcodes (`isBarcode`): skips word scoring and uses Google's top result's store list.
- Shared links: `input.js` `toQuery()` turns typed/shared text into a query (strips links and "check out this…" boilerplate, follows short links like a.co for the page title). App reads `?q=` (iPhone Shortcut) and `?title/text/url` (Android share_target in manifest) after sign-in.
- Deal rating: `deal.js` `rateDeal()` → great/fair/wait using the shared `priceLog/{sha1(title)}` history (`days: {date: lowest major price}`, written on every fresh lookup, ~120 days), the store's "was" price, and the spread vs other major stores. Returned as `deal` from search and saved on items by scans.
- Popular list: `hourlyScan` → `buildPopular()` writes `stats/popular` (top 20 products by number of trackers; names/counts only). Rules let signed-in users read `stats/*`. App shows it on the Recon tab; tapping searches with `t=<token>` so it hits the shared cache.
- Search cache is keyed on the product token when known (`tok|…`), else the query (`q|…`), so everyone tracking a product shares one search per 30 min. Cache version `v: 3`.
- Fake-seller guard: `sortDeals()` → `dropTooCheap()` hides unknown (non-major, non-resale) sellers below 60% of the lowest confident major-store price, or below 45% of the median when no major store is listed. Big stores and labeled resale are never hidden.
- Resale marketplaces (`isResale`: eBay, Mercari, StockX…) are never `sure`, never major, never the best price or the basis of a rating. `brandStore()` adds a link to the brand's own site (Nike.com etc.) when Google doesn't list it.
- Manual workflows: `scout-probe.yml` (real searches, prints store lists; ~2 SerpAPI searches per query), `scout-logs.yml` (function errors), `scout-run-scan.yml` (run the scheduled scan now).
- Sizes: for apparel/shoe searches (`APPAREL` regex in the app) the price board shows Men's/Women's/Kids' + size. Gender is added to the search query; the size number is NOT (it pulls in single-size resale listings) — it's stored as `item.fit {g,size}`, shown on cards, and added to drop alerts ("Check size X is in stock"). Last choice saved as `users/{uid}.scoutFit` to prefill.
- Sign-in: email/password and Google (`signInWithPopup`, falls back to redirect). Google must be enabled in Firebase Authentication. Apple sign-in waits for the Apple developer account.
- Walkthrough: 3-step intro for new users with no items (`users/{uid}.scoutOnboarded`).
- Usage stats: `bump()` writes counters to `metrics/{YYYY-MM-DD}` (active users via `metrics/{day}/u/{uid}`); searches/barcodes/sharedIn counted in `search`, others via `POST /api/event` (`track`, `storeClick`, `share`, `open`, `signup`).
- Owner: the `OWNER_EMAIL` secret (GitHub secret → Firebase secret, "none" until set) marks that account with an `owner` custom claim on its next app open. Owner sees Settings → "Owner: stats & feedback" (also `/#admin`). Rules: only `owner` can read `metrics` and `feedback`. Never hardcode the email: the repo is public.
- Feedback: `POST /api/feedback` saves `feedback/{id}` and pushes it to the owner's `scoutTokens`. (A Firestore-trigger version needed IAM changes the deploy account can't make, so avoid event triggers.)
- Deal links: `POST /api/share {q,t,size}` snapshots the server's own (cached) results into `shares/{id}`; `/d/<id>` → `dealPage` renders a public page with link-preview tags, affiliate links and a "Track this price free" button carrying `?ref=<uid>`.
- Invites: `?ref=<uid>` is kept in localStorage until signup; the `signup` event credits the inviter `scoutBonusSlots` (+1, max 10) once. Slot limit in the app is `5 + min(10, scoutBonusSlots)`. When slots are full, Track it opens a prompt: invite a friend, or save to the watchlist. `scoutBonusSlots/scoutReferrals/scoutReferredBy/scoutJoined` are server-set only (rules).
- Best Buy: `bestbuy.js` puts Best Buy's own API price on fresh lookups when the `BESTBUY_API_KEY` secret is set (else "none" = off).
- Affiliate links: `scout/functions/affiliates.js` holds the IDs (Amazon `amazonTag`, Impact tracking-link bases for Walmart/Target/Best Buy). Empty = plain links. Deals are tagged on the way out of `cachedSearch`; the cache keeps plain links. The app shows an affiliate disclosure (required by Amazon/FTC) on the price board and in Settings.
- "I bought this" (price adjustment watch): `item.bought {store, paid, at, until, days}` (days 0 = store doesn't refund drops). Policies live in the app's `POLICY` table (Target 14, Best Buy 15/60 members, Costco 30, Kohl's 14, Macy's 10, Apple 14; Walmart/Amazon none; checked Dec 2026, re-check periodically). `scan.js` watches only the store it was bought from and alerts `kind:'refund'` (or `'cheaper'`) once per new low; The modal asks whether it was clearance/doorbuster/another seller (`excluded:true` → `days:0`, so alerts say 'cheaper', not 'refund') and lets the person edit the watch-until date (≤120 days after purchase); "Edit purchase or deadline" reopens it prefilled. bought items skip normal drop alerts, don't use a slot (max 10 open), stop being searched when the window closes, and are removed a week later.
- "Did you buy it?": tapping a store with a refund policy (`POLICY` days > 0) on the price board saves `localStorage['ss-pending']` (product snapshot, store, price, time). On return (`visibilitychange` or app open), after 3 minutes and within 7 days, and only if no other modal/sheet is open and the product isn't already a watched purchase (matched by id, token or query), the app asks once. Yes → "I bought this" prefilled; Not yet → ask again in a day; No → forget.
- Price-match helper: app `PM` table (Best Buy with its qualified competitors, Home Depot). Shows a card + proof screen when the store is on the board and a qualifying store is cheaper. Best Buy is skipped during its Thanksgiving blackout.
- Size status: Google's size picker (`variants`, only the Size group kept, cache `v: 4`) says whether a size is in stock somewhere (not per store). `sizeStatus()` in `scan.js` (copied in the app) → `item.sizeOk` 'in'/'out'; `kind:'size'` alert when it goes out → in.
- Gift lists: `lists/{id} {name, owner, members, names, items, code}`; `POST /api/list` (create/join/leave/rename/delete; max 3 owned, 12 members); members edit `items` directly (rules, max 15). Claims in `lists/{id}/claims/{itemId}`, readable by members except the person who added the item (read one doc at a time; no queries). Invite link `/?list=<id>.<code>&ref=<uid>`. `hourlyScan` → `scanLists()` re-checks items and alerts every member (`kind:'list'`), only for lists with 2+ members (so a solo list can't get around the slot limit).
- Watchlist: `users/{uid}.scoutWatch` (max 50), saved items that are never scanned on a schedule (no SerpAPI cost). Tapping one runs a normal search and refreshes its last-seen price; tracking it removes it from the watchlist (one write with the items, to avoid the snapshot race).
- Phone apps (`scout/mobile`, Capacitor 8, app id `com.salescoutapp.app`): a native shell that loads the live site (`server.url`) and adds "SaleScoutApp" to the user agent. The site detects that (`NATIVE`, `PLAT`) and uses native plugins through `@capacitor/core` from jsdelivr: Google/Apple sign-in (`@capacitor-firebase/authentication`, `skipNativeAuth`, then `signInWithCredential`), push (`@capacitor-firebase/messaging`, token saved to `scoutTokens`), barcode (`@capacitor-mlkit/barcode-scanning`). Plugin proxies are thenable: never return one from an async function (`nplugin()` wraps it as `{p}`). `android/` and `ios/` are generated in CI by `scripts/prepare-*.sh` (not committed). Firebase config in `scout/mobile/config/` comes from the `scout-mobile-setup.yml` workflow (re-run it after enabling Google/Apple sign-in or adding the signing key's SHA-1). `scout-mobile-build.yml` builds the Android test APK (published to the `android-test` release), a signed `.aab` when `ANDROID_KEYSTORE_B64`/`ANDROID_KEYSTORE_PASSWORD` secrets exist (key alias `upload`), and an iOS simulator compile check. Signed iOS builds still need the Apple Developer account.
- Store requirements: Settings → Delete my account (`POST /api/account`, confirm `DELETE`), `privacy.html`, `support.html` (public contact form → `/api/feedback` with `contact` email, kind `support`).
- Drop detection (`scan.js`): compares the first confident, non-resale deal (`bestDeal`), never resale/unsure listings; a drop must beat the lowest price in the last 3 days of history (`FLICKER_DAYS`) so a store missing from one search doesn't cause a false drop when it returns. Gift lists do the same with `item.seen`.
- Push: `sendPush()` dedupes tokens, removes dead ones, logs `push sent` / `push failures`, returns `{sent, failed}`. Settings → "Send a test" → `POST /api/testpush` (30 s limit).
- Tests: `scout/functions/test/*.test.js` (`npm test`, Node's built-in runner; `helpers.js` is a stand-in Firebase + SerpAPI). The deploy workflow runs them first and stops if any fail. `notify.test.js` covers price-drop notifications end to end.
- Alerts have `kind`: drop (default), refund, cheaper, size, list.
- Firestore rules: `scout/firestore.rules` (owner-only `users/{uid}`), deployed by the workflow. The old test-mode rules expired 2026-06-20.
- Data lives on the same `users/{uid}` doc as the old app, in separate fields: `scoutItems`, `scoutCount`, `scoutAlerts`, `scoutUnread`, `scoutOnlyTarget`, `scoutTokens`, `scoutLastScan`. Don't touch the old app's `trackedItems`/`alertHistory`.
- Deploy: `.github/workflows/deploy-scout.yml` on push to `main` (paths `scout/**`, `firebase.json`). Needs GitHub secrets `FIREBASE_SERVICE_ACCOUNT_SALE_SCOUT` and `SERPAPI_KEY`; `scout/setup-cloudshell.sh` creates both. Project must be on the Blaze plan.

## Commands

### Flutter client (run from repo root)
```bash
flutter pub get                        # install dependencies
flutter run -d chrome                  # run locally (web is the real target — see Gotchas)
flutter analyze                        # lint (uses flutter_lints via analysis_options.yaml)
flutter test                           # run all tests
flutter test test/widget_test.dart    # run a single test file
flutter build web                      # produce build/web/ for hosting
firebase deploy --only hosting         # deploy build/web/ to Firebase Hosting
```

### Scraper API (run from `sale_scout_api/`)
```bash
npm install     # also runs postinstall → playwright install chromium
npm start       # node server.js, listens on PORT (default 3000)
```
The API requires these env vars: `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` (firebase-admin, for FCM pushes) and `SERPAPI_KEY` (Google Shopping search). There is no `.env` loader — set them in the environment / Render dashboard.

## Architecture

### Data flow for tracking an item
1. User pastes a product URL in the client. `getProductFromApi()` calls `GET /product?url=...`.
2. The API routes by URL substring: `nike.com` → `scrapeNike()` (Playwright/Chromium headless scrape of OG tags + price regex), `target.com` → `scrapeTarget()` (calls Target's internal **RedSky** JSON API by extracting the TCIN from the URL). Other retailers are rejected. Both scrapers **never throw** — on failure they return a stub object with `currentPrice: 0` and a `*_failed` source, which the client then rejects.
3. The client then calls `GET /search-deals?q=<title sku>` to find cross-retailer prices via SerpAPI Google Shopping. This is where the bulk of the API's logic lives: `smartMatchConfidence()` scores each result (SKU match, brand/model keywords, penalties for used/kids/refurbished), results are deduped to one-per-retailer (`normalizeRetailerSource`/`cleanRetailerDisplayName`), filtered by confidence + suspicious-price heuristics, and annotated with `verificationSignals` (positive/warnings) shown in the UI.
4. The assembled `ProductItem` (with appended `priceHistory` entry and `dealResults`) is stored in Firestore.

### Client state model
- **Auth + persistence is entirely Firebase.** Email/password via `firebase_auth`; per-user document at `users/{uid}` in Firestore holds `plan`, `itemLimit`, `trackedItems` (serialized `ProductItem` list), `alertHistory`, and FCM tokens. There is no backend DB — the Flutter app reads/writes Firestore directly.
- `ProductItem` and `DealResult` (in `lib/main.dart`) are the core models; both have hand-written `toJson`/`fromJson` that defensively coerce types because scraped data is unreliable. `priceHistory` is a list of `{price, timestamp}` maps used to drive `fl_chart` graphs and the "% above/below average" insights.
- **Auto-scan loop:** `startMonitoring()` runs a 1-second `Timer.periodic` counting down from 3600; on zero it calls `refreshPrices(autoScan: true)`, which re-scans every tracked item sequentially (with a 3s delay between items to avoid hammering the scraper).

### Price-drop notifications (two parallel mechanisms)
1. **Browser Notification API** (`dart:html`) — fired client-side immediately when a drop is detected.
2. **FCM push** — client stores the device token at `users/{uid}.lastFcmToken`, then on a detected drop calls `GET /send-price-drop-push?token=...` so the API sends a push via firebase-admin (works even when the tab is closed). The "prevent duplicate notifications" logic is recent (see git history) — be careful editing the drop-detection / alert-dedup path.

## Gotchas

- **The Flutter app is web-only despite the `android/`, `ios/`, `macos/`, etc. folders.** `lib/main.dart` imports `dart:html` and the FCM/notification flow assumes a browser. Don't assume mobile builds work.
- **`firebase_messaging` is imported in `lib/main.dart` but is NOT listed in `pubspec.yaml`.** If a clean `flutter pub get` / build fails on a missing `firebase_messaging`, that dependency needs adding — confirm against the deployed build before changing it.
- **`lib/mainold.dart` is dead code** — a previous version kept for reference. The live entrypoint is `lib/main.dart`.
- **The API's many `/debug-target-*` routes** (`debug-target-html`, `-scripts`, `-network`, `-responses`, `-price-keys`, etc.) are scratch/diagnostic endpoints from reverse-engineering Target's site. They are not part of the product flow — `/product`, `/search-deals`, and `/send-price-drop-push` are the real endpoints.
- **Target scraping relies on hardcoded values** — the RedSky `key` and `store_id=1771` in `scrapeTarget()`. Target support is effectively a fallback (`/debug` reports `targetEnabled: false`); Nike is the primary supported retailer.
- **No automated tests of substance** — `test/widget_test.dart` is the default Flutter counter test and does not match this app.
