/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: Spotify sign-in with PKCE (no secret, safe on a public site) and only the API calls we need, using 2026 endpoints. Playlist tracks are added in sequential requests so order is preserved, then read back to verify.
 * CHANGE: if Spotify changes an endpoint or field, fix it here and in tests/spotify.test.js. Local redirect must be http://127.0.0.1:PORT, not localhost.
 */
// Spotify auth (Authorization Code + PKCE, no client secret) and the small slice of the Web API we use.
// Uses the 2026 endpoints: POST /me/playlists and /playlists/{id}/items. No audio-features calls.
// UNVERIFIED until tested with a real account: playlist item wrapper field name (older `track`, newer `item`);
// we accept both. Playlist order depends on adding URIs in sequence, then reading back to verify.

import { sleep as defaultSleep } from './util.js';

export const SCOPES = ['user-library-read', 'playlist-read-private', 'playlist-read-collaborative', 'playlist-modify-private'];
export const AUTH_URL = 'https://accounts.spotify.com/authorize';
export const TOKEN_URL = 'https://accounts.spotify.com/api/token';
export const API = 'https://api.spotify.com/v1';

// ---- PKCE helpers -------------------------------------------------------------------------

const b64url = (bytes) => {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export function randomString(len = 64, cryptoImpl = globalThis.crypto) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const bytes = cryptoImpl.getRandomValues(new Uint8Array(len));
  let s = '';
  for (const b of bytes) s += chars[b % chars.length];
  return s;
}

export async function challengeFromVerifier(verifier, cryptoImpl = globalThis.crypto) {
  const digest = await cryptoImpl.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(digest));
}

export function buildAuthUrl({ clientId, redirectUri, challenge, state, scopes = SCOPES }) {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    scope: scopes.join(' '),
    redirect_uri: redirectUri,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    state,
  });
  return `${AUTH_URL}?${q}`;
}

export class SpotifyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function tokenRequest(params, fetchImpl) {
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  if (!res.ok) throw new SpotifyError(res.status, `Spotify token request failed (${res.status})`);
  return res.json();
}

// Holds tokens in `storage` (localStorage) and PKCE state in `session` (sessionStorage).
export function createAuth({ clientId, redirectUri, storage, session, fetchImpl = (...a) => globalThis.fetch(...a), now = () => Date.now(), cryptoImpl = globalThis.crypto }) {
  const TOK = 'ridemix:v1:auth';
  const PK = 'ridemix:v1:pkce';
  const read = () => {
    try {
      return JSON.parse(storage.getItem(TOK) || 'null');
    } catch {
      return null;
    }
  };
  const write = (t) => storage.setItem(TOK, JSON.stringify(t));
  const store = (r, prev) =>
    write({
      access: r.access_token,
      refresh: r.refresh_token || prev?.refresh || null,
      expiresAt: now() + (r.expires_in || 3600) * 1000,
    });

  return {
    isConnected: () => !!read()?.refresh || !!read()?.access,
    async startLogin() {
      const verifier = randomString(96, cryptoImpl);
      const state = randomString(16, cryptoImpl);
      session.setItem(PK, JSON.stringify({ verifier, state }));
      return buildAuthUrl({ clientId, redirectUri, challenge: await challengeFromVerifier(verifier, cryptoImpl), state });
    },
    // Call on page load when the URL has ?code=...&state=...
    async handleRedirect(search) {
      const p = new URLSearchParams(search);
      if (p.get('error')) throw new SpotifyError(400, `Spotify sign-in was cancelled (${p.get('error')})`);
      const code = p.get('code');
      if (!code) return false;
      const saved = JSON.parse(session.getItem(PK) || 'null');
      if (!saved || saved.state !== p.get('state')) throw new SpotifyError(400, 'Sign-in state mismatch. Please try connecting again.');
      const r = await tokenRequest(
        { client_id: clientId, grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: saved.verifier },
        fetchImpl,
      );
      session.removeItem(PK);
      store(r, null);
      return true;
    },
    async getAccessToken(force = false) {
      const t = read();
      if (!t) throw new SpotifyError(401, 'Not connected to Spotify');
      if (!force && t.access && t.expiresAt - now() > 60000) return t.access;
      if (!t.refresh) throw new SpotifyError(401, 'Spotify session expired. Please reconnect.');
      const r = await tokenRequest({ client_id: clientId, grant_type: 'refresh_token', refresh_token: t.refresh }, fetchImpl);
      store(r, t);
      return read().access;
    },
    logout: () => storage.removeItem(TOK),
  };
}

// ---- Web API client -----------------------------------------------------------------------

export function normalizeTrack(item) {
  const t = item?.track ?? item?.item ?? item;
  if (!t || t.is_local || !t.id || (t.type && t.type !== 'track')) return null;
  return {
    id: t.id,
    uri: t.uri || `spotify:track:${t.id}`,
    name: t.name,
    artists: (t.artists || []).map((a) => a.name).join(', '),
    durationMs: t.duration_ms,
    isrc: t.external_ids?.isrc || null,
    addedAt: item?.added_at || null,
  };
}

export function verifyOrder(expected, actual) {
  const n = Math.max(expected.length, actual.length);
  for (let i = 0; i < n; i++) if (expected[i] !== actual[i]) return { ok: false, firstMismatch: i };
  return { ok: true, firstMismatch: -1 };
}

export function createSpotifyClient({ getToken, fetchImpl = (...a) => globalThis.fetch(...a), sleep = defaultSleep }) {
  async function req(method, path, { query, body } = {}, attempt = 0, forced = false) {
    const token = await getToken(forced);
    const url = (path.startsWith('http') ? path : API + path) + (query ? '?' + new URLSearchParams(query) : '');
    const res = await fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429 && attempt < 5) {
      const ra = Number(res.headers.get('retry-after'));
      await sleep((ra > 0 ? ra : 2) * 1000);
      return req(method, path, { query, body }, attempt + 1, forced);
    }
    if (res.status === 401 && !forced) return req(method, path, { query, body }, attempt, true);
    if (!res.ok) {
      let msg = '';
      try {
        msg = (await res.json())?.error?.message || '';
      } catch {
        /* ignore */
      }
      throw new SpotifyError(res.status, `Spotify ${res.status}${msg ? ': ' + msg : ''}`);
    }
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async function pageAll(path, query, onItems) {
    let url = null;
    let offset = 0;
    for (;;) {
      const page = url ? await req('GET', url) : await req('GET', path, { query: { ...query, limit: 50, offset } });
      const cont = onItems(page.items || [], page.total);
      if (cont === false) return;
      if (page.next) url = page.next;
      else return;
      offset += 50;
    }
  }

  return {
    // Newest first. Stops early once past `sinceMs`.
    async getLikedTracks({ sinceMs = 0, untilMs = Infinity, onProgress } = {}) {
      const out = [];
      await pageAll('/me/tracks', {}, (items, total) => {
        for (const it of items) {
          const added = Date.parse(it.added_at);
          if (added > untilMs) continue;
          if (added < sinceMs) return false;
          const t = normalizeTrack(it);
          if (t) out.push(t);
        }
        onProgress?.(out.length, total);
        return true;
      });
      return out;
    },
    async getMyPlaylists() {
      const out = [];
      await pageAll('/me/playlists', {}, (items) => {
        for (const p of items) {
          if (!p) continue;
          out.push({ id: p.id, name: p.name, owner: p.owner?.display_name || '', total: p.items?.total ?? p.tracks?.total ?? null });
        }
        return true;
      });
      return out;
    },
    async getPlaylistTracks(id, { onProgress } = {}) {
      const out = [];
      await pageAll(`/playlists/${id}/items`, {}, (items, total) => {
        for (const it of items) {
          const t = normalizeTrack(it);
          if (t) out.push(t);
        }
        onProgress?.(out.length, total);
        return true;
      });
      return out;
    },
    async createPlaylist({ name, description }) {
      const p = await req('POST', '/me/playlists', { body: { name, description, public: false } });
      return { id: p.id, url: p.external_urls?.spotify || `https://open.spotify.com/playlist/${p.id}` };
    },
    // Sequential on purpose: playlist order is the order of the requests.
    async addItems(id, uris) {
      for (let i = 0; i < uris.length; i += 100) {
        await req('POST', `/playlists/${id}/items`, { body: { uris: uris.slice(i, i + 100) } });
      }
    },
    async getPlaylistUris(id) {
      const out = [];
      await pageAll(`/playlists/${id}/items`, {}, (items) => {
        for (const it of items) {
          const t = normalizeTrack(it);
          if (t) out.push(t.uri);
        }
        return true;
      });
      return out;
    },
  };
}
