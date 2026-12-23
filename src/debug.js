/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: lets the user copy a report of settings, recent log lines and the last run and paste it to Claude. Secrets (keys, tokens) are redacted before anything is copied.
 *   Personal numbers (age, heart rates, the Strava summary) are left out too, see reportSettings().
 * CHANGE: if you add a new secret setting, make sure its name matches the SECRET pattern.
 *   If you add a new personal setting, add its name to PERSONAL.
 */
// In-memory log plus a copyable debug report. Secrets are redacted before anything leaves the page.

const SECRET = /key|token|secret|verifier|code/i;

export function redact(value, depth = 0) {
  if (depth > 6 || value == null) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      // clientId is public by design in the PKCE flow, so it is kept for debugging.
      out[k] = SECRET.test(k) && k !== 'clientId' && typeof v === 'string' && v ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

// Health and fitness numbers never go into the report, because it is pasted into chats and issues.
// We keep a marker so a bug that depends on "no max heart rate set" is still visible.
// CHANGE: if you add a new personal setting (weight, resting pulse and so on), add its name here and a line in the test.
const PERSONAL = ['age', 'maxHr', 'restingHr', 'manualZones'];

export function reportSettings(settings) {
  const s = { ...settings };
  for (const k of PERSONAL) if (k in s) s[k] = s[k] == null ? null : '[set, left out]';
  if ('strava' in s) s.strava = s.strava ? '[imported, left out]' : null;
  return s;
}

export function createLogger(max = 200, now = () => new Date().toISOString()) {
  const entries = [];
  const add = (level, msg, data) => {
    entries.push({ t: now(), level, msg, data: data === undefined ? undefined : redact(data) });
    if (entries.length > max) entries.shift();
  };
  return {
    info: (m, d) => add('info', m, d),
    warn: (m, d) => add('warn', m, d),
    error: (m, d) => add('error', m, d),
    entries: () => entries.slice(),
  };
}

export function buildReport({ version, settings, logger, extra = {}, userAgent = '', url = '' }) {
  return JSON.stringify(
    {
      app: 'ride-mix',
      version,
      when: new Date().toISOString(),
      url: url.split('?')[0] + (url.includes('demo=1') ? '?demo=1' : ''),
      userAgent,
      settings: redact(reportSettings(settings)),
      extra: redact(extra),
      log: logger.entries().slice(-60),
    },
    null,
    2,
  );
}
