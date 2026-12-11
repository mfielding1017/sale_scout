'use strict';
// Turns whatever the user typed, scanned or shared into a search query.
//   "AirPods Pro 2"                                  -> as is
//   "012345678905" (a scanned barcode)               -> as is (barcode search)
//   "Apple AirPods Pro 2 https://a.co/d/abc"         -> the words, without the link
//   "https://www.target.com/p/apple-airpods-pro-2/…" -> words from the link
//   "https://a.co/d/abc" (short link alone)          -> follows it to the store page
const { queryFromUrl } = require('./search');

const URL_RE = /https?:\/\/[^\s]+/gi;
const SHORT_HOSTS = /^(a\.co|amzn\.to|amzn\.com|bit\.ly|tinyurl\.com|t\.co|goo\.gl|tgt\.biz|bby\.us|wmt\.co|walmrt\.us|go\.walmart\.com|share\.temu\.com|l\.facebook\.com)$/i;
const BOILERPLATE = [
  /^[^:]{0,50}\b(check (this |it )?out|look (at|what)|found this|thought you)[^:]{0,50}:\s*/i, /\bcheck (this |it )?out( this)?( deal| item| product)?\b!?/gi, /\b(look what i found|i found this|thought you'?d like this)\b/gi, /i found this on [a-z.]+:?/gi, /look what i found[^:]*:?/gi,
  /\bon amazon(\.com)?\b/gi, /\bat (walmart|target|best buy)\b/gi,
  /[|:-]\s*(amazon\.com|walmart\.com|target|best buy|bestbuy\.com)\s*$/gi, /^amazon\.com\s*:\s*/i,
  /\s:\s[A-Z][A-Za-z &,']{2,40}$/, // Amazon's " : Electronics" category suffix
  /\bshop now\b/gi, /\$\s?\d[\d,]*(\.\d\d)?/g,
];

function cleanText(t) {
  let s = String(t || '');
  for (const re of BOILERPLATE) s = s.replace(re, ' ');
  return s.replace(/["“”]/g, ' ').replace(/\s+/g, ' ').trim();
}

// Follows a short link and returns { url, title } of the page it lands on.
async function resolveShortLink(url, fetchImpl) {
  try {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
      signal: AbortSignal.timeout(6000),
    });
    let title = '';
    if (res.ok) {
      const html = (await res.text()).slice(0, 200000);
      const m = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || html.match(/<title[^>]*>([^<]+)<\/title>/i);
      if (m) title = m[1].replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').trim();
      if (/robot|captcha|sorry|access denied|page not found|^amazon\.com$/i.test(title)) title = '';
    }
    return { url: res.url || url, title };
  } catch (e) {
    return { url, title: '' };
  }
}

async function toQuery(input, fetchImpl = fetch) {
  const raw = String(input || '').trim().slice(0, 1000);
  if (!raw) return '';
  if (/^\d{8,14}$/.test(raw)) return raw; // barcode
  const urls = raw.match(URL_RE) || [];
  const words = cleanText(raw.replace(URL_RE, ' '));
  if (words.split(' ').filter((w) => w.length > 1).length >= 3) return words.slice(0, 200);
  const url = urls[0];
  if (!url) return words || raw;
  let host = '';
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch (e) {
    return words || raw;
  }
  if (SHORT_HOSTS.test(host)) {
    const r = await resolveShortLink(url, fetchImpl);
    if (r.title) return cleanText(r.title).slice(0, 200);
    const fromUrl = queryFromUrl(r.url);
    if (fromUrl && !/^(d|dp|gp)\b/.test(fromUrl)) return fromUrl;
    return words; // couldn't read the link: '' tells the caller to ask for the product name
  }
  return queryFromUrl(url) || words;
}

module.exports = { toQuery, cleanText };
