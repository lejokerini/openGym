import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNutritionLinks, NUTRITION_TOKEN_RE } from '../sources/nutrition-links.js';
import { openNutritionSource } from '../sources/nutrition.js';
import { deriveKey } from '../integrations/crypto.js';

const KEY = deriveKey('a-server-secret-long-enough');
const TOKEN = 'on_' + 'A'.repeat(32);

function setup(key = KEY) {
  const db = { users: [] };
  let saves = 0;
  const links = createNutritionLinks({ dbOf: () => db, save: () => { saves++; }, key, now: () => 1000 });
  return { db, links, saves: () => saves };
}

test('a shared token is sealed, bound to its member, and never answered back', () => {
  const { db, links, saves } = setup();
  assert.deepEqual(links.view('u1'), { linked: false });
  assert.deepEqual(links.set('u1', TOKEN), { linked: true, hint: 'AAAA', at: 1000 });
  assert.equal(saves(), 1);
  assert.equal(db.nutritionLinks.length, 1);
  assert.ok(!JSON.stringify(db).includes(TOKEN), 'the token is not stored in the clear');
  assert.equal(links.tokenFor('u1'), TOKEN);
  assert.equal(links.tokenFor('u2'), null);
  // Copied into another member's row, it does not open.
  db.nutritionLinks.push({ ...db.nutritionLinks[0], userId: 'u2' });
  assert.equal(links.tokenFor('u2'), null);
});

test('a new token replaces the old one, and removing forgets it', () => {
  const { db, links } = setup();
  links.set('u1', TOKEN);
  links.set('u1', 'on_' + 'B'.repeat(32));
  assert.equal(db.nutritionLinks.filter(r => r.userId === 'u1').length, 1);
  assert.equal(links.tokenFor('u1'), 'on_' + 'B'.repeat(32));
  assert.equal(links.remove('u1'), true);
  assert.equal(links.remove('u1'), false);
  assert.equal(links.tokenFor('u1'), null);
});

test('only summary tokens are kept, and nothing without a key', () => {
  const { links } = setup();
  for (const bad of ['', 'abc', 'on_short', 'ogt_' + 'A'.repeat(32), TOKEN + ' x']) {
    assert.equal(NUTRITION_TOKEN_RE.test(bad), false, bad);
    assert.throws(() => links.set('u1', bad), e => e.status === 400);
  }
  const keyless = setup(null).links;
  assert.throws(() => keyless.set('u1', TOKEN), e => e.status === 503);
  assert.equal(keyless.tokenFor('u1'), null);
});

test('the source checks a token before it is kept, and forgets a member on request', async () => {
  const calls = [];
  const answers = { [TOKEN]: { status: 200, body: { schema: 'opennutrition.summary.v1', days: [{ date: '2026-12-01', energy: 2100, protein: 150, targets: { energy: 2250, protein: 168 } }] } },
    on_revoked0000000000000000: { status: 401, body: { error: 'no' } } };
  const fetchImpl = async (url, init) => {
    calls.push(url);
    const tok = init.headers.Authorization.replace('Bearer ', '');
    const a = answers[tok] || { status: 200, body: { hello: 'world' } };
    return { ok: a.status < 300, status: a.status, json: async () => a.body };
  };
  let token = TOKEN;
  const src = openNutritionSource({ url: 'https://macro.example/', tokenFor: () => token, fetchImpl, now: () => Date.parse('2026-12-02T10:00:00Z') });
  assert.equal(src.url, 'https://macro.example');
  assert.equal(await src.check(TOKEN), true);
  assert.equal(await src.check('on_revoked0000000000000000'), 'revoked');
  assert.equal(await src.check('on_other00000000000000000'), 'notnutrition');
  assert.ok(calls.every(u => u.startsWith('https://macro.example/api/v1/integration/summary?')));

  const first = await src.getSummary('m1');
  assert.equal(first.days[0].kcal, 2100);
  assert.deepEqual(first.days[0].target, { kcal: 2250, protein: 168 });
  const n = calls.length;
  await src.getSummary('m1');
  assert.equal(calls.length, n, 'cached');
  src.forget('m1');
  token = null;
  assert.equal(src.status('m1'), 'not-linked');
  assert.equal(await src.getSummary('m1'), null);
});
