'use strict';
// Sale Scout cloud functions.
//   search      GET  /api/search?q=...   signed-in users; searches every store
//   scanNow     POST /api/scan           signed-in users; re-checks their tracked items now
//   hourlyScan  every 12 hours           re-checks everyone's items and sends push alerts (name kept from v1)
//   event       POST /api/event          usage stats and invite credit (signed-in users)
//   share       POST /api/share          makes a public deal link (signed-in users)
//   dealPage    GET  /d/<id>             the public page behind a deal link
//   feedback    POST /api/feedback       saves a note and pushes it to the owner's devices
//   list        POST /api/list           shared gift lists: create, join, leave, rename, delete
//   testpush    POST /api/testpush       sends a test notification to the caller's devices
//   account     POST /api/account        deletes the person's account and data
const { onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const crypto = require('crypto');
const { lookupStores, isBarcode, sortDeals: sortDealsAgain } = require('./search');
const { bestBuyDeal, mergeBestBuy } = require('./bestbuy');
const { dealPage, notFoundPage } = require('./sharepage');
const { toQuery } = require('./input');
const { rateDeal } = require('./deal');
const { applyScan, mergeIntoLatest, applyListScan, boughtOpen } = require('./scan');
const { tagDeals } = require('./affiliates');

admin.initializeApp();
const db = admin.firestore();
const SERPAPI_KEY = defineSecret('SERPAPI_KEY');
const BESTBUY_API_KEY = defineSecret('BESTBUY_API_KEY'); // "none" until a key is added
const OWNER_EMAIL = defineSecret('OWNER_EMAIL'); // the owner's sign-in email; "none" until set
const MAX_BONUS_SLOTS = 10;
const CACHE_MINUTES = 30; // the same search within 30 min reuses results, saving SerpAPI credits
const APP_URL = 'https://sale-scout-ff2a5.web.app';

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); // YYYY-MM-DD

// Shared price history, one doc per product: { title, days: { 'YYYY-MM-DD': lowest major price } }.
// Every fresh lookup adds to it, so deal ratings get better as more people search.
function logRef(title, q) {
  const key = String(title || q).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return db.collection('priceLog').doc(crypto.createHash('sha1').update(key).digest('hex'));
}
async function recordPrice(ref, title, deals) {
  const pool = deals.filter((d) => d.sure !== false && d.major);
  if (!pool.length) return;
  const low = Math.min(...pool.map((d) => d.price));
  const day = today();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const days = (snap.exists && snap.get('days')) || {};
    if (days[day] && days[day] <= low) return;
    days[day] = low;
    const keep = Object.keys(days).sort().slice(-120); // about four months
    tx.set(ref, { title: title || '', days: Object.fromEntries(keep.map((k) => [k, days[k]])) });
  });
}
async function withRating(r, q) {
  const ref = logRef(r.title, q);
  let days = {};
  try {
    const snap = await ref.get();
    days = (snap.exists && snap.get('days')) || {};
  } catch (e) {
    logger.warn('price log read failed', { err: e.message });
  }
  return { ...r, deal: rateDeal(r.deals, days, today()) };
}

// Returns { deals, token, title, deal }. token identifies the exact product so later
// scans can skip the search step; deal is the great/fair/wait rating.
async function cachedSearch(query, token = '') {
  const q = query.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 200);
  // Keyed on the exact product when known, so everyone tracking it shares one search.
  const ref = db.collection('searchCache').doc(crypto.createHash('sha1').update(token ? 'tok|' + token : 'q|' + q).digest('hex'));
  const snap = await ref.get();
  if (snap.exists && snap.get('v') === 4 && Date.now() - snap.get('at') < CACHE_MINUTES * 60000) {
    return withRating({ deals: tagDeals(snap.get('deals')), token: snap.get('token') || '', title: snap.get('title') || '', brandStore: snap.get('brandStore') || null, variants: snap.get('variants') || [] }, q);
  }
  const r = await lookupStores(q, SERPAPI_KEY.value(), { token });
  try {
    const bb = await bestBuyDeal({ title: r.title, upc: isBarcode(q) ? q : '' }, BESTBUY_API_KEY.value());
    if (bb) r.deals = sortDealsAgain(mergeBestBuy(r.deals, bb), r.title);
  } catch (e) {
    logger.warn('best buy lookup failed', { err: e.message });
  }
  // The cache keeps plain links; affiliate tags are added on the way out, so changing an ID applies at once.
  // Only the size picker is kept from Google's variant lists (colors etc. aren't used).
  r.variants = (r.variants || []).filter((g) => /size/i.test(g.title)).slice(0, 1);
  await ref.set({ v: 4, q, deals: r.deals, token: r.token || '', title: r.title || '', brandStore: r.brandStore || null, variants: r.variants, at: Date.now() });
  try {
    await recordPrice(logRef(r.title, q), r.title, r.deals);
  } catch (e) {
    logger.warn('price log write failed', { err: e.message });
  }
  return withRating({ ...r, deals: tagDeals(r.deals) }, q);
}

async function signedInUser(req) {
  const m = (req.get('Authorization') || '').match(/^Bearer (.+)$/);
  if (!m) return null;
  try {
    return await admin.auth().verifyIdToken(m[1]);
  } catch (e) {
    return null;
  }
}

const money = (n) => '$' + (Math.round(n * 100) % 100 ? Number(n).toFixed(2) : Math.round(n));
const shortDate = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
function alertText(a) {
  if (a.kind === 'refund') return { title: `Money back: ${a.name}`, body: `${a.store} now ${money(a.to)}. You paid ${money(a.from)}: ask ${a.store} for the ${money(a.from - a.to)} difference by ${shortDate(a.until)}. Bring your receipt.` };
  if (a.kind === 'cheaper') return { title: `Cheaper now: ${a.name}`, body: `${a.store} now ${money(a.to)}, you paid ${money(a.from)}. If the store won't refund the difference, you may be able to return it and buy again.` };
  if (a.kind === 'size') return { title: `Size ${a.size} is back`, body: `Google Shopping shows ${a.name} in size ${a.size} again. Lowest price ${money(a.to)} at ${a.store}.` };
  if (a.kind === 'list') return { title: `${a.list}: price drop`, body: `${a.name}: ${a.store} now ${money(a.to)} (was ${money(a.from)}).` };
  const size = a.size ? (a.sizeOk === 'out' ? `. Google shows size ${a.size} out of stock right now.` : `. Check size ${a.size} is in stock.`) : '';
  return { title: `Price drop: ${a.name}`, body: `${a.store} now ${money(a.to)} (was ${money(a.from)})${a.hit ? ' · hit your target' : ''}${size}` };
}

function pushText(alerts) {
  const one = alertText(alerts[0]);
  const title = alerts.length > 1 ? (alerts.every((x) => (x.kind || 'drop') === 'drop') ? `${alerts.length} price drops` : `${alerts.length} updates on Sale Scout`) : one.title;
  const body = alerts.length > 1 ? alerts.map((x) => `${x.name}: ${money(x.to)}`).join(' · ') : one.body;
  return { title, body };
}

// Sends one notification per device. Returns { sent, failed }; removes tokens that no longer work.
async function sendPush(uid, tokens, alerts, text) {
  tokens = [...new Set((tokens || []).filter(Boolean))];
  if (!tokens.length || !alerts.length) return { sent: 0, failed: 0 };
  const { title, body } = text || pushText(alerts);
  const res = await admin.messaging().sendEachForMulticast({
    tokens,
    notification: { title, body },
    webpush: { fcmOptions: { link: APP_URL }, notification: { icon: APP_URL + '/icon-192.png' } },
    apns: { payload: { aps: { sound: 'default' } } }, // phone app on iPhone
    android: { priority: 'high', notification: { sound: 'default' } },
  });
  const dead = tokens.filter((t, i) => {
    const r = res.responses[i];
    return !r.success && /registration-token-not-registered|invalid-registration-token|invalid-argument/.test(r.error && r.error.code);
  });
  if (dead.length) await db.collection('users').doc(uid).update({ scoutTokens: admin.firestore.FieldValue.arrayRemove(...dead) });
  const failed = res.responses.filter((r) => !r.success);
  const out = { sent: res.successCount ?? res.responses.length - failed.length, failed: failed.length };
  if (failed.length) logger.warn('push failures', { uid, ...out, removed: dead.length, codes: failed.map((r) => r.error && r.error.code).slice(0, 5) });
  else logger.info('push sent', { uid, ...out, alerts: alerts.length });
  return out;
}

async function scanUser(uid) {
  const ref = db.collection('users').doc(uid);
  const snap = await ref.get();
  const data = snap.data() || {};
  const items = data.scoutItems || [];
  if (!items.length) return { drops: 0 };

  const now = Date.now();
  const fresh = {};
  const tokens = {};
  const ratings = {};
  const brands = {};
  const variants = {};
  for (const it of items) {
    if (it.bought && !boughtOpen(it, now)) continue; // price window closed: no need to search
    try {
      const r = await cachedSearch(it.query, it.token || '');
      fresh[it.id] = r.deals;
      if (r.token) tokens[it.id] = r.token;
      if (r.deal) ratings[it.id] = r.deal;
      if (r.brandStore) brands[it.id] = r.brandStore;
      if (r.variants && r.variants.length) variants[it.id] = r.variants;
    } catch (e) {
      logger.warn('search failed', { uid, item: it.title, err: e.message });
    }
  }
  const { items: scanned0, alerts } = applyScan(items, fresh, { onlyTarget: !!data.scoutOnlyTarget, now, variants });
  const scanned = scanned0.map((i) => ({ ...i, ...(tokens[i.id] ? { token: tokens[i.id] } : {}), ...(ratings[i.id] ? { deal: ratings[i.id] } : {}), ...(brands[i.id] ? { brandStore: brands[i.id] } : {}) }));

  await db.runTransaction(async (tx) => {
    const latest = (await tx.get(ref)).data() || {};
    tx.update(ref, {
      scoutItems: mergeIntoLatest(latest.scoutItems || [], scanned, now),
      scoutAlerts: [...alerts, ...(latest.scoutAlerts || [])].slice(0, 40),
      scoutUnread: (latest.scoutUnread || 0) + alerts.length,
      scoutLastScan: Date.now(),
    });
  });
  try {
    await sendPush(uid, data.scoutTokens, alerts);
  } catch (e) {
    logger.warn('push failed', { uid, err: e.message });
  }
  return { drops: alerts.length };
}

// "Popular on Sale Scout": how many people track each product. Names and counts only,
// never who. Written to stats/popular, which signed-in users can read.
async function buildPopular(userDocs) {
  const byProduct = new Map();
  for (const doc of userDocs) {
    const seen = new Set();
    for (const it of doc.get('scoutItems') || []) {
      const key = it.token || String(it.title || it.query).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const p = byProduct.get(key) || { count: 0 };
      p.count++;
      const best = (it.deals || [])[0] || {};
      if (!p.title || (it.checked || 0) > (p.checked || 0)) {
        Object.assign(p, {
          title: it.title || it.query, query: it.query || '', token: it.token || '', image: it.image || '',
          price: best.price || 0, store: best.source || '', deal: it.deal || null, checked: it.checked || 0,
        });
      }
      byProduct.set(key, p);
    }
  }
  const items = [...byProduct.values()]
    .sort((a, b) => b.count - a.count || (b.checked || 0) - (a.checked || 0))
    .slice(0, 20)
    .map(({ checked, ...p }) => p);
  await db.collection('stats').doc('popular').set({ items, at: Date.now() });
}

// ---------- usage stats: metrics/{YYYY-MM-DD} counters, owner-readable ----------
async function bump(uid, ...fields) {
  const day = today();
  const ref = db.collection('metrics').doc(day);
  const inc = Object.fromEntries(fields.map((f) => [f, admin.firestore.FieldValue.increment(1)]));
  try {
    if (uid) {
      // first activity of the day for this person counts them as active
      try {
        await ref.collection('u').doc(uid).create({ at: Date.now() });
        inc.active = admin.firestore.FieldValue.increment(1);
      } catch (e) {
        // already counted today
      }
    }
    await ref.set(inc, { merge: true });
  } catch (e) {
    logger.warn('metrics failed', { err: e.message });
  }
}

const EVENT_TYPES = new Set(['track', 'storeClick', 'share', 'signup', 'open']);

// Marks the owner's account (by the OWNER_EMAIL secret) so it can open the stats and feedback screen.
async function markOwner(user) {
  const owner = String(OWNER_EMAIL.value() || '').trim().toLowerCase();
  if (!owner || owner === 'none' || user.owner || !user.email || user.email.toLowerCase() !== owner) return false;
  await admin.auth().setCustomUserClaims(user.uid, { owner: true });
  return true;
}

exports.event = onRequest({ secrets: [OWNER_EMAIL], maxInstances: 5, timeoutSeconds: 20 }, async (req, res) => {
  const user = await signedInUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  const madeOwner = await markOwner(user).catch(() => false);
  const body = typeof req.body === 'object' && req.body ? req.body : {};
  const type = String(body.type || '');
  if (!EVENT_TYPES.has(type)) return res.status(400).json({ error: 'Unknown event.' });
  if (type !== 'signup') {
    await bump(user.uid, type === 'open' ? 'opens' : type + 's');
    return res.json({ ok: true, owner: madeOwner || !!user.owner });
  }
  // Signup: count once per person, and credit whoever invited them.
  const me = db.collection('users').doc(user.uid);
  const ref = /^[A-Za-z0-9]{20,40}$/.test(String(body.ref || '')) ? String(body.ref) : '';
  let credited = false;
  let joinedNow = false;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(me);
    if (snap.exists && snap.get('scoutJoined')) return;
    joinedNow = true;
    const update = { scoutJoined: Date.now() };
    if (ref && ref !== user.uid) {
      const inviter = db.collection('users').doc(ref);
      const inv = await tx.get(inviter);
      if (inv.exists) {
        update.scoutReferredBy = ref;
        const slots = Math.min(MAX_BONUS_SLOTS, (inv.get('scoutBonusSlots') || 0) + 1);
        tx.set(inviter, { scoutBonusSlots: slots, scoutReferrals: (inv.get('scoutReferrals') || 0) + 1 }, { merge: true });
        credited = true;
      }
    }
    tx.set(me, update, { merge: true });
  });
  if (joinedNow) await bump(user.uid, 'signups', ...(credited ? ['referrals'] : []));
  res.json({ ok: true, credited });
});

// ---------- shareable deal links ----------
exports.share = onRequest({ secrets: [SERPAPI_KEY, BESTBUY_API_KEY], maxInstances: 5, timeoutSeconds: 60 }, async (req, res) => {
  const user = await signedInUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  const body = typeof req.body === 'object' && req.body ? req.body : {};
  const q = String(body.q || '').slice(0, 200).trim();
  const t = String(body.t || '').slice(0, 2000);
  if (!q) return res.status(400).json({ error: 'Nothing to share.' });
  try {
    // The page is built from Sale Scout's own results (usually cached), never from what the phone sends.
    const r = await cachedSearch(q, t);
    const deals = r.deals.filter((d) => d.sure !== false && !d.resale).slice(0, 8);
    if (!deals.length) return res.status(400).json({ error: 'No store prices to share for this one.' });
    const id = crypto.randomBytes(6).toString('base64url');
    const size = String(body.size || '').replace(/[^\w .\/-]/g, '').slice(0, 12);
    await db.collection('shares').doc(id).set({
      title: r.title || q, image: (deals.find((d) => d.thumbnail) || {}).thumbnail || '', deals,
      deal: r.deal || null, query: q, token: r.token || '', by: user.uid, size, at: Date.now(), views: 0,
    });
    await bump(user.uid, 'shares');
    res.json({ id, url: APP_URL + '/d/' + id });
  } catch (e) {
    logger.error('share error', e);
    res.status(500).json({ error: "Couldn't make a share link. Try again." });
  }
});

exports.dealPage = onRequest({ maxInstances: 10, timeoutSeconds: 20 }, async (req, res) => {
  const id = (String(req.path || '').match(/\/d\/([A-Za-z0-9_-]{4,20})/) || [])[1];
  const snap = id ? await db.collection('shares').doc(id).get() : null;
  res.set('Cache-Control', 'public, max-age=300');
  if (!snap || !snap.exists) return res.status(404).send(notFoundPage());
  snap.ref.update({ views: admin.firestore.FieldValue.increment(1) }).catch(() => {});
  res.send(dealPage(snap.data(), id));
});

// ---------- feedback: saves the note and pushes it to the owner's devices ----------
exports.feedback = onRequest({ secrets: [OWNER_EMAIL], maxInstances: 5, timeoutSeconds: 20 }, async (req, res) => {
  const user = await signedInUser(req);
  const body = typeof req.body === 'object' && req.body ? req.body : {};
  // Signed-in people use the app's form; the public help page sends a reply-to email instead.
  const contact = String(body.contact || '').trim().slice(0, 120);
  if (!user && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) return res.status(400).json({ error: 'Enter your email so we can reply.' });
  const text = String(body.text || '').trim().slice(0, 2000);
  const kind = body.kind === 'idea' ? 'idea' : body.kind === 'support' ? 'support' : 'problem';
  if (text.length < 3) return res.status(400).json({ error: 'Write a few words first.' });
  await db.collection('feedback').add({ uid: user ? user.uid : '', email: (user && user.email) || contact, kind, text, at: Date.now(), ua: String(req.get('User-Agent') || '').slice(0, 200) });
  try {
    const email = String(OWNER_EMAIL.value() || '').trim();
    if (email && email !== 'none') {
      const owner = await admin.auth().getUserByEmail(email);
      const tokens = ((await db.collection('users').doc(owner.uid).get()).get('scoutTokens')) || [];
      if (tokens.length) {
        await admin.messaging().sendEachForMulticast({
          tokens,
          notification: { title: `Sale Scout ${kind === 'idea' ? 'idea' : kind === 'support' ? 'help request' : 'feedback'}`, body: text.slice(0, 180) },
          webpush: { fcmOptions: { link: APP_URL + '/#admin' } },
        });
      }
    }
  } catch (e) {
    logger.warn('feedback push failed', { err: e.message });
  }
  res.json({ ok: true });
});

exports.search = onRequest({ secrets: [SERPAPI_KEY, BESTBUY_API_KEY], maxInstances: 5, timeoutSeconds: 60 }, async (req, res) => {
  const user = await signedInUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  const raw = String(req.query.q || '');
  const q = await toQuery(raw);
  bump(user.uid, 'searches', ...(isBarcode(q) ? ['barcodes'] : []), ...(/https?:\/\//i.test(raw) ? ['sharedIn'] : []));
  const t = String(req.query.t || '').slice(0, 2000); // product token, from the Popular list
  if (!q) return res.status(400).json({ error: "Couldn't read that. Try typing the product name, like \"AirPods Pro 2\"." });
  try {
    const r = await cachedSearch(q, t);
    res.json({ query: q, deals: r.deals, token: r.token || '', title: r.title || '', deal: r.deal || null, brandStore: r.brandStore || null, variants: r.variants || [] });
  } catch (e) {
    logger.error('search error', e);
    res.status(502).json({ error: 'Price search failed. Try again in a minute.' });
  }
});

exports.scanNow = onRequest({ secrets: [SERPAPI_KEY, BESTBUY_API_KEY], maxInstances: 5, timeoutSeconds: 120 }, async (req, res) => {
  const user = await signedInUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  try {
    res.json(await scanUser(user.uid));
  } catch (e) {
    logger.error('scan error', e);
    res.status(500).json({ error: 'Scan failed. Try again in a minute.' });
  }
});

exports.hourlyScan = onSchedule(
  { schedule: 'every 12 hours', secrets: [SERPAPI_KEY, BESTBUY_API_KEY], timeoutSeconds: 540, memory: '256MiB' },
  async () => {
    const users = await db.collection('users').where('scoutCount', '>', 0).get();
    let drops = 0;
    try {
      await buildPopular(users.docs);
    } catch (e) {
      logger.error('popular list failed', { err: e.message });
    }
    for (const doc of users.docs) {
      try {
        drops += (await scanUser(doc.id)).drops;
      } catch (e) {
        logger.error('user scan failed', { uid: doc.id, err: e.message });
      }
    }
    try {
      drops += await scanLists();
    } catch (e) {
      logger.error('list scan failed', { err: e.message });
    }
    logger.info('hourly scan done', { users: users.size, drops });
  }
);

// ---------- shared gift lists ----------
// lists/{id}: { name, owner, members: [uid], names: { uid: shown name }, items: [...], code }
// Members add and remove items themselves (rules); joining, leaving and deleting go
// through here so the invite code and member list stay server-controlled.
// Claims ("I'll get this") live in lists/{id}/claims/{itemId}, hidden from whoever added the item.
const MAX_OWNED_LISTS = 3;
const MAX_LIST_MEMBERS = 12;
const cleanName = (s) => String(s || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30);
const listNotice = (res, code, error) => res.status(code).json({ error });

exports.list = onRequest({ maxInstances: 5, timeoutSeconds: 30 }, async (req, res) => {
  const user = await signedInUser(req);
  if (!user) return listNotice(res, 401, 'Sign in first.');
  const body = typeof req.body === 'object' && req.body ? req.body : {};
  const action = String(body.action || '');
  const myName = cleanName(body.me) || cleanName(user.name) || 'Someone';
  const id = /^[A-Za-z0-9_-]{6,20}$/.test(String(body.id || '')) ? String(body.id) : '';
  const ref = id ? db.collection('lists').doc(id) : null;
  try {
    if (action === 'create') {
      const name = cleanName(body.name) || 'Gift list';
      const owned = await db.collection('lists').where('owner', '==', user.uid).count().get();
      if (owned.data().count >= MAX_OWNED_LISTS) return listNotice(res, 400, `You can have up to ${MAX_OWNED_LISTS} lists. Delete one first.`);
      const newId = crypto.randomBytes(8).toString('base64url');
      const code = crypto.randomBytes(9).toString('base64url');
      await db.collection('lists').doc(newId).set({ name, owner: user.uid, members: [user.uid], names: { [user.uid]: myName }, items: [], code, at: Date.now(), updatedAt: Date.now() });
      await db.collection('users').doc(user.uid).set({ scoutName: myName }, { merge: true });
      await bump(user.uid, 'listsMade');
      return res.json({ id: newId, code });
    }
    if (!ref) return listNotice(res, 400, 'Which list?');
    if (action === 'join') {
      const code = String(body.code || '');
      let name = '';
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists || !code || snap.get('code') !== code) throw Object.assign(new Error("This list link doesn't work anymore. Ask for a new one."), { status: 404 });
        name = snap.get('name');
        const members = snap.get('members') || [];
        if (members.includes(user.uid)) return;
        if (members.length >= MAX_LIST_MEMBERS) throw Object.assign(new Error('That list is full.'), { status: 400 });
        tx.update(ref, { members: admin.firestore.FieldValue.arrayUnion(user.uid), [`names.${user.uid}`]: myName, updatedAt: Date.now() });
      });
      await db.collection('users').doc(user.uid).set({ scoutName: myName }, { merge: true });
      bump(user.uid, 'listJoins');
      return res.json({ id, name });
    }
    const snap = await ref.get();
    if (!snap.exists || !(snap.get('members') || []).includes(user.uid)) return listNotice(res, 404, "That list isn't available.");
    const isOwner = snap.get('owner') === user.uid;
    if (action === 'leave') {
      if (isOwner) return listNotice(res, 400, 'You made this list. Delete it instead.');
      await ref.update({ members: admin.firestore.FieldValue.arrayRemove(user.uid), [`names.${user.uid}`]: admin.firestore.FieldValue.delete(), updatedAt: Date.now() });
      return res.json({ ok: true });
    }
    if (action === 'rename') {
      if (!isOwner) return listNotice(res, 403, 'Only the person who made the list can rename it.');
      await ref.update({ name: cleanName(body.name) || snap.get('name'), updatedAt: Date.now() });
      return res.json({ ok: true });
    }
    if (action === 'delete') {
      if (!isOwner) return listNotice(res, 403, 'Only the person who made the list can delete it.');
      const claims = await ref.collection('claims').get();
      const batch = db.batch();
      claims.docs.forEach((d) => batch.delete(d.ref));
      batch.delete(ref);
      await batch.commit();
      return res.json({ ok: true });
    }
    return listNotice(res, 400, 'Unknown action.');
  } catch (e) {
    if (e.status) return listNotice(res, e.status, e.message);
    logger.error('list error', e);
    return listNotice(res, 500, 'Something went wrong. Try again.');
  }
});

// Scheduled: re-check every list item and tell all members about drops.
async function scanLists() {
  const lists = await db.collection('lists').get();
  let total = 0;
  for (const doc of lists.docs) {
    const L = doc.data();
    const items = L.items || [];
    // Only shared lists are checked on a schedule; a list with just its maker works like a watchlist.
    if (!items.length || (L.members || []).length < 2) continue;
    const fresh = {};
    for (const it of items) {
      try {
        fresh[it.id] = (await cachedSearch(it.query, it.token || '')).deals;
      } catch (e) {
        logger.warn('list item search failed', { list: doc.id, err: e.message });
      }
    }
    const { items: scanned, drops } = applyListScan(items, fresh);
    const byId = Object.fromEntries(scanned.map((i) => [i.id, i]));
    await db.runTransaction(async (tx) => {
      const latest = (await tx.get(doc.ref)).data();
      if (!latest) return;
      tx.update(doc.ref, { items: (latest.items || []).map((i) => (byId[i.id] && byId[i.id].query === i.query ? byId[i.id] : i)), scannedAt: Date.now() });
    });
    if (!drops.length) continue;
    total += drops.length;
    const alerts = drops.map((d) => ({ ...d, kind: 'list', list: L.name, listId: doc.id, id: 'list:' + doc.id + ':' + d.id, hit: false, size: '' }));
    for (const uid of L.members || []) {
      try {
        const uref = db.collection('users').doc(uid);
        let tokens = [];
        await db.runTransaction(async (tx) => {
          const u = (await tx.get(uref)).data() || {};
          tokens = u.scoutTokens || [];
          tx.set(uref, { scoutAlerts: [...alerts, ...(u.scoutAlerts || [])].slice(0, 40), scoutUnread: (u.scoutUnread || 0) + alerts.length }, { merge: true });
        });
        await sendPush(uid, tokens, alerts);
      } catch (e) {
        logger.warn('list alert failed', { uid, err: e.message });
      }
    }
  }
  return total;
}

// ---------- delete account (required by the App Store and Google Play) ----------
// Removes the person's data: their user doc, lists they made (with claims), their spot on
// other lists, claims they made, their deal links and feedback, then the sign-in itself.
async function deleteAll(query) {
  const snap = await query.get();
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = db.batch();
    snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}
exports.account = onRequest({ maxInstances: 5, timeoutSeconds: 120 }, async (req, res) => {
  const user = await signedInUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  const body = typeof req.body === 'object' && req.body ? req.body : {};
  if (body.action !== 'delete' || body.confirm !== 'DELETE') return res.status(400).json({ error: 'Type DELETE to confirm.' });
  const uid = user.uid;
  try {
    const lists = await db.collection('lists').where('members', 'array-contains', uid).get();
    for (const doc of lists.docs) {
      if (doc.get('owner') === uid) {
        await deleteAll(doc.ref.collection('claims'));
        await doc.ref.delete();
      } else {
        await deleteAll(doc.ref.collection('claims').where('by', '==', uid));
        await doc.ref.update({ members: admin.firestore.FieldValue.arrayRemove(uid), [`names.${uid}`]: admin.firestore.FieldValue.delete() });
      }
    }
    await deleteAll(db.collection('shares').where('by', '==', uid));
    await deleteAll(db.collection('feedback').where('uid', '==', uid));
    await db.collection('users').doc(uid).delete();
    await admin.auth().deleteUser(uid);
    logger.info('account deleted');
    res.json({ ok: true });
  } catch (e) {
    logger.error('account delete failed', e);
    res.status(500).json({ error: "Couldn't delete everything. Try again, or send feedback and we'll do it for you." });
  }
});

// ---------- test alert: lets anyone check that notifications reach their phone ----------
exports.testpush = onRequest({ maxInstances: 5, timeoutSeconds: 20 }, async (req, res) => {
  const user = await signedInUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  const ref = db.collection('users').doc(user.uid);
  const data = (await ref.get()).data() || {};
  const tokens = data.scoutTokens || [];
  if (!tokens.length) return res.status(400).json({ error: 'Turn on Push alerts on this device first.' });
  if (Date.now() - (data.scoutLastTest || 0) < 30000) return res.status(429).json({ error: 'Give it 30 seconds between test alerts.' });
  await ref.set({ scoutLastTest: Date.now() }, { merge: true });
  try {
    const r = await sendPush(user.uid, tokens, [{ kind: 'test' }], {
      title: 'Price drop: Sale Scout test',
      body: "Notifications work. This is what you'll see when something you track gets cheaper.",
    });
    res.json({ ...r, devices: tokens.length });
  } catch (e) {
    logger.error('test push failed', e);
    res.status(500).json({ error: "Couldn't send. Try again in a minute." });
  }
});
