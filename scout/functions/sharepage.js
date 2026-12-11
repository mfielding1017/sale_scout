'use strict';
// The public page behind a shared deal link (sale-scout-ff2a5.web.app/d/<id>).
// Readable without an account, with a link preview for texts and social apps.
const APP = 'https://sale-scout-ff2a5.web.app';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => '$' + (Math.round(n * 100) % 100 ? (Math.round(n * 100) / 100).toFixed(2) : Math.round(n));
const safe = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');

function dealPage(s, id) {
  const best = s.deals[0];
  const headline = `${s.title}: ${money(best.price)} at ${best.source}`;
  const verdict = s.deal && { great: 'Great deal', fair: 'Fair price', wait: 'Worth waiting' }[s.deal.verdict];
  const join = `${APP}/?q=${encodeURIComponent(s.title)}${s.by ? '&ref=' + encodeURIComponent(s.by) : ''}`;
  const rows = s.deals.slice(0, 6).map((d, i) => `<li${i === 0 ? ' class="win"' : ''}><a href="${esc(safe(d.link))}" rel="noopener sponsored"><span><b>${esc(d.source)}</b>${d.ship > 0 ? `<small>+${money(d.ship)} shipping</small>` : ''}</span><span class="p">${money(d.price)}${i === 0 ? '<small>Best price</small>' : `<small>+${money(d.price - best.price)}</small>`}</span></a></li>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(headline)} · Sale Scout</title>
<meta property="og:title" content="${esc(headline)}">
<meta property="og:description" content="Sale Scout compared ${s.deals.length} stores${verdict ? ` · ${verdict}` : ''}. Tap to see every price.">
<meta property="og:image" content="${esc(safe(s.image) !== '#' ? s.image : APP + '/icon-512.png')}">
<meta property="og:url" content="${APP}/d/${esc(id)}"><meta name="twitter:card" content="summary">
<meta name="theme-color" content="#2b321a"><link rel="icon" href="/icon-192.png">
<style>
body{margin:0;background:#1a2014;color:#e6e3d3;font:16px/1.45 system-ui,-apple-system,sans-serif}
.top{background:#2b321a;border-bottom:2px solid #4a5530;padding:12px 16px;display:flex;align-items:center;gap:10px}
.top img{width:40px;height:40px}.top b{letter-spacing:.06em}
main{max-width:480px;margin:0 auto;padding:16px}
h1{font-size:24px;line-height:1.15;margin:8px 0 4px}
.big{font-size:44px;font-weight:800;margin:6px 0 0}.where{color:#a8a690;margin:0 0 10px}
.v{display:inline-block;background:#8db866;color:#17140d;font-weight:800;font-size:13px;text-transform:uppercase;letter-spacing:.06em;padding:2px 8px;border-radius:4px}
.v.fair{background:#c4a46a}.v.wait{background:#cf5a4c}
ul{list-style:none;padding:0;margin:14px 0;border:1px solid rgba(230,227,211,.13);border-radius:8px;overflow:hidden}
li a{display:flex;justify-content:space-between;gap:10px;padding:12px 14px;background:#232b1b;color:inherit;text-decoration:none;border-bottom:1px solid rgba(230,227,211,.13)}
li.win a{box-shadow:inset 4px 0 0 #8db866}
small{display:block;color:#a8a690;font-size:12px}.p{text-align:right;font-weight:800;white-space:nowrap}
.cta{display:block;text-align:center;background:#c4a46a;color:#17140d;font-weight:800;text-transform:uppercase;letter-spacing:.07em;padding:15px;border-radius:6px;text-decoration:none;margin:16px 0 8px}
.fine{color:#a8a690;font-size:12px}
</style></head><body>
<div class="top"><img src="/icon-192.png" alt=""><b>SALE SCOUT</b></div>
<main>
<h1>${esc(s.title)}</h1>
<p class="big">${money(best.price)}</p><p class="where">lowest at ${esc(best.source)} · ${s.deals.length} stores compared</p>
${verdict ? `<p><span class="v ${esc(s.deal.verdict)}">${verdict}</span> <span class="where">${esc(s.deal.reason)}</span></p>` : ''}
${s.size ? `<p class="fine">📏 Shared for size ${esc(s.size)}. Prices are for this item in general; check your size is in stock.</p>` : ''}
<ul>${rows}</ul>
<a class="cta" href="${esc(join)}">Track this price free</a>
<p class="fine">Prices checked ${esc(new Date(s.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }))} ET and may have changed. Shipping and tax not included. Some links are affiliate links: Sale Scout may earn a commission at no extra cost to you. As an Amazon Associate, Sale Scout earns from qualifying purchases.</p>
</main></body></html>`;
}

function notFoundPage() {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sale Scout</title></head><body style="background:#1a2014;color:#e6e3d3;font:16px system-ui;padding:40px;text-align:center"><p>This deal link has expired.</p><p><a style="color:#c4a46a" href="${APP}">Open Sale Scout</a></p></body></html>`;
}

module.exports = { dealPage, notFoundPage };
