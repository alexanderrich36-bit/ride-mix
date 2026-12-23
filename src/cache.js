/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: remember each track's tempo/key/energy so repeat runs make no network calls (the under-30-second requirement and quota protection). One JSON blob in localStorage; storage is injected so tests use memory.
 * CHANGE: bump the key (v1) if the stored shape changes. Never cache a miss caused by an outage (pipeline.js handles that).
 */
// Persistent per-track feature cache (BPM, key, energy). One JSON blob in localStorage.
// `storage` is anything with getItem/setItem/removeItem, so tests can pass an in-memory stub.

export function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
  };
}

export function createCache(storage, { key = 'ridemix:v1:features', missTtlMs = 7 * 86400000, now = () => Date.now() } = {}) {
  let data = {};
  let dirty = false;
  try {
    const raw = storage.getItem(key);
    if (raw) data = JSON.parse(raw) || {};
  } catch {
    data = {};
  }

  return {
    // Returns a record, or null when unknown (or when a miss is old enough to retry).
    get(id) {
      const r = data[id];
      if (!r) return null;
      if (r.miss && now() - r.ts > missTtlMs) return null;
      return r;
    },
    set(id, rec) {
      data[id] = { ...rec, ts: now() };
      dirty = true;
    },
    setMiss(id) {
      data[id] = { miss: true, ts: now() };
      dirty = true;
    },
    flush() {
      if (!dirty) return true;
      try {
        storage.setItem(key, JSON.stringify(data));
        dirty = false;
        return true;
      } catch {
        return false; // quota exceeded: keep working from memory
      }
    },
    clear() {
      data = {};
      dirty = false;
      storage.removeItem(key);
    },
    values() {
      return Object.values(data).filter((r) => !r.miss);
    },
    stats() {
      const all = Object.values(data);
      const misses = all.filter((r) => r.miss).length;
      return { total: all.length, resolved: all.length - misses, misses };
    },
  };
}
