'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../search.js');
const mk = (source, price, sure = true) => ({ source, price, sure, title: '' });

test('fake sellers far below the real stores are hidden (real Coach search)', () => {
  const d = S.sortDeals([mk('COACH', 425), mk('Bennett & Grant', 109.95), mk('Shop', 118.99), mk('Solfae', 133), mk('Hudson & Cole', 133), mk('ModeSens', 325), mk('Bomax NY', 385), mk('eBay', 300, false), mk('Poshmark', 499, false)], "Coach Women's Tabby Shoulder Bag 26");
  assert.deepEqual(d.map((x) => x.source), ['COACH', 'ModeSens', 'Bomax NY', 'eBay', 'Poshmark']);
});
test('nothing hidden when prices are close (real Longchamp search)', () => {
  const d = S.sortDeals([mk('Nordstrom', 185), mk('Lyst', 180), mk("Bloomingdale's", 185), mk('Petticoat Lane', 185), mk('Editorialist', 222), mk('Poshmark', 63, false), mk('Mercari', 80.32, false)], 'Longchamp Le Pliage One Large Shoulder Tote Bag');
  assert.equal(d.length, 7);
});
test('a normal sale at a small store stays', () => assert.ok(S.sortDeals([mk('Target', 100), mk('Small Shop', 70)], 'Thing').some((x) => x.source === 'Small Shop')));
test('without a big store, the typical-price rule hides outliers', () => assert.ok(!S.sortDeals([mk('A', 100), mk('B', 95), mk('C', 105), mk('D', 30)], 'Thing').some((x) => x.source === 'D')));
test('a big store is never hidden, however cheap', () => assert.equal(S.sortDeals([mk('Walmart', 40), mk('Target', 100)], 'Thing').length, 2));
test('big confident stores come first, then other confident ones, then unsure', () => {
  const d = S.sortDeals([mk('Joe Shop', 90), mk('Target', 100), mk('Amazon.com', 95), mk('eBay', 80, false)], 'Ninja Blender');
  assert.deepEqual(d.map((x) => x.source), ['Amazon.com', 'Target', 'Joe Shop', 'eBay']);
});
test('resale is never "sure" or "major"', () => {
  for (const name of ['eBay', 'Mercari', 'Poshmark', 'StockX', 'GOAT', 'The RealReal']) {
    const [d] = S.sortDeals([mk(name, 50)], 'Thing');
    assert.equal(d.resale, true, name); assert.equal(d.sure, false, name); assert.equal(d.major, false, name);
  }
});
test('big stores are recognized however Google spells them', () => {
  for (const name of ['Walmart', 'Walmart.com', 'Target', 'Best Buy', 'Amazon.com', "Macy's", "Kohl's", 'The Home Depot', "Dick's Sporting Goods", 'Nordstrom', 'B&H Photo-Video-Audio']) assert.ok(S.isMajor(name, 'Thing'), name);
  assert.ok(S.isMajor('Dyson', 'Dyson V8 Cordless'), "brand's own store");
  assert.ok(!S.isMajor("Joe's Gadget Hut", 'Thing'));
});
test('barcodes: 8 to 14 digits', () => {
  assert.ok(S.isBarcode('012345678905')); assert.ok(S.isBarcode('12345678')); assert.ok(!S.isBarcode('1234567')); assert.ok(!S.isBarcode('airpods 3'));
});
test("brand's own site is offered when Google doesn't list it", () => {
  const b = S.brandStore('Nike Air Force 1 07', [mk("Dick's Sporting Goods", 115)]);
  assert.equal(b.name, 'Nike.com'); assert.match(b.link, /^https:\/\/www\.nike\.com\//);
  assert.equal(S.brandStore('Nike Air Force 1 07', [mk('Nike', 115)]), null);
});
test('product links turn into a search', () => {
  assert.match(S.queryFromUrl('https://www.nike.com/t/air-force-1-07-mens-shoes-5QFp5Z/CW2288-111'), /air force 1 07/i);
});
