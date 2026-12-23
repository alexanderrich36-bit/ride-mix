/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: backup source by ISRC for tracks ReccoBeats lacks. DJ-grade tempo and key, but 1,000 free lookups a month, so pipeline.js caps lookups per run and stops on quota errors.
 * KNOWN PROBLEM (verified Dec 2026): a browser CANNOT read this API directly. Real responses carry no
 *   access-control-allow-origin header and set cross-origin-resource-policy: same-origin, so fetch() fails in
 *   the page even though the OPTIONS preflight looks fine. Calls work from Node or curl only. The planned fix
 *   is a small relay (Cloudflare Worker), see "Key accuracy and the planned Sonovault relay" in docs/DECISIONS.md.
 *   Until then the fallback in pipeline.js does nothing useful in a browser.
 * WHY IT IS STILL THE KEY SOURCE: its keys matched Spotify's analysis far better than ReccoBeats' (15 of 16 compatible against 9 of 16).
 * CHANGE: the response is a bare track (verified); pickTrack also accepts {data} or {track}, which were never seen.
 */
// Sonovault: BPM + key by ISRC. 1 credit per lookup, 1,000 free credits a month.
// Verified: GET /v1/tracks/isrc/{isrc}, header x-api-key. The track has id, title, releases, artists, isrc,
// duration, bpm, key_alphanumeric (Camelot, e.g. "10B"), key_musical, key_open, keys, genre, subgenre.
// bpm and key are null when a track is not analysed yet, and a track it does not know answers 404.
// Its BPM differed from Spotify's by more than 1 on 1 of 16 checked tracks, so prefer ReccoBeats for tempo.

import { normalizeCamelot } from '../camelot.js';

export const SONO_BASE = 'https://api.sonovault.now';

export class SonovaultAuthError extends Error {}
export class SonovaultQuotaError extends Error {}

export function pickTrack(body) {
  let t = body?.data ?? body?.track ?? body;
  if (Array.isArray(t)) t = t[0];
  return t && typeof t === 'object' ? t : null;
}

// Returns { bpm, camelot } or null when unknown. Throws on auth/quota problems so callers can stop.
export async function lookupByIsrc(
  isrc,
  apiKey,
  { fetchImpl = (...a) => globalThis.fetch(...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {},
  attempt = 0,
) {
  const res = await fetchImpl(`${SONO_BASE}/v1/tracks/isrc/${encodeURIComponent(isrc)}`, {
    headers: { 'x-api-key': apiKey, Accept: 'application/json' },
  });
  if (res.status === 404) return null;
  if (res.status === 401 || res.status === 403) throw new SonovaultAuthError('Sonovault rejected the API key');
  if (res.status === 429) {
    const ra = Number(res.headers.get('retry-after'));
    // A Retry-After means a burst limit: wait and retry once. No header means the monthly credits are gone.
    if (ra > 0 && attempt < 1) {
      await sleep(Math.min(ra * 1000, 20000));
      return lookupByIsrc(isrc, apiKey, { fetchImpl, sleep }, attempt + 1);
    }
    throw new SonovaultQuotaError('Sonovault monthly credits used up');
  }
  if (!res.ok) throw new Error(`Sonovault ${res.status}`);
  const t = pickTrack(await res.json());
  if (!t) return null;
  const bpm = Number(t.bpm);
  const camelot = normalizeCamelot(t.key_alphanumeric);
  if (!(bpm > 0)) return null;
  return { bpm, camelot };
}
