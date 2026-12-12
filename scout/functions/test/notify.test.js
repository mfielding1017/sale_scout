'use strict';
// Price-drop notifications, end to end through the real scan code (scanNow and the scheduled scan).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const fns = h.load();
const S = h.state;
const DAY = 86400000;

const STORES = [{ name: 'Walmart', price: 179 }, { name: 'Amazon.com', price: 189 }, { name: 'Target', price: 199.99 }];
function seed(uid, items, tokens = ['tok-' + uid], extra = {}) {
  S.docs.users = S.docs.users || {};
  S.docs.users[uid] = { scoutItems: items, scoutCount: items.length, scoutTokens: tokens, ...extra };
}
function item(over = {}, id = 'i1') {
  return { id, query: 'ninja blender', token: 'TK1', title: 'Ninja Blender BL610', deals: [{ source: 'Walmart', price: 179, sure: true, major: true }, { source: 'Amazon', price: 189, sure: true, major: true }], history: [{ p: 179, t: Date.now() - 5 * DAY }], start: 179, ...over };
}
const user = (uid) => S.docs.users[uid];
const lastPush = () => S.pushes[S.pushes.length - 1];

beforeEach(() => {
  h.reset();
  h.product('ninja blender', 'TK1', 'Ninja Blender BL610', STORES.map((s) => ({ ...s })));
});

test('price drop at the best store: alert saved, unread count, one push to every device', async () => {
  seed('uA', [item()], ['phone', 'laptop']);
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }, { name: 'Amazon.com', price: 189 }]);
  const r = await h.call(fns.scanNow, 'uA');
  assert.equal(r.body.drops, 1);
  const a = user('uA').scoutAlerts[0];
  assert.equal(a.kind, 'drop'); assert.equal(a.from, 179); assert.equal(a.to, 149); assert.equal(a.store, 'Walmart');
  assert.equal(user('uA').scoutUnread, 1);
  assert.equal(S.pushes.length, 1);
  assert.deepEqual(lastPush().tokens.sort(), ['laptop', 'phone']);
  assert.equal(lastPush().notification.title, 'Price drop: Ninja Blender BL610');
  assert.equal(lastPush().notification.body, 'Walmart now $149 (was $179)');
  assert.equal(user('uA').scoutItems[0].deals[0].price, 149);
});

test('a different store becomes cheapest: alert names that store', async () => {
  seed('uA', [item()]);
  h.setStores('TK1', [{ name: 'Walmart', price: 179 }, { name: 'Target', price: 159.99 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(lastPush().notification.body, 'Target now $159.99 (was $179)');
});

test('no change: no alert, no push', async () => {
  seed('uA', [item()]);
  await h.call(fns.scanNow, 'uA');
  assert.equal((user('uA').scoutAlerts || []).length, 0);
  assert.equal(S.pushes.length, 0);
});

test('price goes up: no alert', async () => {
  seed('uA', [item()]);
  h.setStores('TK1', [{ name: 'Walmart', price: 199 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(S.pushes.length, 0);
});

test('drop of less than a cent: no alert', async () => {
  seed('uA', [item({ deals: [{ source: 'Walmart', price: 179.004, sure: true, major: true }] })]);
  h.setStores('TK1', [{ name: 'Walmart', price: 179 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(S.pushes.length, 0);
});

test('same lower price on the next scan: no repeat alert', async () => {
  seed('uA', [item()]);
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  await h.call(fns.scanNow, 'uA');
  S.docs.searchCache = {};
  await h.call(fns.scanNow, 'uA');
  assert.equal(S.pushes.length, 1);
  assert.equal(user('uA').scoutAlerts.length, 1);
});

test('keeps dropping: a new alert each time it goes lower', async () => {
  seed('uA', [item()]);
  for (const p of [169, 159, 149]) { h.setStores('TK1', [{ name: 'Walmart', price: p }]); await h.call(fns.scanNow, 'uA'); }
  assert.equal(S.pushes.length, 3);
  assert.deepEqual(user('uA').scoutAlerts.map((a) => a.to), [149, 159, 169]);
});

test('two items drop in one scan: one push summing them up', async () => {
  h.product('airpods pro 3', 'TK2', 'Apple AirPods Pro 3', [{ name: 'Target', price: 249 }]);
  seed('uA', [item(), { id: 'i2', query: 'airpods pro 3', token: 'TK2', title: 'Apple AirPods Pro 3', deals: [{ source: 'Target', price: 249, sure: true, major: true }], history: [], start: 249 }]);
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  h.setStores('TK2', [{ name: 'Target', price: 199 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(S.pushes.length, 1);
  assert.equal(lastPush().notification.title, '2 price drops');
  assert.match(lastPush().notification.body, /Ninja Blender BL610: \$149/);
  assert.match(lastPush().notification.body, /AirPods Pro 3: \$199/);
  assert.equal(user('uA').scoutUnread, 2);
});

test('"only alert at my target": a drop above the target stays quiet', async () => {
  seed('uA', [item({ target: 150 })], undefined, { scoutOnlyTarget: true });
  h.setStores('TK1', [{ name: 'Walmart', price: 169 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(S.pushes.length, 0);
});

test('"only alert at my target": reaching the target alerts and says so', async () => {
  seed('uA', [item({ target: 150 })], undefined, { scoutOnlyTarget: true });
  h.setStores('TK1', [{ name: 'Walmart', price: 149.5 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(lastPush().notification.body, 'Walmart now $149.50 (was $179) · hit your target');
  assert.equal(user('uA').scoutAlerts[0].hit, true);
});

test('normal mode with a target: every drop alerts, target hit is marked', async () => {
  seed('uA', [item({ target: 150 })]);
  h.setStores('TK1', [{ name: 'Walmart', price: 169 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(user('uA').scoutAlerts[0].hit, false);
  assert.doesNotMatch(lastPush().notification.body, /target/);
});

test('only a cheap resale listing this time: no alert, old prices kept', async () => {
  seed('uA', [item()]);
  h.setStores('TK1', [{ name: 'eBay', price: 60 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(S.pushes.length, 0);
  assert.equal(user('uA').scoutItems[0].deals[0].source, 'Walmart');
});

test('a likely-fake seller far below the big stores: no alert', async () => {
  seed('uA', [item()]);
  h.setStores('TK1', [{ name: 'Walmart', price: 179 }, { name: 'Best Deals Outlet', price: 59 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(S.pushes.length, 0);
});

test('a store drops out for one scan and comes back: no false "drop"', async () => {
  seed('uA', [item({ history: [{ p: 179, t: Date.now() - DAY }] })]);
  h.setStores('TK1', [{ name: 'Amazon.com', price: 189 }]); // Walmart missing
  await h.call(fns.scanNow, 'uA');
  h.setStores('TK1', [{ name: 'Walmart', price: 179 }, { name: 'Amazon.com', price: 189 }]); // back, same price
  await h.call(fns.scanNow, 'uA');
  assert.equal(S.pushes.length, 0);
});

test('a real drop right after a flicker still alerts, from the true previous price', async () => {
  seed('uA', [item({ history: [{ p: 179, t: Date.now() - DAY }] })]);
  h.setStores('TK1', [{ name: 'Amazon.com', price: 189 }]);
  await h.call(fns.scanNow, 'uA');
  h.setStores('TK1', [{ name: 'Walmart', price: 159 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(S.pushes.length, 1);
  assert.equal(lastPush().notification.body, 'Walmart now $159 (was $179)');
});

test('price went up for days, then back down: alerts', async () => {
  const now = Date.now();
  seed('uA', [item({ deals: [{ source: 'Walmart', price: 199, sure: true, major: true }], history: [{ p: 179, t: now - 6 * DAY }, { p: 199, t: now - 2 * DAY }, { p: 199, t: now - DAY }] })]);
  await h.call(fns.scanNow, 'uA'); // 179 again
  assert.equal(S.pushes.length, 1);
  assert.equal(lastPush().notification.body, 'Walmart now $179 (was $199)');
});

test('a device that no longer works is removed; the others still get it', async () => {
  seed('uA', [item()], ['good', 'gone', 'bad']);
  S.pushFails = { gone: 'messaging/registration-token-not-registered', bad: 'messaging/invalid-registration-token' };
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  await h.call(fns.scanNow, 'uA');
  assert.deepEqual(user('uA').scoutTokens, ['good']);
  assert.ok(S.logs.some(([lvl, msg, d]) => lvl === 'warn' && msg === 'push failures' && d.failed === 2 && d.removed === 2));
});

test('a temporary push error keeps the device', async () => {
  seed('uA', [item()], ['phone']);
  S.pushFails = { phone: 'messaging/internal-error' };
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  await h.call(fns.scanNow, 'uA');
  assert.deepEqual(user('uA').scoutTokens, ['phone']);
});

test('no devices: the alert is still saved in the app', async () => {
  seed('uA', [item()], []);
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(user('uA').scoutAlerts.length, 1);
  assert.equal(S.pushes.length, 0);
});

test('push service down: the scan still finishes and saves the alert', async () => {
  seed('uA', [item()]);
  S.pushThrows = true;
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  const r = await h.call(fns.scanNow, 'uA');
  assert.equal(r.code, 200);
  assert.equal(user('uA').scoutAlerts.length, 1);
});

test('duplicate device tokens get one notification each, not two', async () => {
  seed('uA', [item()], ['phone', 'phone']);
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  await h.call(fns.scanNow, 'uA');
  assert.deepEqual(lastPush().tokens, ['phone']);
});

test('alert list keeps the newest 40', async () => {
  seed('uA', [item()], ['p'], { scoutAlerts: Array.from({ length: 40 }, (_, i) => ({ kind: 'drop', id: 'old' + i, name: 'Old', to: 1, from: 2, t: i })) });
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(user('uA').scoutAlerts.length, 40);
  assert.equal(user('uA').scoutAlerts[0].to, 149);
});

test('size reminder in the drop notification', async () => {
  seed('uA', [item({ fit: { g: 'Men', size: '10' } })]);
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(lastPush().notification.body, 'Walmart now $149 (was $179). Check size 10 is in stock.');
});

test('size back in stock: its own alert', async () => {
  seed('uA', [item({ fit: { g: 'Men', size: '10' }, sizeOk: 'out' })]);
  S.stores.TK1.variants = [{ title: 'Size', items: [{ name: 'M 10 / W 11.5', available: true }] }];
  S.docs.searchCache = {};
  await h.call(fns.scanNow, 'uA');
  assert.equal(lastPush().notification.title, 'Size 10 is back');
});

test('bought at Target, Target drops: "Money back" with amount and deadline', async () => {
  const until = Date.now() + 10 * DAY;
  seed('uA', [item({ bought: { store: 'Target', paid: 199.99, at: Date.now() - 2 * DAY, until, days: 14 } })]);
  h.setStores('TK1', [{ name: 'Walmart', price: 179 }, { name: 'Target', price: 169.99 }]);
  await h.call(fns.scanNow, 'uA');
  const n = lastPush().notification;
  assert.equal(n.title, 'Money back: Ninja Blender BL610');
  assert.match(n.body, /^Target now \$169\.99\. You paid \$199\.99: ask Target for the \$30 difference by [A-Z][a-z]{2} \d{1,2}\. Bring your receipt\.$/);
});

test('bought at Target, only Walmart drops: no alert (and no regular drop alert)', async () => {
  seed('uA', [item({ bought: { store: 'Target', paid: 199.99, at: Date.now(), until: Date.now() + 10 * DAY, days: 14 } })]);
  h.setStores('TK1', [{ name: 'Walmart', price: 99 }, { name: 'Target', price: 199.99 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(S.pushes.length, 0);
});

test('bought on clearance (no refund): "Cheaper now", not "Money back"', async () => {
  seed('uA', [item({ bought: { store: 'Target', paid: 199.99, at: Date.now(), until: Date.now() + 10 * DAY, days: 0, excluded: true } })]);
  h.setStores('TK1', [{ name: 'Target', price: 159.99 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(lastPush().notification.title, 'Cheaper now: Ninja Blender BL610');
});

test('purchase window closed: not searched, no alert', async () => {
  seed('uA', [item({ bought: { store: 'Target', paid: 199.99, at: Date.now() - 20 * DAY, until: Date.now() - DAY, days: 14 } })]);
  h.setStores('TK1', [{ name: 'Target', price: 99 }]);
  await h.call(fns.scanNow, 'uA');
  assert.equal(S.pushes.length, 0);
  assert.equal(S.fetches.length, 0);
});

test('scheduled scan: every user with items gets their own alerts', async () => {
  seed('uA', [item()], ['a-phone']);
  seed('uB', [item()], ['b-phone']);
  seed('uC', [], ['c-phone']);
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  await fns.hourlyScan({});
  assert.deepEqual(S.pushes.map((p) => p.tokens[0]).sort(), ['a-phone', 'b-phone']);
  assert.equal(user('uA').scoutAlerts.length, 1);
  assert.equal(user('uB').scoutAlerts.length, 1);
});

test('scheduled scan: one search per product, shared by everyone tracking it', async () => {
  seed('uA', [item()]);
  seed('uB', [item()]);
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  await fns.hourlyScan({});
  assert.equal(S.fetches.filter((u) => u.includes('immersive')).length, 1);
});

test('gift list drop: everyone on the list is alerted', async () => {
  seed('uA', [], ['a-phone']); seed('uB', [], ['b-phone']);
  S.docs.lists = { L1: { name: 'Family Christmas', owner: 'uA', members: ['uA', 'uB'], names: {}, code: 'c', items: [{ id: 'g1', query: 'ninja blender', token: 'TK1', title: 'Ninja Blender BL610', price: 179, first: 179, addedBy: 'uB' }] } };
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  await fns.hourlyScan({});
  assert.deepEqual(S.pushes.map((p) => p.tokens[0]).sort(), ['a-phone', 'b-phone']);
  assert.equal(S.pushes[0].notification.title, 'Family Christmas: price drop');
  assert.equal(S.pushes[0].notification.body, 'Ninja Blender BL610: Walmart now $149 (was $179).');
  assert.equal(user('uB').scoutAlerts[0].kind, 'list');
});

test('gift list with only its maker: not checked, no alert', async () => {
  seed('uA', [], ['a-phone']);
  S.docs.lists = { L1: { name: 'Mine', owner: 'uA', members: ['uA'], names: {}, code: 'c', items: [{ id: 'g1', query: 'ninja blender', token: 'TK1', title: 'Ninja', price: 179, addedBy: 'uA' }] } };
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  await fns.hourlyScan({});
  assert.equal(S.pushes.length, 0);
});

test('gift list flicker: no false drop', async () => {
  seed('uA', [], ['a']); seed('uB', [], ['b']);
  S.docs.lists = { L1: { name: 'L', owner: 'uA', members: ['uA', 'uB'], names: {}, code: 'c', items: [{ id: 'g1', query: 'ninja blender', token: 'TK1', title: 'Ninja', price: 179, first: 179, addedBy: 'uB' }] } };
  h.setStores('TK1', [{ name: 'Amazon.com', price: 189 }]);
  await fns.hourlyScan({});
  h.setStores('TK1', [{ name: 'Walmart', price: 179 }]);
  await fns.hourlyScan({});
  assert.equal(S.pushes.length, 0);
});

test('test alert: needs a device, sends to all of them, and is rate limited', async () => {
  seed('uA', [], []);
  let r = await h.call(fns.testpush, 'uA', {});
  assert.equal(r.code, 400);
  seed('uA', [], ['phone', 'laptop']);
  r = await h.call(fns.testpush, 'uA', {});
  assert.equal(r.code, 200); assert.equal(r.body.sent, 2); assert.equal(r.body.devices, 2);
  assert.equal(lastPush().notification.title, 'Price drop: Sale Scout test');
  r = await h.call(fns.testpush, 'uA', {});
  assert.equal(r.code, 429);
  r = await h.call(fns.testpush, null, {});
  assert.equal(r.code, 401);
});

test('test alert to a dead device: reports 0 sent and removes it', async () => {
  seed('uA', [], ['gone']);
  S.pushFails = { gone: 'messaging/registration-token-not-registered' };
  const r = await h.call(fns.testpush, 'uA', {});
  assert.equal(r.body.sent, 0);
  assert.deepEqual(user('uA').scoutTokens, []);
});

test('every notification is set to make a sound on phones and open the app on the web', async () => {
  seed('uA', [item()]);
  h.setStores('TK1', [{ name: 'Walmart', price: 149 }]);
  await h.call(fns.scanNow, 'uA');
  const p = lastPush();
  assert.equal(p.apns.payload.aps.sound, 'default');
  assert.equal(p.android.priority, 'high');
  assert.equal(p.webpush.fcmOptions.link, 'https://sale-scout-ff2a5.web.app');
});
