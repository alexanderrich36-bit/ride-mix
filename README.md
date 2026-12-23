# Ride Mix

Builds one continuous, DJ-style Spotify playlist for a ride or run: tempo-matched to your effort, harmonically sequenced on the Camelot wheel, with an energy arc (warm-up, main, cool-down). Each run creates a new private playlist. Nothing is overwritten.

Static site (HTML, CSS, JS modules). No build step, no backend. API keys live only in the browser's localStorage.

## Try it

- Demo mode, no accounts: double-click `start-demo.cmd`, or run `node serve.mjs` and open http://127.0.0.1:5500/?demo=1
- Tests: `node --test "tests/*.test.js"` (Node 20 or newer, no packages to install)

## For whoever maintains this (human or LLM)

Start with [docs/DECISIONS.md](docs/DECISIONS.md): what each choice is, why it was made, what is still unverified, and where to change common things. Every source file also opens with short handoff notes.

## Layout

- `src/planner.js`: energy arc, beam search, harmonic sequencing
- `src/camelot.js`, `src/cadence.js`, `src/zones.js`: key, tempo, pace and heart rate maths
- `src/strava.js`: turns a Strava data export into a personal baseline (runs in the browser)
- `src/ui-kit.js`: the length dial and spring-motion maths (no DOM, tested)
- `src/pipeline.js`: the whole generate-and-sync run, free of any DOM
- `src/spotify.js`: PKCE sign-in and the Web API calls (2026 endpoints)
- `src/providers/`: ReccoBeats (primary BPM/key/energy) and Sonovault (fallback)
- `src/demo.js`: fake library and services for demo mode
- `tests/`: unit and end-to-end tests using fake services

## Notes

- Spotify sign-in needs a redirect URI registered in the developer dashboard. Locally that is `http://127.0.0.1:5500/` (not `localhost`).
- Zone tempo windows are starting points inside a researched 125 to 140 BPM band, not measured values. They are editable in Settings.
