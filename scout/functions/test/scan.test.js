const { test } = require('node:test');
const assert = require('assert');
const { applyScan, mergeIntoLatest, sizeStatus, applyListScan, DAY } = require('../scan.js');
test('scan logic: sizes, purchases, merging, lists', () => {
const now = Date.UTC(2026, 11, 11);
const deals = (t, a, b) => [{ source: 'Amazon', price: a, sure: true, major: true }, { source: 'Target', price: t, sure: true, major: true }, { source: 'eBay', price: b || 500, sure: false, resale: true }].sort((x, y) => x.price - y.price);
// sizes
const v = [{ title: 'Size', items: [{ name: 'Any Size' }, { name: 'M 9 / W 10.5', available: true }, { name: 'M 10 / W 11.5', available: false }, { name: 'M 11 / W 12.5', available: true }] }];
assert.equal(sizeStatus(v, { g: 'Men', size: '10' }), 'out');
assert.equal(sizeStatus(v, { g: 'Men', size: '10.0' }), 'out');
assert.equal(sizeStatus(v, { g: 'Women', size: '10.5' }), 'in');
assert.equal(sizeStatus(v, { g: 'Men', size: '10.5' }), '');
assert.equal(sizeStatus(v, { g: '', size: '12.5' }), 'in');
assert.equal(sizeStatus([{ title: 'Size', items: [{ name: 'S', available: true }, { name: 'M', available: false }] }], { g: 'Men', size: 'M' }), 'out');
assert.equal(sizeStatus([], { size: '10' }), '');
// bought: Target refund
const item = { id: 'a', title: 'Blender', query: 'blender', deals: deals(99, 105), start: 99, bought: { store: 'Target', paid: 99, at: now - 2 * DAY, until: now + 12 * DAY, days: 14 } };
let r = applyScan([item], { a: deals(79, 85) }, { now });
assert.equal(r.alerts.length, 1); assert.equal(r.alerts[0].kind, 'refund'); assert.equal(r.alerts[0].to, 79); assert.equal(r.items[0].bought.low, 79); assert.equal(r.items[0].bought.now, 79);
// same price again: no repeat
r = applyScan(r.items, { a: deals(79, 85) }, { now: now + DAY });
assert.equal(r.alerts.length, 0);
// only Amazon drops (not where bought): no alert, no regular drop alert either
r = applyScan([item], { a: deals(99, 50) }, { now });
assert.equal(r.alerts.length, 0);
// < $1 difference: no alert
r = applyScan([item], { a: deals(98.5, 105) }, { now });
assert.equal(r.alerts.length, 0);
// Amazon purchase: cheaper kind
const am = { ...item, id: 'b', bought: { store: 'Amazon', paid: 105, at: now, until: now + 14 * DAY, days: 0 } };
r = applyScan([am], { b: deals(99, 90) }, { now });
assert.equal(r.alerts[0].kind, 'cheaper');
// window closed: marked closed, not searched
r = applyScan([{ ...item, bought: { ...item.bought, until: now - 1 } }], {}, { now });
assert.equal(r.items[0].bought.closed, true);
// regular drop + size back
const shoe = { id: 's', title: 'Shoe', query: 'shoe', deals: deals(120, 115, 500), fit: { g: 'Men', size: '10' }, sizeOk: 'out' };
const v2 = [{ title: 'Size', items: [{ name: 'M 10 / W 11.5', available: true }] }];
r = applyScan([shoe], { s: deals(110, 100, 500) }, { now, variants: { s: v2 } });
assert.deepEqual(r.alerts.map((a) => a.kind).sort(), ['drop', 'size']);
assert.equal(r.items[0].sizeOk, 'in');
// merge: user marked bought during scan; server fields copied when same purchase
const scanned = applyScan([item], { a: deals(79, 85) }, { now }).items;
const merged = mergeIntoLatest([{ ...item, target: 50 }], scanned, now);
assert.equal(merged[0].bought.now, 79); assert.equal(merged[0].target, 50); assert.equal(merged[0].deals[0].price, 79);
const merged2 = mergeIntoLatest([{ ...item, bought: { ...item.bought, paid: 120 } }], scanned, now);
assert.equal(merged2[0].bought.paid, 120); assert.equal(merged2[0].bought.now, undefined);
// user changed query meanwhile: keep latest
assert.equal(mergeIntoLatest([{ ...item, query: 'blender womens' }], scanned, now)[0].deals[0].price, 99);
// bought removed a week after window
assert.equal(mergeIntoLatest([{ ...item, bought: { ...item.bought, until: now - 8 * DAY } }], [], now).length, 0);
// user removed "bought" meanwhile
const m3 = mergeIntoLatest([{ ...item, bought: undefined }], scanned, now);
assert.ok(!('bought' in m3[0]) || m3[0].bought === undefined); assert.ok(!JSON.stringify(m3).includes('"bought"'));
// lists
const li = [{ id: 'g1', title: 'AirPods', query: 'airpods', price: 199, first: 249 }];
const lr = applyListScan(li, { g1: deals(179, 189) }, now);
assert.equal(lr.drops.length, 1); assert.equal(lr.items[0].price, 179); assert.equal(lr.items[0].drop, 70); assert.equal(lr.items[0].store, 'Target');
assert.equal(applyListScan(lr.items, { g1: deals(179, 189) }, now).drops.length, 0);


});
