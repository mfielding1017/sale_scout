// Manual check: runs real lookups and prints which stores come back, how they're
// classified, and the deal rating. Used by the "Sale Scout probe" workflow.
const { lookupStores } = require('../functions/search');
const { toQuery } = require('../functions/input');
const { rateDeal } = require('../functions/deal');
const key = process.env.SERPAPI_KEY;
const queries = (process.env.QUERIES || '').split('|').map((s) => s.trim()).filter(Boolean);
(async () => {
  for (const raw of queries) {
    try {
      const q = await toQuery(raw);
      const r = await lookupStores(q, key);
      const deal = rateDeal(r.deals, {}, '');
      console.log(`\n=== ${raw}\n    query: ${q}\n    product: ${r.title || '(no product match)'}  token: ${r.token ? 'yes' : 'no'}`);
      for (const d of r.deals) {
        console.log(`    ${d.major ? 'MAJOR' : '     '} ${d.sure === false ? '?' : ' '} $${String(d.price).padEnd(8)} ${d.source.padEnd(28)} ${d.was ? 'was $' + d.was : ''} ${d.exact ? '' : '(listing)'}`);
      }
      for (const g of r.variants || []) console.log(`    sizes/variants "${g.title}": ${g.items.map((i) => i.name + (i.available ? '' : ' (n/a)') + (i.selected ? '*' : '')).join(', ')}`);
      if (process.env.RAW) console.log('    stock texts: ' + r.deals.map((d) => d.source + '=' + (d.stock || '-')).join('; '));
      console.log(`    rating: ${deal ? deal.verdict + ' - ' + deal.reason : 'none'}`);
    } catch (e) {
      console.log(`\n=== ${raw}\n    ERROR ${e.message}`);
    }
  }
})();
