'use strict';
// Pure scan logic, kept apart from Firebase so it can be tested on its own.
const { normalizeRetailerSource } = require('./search');

const round = (n) => Math.round(n * 100) / 100;
const DAY = 86400000;

// ---------- sizes ----------
// Google's size picker says which sizes it shows in stock somewhere (not per store).
// Returns 'in', 'out', or '' when we can't tell.
const normSize = (s) => String(s || '').toLowerCase().replace(/\b(size|us)\b/g, '').replace(/\s+/g, '').replace(/^(\d+)\.0$/, '$1');
function sizeStatus(variants, fit) {
  if (!fit || !fit.size) return '';
  const group = (variants || []).find((v) => /size/i.test(v.title || ''));
  const want = normSize(fit.size);
  if (!group || !want) return '';
  const pre = fit.g === 'Women' ? 'w' : fit.g === 'Men' ? 'm' : '';
  const hits = [];
  for (const item of group.items || []) {
    if (/\bany\b/i.test(item.name)) continue;
    for (const part of String(item.name).split('/')) {
      const m = part.trim().match(/^(men'?s|women'?s|m|w)\.?\s+(.+)$/i); // "M 10 / W 11.5"
      const p = m ? m[1][0].toLowerCase() : '';
      if (normSize(m ? m[2] : part) === want && (!p || !pre || p === pre)) {
        hits.push(item.available !== false);
        break;
      }
    }
  }
  if (!hits.length) return '';
  if (hits.every(Boolean)) return 'in';
  if (hits.every((x) => !x)) return 'out';
  return '';
}

// ---------- bought items (price adjustment watch) ----------
// item.bought = { store, paid, at, until, days } (days 0 = the store doesn't refund drops)
// plus server-kept { now, nowAt, low, closed }.
function sameStoreDeal(bought, deals) {
  const key = normalizeRetailerSource(bought.store);
  return deals.find((d) => !d.resale && d.sure !== false && normalizeRetailerSource(d.source) === key) || null;
}
const boughtOpen = (it, now) => !!(it.bought && now <= it.bought.until);

// items: the user's tracked items. fresh: { [itemId]: deals[] } from new searches.
// variants: { [itemId]: Google's size list }. Returns the updated items and new alerts.
function applyScan(items, fresh, { onlyTarget = false, now = Date.now(), variants = {} } = {}) {
  const alerts = [];
  const out = items.map((it) => {
    if (it.bought && !boughtOpen(it, now)) return it.bought.closed ? it : { ...it, bought: { ...it.bought, closed: true } };
    const deals = fresh[it.id];
    if (!deals || !deals.length) return it;
    const before = it.deals && it.deals[0] ? it.deals[0].price : deals[0].price;
    const after = deals[0].price;
    const history = [...(it.history || []), { p: after, t: now }].slice(-90);
    const next = {
      ...it,
      deals: deals.slice(0, 12),
      history,
      drop: Math.max(0, round((it.start || before) - after)),
      checked: now,
    };
    const size = (it.fit && it.fit.size) || '';

    if (size && variants[it.id]) {
      const st = sizeStatus(variants[it.id], it.fit);
      if (st) {
        next.sizeOk = st;
        if (it.sizeOk === 'out' && st === 'in' && !it.bought) {
          alerts.push({ kind: 'size', id: it.id, name: it.title, store: deals[0].source, link: deals[0].link || '', from: after, to: after, hit: false, t: now, size });
        }
      }
    }

    if (it.bought) {
      // Already bought: only the store it was bought from matters now.
      const b = it.bought;
      const d = sameStoreDeal(b, deals);
      if (d) {
        next.bought = { ...b, now: d.price, nowAt: now, link: d.link || '' };
        const best = typeof b.low === 'number' ? b.low : b.paid;
        if (d.price <= b.paid - 1 && d.price < best - 0.009) {
          next.bought.low = d.price;
          alerts.push({ kind: b.days > 0 ? 'refund' : 'cheaper', id: it.id, name: it.title, store: d.source, link: d.link || '', from: b.paid, to: d.price, until: b.until, hit: false, t: now, size: '' });
        }
      }
      return next;
    }

    if (after < before - 0.009) {
      const hit = !!(it.target && after <= it.target);
      if (!onlyTarget || hit) {
        alerts.push({ kind: 'drop', id: it.id, name: it.title, store: deals[0].source, link: deals[0].link || '', from: before, to: after, hit, t: now, size, sizeOk: next.sizeOk || '' });
      }
    }
    return next;
  });
  return { items: out, alerts };
}

// Merge scan results into the latest copy of the user's items, so changes the user
// made while the scan ran win (removed items, new target, size, "I bought it").
const SERVER_BOUGHT = ['now', 'nowAt', 'low', 'closed', 'link'];
function mergeIntoLatest(latestItems, scannedItems, now = Date.now()) {
  const byId = Object.fromEntries(scannedItems.map((i) => [i.id, i]));
  return latestItems
    .filter((i) => !(i.bought && now > i.bought.until + 7 * DAY)) // bought items leave a week after the window closes
    .map((i) => {
      const s = byId[i.id];
      if (!s || s.query !== i.query) return i; // search changed meanwhile: wait for the next scan
      const next = { ...s, target: i.target ?? null };
      if (i.fit) next.fit = i.fit; else delete next.fit;
      if (i.bought) {
        const same = s.bought && s.bought.store === i.bought.store && s.bought.paid === i.bought.paid;
        next.bought = { ...i.bought };
        if (same) for (const k of SERVER_BOUGHT) if (s.bought[k] !== undefined) next.bought[k] = s.bought[k];
      } else delete next.bought;
      return next;
    });
}

// ---------- shared lists ----------
// list.items: [{ id, query, token, title, price, store, ... }]. Returns updated items and drops.
function applyListScan(items, fresh, now = Date.now()) {
  const drops = [];
  const out = items.map((it) => {
    const deals = (fresh[it.id] || []).filter((d) => d.sure !== false && !d.resale);
    if (!deals.length) return it;
    const best = deals[0];
    const next = { ...it, price: best.price, store: best.source, link: best.link || '', checked: now, stores: deals.length };
    if (typeof it.price === 'number' && best.price < it.price - 0.009) {
      next.drop = round((it.first || it.price) - best.price);
      drops.push({ id: it.id, name: it.title, store: best.source, link: best.link || '', from: it.price, to: best.price, t: now });
    }
    return next;
  });
  return { items: out, drops };
}

module.exports = { applyScan, mergeIntoLatest, sizeStatus, applyListScan, boughtOpen, DAY };
