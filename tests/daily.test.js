process.env.TZ = 'America/Toronto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import * as D from '../domain.js';
import { baoSeed } from './fixtures.js';
import { createCloud, DAILY_KEY } from '../cloud.js';
import { logRow, logRows } from '../log.js';
import { fakeSupabase } from './fake-supabase.js';

// Дневник для Daily (v63): строки дней и их отправка в minimum_log.

class MemoryStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}
function fakeWin() {
  const timers = new Map();
  let n = 0;
  return {
    localStorage: new MemoryStorage(), crypto: globalThis.crypto, TextEncoder, AbortController,
    setTimeout: (f, ms) => (timers.set(++n, { f, ms }), n),
    clearTimeout: id => timers.delete(id),
    timers,
    run() { for (const [id, t] of [...timers]) { timers.delete(id); t.f(); } },
  };
}

const TODAY = '2026-10-21';
const ids = () => { let n = 0; return () => 'id-' + ++n; };

function person(server, { win = fakeWin(), idb = new IDBFactory(), state } = {}) {
  const box = { S: state || baoSeed('2026-10-15', ids()), win, idb, clock: new Date('2026-10-21T18:00:00-04:00') };
  box.cloud = createCloud({ win, idb, getState: () => box.S, now: () => box.clock, url: server.url, key: server.key, fetch: server.fetch });
  return box;
}
const logs = server => server.calls.filter(c => c.fn === 'minimum_log');
const withDays = server => logs(server).filter(c => Object.keys(c.body.p_days).length);
const row = (server, p, d) => server.days.get(`${p.id}|${d}`);

test('строка дня: названия пунктов, отметки, статус, недельный счётчик и сон', () => {
  const S = baoSeed('2026-10-15', ids());
  const [a, b] = D.activeIds(S);
  S.days['2026-10-20'] = { plan: D.activeIds(S), done: D.activeIds(S) };
  S.days[TODAY] = { plan: D.activeIds(S), done: [a, b] };
  S.weekMarks[S.weekly[0].id] = [TODAY];
  D.setNight(S, TODAY, 'bed', '00:45');
  D.setNight(S, TODAY, 'wake', '07:30');
  const r = logRow(S, TODAY, TODAY);
  assert.equal(r.status, 'pending');
  assert.equal(r.done, 2);
  assert.equal(r.total, 8);
  assert.deepEqual(r.items.slice(0, 3), [{ name: 'Шторы + умыться', done: true }, { name: 'Спорт', done: true }, { name: 'Развитие', done: false }]);
  assert.deepEqual(r.weekly, ['Тренировка']);
  assert.equal(r.bed, '00:45');
  assert.equal(r.wake, '07:30');
  assert.equal(r.sleepMin, 405);
  assert.equal(logRow(S, '2026-10-20', TODAY).status, 'closed');
  assert.equal(logRow(S, '2026-10-19', TODAY).status, 'miss'); // день без записи — тоже пропуск, как в приложении
  const all = logRows(S, TODAY);
  assert.deepEqual(Object.keys(all)[0], '2026-10-15');
  assert.equal(Object.keys(all).length, 7);
  assert.deepEqual(Object.keys(logRows(S, TODAY, '2026-10-20')), ['2026-10-20', TODAY]);
});

test('дневник выключен на сервере: только вопрос «включён ли» — дни не уходят, повтор не раньше чем через сутки', async () => {
  const server = fakeSupabase();
  const a = person(server);
  await a.cloud.join('Андрей');
  assert.equal(a.cloud.daily, 'off');
  assert.equal(logs(server).length, 1);
  assert.equal(withDays(server).length, 0, 'дни друзей на сервер не уходят');
  D.toggleDone(a.S, TODAY, D.activeIds(a.S)[0], TODAY);
  a.cloud.changed();
  a.win.run();
  await a.cloud.sync({ force: true });
  assert.equal(logs(server).length, 1);
  a.clock = new Date(a.clock.getTime() + 864e5 + 1000);
  await a.cloud.sync({ force: true });
  assert.equal(logs(server).length, 2);
  assert.equal(server.days.size, 0);
});

test('дневник включён: вся история уходит сразу, потом — только изменённые дни', async () => {
  const server = fakeSupabase();
  const a = person(server);
  await a.cloud.join('Бао');
  server.profiles[0].daily = true;
  D.setNight(a.S, '2026-10-20', 'bed', '01:00');
  D.setNight(a.S, '2026-10-20', 'wake', '08:00');
  a.clock = new Date(a.clock.getTime() + 864e5 + 1000); // сутки спустя спросит снова
  const today = D.logicalDate(a.clock);
  await a.cloud.sync({ force: true });
  assert.equal(a.cloud.daily, 'on');
  const p = server.profiles[0];
  assert.equal(server.days.size, 8, 'с 15.10 по 22.10');
  assert.equal(row(server, p, '2026-10-20').sleepMin, 420);
  assert.equal(row(server, p, '2026-10-16').status, 'miss');

  const before = withDays(server).length;
  await a.cloud.sync({ force: true });
  assert.equal(withDays(server).length, before, 'без изменений ничего не шлём');

  D.toggleDone(a.S, today, D.activeIds(a.S)[0], today);
  a.cloud.changed();
  a.win.run();
  await a.cloud.sync({ force: true });
  const last = withDays(server).at(-1);
  assert.deepEqual(Object.keys(last.body.p_days), [today]);
  assert.equal(row(server, p, today).done, 1);
  assert.equal(row(server, p, today).items[0].name, 'Шторы + умыться');
});

test('без связи дни копятся и уходят при первой связи; уход в фон — с keepalive', async () => {
  const server = fakeSupabase();
  const a = person(server);
  await a.cloud.join('Бао');
  server.profiles[0].daily = true;
  a.clock = new Date(a.clock.getTime() + 864e5 + 1000);
  await a.cloud.sync({ force: true });
  const today = D.logicalDate(a.clock);
  server.mode = 'offline';
  D.toggleDone(a.S, today, D.activeIds(a.S)[0], today);
  D.setNight(a.S, today, 'bed', '00:30');
  a.cloud.changed();
  a.cloud.flush();
  await a.cloud.sync({ force: true });
  assert.equal(row(server, server.profiles[0], today).done, 0);
  server.mode = 'up';
  a.cloud.flush();
  await a.cloud.sync({ force: true });
  const r = row(server, server.profiles[0], today);
  assert.equal(r.done, 1);
  assert.equal(r.bed, '00:30');
  assert.ok(logs(server).some(c => c.keepalive && Object.keys(c.body.p_days).length));
});

test('что ушло — помнится на диске: после перезапуска история не уходит заново', async () => {
  const server = fakeSupabase();
  const win = fakeWin(), idb = new IDBFactory();
  const a = person(server, { win, idb });
  await a.cloud.join('Бао');
  server.profiles[0].daily = true;
  a.clock = new Date(a.clock.getTime() + 864e5 + 1000);
  await a.cloud.sync({ force: true });
  assert.ok(win.localStorage.getItem(DAILY_KEY));
  const n = withDays(server).length;
  const b = person(server, { win, idb, state: a.S });
  b.clock = a.clock;
  await b.cloud.load();
  await b.cloud.sync({ force: true });
  assert.equal(withDays(server).length, n);
});

test('выключить друзей — дневник на сервере остаётся', async () => {
  const server = fakeSupabase();
  const a = person(server);
  await a.cloud.join('Бао');
  server.profiles[0].daily = true;
  a.clock = new Date(a.clock.getTime() + 864e5 + 1000);
  await a.cloud.sync({ force: true });
  const n = server.days.size;
  await a.cloud.leave();
  assert.equal(server.profiles.length, 0);
  assert.equal(server.days.size, n);
});

test('сервер отверг пачку (bad_days) — приложение не падает, день уйдёт снова', async () => {
  const server = fakeSupabase();
  const a = person(server);
  await a.cloud.join('Бао');
  server.profiles[0].daily = true;
  a.clock = new Date(a.clock.getTime() + 864e5 + 1000);
  const real = server.fetch;
  let broken = true;
  const c = createCloud({ win: a.win, idb: a.idb, getState: () => a.S, now: () => a.clock, url: server.url, key: server.key,
    fetch: (u, init) => (broken && u.endsWith('minimum_log') && JSON.parse(init.body).p_days['2026-10-15']
      ? Promise.resolve({ ok: false, status: 400, text: async () => JSON.stringify({ code: 'P0001', message: 'bad_days' }) })
      : real(u, init)) });
  await c.load();
  await c.sync({ force: true });
  assert.equal(server.days.size, 0);
  broken = false;
  await c.sync({ force: true });
  assert.equal(server.days.size, 8);
});

test('на сервере ещё нет minimum_log (404) — друзья работают как раньше, дневник выключен', async () => {
  const server = fakeSupabase();
  const real = server.fetch;
  const a = person(server);
  const c = createCloud({ win: a.win, idb: a.idb, getState: () => a.S, now: () => a.clock, url: server.url, key: server.key,
    fetch: (u, init) => (u.endsWith('minimum_log') ? Promise.resolve({ ok: false, status: 404, text: async () => '{}' }) : real(u, init)) });
  await c.join('Бао');
  assert.equal(c.daily, 'off');
  assert.equal(c.status, 'ok');
});
