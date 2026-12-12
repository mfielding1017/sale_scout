'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rateDeal } = require('../deal.js');
const today = '2026-12-11';
const major = (source, price, was) => ({ source, price, sure: true, major: true, ...(was ? { was } : {}) });
function days(vals) { const out = {}; vals.forEach((v, i) => { const d = new Date(Date.UTC(2026, 10, 1 + i)); out[d.toISOString().slice(0, 10)] = v; }); return out; }
test('no big stores: no rating', () => assert.equal(rateDeal([{ source: 'eBay', price: 10, resale: true, sure: false }], {}, today), null));
test('lowest in months: great', () => assert.equal(rateDeal([major('Target', 79)], days([99, 99, 95, 99, 99, 99, 99]), today).verdict, 'great'));
test('well above usual: wait', () => assert.equal(rateDeal([major('Target', 129)], days([99, 99, 95, 99, 99, 99, 99]), today).verdict, 'wait'));
test('no history: fair and still learning', () => { const r = rateDeal([major('Target', 99)], {}, today); assert.equal(r.verdict, 'fair'); assert.equal(r.learning, true); });
test('resale never sets the rating', () => assert.notEqual(rateDeal([major('Target', 99), { source: 'eBay', price: 20, resale: true, sure: false }], {}, today).verdict, 'great'));
