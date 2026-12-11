'use strict';
// Sale Scout cloud functions.
//   search      GET  /api/search?q=...   signed-in users; searches every store
//   scanNow     POST /api/scan           signed-in users; re-checks their tracked items now
//   hourlyScan  every 12 hours           re-checks everyone's items and sends push alerts (name kept from v1)
//   event       POST /api/event          usage stats and invite credit (signed-in users)
//   share       POST /api/share          makes a public deal link (signed-in users)
//   dealPage    GET  /d/<id>             the public page behind a deal link
//   feedback    POST /api/feedback       saves a note and pushes it to the owner's devices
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
const { applyScan, mergeIntoLatest } = require('./scan');
const { tagDeals } = require('./affiliates');

admin.initializeApp();
const db = admin.firestore();
const SERPAPI_KEY = defineSecret('SERPAPI_KEY');
const BESTBUY_API_KEY = defineSecret('BESTBUY_API_KEY'); // "none" until a key is added
const OWNER_EMAIL = defineSecret('OWNER_EMAIL'); // the owner's sign-in email; "none" until set
const MAX_BONUS_SLOTS = 5;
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
  if (snap.exists && snap.get('v') === 3 && Date.now() - snap.get('at') < CACHE_MINUTES * 60000) {
    return withRating({ deals: tagDeals(snap.get('deals')), token: snap.get('token') || '', title: snap.get('title') || '', brandStore: snap.get('brandStore') || null }, q);
  }
  const r = await lookupStores(q, SERPAPI_KEY.value(), { token });
  try {
    const bb = await bestBuyDeal({ title: r.title, upc: isBarcode(q) ? q : '' }, BESTBUY_API_KEY.value());
    if (bb) r.deals = sortDealsAgain(mergeBestBuy(r.deals, bb), r.title);
  } catch (e) {
    logger.warn('best buy lookup failed', { err: e.message });
  }
  // The cache keeps plain links; affiliate tags are added on the way out, so changing an ID applies at once.
  await ref.set({ v: 3, q, deals: r.deals, token: r.token || '', title: r.title || '', brandStore: r.brandStore || null, at: Date.now() });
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

async function sendPush(uid, tokens, alerts) {
  if (!tokens || !tokens.length || !alerts.length) return;
  const a = alerts[0];
  const title = alerts.length > 1 ? `${alerts.length} price drops` : `Price drop: ${a.name}`;
  const body = alerts.length > 1
    ? alerts.map((x) => `${x.name}: $${x.to}`).join(' · ')
    : `${a.store} now $${a.to} (was $${a.from})${a.hit ? ' · hit your target' : ''}${a.size ? `. Check size ${a.size} is in stock.` : ''}`;
  const res = await admin.messaging().sendEachForMulticast({
    tokens,
    notification: { title, body },
    webpush: { fcmOptions: { link: APP_URL }, notification: { icon: APP_URL + '/icon-192.png' } },
  });
  const dead = tokens.filter((t, i) => {
    const r = res.responses[i];
    return !r.success && /registration-token-not-registered|invalid-argument/.test(r.error && r.error.code);
  });
  if (dead.length) await db.collection('users').doc(uid).update({ scoutTokens: admin.firestore.FieldValue.arrayRemove(...dead) });
}

async function scanUser(uid) {
  const ref = db.collection('users').doc(uid);
  const snap = await ref.get();
  const data = snap.data() || {};
  const items = data.scoutItems || [];
  if (!items.length) return { drops: 0 };

  const fresh = {};
  const tokens = {};
  const ratings = {};
  const brands = {};
  for (const it of items) {
    try {
      const r = await cachedSearch(it.query, it.token || '');
      fresh[it.id] = r.deals;
      if (r.token) tokens[it.id] = r.token;
      if (r.deal) ratings[it.id] = r.deal;
      if (r.brandStore) brands[it.id] = r.brandStore;
    } catch (e) {
      logger.warn('search failed', { uid, item: it.title, err: e.message });
    }
  }
  const { items: scanned0, alerts } = applyScan(items, fresh, { onlyTarget: !!data.scoutOnlyTarget });
  const scanned = scanned0.map((i) => ({ ...i, ...(tokens[i.id] ? { token: tokens[i.id] } : {}), ...(ratings[i.id] ? { deal: ratings[i.id] } : {}), ...(brands[i.id] ? { brandStore: brands[i.id] } : {}) }));

  await db.runTransaction(async (tx) => {
    const latest = (await tx.get(ref)).data() || {};
    tx.update(ref, {
      scoutItems: mergeIntoLatest(latest.scoutItems || [], scanned),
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
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  const body = typeof req.body === 'object' && req.body ? req.body : {};
  const text = String(body.text || '').trim().slice(0, 2000);
  const kind = body.kind === 'idea' ? 'idea' : 'problem';
  if (text.length < 3) return res.status(400).json({ error: 'Write a few words first.' });
  await db.collection('feedback').add({ uid: user.uid, email: user.email || '', kind, text, at: Date.now(), ua: String(req.get('User-Agent') || '').slice(0, 200) });
  try {
    const email = String(OWNER_EMAIL.value() || '').trim();
    if (email && email !== 'none') {
      const owner = await admin.auth().getUserByEmail(email);
      const tokens = ((await db.collection('users').doc(owner.uid).get()).get('scoutTokens')) || [];
      if (tokens.length) {
        await admin.messaging().sendEachForMulticast({
          tokens,
          notification: { title: `Sale Scout ${kind === 'idea' ? 'idea' : 'feedback'}`, body: text.slice(0, 180) },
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
    res.json({ query: q, deals: r.deals, token: r.token || '', title: r.title || '', deal: r.deal || null, brandStore: r.brandStore || null });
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
    logger.info('hourly scan done', { users: users.size, drops });
  }
);
