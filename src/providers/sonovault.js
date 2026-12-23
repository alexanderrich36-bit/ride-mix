/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: backup source by ISRC for tracks ReccoBeats lacks. DJ-grade tempo and key, but 1,000 free lookups a month, so pipeline.js caps lookups per run and stops on quota errors.
 * CHANGE: the response wrapper is unverified; pickTrack accepts several shapes. Confirm with a real key.
 */
// Sonovault fallback: BPM + key by ISRC. 1 credit per lookup, 1,000 free credits a month.
// Documented: GET /v1/tracks/isrc/{isrc}, header x-api-key, CORS open (*), tracks carry bpm and
// key_alphanumeric (Camelot style, e.g. "10B"); both are null when a track is not analysed yet.
// UNVERIFIED until we have a key: the exact response wrapper. We accept a bare track, {data}, or {track}.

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
