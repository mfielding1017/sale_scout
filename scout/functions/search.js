// Google Shopping search (SerpAPI) + match scoring for Sale Scout.
// Scoring helpers are ported from sale_scout_api/server.js so results match the old API.
'use strict';

function normalizeRetailerSource(source) {
  const cleaned = String(source || '')
    .toLowerCase()
    .replace(/\.com/g, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();

  if (cleaned.includes('nike')) return 'nike';
  if (cleaned.includes('target')) return 'target';
  if (cleaned.includes('walmart')) return 'walmart';
  if (cleaned.includes('costco')) return 'costco';
  if (cleaned.includes('finishline')) return 'finishline';

  if (cleaned.includes('dicks') || cleaned.includes('dickssportinggoods')) {
    return 'dickssportinggoods';
  }

  if (cleaned.includes('jdsports')) return 'jdsports';
  if (cleaned.includes('snipes')) return 'snipes';
  if (cleaned.includes('goat')) return 'goat';
  if (cleaned.includes('stockx')) return 'stockx';
  if (cleaned.includes('ebay')) return 'ebay';
  if (cleaned.includes('poshmark')) return 'poshmark';
  if (cleaned.includes('mercari')) return 'mercari';
  if (cleaned.includes('whatnot')) return 'whatnot';
  if (cleaned.includes('sidelineswap')) return 'sidelineswap';

  return cleaned;
}
function cleanRetailerDisplayName(source) {
  const key = normalizeRetailerSource(source);

  const displayNames = {
    nike: 'Nike',
    target: 'Target',
    walmart: 'Walmart',
    costco: 'Costco',
    finishline: 'Finish Line',
    dickssportinggoods: "Dick's Sporting Goods",
    jdsports: 'JD Sports',
    snipes: 'SNIPES USA',
    goat: 'GOAT',
    stockx: 'StockX',
    ebay: 'eBay',
    poshmark: 'Poshmark',
    mercari: 'Mercari',
    whatnot: 'Whatnot',
    sidelineswap: 'SidelineSwap',
  };

  return displayNames[key] || String(source || '').replace(/\s+/g, ' ').trim();
}

function extractSkuFromText(text) {
  const value = String(text || '').toUpperCase();

  const matches = value.match(/\b[A-Z0-9]{6}-[0-9]{3}\b/g);

  if (!matches || matches.length === 0) {
    return null;
  }

  return matches.find((m) => !m.startsWith('HTTP')) || matches[0];
}

function smartMatchConfidence(query, title, source, price) {
  const queryText = String(query || '').toLowerCase();
  const titleText = String(title || '').toLowerCase();
  const sourceText = String(source || '').toLowerCase();

  const querySku = extractSkuFromText(query);
  const titleSku = extractSkuFromText(title);

  let score = 0;

  if (querySku && titleSku && querySku === titleSku) {
    score += 55;
  }

  if (
    querySku &&
    titleText.includes(querySku.toLowerCase())
  ) {
    score += 45;
  }

  const importantWords = queryText
    .replace(/[^a-z0-9\s-]/g, '')
    .split(/\s+/)
    .filter((word) => word.length > 2)
    .filter(
      (word) =>
        ![
          'mens',
          'womens',
          'men',
          'women',
          'shoes',
          'shoe',
          'nike',
          'target',
          'walmart',
          'costco',
        ].includes(word)
    );

  let matchedWords = 0;

  for (const word of importantWords) {
    if (titleText.includes(word)) {
      matchedWords++;
    }
  }

  if (importantWords.length > 0) {
    score += Math.round(
      (matchedWords / importantWords.length) * 45
    );
  }

  if (
    queryText.includes('nike') &&
    titleText.includes('nike')
  ) {
    score += 10;
  }

  if (
    queryText.includes('target') &&
    sourceText.includes('target')
  ) {
    score += 10;
  }

  if (
    queryText.includes('walmart') &&
    sourceText.includes('walmart')
  ) {
    score += 10;
  }

  if (
    queryText.includes('costco') &&
    sourceText.includes('costco')
  ) {
    score += 10;
  }

  if (
    queryText.includes('air max') &&
    titleText.includes('air max')
  ) {
    score += 10;
  }

  if (
    queryText.includes('dunk') &&
    titleText.includes('dunk')
  ) {
    score += 10;
  }

  if (
    queryText.includes('force') &&
    titleText.includes('force')
  ) {
    score += 10;
  }

  if (sourceText.includes('target')) score += 8;
  if (sourceText.includes('walmart')) score += 8;
  if (sourceText.includes('costco')) score += 8;
  if (sourceText.includes('nike')) score += 8;

  if (
    titleText.includes('kids') ||
    titleText.includes('baby') ||
    titleText.includes('toddler')
  ) {
    score -= 15;
  }

  if (
    titleText.includes('used') ||
    titleText.includes('pre-owned')
  ) {
    score -= 18;
  }

  if (
    titleText.includes('refurbished') ||
    titleText.includes('renewed') ||
    titleText.includes('open box')
  ) {
    score -= 20;
  }

  if (price < 2) {
    score -= 20;
  }

  return Math.max(0, Math.min(100, score));
}


const WARN_WORDS = [
  [/\b(kids|grade school|youth|toddler|baby)\b/, 'Kids size risk'],
  [/\b(used|pre-owned|preowned)\b/, 'May be used'],
  [/\b(refurbished|renewed|open box)\b/, 'May be refurbished'],
];

// Searches every store through Google Shopping and returns one best listing
// per store, cheapest confident match first. fetchImpl is injectable for tests.
const isBarcode = (q) => /^\d{8,14}$/.test(String(q).trim());

async function searchShopping(q, apiKey, fetchImpl = fetch) {
  const barcode = isBarcode(q);
  const url =
    'https://serpapi.com/search.json?engine=google_shopping&gl=us&hl=en' +
    `&q=${encodeURIComponent(q)}&api_key=${encodeURIComponent(apiKey)}`;
  const res = await fetchImpl(url);
  const data = await res.json();
  if (data.error) throw new Error('Search provider: ' + data.error);

  const byStore = {};
  let rank = 0;
  for (const item of data.shopping_results || []) {
    rank++;
    const title = String(item.title || '').trim();
    const rawSource = item.source || '';
    const price =
      typeof item.extracted_price === 'number'
        ? item.extracted_price
        : parseFloat(String(item.price || '').replace(/[^0-9.]/g, ''));
    if (!title || !rawSource || !(price > 0)) continue;

    const key = normalizeRetailerSource(rawSource);
    // A barcode search is already an exact match on Google's side, so word scoring doesn't apply.
    const confidence = barcode ? 80 : smartMatchConfidence(q, title, rawSource, price);
    if (confidence < 25) continue; // lower than the old API's 35: its scoring favors a few big stores
    const lower = title.toLowerCase();
    const deal = {
      title,
      price: Math.round(price * 100) / 100,
      source: cleanRetailerDisplayName(rawSource).replace(/\.com\b/i, '').replace(/\s+-\s+.*$/, '').trim(),
      link:
        item.link || item.product_link ||
        `https://www.google.com/search?tbm=shop&q=${encodeURIComponent(title + ' ' + rawSource)}`,
      thumbnail: item.thumbnail || '',
      token: item.immersive_product_page_token || '',
      rank,
      confidence,
      warn: WARN_WORDS.filter(([re]) => re.test(lower)).map(([, w]) => w),
    };
    const ex = byStore[key];
    if (!ex || deal.confidence > ex.confidence || (deal.confidence === ex.confidence && deal.price < ex.price)) {
      byStore[key] = deal;
    }
  }

  let deals = Object.values(byStore);
  if (deals.length >= 3) {
    // Drop listings far from the typical price (accessories, bundles, wrong item).
    const prices = deals.map((d) => d.price).sort((a, b) => a - b);
    const median = prices[Math.floor(prices.length / 2)];
    deals = deals.filter((d) => d.price >= median * 0.45 && d.price <= median * 2.2);
  }
  // Confident matches rank first, so a cheap wrong listing never becomes the best price.
  // The bar scales with the best match, since scores run lower outside sneakers.
  const top = Math.max(0, ...deals.map((d) => d.confidence));
  for (const d of deals) d.sure = d.confidence >= Math.min(60, top - 15);
  deals.sort((a, b) => (b.sure - a.sure) || a.price - b.price);
  return deals.slice(0, 15);
}

// Turns a pasted product link into search words.
function queryFromUrl(u) {
  try {
    const x = new URL(u);
    const path = decodeURIComponent(x.pathname);
    const sku = (path.toUpperCase().match(/\b[A-Z0-9]{6}-[0-9]{3}\b/) || [])[0];
    const words = path.replace(sku ? new RegExp(sku, 'i') : /$^/, ' ')
      .replace(/\.(html?|aspx?)$/, '')
      .split(/[\/\-_+]/)
      .filter((w) => w && !/^\d{5,}$/.test(w) && !/^(p|dp|t|ip|product|products|item|site|a|en|us|shop|pd)$/i.test(w))
      .filter((w) => !/^(?=.*\d)(?=.*[a-z])(?=.*[A-Z])\w+$/.test(w) && !/^B0[A-Z0-9]{8}$/.test(w)) // IDs like 5QFp5Z, Amazon ASINs
      .slice(0, 10)
      .join(' ');
    return (sku ? words + ' ' + sku : words).replace(/\s+/g, ' ').trim();
  } catch (e) {
    return u;
  }
}

// Google's "compare prices" list for one exact product: big stores like Target,
// Best Buy and Walmart show up here even when the plain search misses them.
async function productStores(token, apiKey, fetchImpl = fetch) {
  const url =
    'https://serpapi.com/search.json?engine=google_immersive_product&more_stores=true' +
    `&page_token=${encodeURIComponent(token)}&api_key=${encodeURIComponent(apiKey)}`;
  const data = await (await fetchImpl(url)).json();
  if (data.error) throw new Error('Search provider: ' + data.error);
  const pr = data.product_results || {};
  const byStore = {};
  for (const s of pr.stores || []) {
    const price = typeof s.extracted_price === 'number' ? s.extracted_price : parseFloat(String(s.price || '').replace(/[^0-9.]/g, ''));
    if (!s.name || !(price > 0)) continue;
    const key = normalizeRetailerSource(s.name);
    const deal = {
      title: s.title || pr.title || '',
      price: Math.round(price * 100) / 100,
      ship: typeof s.shipping_extracted === 'number' ? s.shipping_extracted : 0,
      source: cleanRetailerDisplayName(s.name).replace(/\.com\b/i, '').trim(),
      link: s.link || '',
      thumbnail: (pr.thumbnails && pr.thumbnails[0]) || '',
      confidence: 100,
      sure: true,
      warn: [],
      exact: true,
      was: typeof s.extracted_original_price === 'number' && s.extracted_original_price > price ? s.extracted_original_price : 0,
    };
    if (!byStore[key] || deal.price < byStore[key].price) byStore[key] = deal;
  }
  return { title: pr.title || '', deals: Object.values(byStore) };
}

// Full lookup: find the product, then pull its store list. With a saved token
// (tracked items), skip straight to the store list: one search instead of two.
async function lookupStores(q, apiKey, { token = '', fetchImpl = fetch } = {}) {
  if (token) {
    try {
      const r = await productStores(token, apiKey, fetchImpl);
      if (r.deals.length) return { deals: sortDeals(r.deals, r.title), token, title: r.title };
    } catch (e) {
      // token went stale: fall through to a fresh search
    }
  }
  const listings = await searchShopping(q, apiKey, fetchImpl);
  const pick = isBarcode(q)
    ? [...listings].sort((a, b) => a.rank - b.rank).find((d) => d.token) // Google's top result for a barcode is the product
    : [...listings].sort((a, b) => (b.sure - a.sure) || b.confidence - a.confidence).find((d) => d.token);
  if (!pick) return { deals: sortDeals(listings, q), token: '', title: '' };
  let stores = { deals: [], title: '' };
  try {
    stores = await productStores(pick.token, apiKey, fetchImpl);
  } catch (e) {
    return { deals: sortDeals(listings, q), token: '', title: '' };
  }
  const have = new Set(stores.deals.map((d) => normalizeRetailerSource(d.source)));
  const extra = listings.filter((d) => !have.has(normalizeRetailerSource(d.source)));
  // Individual listings (resale, marketplaces) rank below the verified store prices.
  if (stores.deals.length) for (const d of extra) d.sure = false;
  return { deals: sortDeals([...stores.deals, ...extra], stores.title), token: pick.token, title: stores.title };
}

// Well-known stores, by normalizeRetailerSource() key. These rank first: people trust
// them, and most run affiliate programs.
const MAJOR = new Set([
  'amazon', 'walmart', 'target', 'bestbuy', 'costco', 'samsclub', 'bjs', 'homedepot', 'lowes',
  'macys', 'kohls', 'nordstrom', 'jcpenney', 'dickssportinggoods', 'academy', 'rei', 'scheels',
  'nike', 'adidas', 'footlocker', 'finishline', 'jdsports', 'champssports', 'dsw', 'zappos',
  'apple', 'samsung', 'dell', 'hp', 'lenovo', 'microsoft', 'bhphotovideo', 'bh', 'newegg',
  'gamestop', 'staples', 'officedepot', 'wayfair', 'ikea', 'chewy', 'petsmart', 'petco',
  'ulta', 'ultabeauty', 'sephora', 'cvs', 'cvspharmacy', 'walgreens', 'kroger', 'meijer',
  'barnesnoble', 'barnesandnoble', 'lego', 'gap', 'oldnavy', 'uniqlo', 'hm', 'tjmaxx',
  'marshalls', 'crateandbarrel', 'williamssonoma', 'potterybarn', 'qvc', 'hsn', 'verizon', 'att',
]);

// Major if it's on the list, or it's the brand's own store (source "Dyson" for a Dyson product).
function isMajor(source, productTitle = '') {
  const key = normalizeRetailerSource(source).replace(/(store|shop|official|us|usa)$/g, '');
  if (MAJOR.has(key) || key.startsWith('bhphoto')) return true;
  const brand = String(productTitle).trim().split(/\s+/)[0] || '';
  const b = brand.toLowerCase().replace(/[^a-z0-9]/g, '');
  return b.length >= 3 && key.startsWith(b);
}

// Order: major stores with a confident match, then other confident matches, then the rest.
function sortDeals(deals, productTitle = '') {
  for (const d of deals) d.major = isMajor(d.source, productTitle || d.title);
  const tier = (d) => (d.sure && d.major ? 0 : d.sure ? 1 : 2);
  return deals.sort((a, b) => tier(a) - tier(b) || a.price - b.price).slice(0, 20);
}

module.exports = { isBarcode, searchShopping, productStores, lookupStores, queryFromUrl, smartMatchConfidence, isMajor, sortDeals };
