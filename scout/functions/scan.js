'use strict';
// Pure scan logic, kept apart from Firebase so it can be tested on its own.

const round = (n) => Math.round(n * 100) / 100;

// items: the user's tracked items. fresh: { [itemId]: deals[] } from new searches.
// Returns the updated items and any new price-drop alerts.
function applyScan(items, fresh, { onlyTarget = false, now = Date.now() } = {}) {
  const alerts = [];
  const out = items.map((it) => {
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
    if (after < before - 0.009) {
      const hit = !!(it.target && after <= it.target);
      if (!onlyTarget || hit) {
        alerts.push({ id: it.id, name: it.title, store: deals[0].source, link: deals[0].link || '', from: before, to: after, hit, t: now, size: (it.fit && it.fit.size) || '' });
      }
    }
    return next;
  });
  return { items: out, alerts };
}

// Merge scan results into the latest copy of the user's items, so an item the
// user removed or added while the scan ran is respected.
function mergeIntoLatest(latestItems, scannedItems) {
  const byId = Object.fromEntries(scannedItems.map((i) => [i.id, i]));
  return latestItems.map((i) => {
    const s = byId[i.id];
    return s ? { ...s, target: i.target } : i;
  });
}

module.exports = { applyScan, mergeIntoLatest };
