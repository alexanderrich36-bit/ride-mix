# Ride Mix: decisions, reasons, and how to change things

Read this first if you are an LLM (or a person) picking up this project. It explains what the app is for, why each choice was made, what is still unverified, and where to edit for common changes.

## What it is

A personal web app that builds one continuous, DJ-style Spotify playlist for a ride or run. The playlist is tempo-matched to the chosen effort, sequenced on the Camelot wheel so neighbouring tracks blend, and shaped as an energy arc (warm-up, main, cool-down) that ends within 5 minutes after the target length.

Success test: after one-time setup, generating a playlist takes under 30 seconds and about two taps on a phone. Low friction is the top priority. If a change adds a tap or a decision to the repeat flow, it needs a very good reason.

## Constraints that drive the design

- Must open from an https link in Chrome or Brave on a phone and a laptop.
- No server, no database, no monthly cost. The author is new to web development, and whoever inherits the project will work with an LLM rather than hand-coding.
- API keys the user types in live only in that browser's localStorage. Nothing secret is in the repository (the repo is public).
- Each run must create a NEW playlist and never overwrite or edit an old one.

## Architecture and why

| Choice | Why | When to revisit |
|---|---|---|
| Static site: `index.html`, `styles.css`, ES modules in `src/` | Zero build step, hosts free on GitHub Pages, easy for an LLM to read end to end | If the app grows past roughly 5,000 lines or needs shared state across many screens, move to Vite + React. The modules in `src/` that have no DOM (everything except `app.js`) can move over unchanged |
| No framework, no Tailwind | Fewer concepts. Plain CSS tokens in `styles.css` carry the whole look | Same as above |
| Logic split from UI | All music and Spotify logic is DOM-free and covered by tests in `tests/`. `app.js` only renders | Keep this split. It is what makes safe LLM edits possible |
| GitHub Pages | Free, no card, the repo doubles as the handoff. Free Pages needs a public repo | If a backend is ever needed, add a Cloudflare Worker next to it |
| Settings and cache in localStorage | No backend. Per device, so setup on a second device uses the setup code (Settings, "Move setup to another device") | If cross-device sync becomes important, add a small backend |
| Tests with Node's built-in `node:test` | No packages to install. Run `node --test "tests/*.test.js"` | |
| Demo mode (`?demo=1`) | Lets anyone try and test the UI with no accounts. Uses throwaway in-memory storage | |

## Data sources and why

- **Spotify** gives the track list (Liked Songs with `added_at`, playlists) and creates the playlist. Spotify's own `audio-features` and `audio-analysis` endpoints are deprecated, so tempo and key come from elsewhere.
- **ReccoBeats** is the primary tempo, key and energy source. Reasons: keyless, accepts Spotify track IDs, allows browser requests from any origin (checked live), and returns energy. Verified live for one track only.
- **Sonovault** is the fallback for tracks ReccoBeats lacks, looked up by ISRC. Reasons: its CORS is open, and its tempo and key come from DJ-grade analysis. Limits: 1,000 free lookups a month, one credit per lookup. It has no energy field.
- **FreqBlog** was rejected for the first version. It deliberately blocks browser requests (only freqblog.com is allowed, checked with preflight requests), so it needs a server proxy. Add a small Cloudflare Worker if ReccoBeats coverage turns out to be poor.
- Tracks with no tempo anywhere are skipped and reported. They never block a ride.
- Results are cached forever per track. A "not found" is cached for 7 days. A lookup outage is never cached as "not found".

## Strava baseline, pace and cadence

- **Strava data comes from the user's own data export (`activities.csv`), not the Strava API.** Reasons: Strava's token exchange needs a client secret (so a server or proxy), and its API terms (2024, tightened in 2026) restrict how API data may be processed. The export is the user's own file, is read in the browser (`src/strava.js`) and is never uploaded. A public Strava profile page is behind a login, so nothing can be read from it without the user's own account.
- **What it gives:** estimated max heart rate (98th percentile of per-activity maximums), usual ride and run length, the runner's own pace-to-cadence line, and heart rate against speed for runs and rides. The last one powers "At your zone 2 heart rate you usually run about 5:58". Suggestions never extrapolate past the speeds actually in the data.
- **Cadence is an estimate from pace** (`cadenceFromPace`, about 160 steps a minute at 9 km/h up to 180 at 15 km/h) until a Strava import refits it. Running music is matched to cadence (1:1 or half-time), so cadence still drives the tempo window. It is shown small, with an override under "Adjust cadence and matching". Strava stores running cadence as strides (about 85), so the importer doubles values under 135.
- **Target speed for cycling** is a reference only: it does not change which songs are picked. Effort picks the music; Strava history links speed to effort.
- **No vibration, sounds or notifications**, on purpose. The app is opened once to make a playlist, then closed.
- **Not built yet:** shaping the energy arc like a past ride's heart rate curve. It needs per-second data from the export's activity files. A mockup exists; build it only after the owner confirms.

## Spotify

- Sign-in is Authorization Code with PKCE: no client secret, safe in a public site. Code is in `src/spotify.js` and is tested against the RFC 7636 example.
- Scopes are the minimum: `user-library-read`, `playlist-read-private`, `playlist-read-collaborative`, `playlist-modify-private`.
- Endpoints follow the 2026 rules: `POST /me/playlists`, `/playlists/{id}/items`. Do not use `/users/{id}/playlists` or `/tracks`.
- Local testing must use `http://127.0.0.1:5500/`, not `localhost`. Register both that and the GitHub Pages URL as redirect URIs.
- The developer app owner needs Spotify Premium. The Personal tier (formerly Development Mode) allows only 5 users. The plan is for the end user to create the app on their own account during setup.
- Playlist order: tracks are added in sequential requests of at most 100, then the playlist is read back and compared. A mismatch shows a warning. Spotify's "Smart Reorder" button would undo the arc, and the UI tells the user not to use it. Shuffle must be off.

## What is trusted: setup codes, forms and the debug report

- **A pasted setup code is untrusted text.** `importCode` in `src/store.js` does not merge the pasted JSON. It builds fresh settings through `cleanSettings()`, which copies only known fields, only with the right type and a sensible range, and replaces anything else with the default for that field. Unknown fields (including `__proto__`) are dropped. One bad field never blocks the import. Why: `app.js` prints settings into HTML, and a pasted value must not be able to break the page.
- **When you add a setting**, add its check to `cleanSettings()` and a test. Otherwise an import silently resets it to the default. The allowed text values (ranges, modes, typefaces) must match the options in `app.js`.
- **Settings saved in the browser's own storage are not run through `cleanSettings()`** (only imports are). Instead, every value `app.js` prints into a form box goes through `esc()`, and a test fails if a raw one appears. If you ever load settings from anywhere other than this device, validate them on load too.
- **The debug report leaves out personal numbers** (age, heart rates, manual zones, the Strava summary), because it gets pasted into chats. It shows `[set, left out]` instead, so "no max heart rate set" bugs are still visible. Keys and tokens are redacted as before. Add new personal settings to `PERSONAL` in `src/debug.js`. The report still includes the last run's cadence, pace and tracklist, which are needed to debug tempo matching.

## How a mix is chosen (`src/pipeline.js` and `src/planner.js`)

1. Read the source (Liked Songs in a date range, or a chosen playlist).
2. Look up tempo, key and energy for tracks not already cached.
3. Build the pool. Drop tracks over the length cap (default 12 minutes, to keep out hour-long DJ mixes).
4. Choose tempo windows. Cycling: the zone's window, widened a little if the library is thin there. Running: the cadence, 1:1 and/or half-time.
5. Plan with a beam search. Each candidate is scored on: distance from the tempo window, energy versus the arc target, Camelot distance from the previous track, tempo jump, same-artist repeat, and recent-mix repeat. The weights are in `localCost` in `planner.js`.
6. Create a new private playlist and verify its order.

Why these choices:
- **Energy as a percentile inside the pool**, not a raw number, so the arc works whatever scale a provider uses.
- **Half/double tempo folding** with a small penalty, because analysers often report 64 for a 128 BPM track.
- **Beam search**, not greedy, so the final track can land the total inside the 0 to +5 minute window.
- **Camelot rules** match DJ practice: same key, plus or minus 1, or relative major/minor are smooth; plus or minus 2 is an energy boost; anything else is a clash.
- **Honesty checks**: if few chosen tracks are near the target tempo, or the mix is short, nothing is created until the user confirms ("Create it anyway").

## About the tempo windows (important, easy to misread)

The numbers in `DEFAULT_ZONE_BPM` (`src/zones.js`) are NOT measured facts. The evidence supports one broad band: about 125 to 140 BPM suits exercise at roughly 40 to 90% of heart rate reserve, when music is not synced to movement (Karageorghis and colleagues, reviews in Part I and II). The splits per zone and the warm-up range are interpolations. They are editable in Settings and labelled as starting points. Do not present them as science.

Running cadence is different: it is the runner's own steps per minute, matched 1:1 or at half-time. House music (about 120 to 128 BPM) sits far from a 170 steps-per-minute cadence, so running mode suits faster music (drum and bass) or slower cadences. The app says so when the library cannot match.

## The look and why (`styles.css`)

- The page takes the colour of the chosen effort zone. Zone colours follow Garmin and Zwift convention (grey, blue, green, orange, red), so colour carries meaning.
- Soft rounded cards on a dark page, with big rounded numerals. Montserrat is the default typeface; Settings can switch to the device font or Barlow (condensed), because "which font looks generic" is a matter of taste.
- Length is a ring dial you drag (270 degree gauge, snaps every 5 minutes). Effort is five rising bars. The maths is in `src/ui-kit.js` and is tested; `app.js` only draws.
- Dial touch area: the invisible hit shape is a rectangle the size of the svg drawing (`dialHitBox` in `src/ui-kit.js`), never bigger. The svg paints outside its box on purpose (`overflow: visible`), so a hit circle that is too big silently covers the quick-length buttons below it. That was a real bug (45 and 60 were dead). A test guards it. If you resize the dial, change `DIAL_VIEW` in `ui-kit.js` and the `aspect-ratio` in `styles.css` together. The drag angle is measured from the gauge centre (`dialPointerAngle`), which is lower than the middle of the box because the bottom of the gauge is empty.
- Motion has weight: buttons spring back, the dial settles with a spring (capped at 1.4 seconds so it always lands on the value), the activity toggle slides. All of it stops under `prefers-reduced-motion`.
- The mix is a row of blocks: width is track length, height is energy, colour is musical key, the number is tempo.
- Dark by default, with a light theme (easier outdoors) in Settings. Tokens at the top of `styles.css` drive everything.

## Still unverified (test these first)

1. Real Spotify sign-in, playlist creation, and the order read-back with a real account.
2. Whether Spotify's Mix toggle appears on playlists created through the API.
3. Whether followed or editorial playlists can be read (Spotify has restricted some).
4. The playlist-items field name (`track` versus `item`). The code accepts both.
5. ReccoBeats: batch size limit, rate limits, and how many of the real library it covers.
6. Sonovault: exact response wrapper. The code accepts a bare track, `{data}` or `{track}`.
7. Strava export: the real column names in `activities.csv`. The parser looks columns up by name and is tested on a made-up file only. Check it against a real export before trusting the numbers.
8. Whether a real runner's cadence-to-pace line and heart-rate-to-pace line fit well. The code falls back to defaults or says "not enough data" when they do not.

Use Settings, "Copy debug report" to capture what happened.

## Recipes: where to change things

- **Zone music tempos**: Settings in the app, or `DEFAULT_ZONE_BPM` and `DEFAULT_WARM_BPM` in `src/zones.js`.
- **Energy per zone**: `ZONE_ENERGY` in `src/planner.js`. Arc shape: `WARM_FRAC`, `COOL_START`.
- **How strict key matching is**: `camelotDistance` in `src/camelot.js`, and the `* 1.5` weight in `localCost`.
- **Maximum track length**: Settings, or `maxTrackMin` in `src/store.js`.
- **Colours and fonts**: the first blocks in `styles.css`, and the font link in `index.html`.
- **A new activity (rowing)**: add a mode next to `cycle` and `run` in `src/app.js` (controls) and `src/pipeline.js` (tempo windows). Rowing stroke rate is about 18 to 30 per minute, so it will need its own tempo rules.
- **A new BPM source**: copy `src/providers/reccobeats.js`, return the same shape, and add it to the fallback chain in `src/pipeline.js`.
- **Always**: run `node --test "tests/*.test.js"` after a change. Add a test for any new behaviour.
