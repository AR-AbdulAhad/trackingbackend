// Stale-while-revalidate cache for read-only dashboard reports.
// The tracking DB is remote (~190 ms per round trip), so recomputing a report on every screen
// visit takes seconds. A cached answer is served at once; once it is older than FRESH_MS the
// next request still gets it instantly while a fresh copy is computed in the background.
// Entries older than MAX_STALE_MS are not served: that request waits for fresh data.
const FRESH_MS = 30 * 1000;
const MAX_STALE_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 300;

const cache = new Map(); // key -> { body, status, at }
const inflight = new Map(); // key -> Promise

// Runs the handler against a fake res and captures what it would have sent.
const compute = (handler, req) => new Promise((resolve, reject) => {
  const captured = { status: 200 };
  const fakeRes = {
    status(code) { captured.status = code; return fakeRes; },
    json(body) { captured.body = body; resolve(captured); return fakeRes; },
    send(body) { captured.body = body; resolve(captured); return fakeRes; },
    set() { return fakeRes; },
    setHeader() { return fakeRes; },
  };
  Promise.resolve(handler(req, fakeRes)).catch(reject);
});

const refresh = (key, handler, req) => {
  if (inflight.has(key)) return inflight.get(key);
  const p = compute(handler, req)
    .then(result => {
      if (result.status === 200) {
        cache.set(key, { ...result, at: Date.now() });
        if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
      }
      return result;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
};

export const cachedReport = (handler, { freshMs = FRESH_MS, maxStaleMs = MAX_STALE_MS } = {}) => async (req, res) => {
  const key = req.originalUrl;
  const hit = cache.get(key);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < maxStaleMs) {
    if (age >= freshMs) refresh(key, handler, req).catch(err => console.error('Report refresh failed:', err));
    res.set('X-Cache', age < freshMs ? 'HIT' : 'STALE');
    return res.status(hit.status).json(hit.body);
  }
  try {
    const result = await refresh(key, handler, req);
    res.set('X-Cache', 'MISS');
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};

// Drop cached reports after data changes an admin would expect to see at once (e.g. erase).
export const clearReportCache = () => cache.clear();
