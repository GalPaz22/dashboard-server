// Asks the store's search module the way the results page does, without an HTTP round trip: the registry's POST /search
// middleware gets a request and hands back what it would have sent. Marked as a preview, so a chat's searches are not
// counted as exposures of the dashboard's rules and experiments. closest: true when the search read the products and
// none of them is what was asked, so it shows the nearest ones instead. A module that is switched off calls next().
export function storeSearchThrough(middleware, store, query, limit = 40, timeoutMs = 9000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('store search timed out')), timeoutMs);
    const done = (fn, value) => { clearTimeout(timer); fn(value); };
    let status = 200;
    const res = {
      headersSent: false, setHeader() {}, set() { return res; },
      status(code) { status = code; return res; },
      json(body) { return status >= 400 ? done(reject, new Error(body?.error || `store search ${status}`)) : done(resolve, Object.assign(Array.isArray(body) ? [...body] : [...(body?.products || [])], { closest: body?.metadata?.closestFallback === true && body.metadata.failureReason === 'llm-rejected-all' })); },
    };
    const req = { method: 'POST', path: '/search', store, query: {}, headers: {}, body: { query: String(query).slice(0, 300), limit, modern: true }, get: name => (name === 'X-Semantix-Preview' ? 'dashboard' : undefined), res };
    Promise.resolve(middleware(req, res, (err) => done(reject, err || new Error('the store has no search module switched on')))).catch((err) => done(reject, err));
  });
}
