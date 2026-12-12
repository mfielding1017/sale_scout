'use strict';
// Stand-in Firebase + SerpAPI so the functions can be tested without the cloud.
// Usage: const h = require('./helpers'); const fns = h.load(); ... h.state.docs, h.state.pushes
const Module = require('module');
const path = require('path');

const state = { docs: {}, pushes: [], deleted: [], fetches: [], pushFails: {}, pushThrows: false, logs: [], shopping: {}, stores: {} };
const col = (c) => (state.docs[c] = state.docs[c] || {});
const clone = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
const FV = { increment: (n) => ({ __op: 'inc', n }), arrayUnion: (...v) => ({ __op: 'union', v }), arrayRemove: (...v) => ({ __op: 'remove', v }), delete: () => ({ __op: 'del' }) };
function apply(cur, v) {
  const o = clone(cur || {});
  for (const [k, x] of Object.entries(v)) {
    const p = k.split('.'); let t = o;
    for (const q of p.slice(0, -1)) { t[q] = { ...(t[q] || {}) }; t = t[q]; }
    const last = p[p.length - 1];
    if (x && x.__op === 'inc') t[last] = (t[last] || 0) + x.n;
    else if (x && x.__op === 'union') t[last] = [...new Set([...(t[last] || []), ...x.v])];
    else if (x && x.__op === 'remove') t[last] = (t[last] || []).filter((y) => !x.v.includes(y));
    else if (x && x.__op === 'del') delete t[last];
    else if (x === undefined) throw new Error(`Cannot use "undefined" as a Firestore value (found in field "${k}")`);
    else t[last] = clone(x);
  }
  return o;
}
function checkNoUndefined(v, at = '') {
  if (v === undefined) throw new Error('Cannot use "undefined" as a Firestore value ' + at);
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) checkNoUndefined(x, at + '.' + k);
}
const snap = (c, id) => ({ id, exists: !!col(c)[id], data: () => clone(col(c)[id]), get: (k) => col(c)[id] && clone(col(c)[id][k]), ref: doc(c, id) });
function doc(c, id) {
  return {
    id,
    async get() { return snap(c, id); },
    async set(v, o) { checkNoUndefined(v); col(c)[id] = o && o.merge ? apply(col(c)[id], v) : apply({}, v); },
    async update(v) { if (!col(c)[id]) throw new Error('No document to update: ' + c + '/' + id); checkNoUndefined(v); col(c)[id] = apply(col(c)[id], v); },
    async create(v) { if (col(c)[id]) throw new Error('already exists'); col(c)[id] = clone(v); },
    async delete() { delete col(c)[id]; },
    collection: (s) => collection(c + '/' + id + '/' + s),
  };
}
function query(c, filters) {
  const match = () => Object.keys(col(c)).filter((id) => filters.every(([f, op, v]) => {
    const x = col(c)[id][f];
    return op === '==' ? x === v : op === '>' ? x > v : op === 'array-contains' ? (x || []).includes(v) : false;
  }));
  return {
    where: (f, op, v) => query(c, [...filters, [f, op, v]]),
    count: () => ({ get: async () => ({ data: () => ({ count: match().length }) }) }),
    get: async () => ({ docs: match().map((id) => snap(c, id)), size: match().length, empty: !match().length }),
  };
}
function collection(c) {
  return { doc: (id) => doc(c, id || 'auto' + Object.keys(col(c)).length), ...query(c, []), add: async (d) => { const id = 'a' + Object.keys(col(c)).length; col(c)[id] = clone(d); return doc(c, id); } };
}
const fs = {
  collection,
  runTransaction: async (fn) => { const pend = []; const r = await fn({ get: (x) => x.get(), set: (x, v, o) => pend.push(() => x.set(v, o)), update: (x, v) => pend.push(() => x.update(v)), create: (x, v) => pend.push(() => x.create(v)) }); for (const p of pend) await p(); return r; },
  batch: () => { const ops = []; return { set: (r, v, o) => ops.push(() => r.set(v, o)), delete: (r) => ops.push(() => r.delete()), update: (r, v) => ops.push(() => r.update(v)), commit: async () => { for (const o of ops) await o(); } }; },
};
const admin = {
  initializeApp() {},
  firestore: Object.assign(() => fs, { FieldValue: FV }),
  auth: () => ({ verifyIdToken: async (t) => ({ uid: t, email: t + '@example.com', name: t === 'uA' ? 'Alice Smith' : undefined }), deleteUser: async (u) => state.deleted.push(u), setCustomUserClaims: async () => {} }),
  messaging: () => ({
    sendEachForMulticast: async (m) => {
      if (state.pushThrows) throw new Error('FCM is down');
      state.pushes.push(clone(m));
      const responses = m.tokens.map((t) => (state.pushFails[t] ? { success: false, error: { code: state.pushFails[t] } } : { success: true }));
      return { responses, successCount: responses.filter((r) => r.success).length, failureCount: responses.filter((r) => !r.success).length };
    },
  }),
};
const log = (lvl) => (...a) => state.logs.push([lvl, ...a]);

// SerpAPI stand-in. state.shopping[query] = [{ title, source, price }]; state.stores[token] = { title, stores: [{ name, price }] }
global.fetch = async (url) => {
  url = String(url);
  state.fetches.push(url);
  const u = new URL(url);
  const engine = u.searchParams.get('engine');
  if (engine === 'google_immersive_product') {
    const p = state.stores[u.searchParams.get('page_token')] || { title: '', stores: [] };
    return { ok: true, json: async () => ({ product_results: { title: p.title, stores: p.stores.map((s) => ({ name: s.name, extracted_price: s.price, link: s.link || 'https://' + s.name.toLowerCase().replace(/[^a-z]/g, '') + '.com/p', ...(s.was ? { extracted_original_price: s.was } : {}) })), variants: p.variants || [] } }) };
  }
  if (engine === 'google_shopping') {
    const q = u.searchParams.get('q');
    const list = state.shopping[q] || [];
    return { ok: true, json: async () => ({ shopping_results: list.map((r, i) => ({ position: i + 1, title: r.title, source: r.source, extracted_price: r.price, product_link: 'https://google.com/p' + i, immersive_product_page_token: r.token || '', ...(r.multi ? { multiple_sources: true } : {}) })) }) };
  }
  return { ok: false, json: async () => ({}) };
};

function load() {
  const orig = Module._load;
  Module._load = function (req, ...a) {
    if (req === 'firebase-admin') return admin;
    if (req === 'firebase-functions/v2/https') return { onRequest: (o, h) => h };
    if (req === 'firebase-functions/v2/scheduler') return { onSchedule: (o, h) => h };
    if (req === 'firebase-functions/params') return { defineSecret: (n) => ({ value: () => (n === 'SERPAPI_KEY' ? 'KEY' : 'none') }) };
    if (req === 'firebase-functions/logger') return { info: log('info'), warn: log('warn'), error: log('error') };
    return orig.call(this, req, ...a);
  };
  return require(path.join(__dirname, '..', 'index.js'));
}

// A product Google knows, with its store list.
function product(query, token, title, stores) {
  state.shopping[query] = [{ title, source: stores[0].name, price: stores[0].price, token, multi: true }];
  state.stores[token] = { title, stores };
}
function setStores(token, stores) { state.stores[token].stores = stores; state.docs.searchCache = {}; }
function reset() {
  for (const k of Object.keys(state)) state[k] = Array.isArray(state[k]) ? [] : typeof state[k] === 'object' ? {} : false;
}
const res = () => { const r = { code: 200, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, send(b) { r.body = b; return r; }, set() { return r; } }; return r; };
const call = async (fn, uid, body, query = {}) => { const r = res(); await fn({ method: 'POST', get: (k) => (k === 'Authorization' && uid ? 'Bearer ' + uid : ''), body, query: { ...query, ...(body || {}) } }, r); return r; };

module.exports = { state, load, product, setStores, reset, call };
