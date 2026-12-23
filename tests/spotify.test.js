import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  challengeFromVerifier,
  randomString,
  buildAuthUrl,
  createAuth,
  createSpotifyClient,
  normalizeTrack,
  verifyOrder,
  SpotifyError,
  SCOPES,
} from '../src/spotify.js';
import { memoryStorage } from '../src/cache.js';
import { res, noSleep } from './helpers.js';

test('PKCE: matches the RFC 7636 appendix B test vector', async () => {
  const challenge = await challengeFromVerifier('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
  assert.equal(challenge, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

test('PKCE: verifier uses only allowed characters and is long enough', () => {
  const v = randomString(96);
  assert.equal(v.length, 96);
  assert.match(v, /^[A-Za-z0-9\-._~]+$/);
  assert.notEqual(randomString(96), v);
});

test('auth URL: PKCE S256, no client secret, only the scopes we need, 127.0.0.1 redirect allowed', () => {
  const url = new URL(buildAuthUrl({ clientId: 'cid', redirectUri: 'http://127.0.0.1:5500/', challenge: 'chal', state: 'st' }));
  const q = url.searchParams;
  assert.equal(url.origin + url.pathname, 'https://accounts.spotify.com/authorize');
  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.equal(q.get('redirect_uri'), 'http://127.0.0.1:5500/');
  assert.equal(q.get('client_secret'), null);
  assert.deepEqual(q.get('scope').split(' ').sort(), [...SCOPES].sort());
  assert.ok(!SCOPES.some((s) => /modify-public|playback|library-modify/.test(s)));
});

function authFixture(over = {}) {
  const storage = memoryStorage();
  const session = memoryStorage();
  let t = 1_000_000;
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, body: Object.fromEntries(opts.body) });
    return res(200, over.tokenBody ?? { access_token: 'AT1', refresh_token: 'RT1', expires_in: 3600 });
  };
  const auth = createAuth({ clientId: 'cid', redirectUri: 'http://127.0.0.1:5500/', storage, session, fetchImpl, now: () => t });
  return { auth, storage, session, calls, advance: (ms) => (t += ms) };
}

test('auth: login round trip stores tokens and keeps the verifier out of localStorage', async () => {
  const f = authFixture();
  const url = new URL(await f.auth.startLogin());
  const state = url.searchParams.get('state');
  assert.ok(!f.storage.getItem('ridemix:v1:pkce'));
  assert.equal(await f.auth.handleRedirect(`?code=CODE&state=${state}`), true);
  assert.equal(f.calls[0].body.grant_type, 'authorization_code');
  assert.equal(f.calls[0].body.code, 'CODE');
  assert.ok(f.calls[0].body.code_verifier.length >= 43);
  assert.equal(f.calls[0].body.client_secret, undefined);
  assert.equal(await f.auth.getAccessToken(), 'AT1');
  assert.equal(f.auth.isConnected(), true);
});

test('auth: wrong state is rejected before any token request; no code means nothing to do', async () => {
  const f = authFixture();
  await f.auth.startLogin();
  await assert.rejects(f.auth.handleRedirect('?code=CODE&state=evil'), /state mismatch/);
  assert.equal(f.calls.length, 0);
  assert.equal(await f.auth.handleRedirect(''), false);
  await assert.rejects(f.auth.handleRedirect('?error=access_denied'), /cancelled/);
});

test('auth: expired token refreshes silently and keeps the old refresh token if none is returned', async () => {
  const f = authFixture();
  const state = new URL(await f.auth.startLogin()).searchParams.get('state');
  await f.auth.handleRedirect(`?code=C&state=${state}`);
  f.advance(3600 * 1000);
  // next token response has no refresh_token
  const f2fetch = async (url, opts) => (f.calls.push({ url, body: Object.fromEntries(opts.body) }), res(200, { access_token: 'AT2', expires_in: 3600 }));
  const auth2 = createAuth({ clientId: 'cid', redirectUri: 'x', storage: f.storage, session: f.session, fetchImpl: f2fetch, now: () => 1_000_000 + 3600 * 1000 });
  assert.equal(await auth2.getAccessToken(), 'AT2');
  assert.equal(f.calls.at(-1).body.grant_type, 'refresh_token');
  assert.equal(f.calls.at(-1).body.refresh_token, 'RT1');
  assert.equal(JSON.parse(f.storage.getItem('ridemix:v1:auth')).refresh, 'RT1');
  auth2.logout();
  assert.equal(auth2.isConnected(), false);
  await assert.rejects(auth2.getAccessToken(), SpotifyError);
});

// ---- Web API client -----------------------------------------------------------------------

const track = (n, extra = {}) => ({ id: `id${n}`, uri: `spotify:track:id${n}`, name: `T${n}`, artists: [{ name: 'A' }, { name: 'B' }], duration_ms: 240000, external_ids: { isrc: `ISRC${n}` }, type: 'track', ...extra });

test('normalizeTrack: accepts old `track` and new `item` wrappers, skips local files and episodes', () => {
  assert.equal(normalizeTrack({ added_at: 'x', track: track(1) }).artists, 'A, B');
  assert.equal(normalizeTrack({ item: track(2) }).isrc, 'ISRC2');
  assert.equal(normalizeTrack({ track: track(3, { is_local: true }) }), null);
  assert.equal(normalizeTrack({ track: track(4, { type: 'episode' }) }), null);
  assert.equal(normalizeTrack({ track: null }), null);
});

function clientWith(handler) {
  const log = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    log.push({ method: opts.method || 'GET', path: u.pathname.replace('/v1', ''), query: u.searchParams, body: opts.body ? JSON.parse(opts.body) : null });
    return handler(log.at(-1), log.length);
  };
  const client = createSpotifyClient({ getToken: async () => 'TOKEN', fetchImpl, sleep: noSleep });
  return { client, log };
}

test('liked songs: pages through results and stops once past the start date', async () => {
  const day = 86400000;
  const base = Date.parse('2026-12-01T00:00:00Z');
  const mk = (n, daysAgo) => ({ added_at: new Date(base - daysAgo * day).toISOString(), track: track(n) });
  const pages = [
    { items: [mk(1, 1), mk(2, 5)], total: 6, next: 'https://api.spotify.com/v1/me/tracks?offset=2&limit=50' },
    { items: [mk(3, 20), mk(4, 40)], total: 6, next: 'https://api.spotify.com/v1/me/tracks?offset=4&limit=50' },
    { items: [mk(5, 200), mk(6, 300)], total: 6, next: null },
  ];
  const { client, log } = clientWith((_, i) => res(200, pages[i - 1]));
  const out = await client.getLikedTracks({ sinceMs: base - 30 * day });
  assert.deepEqual(out.map((t) => t.id), ['id1', 'id2', 'id3']);
  assert.equal(log.length, 2); // never fetched the third page
  const out2 = await clientWith((_, i) => res(200, pages[i - 1])).client.getLikedTracks({ sinceMs: 0, untilMs: base - 10 * day });
  assert.deepEqual(out2.map((t) => t.id), ['id3', 'id4', 'id5', 'id6']);
});

test('playlists: reads totals from either `items` or `tracks`; playlist tracks use /items', async () => {
  const { client, log } = clientWith((r) =>
    r.path === '/me/playlists'
      ? res(200, { items: [{ id: 'p1', name: 'One', owner: { display_name: 'Me' }, items: { total: 12 } }, { id: 'p2', name: 'Two', tracks: { total: 7 } }, null], next: null })
      : res(200, { items: [{ item: track(1) }, { track: track(2) }], total: 2, next: null }),
  );
  const pls = await client.getMyPlaylists();
  assert.deepEqual(pls.map((p) => [p.id, p.total]), [['p1', 12], ['p2', 7]]);
  const tr = await client.getPlaylistTracks('p1');
  assert.equal(tr.length, 2);
  assert.equal(log.at(-1).path, '/playlists/p1/items');
});

test('playlist creation: POST /me/playlists, private, new every time; never the removed users endpoint', async () => {
  const { client, log } = clientWith(() => res(200, { id: 'newpl', external_urls: { spotify: 'https://open.spotify.com/playlist/newpl' } }));
  const pl = await client.createPlaylist({ name: 'Ride Mix', description: 'd' });
  assert.equal(pl.id, 'newpl');
  assert.equal(log[0].method, 'POST');
  assert.equal(log[0].path, '/me/playlists');
  assert.equal(log[0].body.public, false);
  assert.ok(!log.some((c) => /\/users\//.test(c.path)));
});

test('adding tracks keeps order: sequential requests of at most 100, via /items (not /tracks)', async () => {
  const order = [];
  const { client, log } = clientWith(async (r) => {
    order.push(r.body.uris[0]);
    await new Promise((x) => setTimeout(x, r.body.uris.length === 100 ? 15 : 1)); // a slow first chunk must not be overtaken
    return res(201, { snapshot_id: 's' });
  });
  const uris = Array.from({ length: 250 }, (_, i) => `spotify:track:t${i}`);
  await client.addItems('pl', uris);
  assert.deepEqual(log.map((c) => c.body.uris.length), [100, 100, 50]);
  assert.deepEqual(order, ['spotify:track:t0', 'spotify:track:t100', 'spotify:track:t200']);
  assert.ok(log.every((c) => c.path === '/playlists/pl/items' && c.method === 'POST'));
  assert.deepEqual(log.flatMap((c) => c.body.uris), uris);
});

test('verifyOrder spots a reordered or short playlist', () => {
  assert.deepEqual(verifyOrder(['a', 'b', 'c'], ['a', 'b', 'c']), { ok: true, firstMismatch: -1 });
  assert.deepEqual(verifyOrder(['a', 'b', 'c'], ['a', 'c', 'b']), { ok: false, firstMismatch: 1 });
  assert.equal(verifyOrder(['a', 'b'], ['a']).ok, false);
});

test('client: 429 honours Retry-After; 401 forces one token refresh then retries; other errors carry the status', async () => {
  const waits = [];
  let n = 0;
  const fetchImpl = async () => (++n === 1 ? res(429, {}, { 'Retry-After': '4' }) : res(200, { items: [], next: null }));
  const c1 = createSpotifyClient({ getToken: async () => 't', fetchImpl, sleep: async (ms) => void waits.push(ms) });
  await c1.getMyPlaylists();
  assert.deepEqual(waits, [4000]);

  const forced = [];
  let m = 0;
  const c2 = createSpotifyClient({
    getToken: async (f) => (forced.push(f), 't'),
    fetchImpl: async () => (++m === 1 ? res(401, {}) : res(200, { items: [], next: null })),
    sleep: noSleep,
  });
  await c2.getMyPlaylists();
  assert.deepEqual(forced, [false, true]);

  const c3 = createSpotifyClient({ getToken: async () => 't', fetchImpl: async () => res(403, { error: { message: 'Forbidden for this tier' } }), sleep: noSleep });
  await assert.rejects(c3.getMyPlaylists(), (e) => e.status === 403 && /Forbidden for this tier/.test(e.message));
});
