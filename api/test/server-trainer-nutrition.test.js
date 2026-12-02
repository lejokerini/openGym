/* The trainer's nutrition card end to end (sources/nutrition-links.js): a stand-in nutrition app
   serving opennutrition.summary.v1, the member shares the token from the openNutrition card, the
   trainer with nutrition at See reads the days, the member stops sharing and the card goes back
   to "not linked". The token never comes back in any answer. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers.mjs';
import http from 'node:http';

const API = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = crypto.randomBytes(32).toString('hex');
const mint = uid => {
  const payload = `${uid}:${Date.now() + 86400000}:0`;
  return payload + '.' + crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
};
const USERS = [
  { id: 'u_admin', name: 'Adam', admin: true, owner: true },
  { id: 'u_marco', name: 'Marco' },
  { id: 'u_lena', name: 'Lena' },
  { id: 'u_lea', name: 'Lea' },
  { id: 'u_tim', name: 'Tim' },
];
const today = new Date().toISOString().slice(0, 10);
const daysAgo = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

async function start(t, env = {}, lea = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-dash-'));
  fs.writeFileSync(path.join(dataDir, 'secret'), SECRET, { mode: 0o600 });
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({ users: USERS.map(u => ({ ...u, created: new Date().toISOString() })), creds: [], subs: [], invites: [] }));
  fs.writeFileSync(path.join(dataDir, 'state-u_lea.json'), JSON.stringify({
    unit: 'kg', _rev: 3, lang: 'de',
    workouts: [
      { id: 'w1', name: 'Push A', d: daysAgo(1), start: Date.now() - 86400000, end: Date.now() - 86400000 + 3000000, prs: ['bench'], note: 'felt strong',
        entries: [{ id: 'bench', sets: [{ w: 60, r: 5, done: true }, { w: 40, r: 8, done: true, warmup: true }], photo: 'deadbeef' }] },
      { id: 'w0', name: 'Legs', d: daysAgo(9), start: 1, end: 2, entries: [] },
    ],
    bodyweight: [{ d: daysAgo(14), w: 70 }, { d: daysAgo(1), w: 68.4 }], routines: [{ id: 'r1', name: 'Push A', ex: [{ id: 'bench' }] }],
    measurements: [{ d: daysAgo(3), waist: 80 }], dayNotes: { [daysAgo(2)]: { text: 'knee sore' } }, week: {}, ...lea
  }));
  fs.writeFileSync(path.join(dataDir, 'state-u_marco.json'), JSON.stringify({
    unit: 'kg', _rev: 1,
    routines: [{ id: 'm1', name: 'Full body', ex: [{ id: 'squat' }, { id: 'c_landmine', photo: 'abc' }], photo: 'x' }],
    customEx: [{ id: 'c_landmine', name: 'Landmine press', photo: 'f00d', video: 'beef', muscles: ['shoulders'] }]
  }));
  fs.writeFileSync(path.join(dataDir, 'state-u_tim.json'), JSON.stringify({ unit: 'kg', _rev: 1, workouts: [] }));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: API, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost', TRAINERS: 'on', ...env }
  });
  const h = { log: '', dataDir };
  child.stdout.on('data', d => h.log += d);
  child.stderr.on('data', d => h.log += d);
  t.after(() => { child.kill('SIGKILL'); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const port = await boundPort(child, () => h.log);
  h.call = async (who, method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, {
      method, headers: { 'Content-Type': 'application/json', ...(who ? { Cookie: `gymsid=${mint(who)}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  h.raw = (who, method, p, body, headers = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { ...(who ? { Cookie: `gymsid=${mint(who)}` } : {}), ...headers }, ...(body ? { body } : {})
  });
  h.state = uid => JSON.parse(fs.readFileSync(path.join(dataDir, `state-${uid}.json`), 'utf8'));
  return h;
}

// Admin, gym, trainer Marco and lead Lena; Lea connects with `scopes` and Marco says yes.
async function connected(h, scopes) {
  const { call } = h;
  const gym = (await call('u_admin', 'POST', '/api/admin/gyms/new', { name: 'FitBox' })).body.gym;
  await call('u_admin', 'POST', '/api/admin/gyms/staff', { gymId: gym.id, userId: 'u_marco', role: 'trainer' });
  await call('u_admin', 'POST', '/api/admin/gyms/staff', { gymId: gym.id, userId: 'u_lena', role: 'lead' });
  const { code } = (await call('u_marco', 'POST', '/api/trainer/codes', { gymId: gym.id })).body;
  const preview = (await call('u_lea', 'POST', '/api/sharing/code', { code })).body;
  const conn = (await call('u_lea', 'POST', '/api/sharing/connect', { code, scopes, consent: preview.consent, lang: 'de' })).body;
  assert.equal((await call('u_marco', 'POST', '/api/trainer/requests/answer', { id: conn.id, accept: true })).status, 200);
  return { gym, conn, consent: preview.consent };
}

const TOKEN = 'on_' + 'L'.repeat(32);

// The nutrition app: answers the summary for TOKEN, 401 for anything else.
async function nutritionApp(t) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    if (!req.url.startsWith('/api/v1/integration/summary')) { res.writeHead(404); return res.end(); }
    if (req.headers.authorization !== 'Bearer ' + TOKEN) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"error":"no"}'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ schema: 'opennutrition.summary.v1', days: [
      { date: daysAgo(1), energy: 2180, protein: 151.5, carbohydrate: 240, fat: 70, complete: true, targets: { energy: 2250, protein: 168 }, proteinMeals: 3 },
      { date: today, energy: 900, protein: 60, carbohydrate: 90, fat: 30, complete: false, targets: { energy: 2250, protein: 168 } },
    ] }));
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  return { url: `http://127.0.0.1:${srv.address().port}`, seen };
}

test('the member shares the nutrition token, the trainer sees the days, never the token', async t => {
  const app = await nutritionApp(t);
  const h = await start(t, { NUTRITION_SOURCE: 'opennutrition', NUTRITION_URL: app.url });
  const { call } = h;
  await connected(h, { metrics: 'view', workouts: 'view', nutrition: 'view' });

  let link = (await call('u_lea', 'GET', '/api/nutrition/link')).body;
  assert.deepEqual(link, { available: true, url: app.url, linked: false });
  let d = (await call('u_marco', 'GET', `/api/trainer/member?id=u_lea&today=${today}`)).body;
  assert.equal(d.nutrition.status, 'not-linked');

  // A wrong token is refused by the nutrition app and not kept; not a token at all, by the server.
  assert.equal((await call('u_lea', 'PUT', '/api/nutrition/link', { token: 'on_' + 'X'.repeat(32) })).status, 403);
  assert.equal((await call('u_lea', 'PUT', '/api/nutrition/link', { token: 'hello' })).status, 400);
  assert.equal((await call(null, 'PUT', '/api/nutrition/link', { token: TOKEN })).status, 401);

  link = (await call('u_lea', 'PUT', '/api/nutrition/link', { token: TOKEN })).body;
  assert.equal(link.linked, true);
  assert.equal(link.hint, 'LLLL');
  assert.ok(!JSON.stringify(link).includes(TOKEN));
  assert.ok(!fs.readFileSync(path.join(h.dataDir, 'db.json'), 'utf8').includes(TOKEN), 'sealed in db.json');

  d = (await call('u_marco', 'GET', `/api/trainer/member?id=u_lea&today=${today}`)).body;
  assert.equal(d.nutrition.status, 'ok');
  assert.equal(d.nutrition.summary.days.length, 2);
  assert.deepEqual(d.nutrition.summary.days[0], { date: daysAgo(1), kcal: 2180, protein: 151.5, carbs: 240, fat: 70,
    target: { kcal: 2250, protein: 168 }, logged: true, proteinMeals: 3 });
  assert.ok(!JSON.stringify(d).includes(TOKEN), 'the trainer never sees the token');
  assert.ok(app.seen.every(s => s.url.startsWith('/api/v1/integration/summary?')));

  // Stops sharing: the card goes back to "not linked" at once.
  assert.equal((await call('u_lea', 'DELETE', '/api/nutrition/link')).body.linked, false);
  d = (await call('u_marco', 'GET', `/api/trainer/member?id=u_lea&today=${today}`)).body;
  assert.equal(d.nutrition.status, 'not-linked');
});

test('without nutrition at See the trainer gets no card, and without NUTRITION_URL nothing is kept', async t => {
  const app = await nutritionApp(t);
  const h = await start(t, { NUTRITION_SOURCE: 'opennutrition', NUTRITION_URL: app.url });
  await connected(h, { metrics: 'view', workouts: 'view' });
  assert.equal((await h.call('u_lea', 'PUT', '/api/nutrition/link', { token: TOKEN })).status, 200);
  const d = (await h.call('u_marco', 'GET', `/api/trainer/member?id=u_lea&today=${today}`)).body;
  assert.equal(d.nutrition, undefined);

  const off = await start(t);
  assert.equal((await off.call('u_lea', 'GET', '/api/nutrition/link')).body.available, false);
  assert.equal((await off.call('u_lea', 'PUT', '/api/nutrition/link', { token: TOKEN })).status, 404);
});
