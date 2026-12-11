'use strict';
// Best Buy's free official product API (developer.bestbuy.com). Used to put an exact,
// up-to-date Best Buy price on the board without spending a SerpAPI search.
// Off until a key is set (the BESTBUY_API_KEY secret holds "none" until then).

const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1);

function overlap(a, b) {
  const A = new Set(words(a));
  const B = words(b);
  if (!A.size || !B.length) return 0;
  return B.filter((w) => A.has(w)).length / Math.max(A.size, 1);
}

// Returns a deal for the matching Best Buy product, or null.
async function bestBuyDeal({ title, upc }, apiKey, fetchImpl = fetch) {
  if (!apiKey || apiKey === 'none' || (!title && !upc)) return null;
  const show = 'show=sku,name,salePrice,regularPrice,url,upc,onlineAvailability,image&format=json&pageSize=5';
  const filter = upc
    ? `upc=${encodeURIComponent(upc)}`
    : words(title).slice(0, 6).map((w) => `search=${encodeURIComponent(w)}`).join('&');
  const url = `https://api.bestbuy.com/v1/products(${filter})?apiKey=${encodeURIComponent(apiKey)}&${show}`;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json();
    const best = (data.products || [])
      .filter((p) => p.salePrice > 0 && p.onlineAvailability !== false)
      .map((p) => ({ p, score: upc ? 1 : overlap(title, p.name) }))
      .filter((x) => x.score >= 0.6)
      .sort((a, b) => b.score - a.score)[0];
    if (!best) return null;
    const p = best.p;
    return {
      title: p.name, price: p.salePrice, ship: 0, source: 'Best Buy', link: p.url, thumbnail: p.image || '',
      confidence: 100, sure: true, major: true, exact: true, direct: true, warn: [],
      was: p.regularPrice > p.salePrice ? p.regularPrice : 0,
    };
  } catch (e) {
    return null;
  }
}

// Puts the direct Best Buy price in place of (or alongside) Google's Best Buy entry.
function mergeBestBuy(deals, bb) {
  if (!bb) return deals;
  const rest = deals.filter((d) => !/^best ?buy$/i.test(String(d.source).trim()));
  return [...rest, bb];
}

module.exports = { bestBuyDeal, mergeBestBuy };
