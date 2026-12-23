# Ride Mix

Personal, non-commercial web app: generates BPM- and key-matched Spotify playlists for cycling and running. Static site (HTML/CSS/JS, no build step) hosted on GitHub Pages.

## Communication style

- Direct, concise, warm and collaborative.
- Ownership first, then solutions.
- Put the summary or answer at the top. No long intros, no summary at the end.
- Docs are bullets-led.
- Sign off with "Thanks," when drafting messages.
- Confirm before executing changes, and before anything outward-facing (publishing, pushing, creating accounts).

## Never use

- Em dashes.
- Words: utilize, synergy, leverage, foster, delve, tapestry, testament, showcase, pivotal, unlocked, underscore.
- Rule-of-three adjective chains, weird superlatives, excessive bold.
- Fluffy section headers (for example "The X Imperative").

## Project rules

- Never commit API keys, tokens or personal data. User-provided keys live only in the browser's localStorage.
- Spotify auth is Authorization Code with PKCE (no client secret). Local testing uses `http://127.0.0.1:<port>`, not `localhost`.
- Read `docs/DECISIONS.md` before changing anything. It records why each choice was made, what is unverified, and where to edit for common changes.
- Every source file starts with HANDOFF NOTES (why it exists, how to change it). Keep them current when behaviour changes, and explain the reason for any new choice in a comment, because the person maintaining this works with an LLM rather than hand-coding.
- Run `node --test "tests/*.test.js"` after every change and add a test for new behaviour.
- Never write personal details about the people involved (health, names, employer) into files in this repo. It is public.
- Keep it beginner-friendly: no build tools until there is a clear reason.
