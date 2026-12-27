process.env.TZ = 'America/Toronto';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';
import { IDBFactory } from 'fake-indexeddb';
import { boot } from '../app.js';
import * as D from '../domain.js';
import { ICON_IDS } from '../icons.js';
import { baoSeed } from './fixtures.js';
import { fakeSupabase } from './fake-supabase.js';

// Пункты от Claude (v68): ящик на сервере → телефон добавляет сам и отвечает, что вышло.

const TODAY = '2026-10-21';
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const SQL = readFileSync(new URL('../supabase/inbox.sql', import.meta.url), 'utf8');
const ids = () => { let n = 0; return () => 'id-' + ++n; };
const wait = async (ms = 60) => { for (let i = 0; i < ms; i += 5) await new Promise(r => setTimeout(r, 5)); };
const FOCUS = { name: 'Одно дело без телефона', note: 'телефон в другой комнате', icon: 'phoneOff', color: 'orange', who: 'Я — человек слова' };
const item = (over = {}) => ({ ...FOCUS, id: 'box-1', start: TODAY, ...over });
const names = S => D.activeItems(S).map(i => i.name);

test('пункт из ящика: все поля, место «после», с сегодняшнего дня; прошлые дни и серия не меняются', () => {
  const S = baoSeed('2026-10-15', ids()), plan = D.activeIds(S);
  for (const d of ['2026-10-19', '2026-10-20']) S.days[d] = { plan: plan.slice(), done: plan.slice() };
  const before = JSON.stringify(S.days), first = names(S)[0];
  const streak = D.history(S, TODAY);
  assert.equal(D.takeInbox(S, item({ after: first.toUpperCase() }), TODAY), 'added');
  assert.equal(names(S)[1], FOCUS.name);
  const it = D.findItem(S, 'box-1');
  assert.deepEqual([it.icon, it.color, it.who, it.addedAt, it.beforeBed], ['phoneOff', 'orange', 'человек слова', TODAY, null]);
  assert.equal(JSON.stringify(S.days), before);
  assert.deepEqual(D.history(S, TODAY), streak);
  assert.equal(D.status(S, '2026-10-20', TODAY), 'closed');
  assert.equal(D.takeInbox(S, item(), TODAY), 'added', 'ответ потерялся — повтор');
  assert.equal(names(S).filter(n => n === FOCUS.name).length, 1);
});

test('без копий: такой же пункт уже есть; убранный возвращается с историей', () => {
  const S = baoSeed('2026-10-15', ids());
  const own = D.addItem(S, { name: 'одно дело, без телефона' }, false, '2026-10-20', () => 'own');
  assert.equal(D.takeInbox(S, item(), TODAY), 'exists');
  own.who = 'человек дела';
  D.archiveItem(S, own.id, TODAY);
  assert.equal(D.takeInbox(S, item({ who: '' }), TODAY), 'restored');
  assert.equal(own.who, 'человек дела', 'пустое поле своё «я» не стирает');
  assert.equal(names(S).at(-1), FOCUS.name);
  assert.equal(D.findItem(S, 'own').addedAt, '2026-10-20');
  assert.equal(D.findItem(S, 'box-1'), undefined);
});

test('ещё рано: день не наступил или сегодня закрыто — ждёт; одиннадцатый — full; битый — bad', () => {
  const S = baoSeed('2026-10-15', ids());
  assert.equal(D.takeInbox(S, item({ start: '2026-10-22' }), TODAY), '');
  S.days[TODAY] = { plan: D.activeIds(S), done: D.activeIds(S) };
  assert.equal(D.takeInbox(S, item(), TODAY), '');
  assert.equal(D.status(S, TODAY, TODAY), 'closed');
  assert.equal(D.takeInbox(S, item({ id: 'w', name: 'Бассейн', kind: 'weekly', perWeek: 2 }), TODAY), 'added', 'счётчик закрытому дню не мешает');
  assert.equal(S.weekly.at(-1).perWeek, 2);
  S.days[TODAY].done = [];
  while (D.activeItems(S).length < D.MAX_DAILY) D.addItem(S, { name: 'п' + S.items.length }, false, TODAY);
  assert.equal(D.takeInbox(S, item(), TODAY), 'full');
  assert.equal(D.takeInbox(S, item({ name: ' ' }), TODAY), 'bad');
  assert.equal(D.takeInbox(S, item({ id: '__proto__' }), TODAY), 'bad');
  assert.equal(D.takeInbox(S, null, TODAY), 'bad');
});

test('значки и цвета в supabase/inbox.sql — те же, что в приложении', () => {
  const arr = name => [...SQL.match(new RegExp(`${name}\\s+constant text\\[\\] := array\\[([^\\]]+)\\]`))[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
  assert.deepEqual(arr('c_icons'), ICON_IDS);
  assert.deepEqual(arr('c_colors'), D.COLORS);
});

// ---------- приложение целиком

const open = new Set();
afterEach(() => { for (const w of open) w.close(); open.clear(); });

async function start(server) {
  const errors = [], vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e));
  vc.on('error', e => errors.push(e));
  const win = new JSDOM(HTML, { url: 'https://xbaox.github.io/minimum/', pretendToBeVisual: true, virtualConsole: vc }).window;
  open.add(win);
  const S = baoSeed('2026-10-15', ids());
  S.ui = { welcomeSeen: true, news: 'v66', lastExport: TODAY };
  win.localStorage.setItem('minimum.v2', JSON.stringify(S));
  const app = await boot({ win, now: () => new Date(2026, 9, 21, 18, 0), idb: new IDBFactory(), cloud: { url: server.url, key: server.key, fetch: server.fetch } });
  return { win, app, errors, sync: async () => { await app.cloud.sync({ force: true }); await wait(); }, text: sel => win.document.querySelector(sel)?.textContent.replace(/ /g, ' ') || '' };
}
async function owner() {
  const server = fakeSupabase();
  const a = await start(server);
  // Флаг до первого вопроса о дневнике: включаем профиль, который создаст join.
  const push = server.profiles.push.bind(server.profiles);
  server.profiles.push = p => push(Object.assign(p, { daily: true }));
  await a.app.cloud.join('Бао');
  await wait();
  return { ...a, server, p: server.profiles[0] };
}

test('телефон забирает пункт сам: строка на «Сегодня», подсказка, ответ серверу, название в дневнике', async () => {
  const a = await owner();
  const x = a.server.addItem(a.p, { ...FOCUS, after: names(a.app.state)[1] }, TODAY);
  await a.sync();
  assert.equal(names(a.app.state)[2], FOCUS.name);
  assert.match(a.text('.screen'), /Одно дело без телефона/);
  assert.match(a.text('.bars'), /Claude добавил «Одно дело без телефона»/);
  assert.equal(x.result, 'added');
  const saved = JSON.parse(a.win.localStorage.getItem('minimum.v2'));
  assert.ok(saved.items.some(i => i.id === x.id), 'записан на телефон до ответа серверу');
  await a.sync();
  assert.ok(a.server.days.get(`${a.p.id}|${TODAY}`).items.some(i => i.name === FOCUS.name));
  assert.equal(names(a.app.state).filter(n => n === FOCUS.name).length, 1);
  assert.deepEqual(a.errors.map(String), []);
});

test('shared: false — друзья видят «Личный пункт» с первого же снимка', async () => {
  const a = await owner();
  a.server.addItem(a.p, { ...FOCUS, shared: false }, TODAY);
  await a.sync();
  await a.sync();
  assert.equal(names(a.app.state).at(-1), FOCUS.name);
  for (const c of a.server.calls) assert.doesNotMatch(JSON.stringify(c.body.p_snapshot || {}), /Одно дело/);
  assert.match(JSON.stringify(a.p.snapshot), /Личный пункт/);
});

test('открыт лист — пункт ждёт, закрыли — приходит', async () => {
  const a = await owner();
  const x = a.server.addItem(a.p, FOCUS, TODAY);
  [...a.win.document.querySelectorAll('.tab')].find(t => /Настройки/.test(t.textContent)).click();
  [...a.win.document.querySelectorAll('button')].find(b => /Добавить пункт/.test(b.textContent)).click();
  assert.ok(a.win.document.querySelector('.sheet'));
  await a.sync();
  assert.equal(x.result, null);
  [...a.win.document.querySelectorAll('.sheet button')].find(b => b.textContent === 'Отмена').click();
  await wait(500);
  await a.sync();
  assert.equal(x.result, 'added');
});

test('не владелец ящик не спрашивает; ящика на сервере нет (404) — друзья работают', async () => {
  const server = fakeSupabase();
  const a = await start(server);
  await a.app.cloud.join('Саша');
  await a.sync();
  assert.equal(server.calls.filter(c => c.fn === 'minimum_inbox').length, 0);
  const real = server.fetch;
  server.fetch = (u, init) => (u.endsWith('minimum_inbox') ? Promise.resolve({ ok: false, status: 404, text: async () => '{}' }) : real(u, init));
  const push = server.profiles.push.bind(server.profiles);
  const b = await start(server);
  server.profiles.push = p => push(Object.assign(p, { daily: true }));
  await b.app.cloud.join('Бао');
  await b.sync();
  assert.equal(b.app.cloud.daily, 'on');
  assert.equal(b.app.cloud.status, 'ok');
});
