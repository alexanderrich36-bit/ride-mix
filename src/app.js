/*
 * Ride Mix UI wiring.
 *
 * WHY THIS FILE IS "DUMB": every decision about music (tempo windows, key flow, energy arc, Spotify calls)
 * lives in the other modules, which are covered by tests in /tests. This file only turns state into HTML
 * and user clicks into calls. If you want to change how a mix is chosen, edit src/planner.js or
 * src/pipeline.js, not this file. If you want to change how things look, edit styles.css first.
 *
 * HOW THE PAGE UPDATES: there is no framework. Each region (#controls, #actionbar, #output, #drawer-root,
 * #wizard-root) has a render function that rebuilds its HTML from `state`. Clicks are handled in one place
 * (the `actions` table near the bottom): a button with data-action="foo" calls actions.foo().
 * Form fields with data-set="a.b.c" write straight into settings at that path (see applyField).
 *
 * MOTION: presses spring back, the length dial settles with a spring (src/ui-kit.js), the activity toggle slides.
 *   No vibration, sounds or notifications on purpose: the app is opened once to make a playlist, then closed.
 *
 * DEMO MODE: opening the page with ?demo=1 swaps in fake services from src/demo.js (no accounts, no network).
 */

import { createCache, memoryStorage } from './cache.js';
import { loadSettings, saveSettings, setPath, exportCode, importCode } from './store.js';
import { hrZones, estimateMaxHr, DEFAULT_ZONE_BPM, DEFAULT_WARM_BPM } from './zones.js';
import { cadenceFromPace, formatPace, DEFAULT_CADENCE_MODEL } from './cadence.js';
import { parseStravaCsv, summarizeStrava, paceForHr, speedForHr } from './strava.js';
import { DIAL, DIAL_VIEW, dialHitBox, dialPointerAngle, valueToAngle, angleToValue, polar, arcPath, springStep, springDone } from './ui-kit.js';
import { createAuth, createSpotifyClient, SpotifyError } from './spotify.js';
import { fetchAudioFeatures } from './providers/reccobeats.js';
import { lookupByIsrc, SonovaultAuthError } from './providers/sonovault.js';
import { makeDemoServices } from './demo.js';
import { runGenerate } from './pipeline.js';
import { createLogger, buildReport } from './debug.js';
import { fmtDuration } from './util.js';
import { parseCamelot } from './camelot.js';

const VERSION = '0.3.0';
const DEMO = new URLSearchParams(location.search).get('demo') === '1';
const logger = createLogger();

// ---- storage -------------------------------------------------------------------------------
// localStorage can be blocked (private mode); fall back to memory so the app still runs.
function rawStorage() {
  try {
    const s = window.localStorage;
    s.setItem('__t', '1');
    s.removeItem('__t');
    return s;
  } catch {
    return memoryStorage();
  }
}
const base = rawStorage();
// Demo mode uses throwaway in-memory storage: it never touches real data and every reload starts clean.
const store = DEMO ? memoryStorage() : base;
let sess;
try {
  sess = window.sessionStorage;
} catch {
  sess = memoryStorage();
}

const state = {
  settings: loadSettings(store),
  cache: createCache(store),
  playlists: [],
  busy: false,
  progress: null,
  result: null,
  error: null,
  drawer: false,
  wizard: null,
  connected: false,
  seed: 1,
  lastRunParams: null,
  lock: null, // index of the track the user tapped in the mix view
};

// ---- services ------------------------------------------------------------------------------
let demoSvc = null;
let realAuth = null;
let realAuthFor = '';

const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');

function getAuth() {
  const id = state.settings.clientId;
  if (!id) return null;
  if (!realAuth || realAuthFor !== id) {
    realAuth = createAuth({ clientId: id, redirectUri: redirectUri(), storage: store, session: sess });
    realAuthFor = id;
  }
  return realAuth;
}

function services() {
  if (DEMO) return (demoSvc ||= makeDemoServices({ latency: 120 }));
  const auth = getAuth();
  if (!auth) throw new SpotifyError(0, 'Add your Spotify Client ID in Settings first.');
  const key = state.settings.sonovaultKey;
  return {
    spotify: createSpotifyClient({ getToken: (force) => auth.getAccessToken(force) }),
    recco: { fetchAudioFeatures },
    sonovault: key ? { lookupByIsrc: (isrc) => lookupByIsrc(isrc, key) } : null,
  };
}

// ---- helpers -------------------------------------------------------------------------------
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const persist = () => saveSettings(store, state.settings);
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const last = () => state.settings.last;

const ICON = {
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 12h14"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  ext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>',
};

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

async function copy(text, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast(label);
    } catch {
      toast('Copy failed. Select the text and copy it by hand.');
    }
    ta.remove();
  }
}

// The whole page takes the colour of the chosen effort zone (see styles.css, data-zone).
function applyZone() {
  document.documentElement.dataset.zone = String(last().zone);
}
function applyTheme() {
  document.documentElement.dataset.theme = state.settings.appearance || 'dark';
  document.documentElement.dataset.font = state.settings.typeface || 'montserrat';
}

function currentZones() {
  const s = state.settings;
  const maxHr = s.maxHr || estimateMaxHr(s.age);
  const mz = s.manualZones;
  const complete = Array.isArray(mz) && mz.length === 5 && mz.every((r) => r.every((v) => Number.isInteger(v)));
  return hrZones({ maxHr, restingHr: s.restingHr, method: s.hrMethod, manual: complete ? mz : null });
}

function currentParams() {
  const l = last();
  return { mode: l.mode, zone: l.zone, durationMin: l.durationMin, source: l.source, playlistId: l.playlistId, range: l.range, from: l.from, to: l.to, spm: activeCadence(), pace: l.mode === 'run' ? l.pace : null, cadenceMode: l.cadenceMode };
}

const RANGE_LABEL = { all: 'all time', '3m': 'last 3 months', '6m': 'last 6 months', '12m': 'last 12 months', '24m': 'last 24 months', custom: 'custom dates' };

function summaryLine() {
  const l = last();
  const src = l.source === 'liked' ? `Liked Songs, ${RANGE_LABEL[l.range]}` : state.playlists.find((p) => p.id === l.playlistId)?.name || 'Playlist';
  const eff = l.mode === 'run' ? `${formatPace(l.pace)}/km, zone ${l.zone}` : `Zone ${l.zone}`;
  return `${eff} · ${l.durationMin} min · ${src}`;
}

function keyHue(code) {
  const p = parseCamelot(code);
  return p ? (p.n % 12) * 30 : 0;
}

// ---- controls ------------------------------------------------------------------------------
// WHY THESE CONTROLS: the user opens the app, makes one or two choices and closes it. So the main things
// (length, effort) are big and touchable: a dial you drag for length, five rising bars for effort. Pace and
// speed are references that link to the user's own Strava history. No vibration, no sounds, no notifications.
const ZONE_NAMES = ['Recovery', 'Endurance', 'Tempo', 'Threshold', 'Max effort'];
const clampN = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const DC = DIAL_VIEW.c; // dial centre (same value across and down); the sizes live in src/ui-kit.js
const DRAD = DIAL_VIEW.r; // dial radius

function activeCadence() {
  const l = last();
  return l.spmOverride ?? cadenceFromPace(l.pace, state.settings.strava?.cadenceModel ?? DEFAULT_CADENCE_MODEL);
}

function zoneMidHr() {
  const zs = currentZones();
  const z = last().zone;
  return zs ? (zs[z - 1].lo + zs[z - 1].hi) / 2 : null;
}

function usualMinutes() {
  const s = state.settings.strava;
  if (!s) return null;
  const m = last().mode === 'run' ? s.medianRunMin : s.medianRideMin;
  return m ? clampN(Math.round(m / 5) * 5, DIAL.min, DIAL.max) : null;
}

function dialCaption() {
  const z = last().zone;
  return `Zone ${z} · ${ZONE_NAMES[z - 1]}`;
}

function effortNoteHtml() {
  const l = last();
  const zones = currentZones();
  const hr = zones ? `${zones[l.zone - 1].lo}–${zones[l.zone - 1].hi}` : null;
  const win = state.settings.zoneBpm[l.zone];
  if (l.mode === 'cycle') return `${hr ? `Heart rate <b>${hr}</b> bpm · ` : ''}Music <b>${win[0]}–${win[1]}</b> bpm${hr ? '' : ' · Add your max heart rate in Settings to see zones'}`;
  return `${hr ? `Heart rate <b>${hr}</b> bpm · ` : ''}Effort sets how energetic the mix is. Cadence sets the tempo.`;
}

// "At your zone 2 heart rate you usually run about 5:58" built from the imported Strava history.
function suggestionHtml() {
  const l = last();
  const s = state.settings.strava;
  if (!s) return '<p class="small">Import your Strava data in Settings to link pace and heart rate.</p>';
  const hr = zoneMidHr();
  if (!hr) return '<p class="small">Add your max heart rate in Settings to link pace and heart rate.</p>';
  if (l.mode === 'run') {
    const p = paceForHr(s.hrModel, hr);
    if (!p) return s.hrModel ? `<p class="small">Your Strava runs do not include much at zone ${l.zone} heart rate, so there is no pace to suggest.</p>` : '<p class="small">Not enough runs with heart rate in your Strava data to suggest a pace.</p>';
    return `<p class="suggest">At your zone ${l.zone} heart rate you usually run about <b>${formatPace(p)}</b>/km <button class="linkbtn" data-action="usePace" data-v="${p.toFixed(3)}">Use it</button></p>`;
  }
  const v = speedForHr(s.rideHrModel, hr);
  if (!v) return s.rideHrModel ? `<p class="small">Your Strava rides do not include much at zone ${l.zone} heart rate, so there is no speed to suggest.</p>` : '<p class="small">Not enough rides with heart rate in your Strava data to suggest a speed.</p>';
  return `<p class="suggest">At your zone ${l.zone} heart rate you usually ride about <b>${Math.round(v)}</b> km/h <button class="linkbtn" data-action="useSpeed" data-v="${Math.round(v)}">Use it</button></p>`;
}

function dialHtml(mins) {
  const a = valueToAngle(mins);
  const [kx, ky] = polar(DC, DC, DRAD, a);
  const hit = dialHitBox();
  const ticks = [30, 60, 90, 120, 150]
    .map((v) => {
      const [x, y] = polar(DC, DC, DRAD + 27, valueToAngle(v));
      return `<text class="dial-tick" x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}">${v}</text>`;
    })
    .join('');
  return `<div class="dial" id="dial" role="slider" tabindex="0" aria-label="Mix length in minutes" aria-valuemin="${DIAL.min}" aria-valuemax="${DIAL.max}" aria-valuenow="${mins}" aria-valuetext="${mins} minutes">
    <svg viewBox="0 0 ${DIAL_VIEW.w} ${DIAL_VIEW.h}" aria-hidden="true">
      <path class="dial-track" d="${arcPath(DC, DC, DRAD, 135, 405)}"/>
      <path class="dial-prog" d="${arcPath(DC, DC, DRAD, 135, Math.max(a, 135.01))}"/>
      ${ticks}
      <g class="dial-knob" transform="translate(${kx.toFixed(1)} ${ky.toFixed(1)})"><circle class="knob-o" r="17"/><circle class="knob-i" r="6"/></g>
      <rect class="dial-hit" x="${hit.x}" y="${hit.y}" width="${hit.width}" height="${hit.height}"/>
    </svg>
    <div class="dial-c"><span class="dial-val num">${mins}</span><span class="dial-unit">minutes</span><span class="dial-cap" id="dial-cap">${esc(dialCaption())}</span></div>
  </div>`;
}

function runBlock() {
  const l = last();
  const fromStrava = !!state.settings.strava?.cadenceModel;
  return `<div class="card enter" style="--n:3">
    <h2 class="card-h">Target pace</h2>
    <div class="readout">
      <div class="value"><span class="num" id="pace-val">${formatPace(l.pace)}</span><span class="unit">/km</span></div>
      <div class="steps-btns">
        <button class="step" data-hold data-action="paceStep" data-v="-1" aria-label="Five seconds faster">${ICON.minus}</button>
        <button class="step" data-hold data-action="paceStep" data-v="1" aria-label="Five seconds slower">${ICON.plus}</button>
      </div>
    </div>
    <div id="suggest">${suggestionHtml()}</div>
    <p class="cadline">Cadence about <b><span id="cad-est">${activeCadence()}</span> steps a minute</b> <span id="cad-src">${l.spmOverride ? '(set by you)' : fromStrava ? '(from your Strava runs)' : '(estimated from pace)'}</span></p>
    <details class="fold"><summary>Adjust cadence and matching</summary>
      <div>
        <label class="field"><span>Your own cadence, steps a minute (leave empty to use the estimate)</span><input class="inp" inputmode="numeric" data-set="last.spmOverride" data-type="int" data-min="100" data-max="220" value="${esc(l.spmOverride ?? '')}" placeholder="${activeCadence()}"></label>
        <div class="seg" role="group" aria-label="Tempo matching">
          ${[['match', 'Same tempo'], ['half', 'Half-time'], ['both', 'Either']].map(([v, t]) => `<button data-action="cadenceMode" data-v="${v}" aria-pressed="${l.cadenceMode === v}">${t}</button>`).join('')}
        </div>
        ${l.spmOverride ? '<button class="btn" data-action="resetCadence">Use the estimate again</button>' : ''}
      </div>
    </details>
  </div>`;
}

function cycleBlock() {
  const l = last();
  return `<div class="card enter" style="--n:3">
    <h2 class="card-h">Target speed</h2>
    <div class="readout">
      <div class="value"><span class="num" id="speed-val">${l.cycleSpeed}</span><span class="unit">km/h</span></div>
      <div class="steps-btns">
        <button class="step" data-hold data-action="speedStep" data-v="-1" aria-label="One km/h slower">${ICON.minus}</button>
        <button class="step" data-hold data-action="speedStep" data-v="1" aria-label="One km/h faster">${ICON.plus}</button>
      </div>
    </div>
    <div id="suggest">${suggestionHtml()}</div>
    <p class="small" style="margin-top:12px">A reference for the ride. Effort picks the music, and your Strava history links speed to effort.</p>
  </div>`;
}

let controlsShown = false;
function renderControls() {
  const l = last();
  applyZone();
  const usual = usualMinutes();
  const quick = [30, 45, 60, 90];
  if (usual && !quick.includes(usual)) quick.push(usual);
  quick.sort((a, b) => a - b);
  const playlistOpts = state.playlists.map((p) => `<option value="pl:${esc(p.id)}" ${l.source === 'playlist' && l.playlistId === p.id ? 'selected' : ''}>${esc(p.name)}${p.total != null ? ` (${p.total})` : ''}</option>`).join('');
  const srcVal = l.source === 'liked' ? 'liked' : `pl:${l.playlistId}`;
  const enter = controlsShown ? '' : 'enter';
  controlsShown = true;

  $('#controls').innerHTML = `
  <div class="controls">
    <div class="pilltabs" id="pilltabs" style="--i:${l.mode === 'run' ? 1 : 0}" role="tablist" aria-label="Activity">
      <button role="tab" aria-selected="${l.mode === 'cycle'}" data-action="setMode" data-v="cycle">Cycling</button>
      <button role="tab" aria-selected="${l.mode === 'run'}" data-action="setMode" data-v="run">Running</button>
    </div>
    <div class="card hero-card ${enter}" style="--n:1">
      ${dialHtml(l.durationMin)}
      <div class="stepline">
        <button class="step" data-hold data-action="durStep" data-v="-5" aria-label="Five minutes shorter">${ICON.minus}</button>
        <div class="quick" id="quick" role="group" aria-label="Quick lengths">
          ${quick.map((m) => `<button data-action="setDuration" data-v="${m}" aria-pressed="${l.durationMin === m}" ${m === usual ? 'title="Your usual length"' : ''}>${m}</button>`).join('')}
        </div>
        <button class="step" data-hold data-action="durStep" data-v="5" aria-label="Five minutes longer">${ICON.plus}</button>
      </div>
    </div>
    <div class="card ${enter}" style="--n:2">
      <h2 class="card-h">Effort</h2>
      <div class="ebars" role="group" aria-label="Effort zone">
        ${[1, 2, 3, 4, 5].map((n) => `<button class="ebar" style="--zc:var(--z${n});--bh:${30 + (n - 1) * 15}px" data-action="setZone" data-v="${n}" aria-pressed="${l.zone === n}" aria-label="Zone ${n}, ${ZONE_NAMES[n - 1]}"><i></i><span>Z${n}</span></button>`).join('')}
      </div>
      <p class="effort-note" id="effort-note">${effortNoteHtml()}</p>
    </div>
    ${l.mode === 'run' ? runBlock() : cycleBlock()}
    <div class="card rows ${enter}" style="--n:4">
      <label class="rowsel"><span>Songs from</span>
        <select data-action-change="setSource" aria-label="Song source">
          <option value="liked" ${srcVal === 'liked' ? 'selected' : ''}>Liked Songs</option>
          ${playlistOpts ? `<optgroup label="Your playlists">${playlistOpts}</optgroup>` : ''}
        </select></label>
      ${
        l.source === 'liked'
          ? `<label class="rowsel"><span>Added</span>
              <select data-set="last.range" data-type="text" data-rerender="1" aria-label="Date added">
                ${Object.entries(RANGE_LABEL).map(([v, t]) => `<option value="${v}" ${l.range === v ? 'selected' : ''}>${t[0].toUpperCase() + t.slice(1)}</option>`).join('')}
              </select></label>
             ${l.range === 'custom' ? `<label class="rowsel"><span>From</span><input type="date" data-set="last.from" data-type="text" value="${esc(l.from || '')}"></label><label class="rowsel"><span>To</span><input type="date" data-set="last.to" data-type="text" value="${esc(l.to || '')}"></label>` : ''}`
          : ''
      }
    </div>
    <details class="fold card ${enter}" style="--n:5"><summary>More options</summary>
      <div>
        <label class="toggle"><input type="checkbox" data-set="avoidRecentMixes" data-type="bool" ${state.settings.avoidRecentMixes ? 'checked' : ''}> Skip tracks from my last 3 mixes</label>
        <p class="small">Keeps repeat rides from sounding the same.</p>
      </div>
    </details>
  </div>`;
  renderActionbar();
}

function renderActionbar() {
  $('#actionbar').innerHTML = `
    <div class="summary">${esc(summaryLine())}</div>
    <button class="primary" data-action="generate" ${state.busy ? 'disabled' : ''}>${state.busy ? '<span class="spin"></span>Working' : 'Generate &amp; Sync Playlist'}</button>`;
}

function renderStatus() {
  const el = $('#status');
  if (DEMO) {
    el.className = 'status demo';
    el.textContent = 'Demo mode';
  } else if (state.connected) {
    el.className = 'status on';
    el.textContent = 'Spotify connected';
  } else {
    el.className = 'status';
    el.textContent = 'Not connected';
  }
}

// ---- small updates that must not rebuild the controls (so motion stays smooth) ---------------
function syncSummary() {
  const el = $('.summary');
  if (el) el.textContent = summaryLine();
}
function syncEffortUI() {
  applyZone();
  document.querySelectorAll('.ebar').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.v === last().zone)));
  const n = $('#effort-note');
  if (n) n.innerHTML = effortNoteHtml();
  const c = $('#dial-cap');
  if (c) c.textContent = dialCaption();
  const sg = $('#suggest');
  if (sg) sg.innerHTML = suggestionHtml();
  syncSummary();
}
function syncRunUI() {
  const p = $('#pace-val');
  if (p) p.textContent = formatPace(last().pace);
  const c = $('#cad-est');
  if (c) c.textContent = activeCadence();
  syncSummary();
}
function syncSpeedUI() {
  const s = $('#speed-val');
  if (s) s.textContent = last().cycleSpeed;
  syncSummary();
}
function syncLengthUI() {
  document.querySelectorAll('#quick button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.v === last().durationMin)));
  const d = $('#dial');
  if (d) {
    d.setAttribute('aria-valuenow', last().durationMin);
    d.setAttribute('aria-valuetext', `${last().durationMin} minutes`);
  }
  syncSummary();
}

// ---- the length dial: drag it, tap a preset, or use the arrow keys ----------------------------
let dialShown = 60;
let springRun = 0;
function drawDial(v) {
  const root = $('#dial');
  if (!root) return;
  const a = valueToAngle(clampN(v, DIAL.min, DIAL.max));
  root.querySelector('.dial-prog').setAttribute('d', arcPath(DC, DC, DRAD, 135, Math.max(a, 135.01)));
  const [x, y] = polar(DC, DC, DRAD, a);
  root.querySelector('.dial-knob').setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
  root.querySelector('.dial-val').textContent = Math.round(v);
  dialShown = v;
}
// Settle on `to` with a critically damped spring (see src/ui-kit.js), unless the user prefers less motion.
function animateDial(to) {
  const run = ++springRun;
  if (reduceMotion() || !$('#dial')) return drawDial(to);
  let st = { x: dialShown, v: 0 };
  const tStart = performance.now();
  let t0 = tStart;
  const tick = (t) => {
    if (run !== springRun || !$('#dial')) return;
    if (t - tStart > 1400) return drawDial(to); // never leave the dial mid-way, even on a slow device
    const dt = Math.min(0.05, (t - t0) / 1000);
    t0 = t;
    st = springStep(st, to, dt, { k: 230, c: 24 });
    drawDial(st.x);
    if (springDone(st, to, 0.05)) return drawDial(to);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
function setMinutes(v) {
  last().durationMin = clampN(v, DIAL.min, DIAL.max);
  persist();
  syncLengthUI();
  animateDial(last().durationMin);
}

let drag = null;
function dragTo(e) {
  const ang = dialPointerAngle($('#dial svg').getBoundingClientRect(), e.clientX, e.clientY);
  const v = angleToValue(ang, drag.prev);
  if (v !== drag.prev) {
    drag.prev = v;
    last().durationMin = v;
    drawDial(v);
    syncLengthUI();
  }
}
document.addEventListener('pointerdown', (e) => {
  const hit = e.target.closest('#dial .dial-hit');
  if (!hit) return;
  springRun++;
  drag = { prev: last().durationMin };
  hit.setPointerCapture?.(e.pointerId);
  $('#dial').classList.add('grab');
  dragTo(e);
  e.preventDefault();
});
document.addEventListener('pointermove', (e) => {
  if (drag) dragTo(e);
});
for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, () => {
    if (!drag) return;
    drag = null;
    $('#dial')?.classList.remove('grab');
    persist();
    syncLengthUI();
  });
}
document.addEventListener('keydown', (e) => {
  if (!e.target.closest?.('#dial')) return;
  const keys = { ArrowLeft: -DIAL.step, ArrowDown: -DIAL.step, ArrowRight: DIAL.step, ArrowUp: DIAL.step };
  if (e.key in keys) setMinutes(last().durationMin + keys[e.key]);
  else if (e.key === 'Home') setMinutes(DIAL.min);
  else if (e.key === 'End') setMinutes(DIAL.max);
  else return;
  e.preventDefault();
});

// ---- hold a - or + button to keep stepping -----------------------------------------------------
let holdWait = null;
let holdEvery = null;
function stopHold() {
  clearTimeout(holdWait);
  clearInterval(holdEvery);
  holdWait = holdEvery = null;
}
document.addEventListener('pointerdown', (e) => {
  const b = e.target.closest('[data-hold]');
  if (!b) return;
  actions[b.dataset.action]?.(b);
  holdWait = setTimeout(() => {
    holdEvery = setInterval(() => actions[b.dataset.action]?.(b), 85);
  }, 380);
});
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, stopHold);
window.addEventListener('blur', stopHold);

// ---- Strava import -----------------------------------------------------------------------------
async function importStrava(file) {
  if (!file) return;
  try {
    const acts = parseStravaCsv(await file.text());
    if (!acts.length) throw new Error("That doesn't look like Strava's activities.csv. Pick the file with that name from the export.");
    const sum = summarizeStrava(acts);
    state.settings.strava = sum;
    if (!state.settings.maxHr && sum.maxHrEstimate) state.settings.maxHr = sum.maxHrEstimate;
    persist();
    renderDrawer();
    renderControls();
    toast(`Imported ${sum.counts.rides} rides and ${sum.counts.runs} runs`);
  } catch (e) {
    logger.error('strava import failed', { message: e.message });
    toast(e.message);
  }
}

function stravaSectionHtml() {
  const s = state.settings.strava;
  const rows = s
    ? [
        ['Rides and runs', `${s.counts.rides} and ${s.counts.runs}`],
        ['Max heart rate (estimate)', s.maxHrEstimate ? `${s.maxHrEstimate} bpm` : 'not enough data'],
        ['Usual ride', s.medianRideMin ? `${s.medianRideMin} min` : 'none found'],
        ['Usual run', s.medianRunMin ? `${s.medianRunMin} min at ${formatPace(s.medianRunPace)}/km` : 'none found'],
        ['Cadence at 5:30/km', s.cadenceModel ? `${cadenceFromPace(5.5, s.cadenceModel)} steps a minute` : 'default estimate'],
      ]
    : [];
  return `<section class="sec"><h3>Strava baseline</h3>
    <p class="small">Optional. Use your own history for your max heart rate, usual lengths, cadence and pace. The file is read on this device only and never uploaded.</p>
    ${s ? `<dl class="kvlist">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
    <div class="actions">
      <label class="btn solid" style="cursor:pointer">${s ? 'Replace file' : 'Choose activities.csv'}<input type="file" accept=".csv,text/csv" data-change="stravaFile" hidden></label>
      ${s && s.maxHrEstimate && s.maxHrEstimate !== state.settings.maxHr ? '<button class="btn" data-action="useStravaMaxHr">Use as max heart rate</button>' : ''}
      ${s ? '<button class="btn danger" data-action="stravaClear">Remove</button>' : ''}
    </div>
    <p class="small">To get the file: in Strava, request your data archive (Settings, My Account, Download or Delete Your Account). Strava emails a zip. Unzip it and choose the file named activities.csv. Menu names can change, so search Strava's help for "bulk export" if you cannot find it.</p>
  </section>`;
}

// ---- output --------------------------------------------------------------------------------
const STAGES = [
  ['library', 'Reading your library'],
  ['lookup', 'Looking up tempo and key'],
  ['fallback', 'Checking the backup source'],
  ['plan', 'Sequencing the mix'],
  ['sync', 'Creating the playlist'],
];

function renderOutput() {
  const out = $('#output');
  if (state.busy) {
    const cur = state.progress?.stage || 'library';
    const idx = STAGES.findIndex(([k]) => k === cur);
    const p = state.progress || {};
    const pct = p.total ? Math.round((p.loaded / p.total) * 100) : 0;
    out.innerHTML = `<div class="progress">
      <h2>Building your mix</h2>
      <ul class="stages">${STAGES.map(([k, t], i) => `<li class="${i < idx ? 'done' : i === idx ? 'cur' : ''}"><span>${t}</span>${i === idx && p.total ? `<span>${p.loaded} of ${p.total}</span>` : ''}</li>`).join('')}</ul>
      <div class="bar"><i style="width:${pct}%"></i></div></div>`;
    return;
  }
  if (state.error) {
    out.innerHTML = `<div class="result"><div class="notes"><div class="note bad">${esc(state.error.message)}</div></div>${
      state.error.action ? `<div class="actions"><button class="btn solid" data-action="${state.error.action}">${esc(state.error.actionLabel)}</button></div>` : ''
    }</div>`;
    return;
  }
  const r = state.result;
  if (!r) {
    out.innerHTML = `<div class="empty">
      <h2>One tap from a set that flows.</h2>
      <p>Pick an effort and a length, then generate. Each run builds one continuous mix and saves it as a new private playlist in your Spotify. Nothing is ever overwritten.</p>
    </div>`;
    return;
  }
  state.lock = null;
  out.innerHTML = resultHtml(r);
}

function ringHtml(plan) {
  const R = 62;
  const C = 2 * Math.PI * R;
  const frac = Math.min(1, plan.totalMs / plan.targetMs);
  return `<div class="ring-wrap"><svg class="ring" viewBox="0 0 160 160" aria-hidden="true">
    <circle class="ring-track" cx="80" cy="80" r="${R}"/>
    <circle class="ring-fill" cx="80" cy="80" r="${R}" transform="rotate(-90 80 80)" style="--c:${C.toFixed(1)}" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${(C * (1 - frac)).toFixed(1)}"/>
  </svg><div class="ring-c"><b>${fmtDuration(plan.totalMs)}</b><span>of ${fmtDuration(plan.targetMs)}</span></div></div>`;
}

function resultHtml(r) {
  const { plan, playlist } = r;
  const tr = plan.transitions;
  const total = tr.same + tr.smooth + tr.boost + tr.clash + tr.unknown;
  const good = tr.same + tr.smooth + tr.boost;
  const bpms = plan.tracks.map((t) => t.ebpm).sort((a, b) => a - b);
  const isDemo = playlist?.url?.startsWith('#');
  const status = playlist ? (!playlist.orderOk ? ['Created, but the order differs', 'warn'] : isDemo ? ['Created in demo mode (not in Spotify)', ''] : ['Created in Spotify', '']) : r.short ? ['Not created yet', 'warn'] : ['Preview', 'warn'];
  const notes = r.warnings.map((w) => `<div class="note ${/different order|no playlist was created|close to the target tempo/.test(w) ? 'warn' : ''}">${esc(w)}</div>`).join('');
  const fit = r.tempoFit ? `bpm, ${r.tempoFit.near} of ${r.tempoFit.total} on target` : 'bpm';

  return `<div class="result">
    <div class="card hero-card">
      <div class="res-status ${status[1]}">${status[0]}</div>
      <h2 class="res-title">${esc(playlist?.name || summaryLine())}</h2>
      <div class="res-top">
        ${ringHtml(plan)}
        <div class="figs">
          <div class="fig"><b>${plan.tracks.length}</b><span>tracks</span></div>
          <div class="fig"><b>${good} of ${total || 0}</b><span>${tr.clash ? tr.clash + ' key clash' + (tr.clash > 1 ? 'es' : '') : 'smooth key changes'}</span></div>
          <div class="fig"><b>${Math.round(bpms[0])}–${Math.round(bpms[bpms.length - 1])}</b><span>${fit}</span></div>
        </div>
      </div>
      <div class="actions res-actions">
        ${playlist ? (isDemo ? '' : `<a class="btn solid" href="${esc(playlist.url)}" target="_blank" rel="noopener">${ICON.ext}Open in Spotify</a>`) : ''}
        ${r.short && !playlist ? '<button class="btn solid" data-action="createShort">Create it anyway</button>' : ''}
        <button class="btn" data-action="remix" title="Builds a different mix and saves it as another new playlist">Different mix</button>
      </div>
      ${notes ? `<div class="notes">${notes}</div>` : ''}
    </div>
    <div class="card">
      <h3 class="card-h">The mix, minute by minute</h3>
      ${timelineHtml(plan)}
    </div>
    <div class="card">
      <h3 class="card-h">Key route</h3>
      <div class="keys">${wheelHtml(plan.tracks.map((t) => t.camelot))}<p class="small">Each dot is a musical key on the Camelot wheel (outer ring major, inner ring minor). The line shows how the mix moves between keys. Neighbouring dots blend cleanly.</p></div>
    </div>
    <div class="card">
      <h3 class="card-h">Tracklist, in play order</h3>
      <ol class="tracks">${plan.tracks.map((t, i) => trackRow(t, i)).join('')}</ol>
    </div>
    <div class="card tips"><details><summary>Playing it in Spotify</summary><ul>
      <li>Turn shuffle off, or the planned order is ignored.</li>
      <li>You can switch on Spotify's Mix transitions for this playlist (Premium, in beta, availability varies).</li>
      <li>Do not tap Smart Reorder. It reorders by BPM and key and would undo the energy arc.</li>
      <li>Spotify's own BPM and key readings can differ slightly from ours.</li>
    </ul></details></div>
  </div>`;
}

function trackRow(t, i) {
  const fold = t.factor !== 1 ? `<small title="Analysed as ${Math.round(t.bpm)} bpm, counted at ${Math.round(t.ebpm)}">read as ${Math.round(t.bpm)}</small>` : '<small>bpm</small>';
  return `<li class="tr" data-i="${i}" data-key="${esc(t.camelot || '')}" data-t="${t.transition || ''}" style="--i:${i};--h:${keyHue(t.camelot)}">
    <span class="n">${i + 1}</span>
    <span class="t">${esc(t.name)}</span>
    <span class="bpm">${Math.round(t.ebpm)}${fold}</span>
    <span class="k ${t.camelot ? '' : 'none'}">${esc(t.camelot || '–')}</span>
    <span class="a">${esc(t.artists)} · ${fmtDuration(t.durationMs)}</span>
  </li>`;
}

// Mix timeline. Width of a block = track length, height = energy rank, colour = musical key, number = tempo.
// Why HTML flex instead of SVG: text stays a readable size on a phone, and block widths are exact.
function timelineHtml(plan) {
  const total = plan.totalMs;
  const T = plan.targetMs;
  const FLOOR = 12; // % height of the quietest block
  const hOf = (ep) => FLOOR + ep * (100 - FLOOR) * 0.9;
  const blocks = plan.tracks
    .map((t, i) => {
      const share = t.durationMs / total;
      const key = t.camelot ? '' : 'nokey';
      return `<div class="blk ${key} ${share < 0.07 ? 'narrow' : ''}" data-i="${i}" style="--i:${i};--h:${keyHue(t.camelot)};flex:${t.durationMs} 1 0;height:${hOf(t.ep).toFixed(1)}%" title="${esc(t.name)}"><span>${Math.round(t.ebpm)}</span></div>`;
    })
    .join('');
  const pts = plan.tracks.map((t) => `${(((t.startMs + t.durationMs / 2) / total) * 100).toFixed(2)},${(100 - hOf(t.energyT)).toFixed(2)}`).join(' ');
  const totalMin = total / 60000;
  const step = totalMin <= 50 ? 10 : totalMin <= 110 ? 15 : 30;
  const ticks = [];
  for (let m = 0; m <= totalMin + 0.01; m += step) ticks.push(m);
  const axis = ticks.map((m, i) => `<span style="left:${((m * 60000) / total) * 100}%">${m}${i === ticks.length - 1 ? ' min' : ''}</span>`).join('');
  const p15 = (0.15 * T) / total * 100;
  const p80 = (0.8 * T) / total * 100;
  return `<div class="tl" id="tl">
    <div class="tl-bars">${blocks}<svg class="tl-target" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}"/></svg></div>
    <div class="tl-phase first" style="left:0"><em>Warm-up</em></div><div class="tl-phase" style="left:${p15}%"><em>Main</em></div><div class="tl-phase" style="left:${p80}%"><em>Cool-down</em></div>
    <div class="tl-axis">${axis}</div>
    <div class="legend"><span>Width is track length, height is energy, colour is key, number is tempo.</span><span><i></i>Target energy</span></div>
  </div>`;
}

// Camelot wheel drawn as dots: outer ring = major (B), inner ring = minor (A). Used keys are filled, the rest are faint.
function wheelHtml(order) {
  const cx = 90;
  const cy = 90;
  const used = [...new Set(order.filter(Boolean))];
  const pos = {};
  const dots = [];
  for (let n = 1; n <= 12; n++) {
    const a = (((n % 12) * 30 - 90) * Math.PI) / 180;
    for (const [letter, r, rad] of [['B', 70, 12.5], ['A', 41, 11]]) {
      const code = `${n}${letter}`;
      const x = cx + r * Math.cos(a);
      const y = cy + r * Math.sin(a);
      pos[code] = [x, y];
      const on = used.includes(code);
      dots.push(
        on
          ? `<g class="dot" data-seg="${code}"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${rad}" fill="hsl(${keyHue(code)} var(--ks) var(--kl))"/><text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}">${code}</text></g>`
          : `<circle class="dot-off" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2"/>`,
      );
    }
  }
  const seq = order.filter(Boolean).filter((c, i, arr) => i === 0 || c !== arr[i - 1]);
  const route = seq.map((c, i) => `${i ? 'L' : 'M'}${pos[c][0].toFixed(1)} ${pos[c][1].toFixed(1)}`).join(' ');
  return `<svg class="wheel" viewBox="0 0 180 180" role="img" aria-label="Camelot wheel showing the key route of the mix"><path class="route" pathLength="1" d="${route}"/>${dots.join('')}</svg>`;
}

// Hover (mouse) or tap (touch) a block or a row to light up the matching block, row and key dot.
function setHighlight(i) {
  const out = $('#output');
  out.querySelectorAll('.on').forEach((e) => e.classList.remove('on'));
  out.querySelector('#tl')?.classList.toggle('dim', i != null);
  if (i == null) return;
  out.querySelectorAll(`[data-i="${i}"]`).forEach((e) => e.classList.add('on'));
  const key = out.querySelector(`.tr[data-i="${i}"]`)?.dataset.key;
  if (key) out.querySelector(`[data-seg="${key}"]`)?.classList.add('on');
}

// ---- generate ------------------------------------------------------------------------------
function friendly(e) {
  if (e instanceof SpotifyError) {
    if (e.status === 0) return { message: e.message, action: 'openDrawer', actionLabel: 'Open Settings' };
    if (e.status === 401) return { message: 'Your Spotify session ended. Connect again to continue.', action: 'connect', actionLabel: 'Connect Spotify' };
    if (e.status === 403) return { message: 'Spotify refused the request (403). If this is a new app, make sure your Spotify account owns the app or is on its user list, and that you have Premium.' };
    if (e.status === 429) return { message: 'Spotify is rate limiting. Wait a minute and try again.' };
  }
  if (e instanceof SonovaultAuthError) return { message: 'The Sonovault key was rejected. Check it in Settings.', action: 'openDrawer', actionLabel: 'Open Settings' };
  return { message: e.message || 'Something went wrong.' };
}

async function generate({ allowShort = false, newSeed = true, noScroll = false } = {}) {
  if (state.busy) return;
  if (!DEMO && !state.connected) {
    state.error = state.settings.clientId
      ? { message: 'Connect Spotify to read your library.', action: 'connect', actionLabel: 'Connect Spotify' }
      : { message: 'Finish setup first: add your Spotify Client ID and connect.', action: 'openWizard', actionLabel: 'Start setup' };
    renderOutput();
    return;
  }
  const params = currentParams();
  if (newSeed) state.seed = Math.floor(Math.random() * 1e6) + 1;
  state.busy = true;
  state.error = null;
  state.progress = { stage: 'library' };
  state.lastRunParams = params;
  renderActionbar();
  renderOutput();
  if (!noScroll && matchMedia('(max-width: 959px)').matches) $('#output').scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
  try {
    const r = await runGenerate({
      services: services(),
      settings: state.settings,
      params,
      cache: state.cache,
      logger,
      seed: state.seed,
      allowShort,
      onProgress: (p) => {
        state.progress = p;
        renderOutput();
      },
    });
    state.result = r;
    if (r.playlist) {
      const ids = r.plan.tracks.map((t) => t.id);
      state.settings.recentMixIds = [...ids, ...(state.settings.recentMixIds || [])].slice(0, 90);
    }
    persist();
    logger.info('run ok', { tracks: r.plan.tracks.length, ms: r.stats.ms, warnings: r.warnings.length });
  } catch (e) {
    logger.error('run failed', { message: e.message, status: e.status });
    state.result = null;
    state.error = friendly(e);
  } finally {
    state.busy = false;
    renderActionbar();
    renderOutput();
    renderDrawer();
  }
}

// ---- drawer (settings) ---------------------------------------------------------------------
function histogramSvg(values, win) {
  if (!values.length) return '<p class="small">Your library tempo chart appears after the first run.</p>';
  const lo = 80;
  const hi = 180;
  const bins = new Array((hi - lo) / 2).fill(0);
  for (const v of values) bins[Math.floor((Math.min(hi - 0.01, Math.max(lo, v)) - lo) / 2)]++;
  const max = Math.max(...bins);
  const w = 300;
  const hh = 56;
  const bw = w / bins.length;
  return `<svg class="hist" viewBox="0 0 ${w} ${hh + 16}" role="img" aria-label="How many of your tracks sit at each tempo">
    ${bins.map((c, i) => { const v = lo + i * 2 + 1; const inw = win && v >= win[0] && v <= win[1]; return `<rect class="${inw ? 'in' : ''}" x="${(i * bw + 0.5).toFixed(1)}" y="${(hh - (c / max) * hh).toFixed(1)}" width="${(bw - 1).toFixed(1)}" height="${((c / max) * hh).toFixed(1)}" rx="1"/>`; }).join('')}
    <text x="0" y="${hh + 13}">${lo}</text><text x="${w / 2}" y="${hh + 13}" text-anchor="middle">130</text><text x="${w}" y="${hh + 13}" text-anchor="end">${hi} bpm</text>
  </svg>`;
}

function renderDrawer() {
  const root = $('#drawer-root');
  if (!state.drawer) {
    root.innerHTML = '';
    return;
  }
  const s = state.settings;
  const zones = currentZones();
  const stats = state.cache.stats();
  const vals = state.cache.values().map((r) => r.bpm);
  const zWin = s.zoneBpm[last().zone];
  const logText = logger.entries().slice(-12).map((e) => `${e.t.slice(11, 19)} ${e.level} ${e.msg}${e.data ? ' ' + JSON.stringify(e.data) : ''}`).join('\n') || 'No log entries yet.';
  root.innerHTML = `
  <div class="backdrop" data-action="closeDrawer"></div>
  <aside class="drawer" role="dialog" aria-label="Settings">
    <div class="drawer-h"><h2>Settings</h2><button class="icon-btn" data-action="closeDrawer" aria-label="Close settings">${ICON.x}</button></div>
    <div class="drawer-b">
      <section class="sec"><h3>Spotify</h3>
        ${DEMO ? '<p class="small">Demo mode uses a made-up library. Open the site without ?demo=1 to connect for real.</p>' : `
        <label class="field"><span>Client ID (from developer.spotify.com/dashboard)</span><input class="inp" data-set="clientId" data-type="text" value="${esc(s.clientId)}" autocomplete="off" spellcheck="false"></label>
        <div class="field"><span>Redirect URI to register in the dashboard</span><div class="copyrow"><div class="code">${esc(redirectUri())}</div><button class="btn" data-action="copyRedirect" aria-label="Copy redirect URI">${ICON.copy}</button></div></div>
        <div class="actions">${state.connected ? '<button class="btn" data-action="disconnect">Disconnect</button>' : '<button class="btn solid" data-action="connect">Connect Spotify</button>'}<button class="btn" data-action="refreshPlaylists">Reload playlists</button></div>`}
      </section>
      <section class="sec"><h3>Heart rate</h3>
        <div class="kv">
          <label class="field"><span>Max heart rate</span><input class="inp" inputmode="numeric" data-set="maxHr" data-type="int" data-rerender="1" value="${esc(s.maxHr ?? '')}" placeholder="${estimateMaxHr(s.age) ?? 'e.g. 185'}"></label>
          <label class="field"><span>Age (to estimate)</span><input class="inp" inputmode="numeric" data-set="age" data-type="int" value="${esc(s.age ?? '')}"></label>
        </div>
        <button class="btn" data-action="estimateHr">Estimate max heart rate from age</button>
        <label class="field"><span>Zone method</span>
          <select class="inp" data-set="hrMethod" data-type="text" data-rerender="1">
            <option value="percentMax" ${s.hrMethod === 'percentMax' ? 'selected' : ''}>Standard, % of max heart rate</option>
            <option value="karvonen" ${s.hrMethod === 'karvonen' ? 'selected' : ''}>Karvonen (uses resting heart rate)</option>
            <option value="manual" ${s.hrMethod === 'manual' ? 'selected' : ''}>Manual (copy from Strava or Garmin)</option>
          </select></label>
        ${s.hrMethod === 'karvonen' ? `<label class="field"><span>Resting heart rate</span><input class="inp" inputmode="numeric" data-set="restingHr" data-type="int" data-rerender="1" value="${esc(s.restingHr ?? '')}"></label>` : ''}
        ${s.hrMethod === 'manual' ? [1, 2, 3, 4, 5].map((z) => { const m = s.manualZones?.[z - 1] || ['', '']; return `<div class="zrow"><b style="color:var(--z${z})">Z${z}</b><input class="inp" inputmode="numeric" data-manual="${z - 1}.0" value="${esc(m[0])}" placeholder="low" aria-label="Zone ${z} low"><input class="inp" inputmode="numeric" data-manual="${z - 1}.1" value="${esc(m[1])}" placeholder="high" aria-label="Zone ${z} high"></div>`; }).join('') : ''}
        ${zones ? `<p class="small">${zones.map((z) => `Z${z.zone} ${z.lo}–${z.hi}`).join(' · ')}</p>` : ''}
      </section>
      <section class="sec"><h3>Music tempo per zone</h3>
        <p class="small">Starting points, not measurements. Research supports one broad band (about 125 to 140 bpm) for steady exercise. The splits inside it are estimates. Edit freely.</p>
        ${[1, 2, 3, 4, 5].map((z) => `<div class="zrow"><b style="color:var(--z${z})">Z${z}</b><input class="inp" inputmode="numeric" data-set="zoneBpm.${z}.0" data-type="int" data-rerender="1" value="${esc(s.zoneBpm[z][0])}" aria-label="Zone ${z} lowest tempo"><input class="inp" inputmode="numeric" data-set="zoneBpm.${z}.1" data-type="int" data-rerender="1" value="${esc(s.zoneBpm[z][1])}" aria-label="Zone ${z} highest tempo"></div>`).join('')}
        <div class="zrow"><b class="muted">Warm</b><input class="inp" inputmode="numeric" data-set="warmBpm.0" data-type="int" value="${esc(s.warmBpm[0])}" aria-label="Warm-up lowest tempo"><input class="inp" inputmode="numeric" data-set="warmBpm.1" data-type="int" value="${esc(s.warmBpm[1])}" aria-label="Warm-up highest tempo"></div>
        <button class="btn" data-action="resetZones">Reset to starting points</button>
        <div class="field"><span>Your library by tempo (zone ${last().zone} window highlighted)</span>${histogramSvg(vals, zWin)}</div>
      </section>
      <section class="sec"><h3>Filters</h3>
        <label class="field"><span>Skip tracks longer than (minutes)</span><input class="inp" inputmode="numeric" data-set="maxTrackMin" data-type="int" data-min="3" data-max="60" value="${esc(s.maxTrackMin)}"></label>
        <p class="small">Keeps hour-long DJ mixes and live sets out of ride playlists.</p>
      </section>
      <section class="sec"><h3>Backup tempo source</h3>
        <label class="field"><span>Sonovault API key (optional)</span><input class="inp" type="password" data-set="sonovaultKey" data-type="text" value="${esc(s.sonovaultKey)}" autocomplete="off" placeholder="only used for tracks the main source lacks"></label>
        <p class="small">The free tier is 1,000 lookups a month. The key is stored only in this browser.</p>
      </section>
      ${stravaSectionHtml()}
      <section class="sec"><h3>Appearance</h3>
        <label class="field"><span>Theme</span>
          <select class="inp" data-set="appearance" data-type="text">
            ${[['dark', 'Dark'], ['light', 'Light (easier outdoors)'], ['system', 'Follow my device']].map(([v, t]) => `<option value="${v}" ${(s.appearance || 'dark') === v ? 'selected' : ''}>${t}</option>`).join('')}
          </select></label>
        <label class="field"><span>Typeface</span>
          <select class="inp" data-set="typeface" data-type="text">
            ${[['montserrat', 'Montserrat (rounded)'], ['system', 'My device font'], ['condensed', 'Barlow (condensed)']].map(([v, t]) => `<option value="${v}" ${(s.typeface || 'montserrat') === v ? 'selected' : ''}>${t}</option>`).join('')}
          </select></label>
      </section>
      <section class="sec"><h3>Move setup to another device</h3>
        <p class="small">The code contains your settings and keys. Treat it like a password.</p>
        <div class="actions"><button class="btn" data-action="exportSetup">${ICON.copy}Copy setup code</button></div>
        <textarea class="inp" id="importBox" rows="2" style="height:auto;padding:12px" placeholder="Paste a setup code here" aria-label="Setup code"></textarea>
        <button class="btn" data-action="importSetup">Import code</button>
      </section>
      <section class="sec"><h3>Data and help</h3>
        <p class="small">Saved: ${stats.resolved} tracks with tempo and key, ${stats.misses} not found. Version ${VERSION}.</p>
        <div class="actions"><button class="btn solid" data-action="copyReport">${ICON.copy}Copy debug report</button><button class="btn danger" data-action="clearCache">Clear saved tempos</button></div>
        <p class="small">If something looks wrong, copy the report and paste it to Claude with a screenshot.</p>
        <div class="log">${esc(logText)}</div>
      </section>
    </div>
  </aside>`;
  requestAnimationFrame(() => {
    root.querySelector('.backdrop')?.classList.add('open');
    root.querySelector('.drawer')?.classList.add('open');
  });
}

// ---- first-run wizard ----------------------------------------------------------------------
function renderWizard() {
  const root = $('#wizard-root');
  const step = state.wizard;
  if (step == null) {
    root.innerHTML = '';
    return;
  }
  const s = state.settings;
  const dots = `<div class="stepdots">${[1, 2, 3].map((i) => `<i class="${i <= step ? 'on' : ''}"></i>`).join('')}</div>`;
  let body = '';
  if (step === 1) {
    body = `${dots}<h2>Connect Spotify</h2>
      <ol>
        <li>Open <a class="link" href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">developer.spotify.com/dashboard</a> and create an app. Spotify Premium is required.</li>
        <li>Choose <b>Web API</b>. For the redirect URI, paste this exactly:</li>
      </ol>
      <div class="copyrow"><div class="code">${esc(redirectUri())}</div><button class="btn" data-action="copyRedirect" aria-label="Copy redirect URI">${ICON.copy}</button></div>
      <ol start="3"><li>Open the app's settings, copy the <b>Client ID</b> and paste it here:</li></ol>
      <input class="inp" id="wizClient" placeholder="Client ID" value="${esc(s.clientId)}" autocomplete="off" spellcheck="false" aria-label="Spotify Client ID">
      <div class="sheet-actions"><a class="link" href="?demo=1">Try demo mode instead</a><button class="btn solid" data-action="wizConnect">Connect Spotify</button></div>`;
  } else if (step === 2) {
    body = `${dots}<h2>Your heart rate</h2>
      <p class="muted">Used to label the effort zones. You can copy zones from Strava or Garmin later.</p>
      <div class="kv"><label class="field"><span>Max heart rate</span><input class="inp" inputmode="numeric" id="wizMax" value="${esc(s.maxHr ?? '')}" placeholder="e.g. 185"></label>
      <label class="field"><span>Or your age</span><input class="inp" inputmode="numeric" id="wizAge" value="${esc(s.age ?? '')}" placeholder="to estimate"></label></div>
      <div class="sheet-actions"><button class="btn" data-action="wizBack">Back</button><button class="btn solid" data-action="wizHr">Next</button></div>`;
  } else {
    body = `${dots}<h2>Backup tempo source</h2>
      <p class="muted">Tempo and key come from a free source that needs no key. For tracks it cannot find, you can add a free Sonovault key (1,000 lookups a month). This is optional.</p>
      <input class="inp" type="password" id="wizSono" value="${esc(s.sonovaultKey)}" placeholder="Sonovault API key (optional)" autocomplete="off" aria-label="Sonovault API key">
      <div class="sheet-actions"><button class="btn" data-action="wizBack">Back</button><button class="btn solid" data-action="wizDone">Finish</button></div>`;
  }
  root.innerHTML = `<div class="modal"><div class="backdrop open" style="z-index:1"></div><div class="sheet" role="dialog" aria-modal="true">${body}</div></div>`;
}

// ---- actions -------------------------------------------------------------------------------
async function loadPlaylists() {
  try {
    state.playlists = await services().spotify.getMyPlaylists();
    renderControls();
  } catch (e) {
    logger.warn('playlist load failed', { message: e.message, status: e.status });
  }
}

async function startConnect() {
  const auth = getAuth();
  if (!auth) {
    toast('Enter your Client ID first');
    return;
  }
  location.href = await auth.startLogin();
}

function afterSettingChange(el) {
  const path = el.dataset.set;
  if (path === 'appearance' || path === 'typeface') applyTheme();
  if (el.dataset.rerender || path.startsWith('last.')) {
    renderControls();
    if (state.drawer && el.dataset.rerender) renderDrawer();
  }
  if (path === 'clientId') realAuth = null;
}

function applyField(el) {
  let v;
  switch (el.dataset.type) {
    case 'int': {
      v = el.value === '' ? null : parseInt(el.value, 10);
      if (Number.isNaN(v)) v = null;
      if (v != null) {
        if (el.dataset.min) v = Math.max(+el.dataset.min, v);
        if (el.dataset.max) v = Math.min(+el.dataset.max, v);
      }
      // Blank tempo, length or cadence boxes keep their old value instead of saving "nothing".
      if (v == null && /zoneBpm|warmBpm|durationMin|spm|maxTrackMin/.test(el.dataset.set)) {
        renderControls();
        return;
      }
      break;
    }
    case 'bool':
      v = el.checked;
      break;
    default:
      v = el.value.trim();
  }
  setPath(state.settings, el.dataset.set, v);
  persist();
  afterSettingChange(el);
}

const actions = {
  openDrawer() { state.drawer = true; renderDrawer(); },
  closeDrawer() { state.drawer = false; renderDrawer(); },
  openWizard() { state.wizard = state.settings.clientId && state.connected ? 2 : 1; renderWizard(); },
  setMode(el) {
    const v = el.dataset.v;
    $('#pilltabs')?.style.setProperty('--i', v === 'run' ? 1 : 0); // let the highlight slide first
    last().mode = v;
    persist();
    setTimeout(renderControls, reduceMotion() ? 0 : 260);
  },
  setZone(el) { last().zone = +el.dataset.v; persist(); syncEffortUI(); },
  setDuration(el) { setMinutes(+el.dataset.v); },
  durStep(el) { setMinutes(last().durationMin + +el.dataset.v); },
  cadenceMode(el) { last().cadenceMode = el.dataset.v; persist(); renderControls(); },
  paceStep(el) { last().pace = clampN(Math.round(last().pace * 60 + +el.dataset.v * 5) / 60, 3, 10); persist(); syncRunUI(); },
  speedStep(el) { last().cycleSpeed = clampN(last().cycleSpeed + +el.dataset.v, 10, 50); persist(); syncSpeedUI(); },
  usePace(el) { last().pace = clampN((Math.round((+el.dataset.v * 60) / 5) * 5) / 60, 3, 10); persist(); syncRunUI(); },
  useSpeed(el) { last().cycleSpeed = +el.dataset.v; persist(); syncSpeedUI(); },
  resetCadence() { last().spmOverride = null; persist(); renderControls(); },
  useStravaMaxHr() { state.settings.maxHr = state.settings.strava.maxHrEstimate; persist(); renderDrawer(); renderControls(); toast('Max heart rate updated'); },
  stravaClear() { state.settings.strava = null; persist(); renderDrawer(); renderControls(); toast('Strava data removed'); },
  generate() { generate(); },
  remix() { generate(); },
  createShort() { generate({ allowShort: true, newSeed: false }); },
  connect() { startConnect(); },
  disconnect() { getAuth()?.logout(); state.connected = false; renderStatus(); renderDrawer(); toast('Disconnected'); },
  copyRedirect() { copy(redirectUri(), 'Redirect URI copied'); },
  refreshPlaylists() { loadPlaylists(); toast('Reloading playlists'); },
  estimateHr() {
    const v = estimateMaxHr(state.settings.age);
    if (!v) return toast('Enter your age first');
    state.settings.maxHr = v;
    persist();
    renderDrawer();
    renderControls();
  },
  resetZones() {
    state.settings.zoneBpm = JSON.parse(JSON.stringify(DEFAULT_ZONE_BPM));
    state.settings.warmBpm = [...DEFAULT_WARM_BPM];
    persist();
    renderDrawer();
    renderControls();
    toast('Tempo windows reset');
  },
  exportSetup() { copy(exportCode(state.settings), 'Setup code copied'); },
  importSetup() {
    try {
      state.settings = { ...importCode($('#importBox').value), recentMixIds: state.settings.recentMixIds };
      persist();
      applyTheme();
      renderControls();
      renderDrawer();
      toast('Setup imported');
    } catch (e) {
      toast(e.message);
    }
  },
  clearCache() { state.cache.clear(); renderDrawer(); toast('Saved tempos cleared'); },
  copyReport() {
    const extra = {
      demo: DEMO,
      connected: state.connected,
      params: state.lastRunParams,
      cache: state.cache.stats(),
      result: state.result && {
        stats: state.result.stats,
        warnings: state.result.warnings,
        windowInfo: state.result.windowInfo,
        tempoFit: state.result.tempoFit,
        transitions: state.result.plan.transitions,
        totalMin: Math.round(state.result.plan.totalMs / 600) / 100,
        tracks: state.result.plan.tracks.map((t) => `${Math.round(t.ebpm)}bpm ${t.camelot} e${t.ep.toFixed(2)} ${t.name}`),
      },
      error: state.error?.message,
    };
    copy(buildReport({ version: VERSION, settings: state.settings, logger, extra, userAgent: navigator.userAgent, url: location.href }), 'Debug report copied. Paste it to Claude.');
  },
  wizConnect() {
    state.settings.clientId = ($('#wizClient').value || '').trim();
    persist();
    realAuth = null;
    startConnect();
  },
  wizBack() { state.wizard = Math.max(1, state.wizard - 1); renderWizard(); },
  wizHr() {
    const max = parseInt($('#wizMax').value, 10);
    const age = parseInt($('#wizAge').value, 10);
    state.settings.age = Number.isNaN(age) ? null : age;
    state.settings.maxHr = Number.isNaN(max) ? estimateMaxHr(age) : max;
    persist();
    state.wizard = 3;
    renderWizard();
  },
  wizDone() {
    state.settings.sonovaultKey = ($('#wizSono').value || '').trim();
    state.settings.setupDone = true;
    persist();
    state.wizard = null;
    renderWizard();
    renderControls();
    toast('Setup saved');
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (el && el.tagName !== 'SELECT') {
    if (el.hasAttribute('data-hold') && e.detail !== 0) return;
    actions[el.dataset.action]?.(el);
    return;
  }
  // tap a block or row in the result to pin the highlight (touch has no hover)
  const hit = e.target.closest('#output [data-i]');
  if (hit) {
    const i = Number(hit.dataset.i);
    state.lock = state.lock === i ? null : i;
    setHighlight(state.lock);
  }
});
document.addEventListener('mouseover', (e) => {
  const hit = e.target.closest('#output [data-i]');
  if (hit && state.lock == null) setHighlight(Number(hit.dataset.i));
});
document.addEventListener('mouseout', (e) => {
  if (e.target.closest('#output [data-i]') && state.lock == null) setHighlight(null);
});
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.change === 'stravaFile') {
    importStrava(el.files[0]);
    return;
  }
  if (el.dataset.actionChange === 'setSource') {
    if (el.value === 'liked') last().source = 'liked';
    else {
      last().source = 'playlist';
      last().playlistId = el.value.slice(3);
    }
    persist();
    renderControls();
  } else if (el.dataset.set) applyField(el);
  else if (el.dataset.manual) {
    const [i, j] = el.dataset.manual.split('.').map(Number);
    const m = state.settings.manualZones || Array.from({ length: 5 }, () => ['', '']);
    m[i][j] = el.value === '' ? '' : parseInt(el.value, 10);
    state.settings.manualZones = m;
    persist();
    renderControls();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.drawer) actions.closeDrawer();
});

// ---- boot ----------------------------------------------------------------------------------
async function boot() {
  applyTheme();
  renderStatus();
  renderControls();
  renderOutput();
  if (DEMO) {
    state.connected = true;
    renderStatus();
    await loadPlaylists();
    generate({ noScroll: true }); // demo opens on a finished mix, so there is something real to look at
    return;
  }
  try {
    const auth = getAuth();
    if (auth && location.search.includes('code=')) {
      await auth.handleRedirect(location.search);
      history.replaceState(null, '', redirectUri());
      toast('Spotify connected');
    } else if (location.search.includes('error=')) {
      history.replaceState(null, '', redirectUri());
      state.error = { message: 'Spotify sign-in was cancelled.' };
    }
    state.connected = !!auth && auth.isConnected();
  } catch (e) {
    logger.error('auth redirect failed', { message: e.message });
    state.error = { message: e.message };
    history.replaceState(null, '', redirectUri());
  }
  renderStatus();
  renderOutput();
  if (state.connected) loadPlaylists();
  if (!state.settings.setupDone) {
    state.wizard = state.connected && state.settings.clientId ? 2 : 1;
    renderWizard();
  }
}

window.addEventListener('error', (e) => logger.error('window error', { message: e.message }));
window.addEventListener('unhandledrejection', (e) => logger.error('unhandled rejection', { message: String(e.reason?.message || e.reason) }));
boot();
