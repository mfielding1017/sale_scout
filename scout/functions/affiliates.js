'use strict';
// Affiliate tagging for store links. Affiliate IDs are not secret (they appear in every
// link you share), so they live here in the code.
//
// HOW TO TURN ONE ON: fill in its id below and push. Leave it '' to send plain links.
//
//   Amazon Associates  -> amazonTag: your tracking ID, e.g. 'salescout-20'
//   Impact networks    -> Walmart, Target, Best Buy and others give you a tracking link like
//                         https://goto.walmart.com/c/1234567/565706/9383
//                         Paste the part before any "?u=" as the store's `base`.
const CONFIG = {
  amazonTag: '',
  impact: {
    // domain (no www)   tracking-link base from the network dashboard
    'walmart.com': '',
    'target.com': '',
    'bestbuy.com': '',
  },
};

// Google Shopping sometimes hands back a google.com redirect; unwrap it to the store URL.
function unwrapGoogle(url) {
  try {
    const u = new URL(url);
    if (/(^|\.)google\.[a-z.]+$/.test(u.hostname)) {
      const real = u.searchParams.get('url') || u.searchParams.get('adurl') || u.searchParams.get('q');
      if (real && /^https?:\/\//.test(real)) return real;
    }
  } catch (e) {
    // not a URL: leave it
  }
  return url;
}

function siteOf(host) {
  return host.replace(/^www\./, '').replace(/^m\./, '');
}

// Returns { link, tagged }. tagged is true when an affiliate ID was applied.
function tagLink(rawUrl, config = CONFIG) {
  const url = unwrapGoogle(String(rawUrl || ''));
  let u;
  try {
    u = new URL(url);
  } catch (e) {
    return { link: url, tagged: false };
  }
  const site = siteOf(u.hostname);

  if (config.amazonTag && /^amazon\.(com|ca|co\.uk)$/.test(site)) {
    u.searchParams.set('tag', config.amazonTag);
    return { link: u.toString(), tagged: true };
  }
  for (const [domain, base] of Object.entries(config.impact || {})) {
    if (base && (site === domain || site.endsWith('.' + domain))) {
      return { link: base.replace(/\?.*$/, '') + '?u=' + encodeURIComponent(u.toString()), tagged: true };
    }
  }
  return { link: u.toString(), tagged: false };
}

// Tags every deal's link in place (copy) and marks which ones earn a commission.
function tagDeals(deals, config = CONFIG) {
  return (deals || []).map((d) => {
    const { link, tagged } = tagLink(d.link, config);
    return { ...d, link, aff: tagged };
  });
}

module.exports = { tagLink, tagDeals, unwrapGoogle, CONFIG };
