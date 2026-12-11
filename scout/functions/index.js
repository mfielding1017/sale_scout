'use strict';
// Sale Scout cloud functions.
//   search      GET  /api/search?q=...   signed-in users; searches every store
//   scanNow     POST /api/scan           signed-in users; re-checks their tracked items now
//   hourlyScan  every 12 hours           re-checks everyone's items and sends push alerts (name kept from v1)
const { onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const crypto = require('crypto');
const { lookupStores, queryFromUrl } = require('./search');
const { applyScan, mergeIntoLatest } = require('./scan');
const { tagDeals } = require('./affiliates');

admin.initializeApp();
const db = admin.firestore();
const SERPAPI_KEY = defineSecret('SERPAPI_KEY');
const CACHE_MINUTES = 30; // the same search within 30 min reuses results, saving SerpAPI credits
const APP_URL = 'https://sale-scout-ff2a5.web.app';

// Returns { deals, token, title }. token identifies the exact product so later
// scans can skip the search step.
async function cachedSearch(query, token = '') {
  const q = query.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 200);
  const ref = db.collection('searchCache').doc(crypto.createHash('sha1').update(q + '|' + token).digest('hex'));
  const snap = await ref.get();
  if (snap.exists && snap.get('v') === 2 && Date.now() - snap.get('at') < CACHE_MINUTES * 60000) {
    return { deals: tagDeals(snap.get('deals')), token: snap.get('token') || '', title: snap.get('title') || '' };
  }
  const r = await lookupStores(q, SERPAPI_KEY.value(), { token });
  // The cache keeps plain links; affiliate tags are added on the way out, so changing an ID applies at once.
  await ref.set({ v: 2, q, deals: r.deals, token: r.token || '', title: r.title || '', at: Date.now() });
  return { ...r, deals: tagDeals(r.deals) };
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
    : `${a.store} now $${a.to} (was $${a.from})${a.hit ? ' · hit your target' : ''}`;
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
  for (const it of items) {
    try {
      const r = await cachedSearch(it.query, it.token || '');
      fresh[it.id] = r.deals;
      if (r.token) tokens[it.id] = r.token;
    } catch (e) {
      logger.warn('search failed', { uid, item: it.title, err: e.message });
    }
  }
  const { items: scanned0, alerts } = applyScan(items, fresh, { onlyTarget: !!data.scoutOnlyTarget });
  const scanned = scanned0.map((i) => (tokens[i.id] ? { ...i, token: tokens[i.id] } : i));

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

exports.search = onRequest({ secrets: [SERPAPI_KEY], maxInstances: 5, timeoutSeconds: 60 }, async (req, res) => {
  const user = await signedInUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in first.' });
  let q = String(req.query.q || '').trim();
  if (!q) return res.status(400).json({ error: 'Type a product to search.' });
  if (/^https?:\/\//i.test(q)) q = queryFromUrl(q);
  try {
    const r = await cachedSearch(q);
    res.json({ query: q, deals: r.deals, token: r.token || '', title: r.title || '' });
  } catch (e) {
    logger.error('search error', e);
    res.status(502).json({ error: 'Price search failed. Try again in a minute.' });
  }
});

exports.scanNow = onRequest({ secrets: [SERPAPI_KEY], maxInstances: 5, timeoutSeconds: 120 }, async (req, res) => {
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
  { schedule: 'every 12 hours', secrets: [SERPAPI_KEY], timeoutSeconds: 540, memory: '256MiB' },
  async () => {
    const users = await db.collection('users').where('scoutCount', '>', 0).get();
    let drops = 0;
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
