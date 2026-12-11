'use strict';
// "Is this a good deal?" Rates the best major-store price as great / fair / wait, using:
//   1. Sale Scout's shared price history for this product (every search adds today's best price)
//   2. the store's own "was" price, when it shows a markdown
//   3. how far the best price is below the other big stores
// Returns { verdict: 'great'|'fair'|'wait', reason, learning } or null when there is nothing to rate.

const money = (n) => '$' + (Math.round(n * 100) % 100 ? (Math.round(n * 100) / 100).toFixed(2) : Math.round(n));
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function rateDeal(deals, days = {}, today = '') {
  const sure = (deals || []).filter((d) => d.sure !== false && d.price > 0);
  if (!sure.length) return null;
  // Only big stores count: a markdown at a tiny shop or a used listing isn't a real deal signal.
  const pool = sure.filter((x) => x.major && !x.resale);
  if (!pool.length) return null;
  const best = pool.reduce((a, b) => (b.price < a.price ? b : a));

  const past = Object.entries(days || {}).filter(([d]) => d !== today).map(([, p]) => p).filter((p) => p > 0);
  const off = best.was > best.price ? (best.was - best.price) / best.was : 0;
  const others = pool.filter((d) => d !== best).map((d) => d.price);
  const spread = others.length >= 2 ? (median(others) - best.price) / median(others) : 0;

  if (past.length >= 5) {
    const low = Math.min(...past);
    const typical = median(past);
    const n = past.length;
    if (best.price <= low * 1.01) return { verdict: 'great', reason: `Lowest price Sale Scout has seen in ${n} days`, learning: false };
    if (best.price <= typical * 0.95 || off >= 0.15) return { verdict: 'great', reason: `Below the usual ${money(typical)}`, learning: false };
    if (best.price <= typical * 1.03) return { verdict: 'fair', reason: `About the usual price (${money(typical)}). It's been as low as ${money(low)}.`, learning: false };
    return { verdict: 'wait', reason: `Higher than usual. It's been ${money(typical)} typically and as low as ${money(low)}.`, learning: false };
  }

  // Not much history yet: lean on the store's markdown and the other big stores.
  if (off >= 0.15) return { verdict: 'great', reason: `${Math.round(off * 100)}% off at ${best.source} (was ${money(best.was)})`, learning: true };
  if (spread >= 0.1) return { verdict: 'great', reason: `${money(median(others) - best.price)} less than the other big stores`, learning: true };
  if (off >= 0.05) return { verdict: 'fair', reason: `${Math.round(off * 100)}% off at ${best.source} (was ${money(best.was)})`, learning: true };
  if (spread >= 0.04) return { verdict: 'fair', reason: `A bit cheaper than the other big stores`, learning: true };
  return { verdict: 'fair', reason: 'Normal price right now. Sale Scout is still learning the usual price for this item.', learning: true };
}

module.exports = { rateDeal };
