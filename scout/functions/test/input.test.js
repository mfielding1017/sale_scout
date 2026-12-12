'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { toQuery } = require('../input.js');
const noFetch = async () => { throw new Error('offline'); };
test('plain text stays as typed', async () => assert.equal(await toQuery('Ninja Blender BL610', noFetch), 'Ninja Blender BL610'));
test('"check out this" boilerplate and links are stripped', async () => {
  const q = await toQuery('Check out this Stanley Quencher H2.0 40 oz https://www.amazon.com/dp/B0CJZMP7L1', noFetch);
  assert.doesNotMatch(q, /check out|https?:/i); assert.match(q, /Stanley Quencher/);
});
test('a barcode stays a barcode', async () => assert.equal(await toQuery(' 012345678905 ', noFetch), '012345678905'));
test("a link that can't be read gives up instead of searching the URL", async () => {
  const q = await toQuery('https://a.co/d/abc123', noFetch);
  assert.ok(!/https?:/.test(q));
});
