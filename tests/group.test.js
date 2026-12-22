process.env.TZ = 'America/Toronto';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';
import { IDBFactory } from 'fake-indexeddb';
import { boot } from '../app.js';
import { addDays, range, activeIds, activeItems, addItem, archiveItem, logicalDate } from '../domain.js';
import { fakeSupabase } from './fake-supabase.js';
import { baoSeed } from './fixtures.js';
import { shareOf, itemKey, HIDDEN_NAME } from '../share.js';

// «Новое у друзей», группа, «вместе» и «дать пять» (v64) в jsdom: друзья уже включены, снимки — на двойнике сервера.
const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const WED = new Date(2026, 9, 21, 18, 0); // среда 21 октября, вечер
const TODAY = '2026-10-21';
const sp = s => s.replace(/\u00a0/g, ' ');
// Короткими шагами, а не одним таймером: на занятой машине (CI) между шагами успевает вся цепочка «вошёл → отправил → получил».
const wait = async (ms = 30) => { for (let i = 0; i < ms; i += 5) await new Promise(r => setTimeout(r, 5)); };

const open = new Set();
afterEach(() => {
  for (const w of open) w.close();
  open.clear();
});

// Человек: пункты БАО за back дней, закрыты — closed(дата), сегодня отмечено done; more — новые привычки сегодня.
let seq = 0;
function life({ today = TODAY, back = 10, closed = () => false, done = 0, more = [] } = {}) {
  const S = baoSeed(addDays(today, -back), () => `x${++seq}-0000`);
  S.ui = { ...S.ui, welcomeSeen: true, news: 'v64', lastExport: today, theme: 'none' };
  const base = activeIds(S);
  for (const d of range(S.createdAt, addDays(today, -1))) S.days[d] = { plan: base.slice(), done: closed(d) ? base.slice() : [] };
  for (const m of more) addItem(S, { icon: 'drop', note: '', color: 'blue', beforeBed: null, perWeek: 3, who: '', ...m }, !!m.weekly, m.on || today);
  const plan = activeIds(S);
  S.days[today] = { plan, done: plan.slice(0, done === 'all' ? plan.length : done) };
  return S;
}
const snap = (S, o = {}) => shareOf(S, o.day || TODAY, { tz: 'America/Toronto', hidden: o.hidden || [] });

// Сервер с людьми: { имя: состояние, готовый снимок или null }; group — кто в группе (первый ведёт), friends — с кем
// Бао дружит; и то и другое — с 1 октября.
function world(people, { me = life(), group = [], friends = [], now = () => WED } = {}) {
  const server = fakeSupabase({ now });
  const day = logicalDate(now());
  const P = { Бао: server.addProfile({ name: 'Бао', snapshot: snap(me, { day }) }) };
  for (const [name, S] of Object.entries(people)) P[name] = server.addProfile({ name, snapshot: S && (S.meta ? S : snap(S, { day })) });
  const old = new Date(2026, 9, 1, 12).toISOString();
  if (group.length) server.gather('Наши', group.map(n => P[n]), old);
  for (const n of friends) {
    server.befriend(P.Бао, P[n]);
    server.links.at(-1).acceptedAt = old;
  }
  return { server, P, me };
}

async function start(w, { when = WED, storage, idb = new IDBFactory(), motion = false } = {}) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Not implemented: navigation/.test(e.message)) errors.push(e); });
  vc.on('error', e => errors.push(e));
  const dom = new JSDOM(HTML, { url: 'https://xbaox.github.io/minimum/', pretendToBeVisual: true, virtualConsole: vc });
  const win = dom.window;
  open.add(win);
  const p = w.P.Бао;
  const init = storage || {
    'minimum.v2': JSON.stringify(w.me),
    'minimum.cloud': JSON.stringify({ v: 1, secret: p.secret, id: p.id, code: p.code, name: p.name, hidden: [], sections: [], sleep: true, onepct: true, sent: '' }),
  };
  for (const [k, v] of Object.entries(init)) win.localStorage.setItem(k, v);
  const log = [];
  if (motion) {
    win.Element.prototype.animate = function (frames, opts) {
      const a = { el: this, frames, opts, finished: Promise.resolve(), cancel() {}, pause() {}, play() {} };
      log.push(a);
      return a;
    };
  }
  const t = { now: when }, net = { slow: 0 }; // slow — ответ сервера не раньше: видно, что на экране до него
  const fetch = async (u, init) => {
    if (net.slow) await wait(net.slow);
    return w.server.fetch(u, init);
  };
  const app = await boot({ win, now: () => t.now, idb, cloud: { url: w.server.url, key: w.server.key, fetch } });
  await app.cloudReady;
  await wait(60);
  const doc = win.document;
  const all = sel => [...doc.querySelectorAll(sel)];
  const q = sel => doc.querySelector(sel);
  const say = sel => sp(q(sel)?.textContent || '');
  const find = (text, sel = 'button') => {
    const el = all(sel).find(e => sp(e.textContent).includes(text));
    assert.ok(el, 'не найдено: ' + text);
    return el;
  };
  const click = (text, sel) => find(text, sel).click();
  const type = (el, value) => { el.value = value; el.dispatchEvent(new win.Event('input', { bubbles: true })); };
  const visibility = async state => {
    Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => state });
    doc.dispatchEvent(new win.Event('visibilitychange'));
    await wait(60);
  };
  const dump = () => Object.fromEntries(Array.from({ length: win.localStorage.length }, (_, i) => win.localStorage.key(i)).map(k => [k, win.localStorage.getItem(k)]));
  const sync = async () => { app.cloud.sync({ force: true }); await wait(60); };
  const done = () => {
    assert.doesNotMatch(doc.getElementById('app').textContent, /null|undefined|NaN/);
    assert.deepEqual(errors.map(String), []);
    win.close();
    open.delete(win);
  };
  return {
    win, doc, app, t, net, idb, log, all, q, say, find, click, type, visibility, dump, sync, done,
    tab: async name => { click(name, '.tab'); await wait(); },
    text: () => say('.screen'), sheet: () => say('.sheet'), alert: () => say('.alert'), bars: () => say('.bars'),
    yes: label => all('.alert button').find(b => b.textContent === label).click(),
    row: name => all('.group[aria-label="Минимум"] .row, .list-min .row, .screen .row').find(r => sp(r.querySelector('.name')?.textContent || '') === name),
  };
}
const card = a => a.q('.fresh');
const cold = { name: 'Холодный душ', note: 'после зарядки, 30 секунд' };

// ---------- новая привычка — у всех на «Сегодня»

test('новая привычка друга — карточкой на «Сегодня»: кто, что и после чего; «Взять себе» → черновик → своя, карточка закрыта', async () => {
  const w = world({ Саша: life({ more: [cold] }) }, { friends: ['Саша'] });
  const a = await start(w);
  assert.match(sp(card(a).textContent), /СашаСашановая привычка · сегодня|ССашановая привычка · сегодня/);
  assert.equal(a.say('.fresh-name'), 'Холодный душ');
  assert.equal(a.say('.fresh-note'), 'после зарядки, 30 секунд');
  assert.equal(a.q('.fresh-more'), null, 'карточка одна');
  a.click('Взять себе', '.fresh-btn');
  assert.match(a.sheet(), /Новый пункт.*Саша делится привычкой — поправь под себя/);
  assert.equal(a.q('.sheet input[name="what"]').value, 'Холодный душ');
  a.type(a.q('.sheet input[name="what"]'), 'Холодный душ утром');
  a.click('Готово', '.sheet-act');
  await wait(40);
  const it = activeItems(a.app.state).at(-1);
  assert.deepEqual([it.name, it.note, it.color, it.icon, it.addedAt], ['Холодный душ утром', 'после зарядки, 30 секунд', 'blue', 'drop', TODAY]);
  assert.match(a.bars(), /«Холодный душ утром» — теперь вместе/);
  assert.equal(card(a), null);
  // и после перезапуска не вернётся
  const b = await start(w, { storage: a.dump(), idb: a.idb });
  assert.equal(card(b), null);
  b.done();
  a.done();
});

test('карточка — и у друзей, и у группы; закрыл крестиком — следующая; стопка говорит, сколько ещё', async () => {
  const w = world({ Саша: life({ more: [cold, { name: 'Бег', weekly: true, on: '2026-10-20' }] }), Ира: life({ more: [{ name: 'Дневник', color: 'yellow', icon: 'notebook' }] }) }, { friends: ['Саша'], group: ['Ира', 'Бао'] });
  const a = await start(w);
  const seen = [];
  for (let i = 0; i < 3; i++) {
    seen.push([a.say('.fresh .name'), a.say('.fresh-name'), a.say('.fresh-more')]);
    a.q('.fresh-x').click();
    await wait();
  }
  assert.deepEqual(seen, [['Саша', 'Холодный душ', 'ещё 2'], ['Ира', 'Дневник', 'ещё 1'], ['Саша', 'Бег', '']], 'сегодняшние — раньше вчерашних');
  assert.equal(a.q('.fresh-stack'), null);
  a.done();
});

test('друг перебрал минимум — одна карточка на все новые привычки; «Посмотреть» — в его листе сразу с «+»', async () => {
  const more = [cold, { name: 'Растяжка', color: 'green', icon: 'pulse' }, { name: 'Дневник', color: 'yellow', icon: 'notebook', on: '2026-10-20' }];
  const w = world({ Саша: life({ more }) }, { friends: ['Саша'] });
  const a = await start(w);
  assert.equal(a.say('.fresh .note'), '3 новые привычки', 'дни разные — без дня');
  assert.equal(a.q('.fresh-more'), null, 'карточка одна');
  assert.equal(a.all('.fresh-tiles .tile').length, 3);
  assert.equal(a.say('.fresh-note'), 'Холодный душ, Растяжка и Дневник');
  a.click('Дать пять', '.fresh-btn');
  await wait(40);
  assert.equal(w.server.fives.length, 1);
  a.click('Посмотреть', '.fresh-btn');
  assert.ok(a.all('.take-row').map(r => sp(r.querySelector('.name').textContent)).includes('Растяжка'), 'строки — сразу с «+»');
  a.click('Готово', '.sheet-act');
  assert.ok(card(a), 'карточка — на месте до возвращения');
  await a.visibility('hidden');
  await a.visibility('visible');
  assert.equal(card(a), null, 'и не по одной');
  assert.equal(a.app.cloud.seen.length, 3);
  a.done();
});

test('скрытый пункт друга и привычка до знакомства карточкой не приходят; свой новый пункт предупреждает, что его увидят', async () => {
  const S = life({ more: [cold] });
  const secret = S.items.at(-1).id;
  const w = world({ Саша: snap(S, { hidden: [secret] }) }, { friends: ['Саша'] });
  const a = await start(w);
  assert.equal(card(a), null);
  assert.doesNotMatch(a.text(), /Холодный душ/);
  await a.tab('Настройки');
  a.click('Добавить пункт', '.plus-row');
  assert.match(a.sheet(), /Видно друзьямновая привычка появится у них на «Сегодня»/);
  a.type(a.q('.sheet input[name="what"]'), 'Гитара');
  a.click('Готово', '.sheet-act');
  await wait(40);
  assert.match(a.bars(), /«Гитара» — друзья увидят на «Сегодня»/);
  // скрытый сразу — без обещания
  a.click('Добавить пункт', '.plus-row');
  a.type(a.q('.sheet input[name="what"]'), 'Личное');
  a.find('Видно друзьям', '.sheet .switch-row').click();
  assert.match(a.sheet(), new RegExp(`друзья видят «${HIDDEN_NAME}»`));
  a.click('Готово', '.sheet-act');
  await wait(40);
  assert.doesNotMatch(a.bars(), /Личное/);
  a.done();
});

test('«Взять себе»: такая уже была и убрана — вернётся своя, с историей; одиннадцатый пункт — переспросит', async () => {
  const me = life({ more: [{ name: 'холодный душ!', on: '2026-10-12' }] });
  const old = me.items.at(-1);
  archiveItem(me, old.id, '2026-10-15');
  const w = world({ Саша: life({ more: [cold] }) }, { me, friends: ['Саша'] });
  const a = await start(w);
  a.click('Взять себе', '.fresh-btn');
  assert.match(a.alert(), /Вернуть «холодный душ!»\?Такой пункт у тебя уже был — вернётся со своей историей/);
  a.yes('Вернуть');
  await wait(40);
  assert.equal(a.app.state.items.filter(i => /душ!/i.test(i.name)).length, 1, 'не копия');
  assert.equal(a.app.state.items.find(i => i.id === old.id).archivedAt, null);
  assert.equal(card(a), null);
  a.done();

  const full = life({ more: [{ name: 'Девятый' }, { name: 'Десятый' }] });
  const b = await start(world({ Саша: life({ more: [cold] }) }, { me: full, friends: ['Саша'] }));
  assert.equal(activeItems(b.app.state).length, 10);
  b.click('Взять себе', '.fresh-btn');
  assert.match(b.alert(), /Минимум должен выполняться в худший день/);
  b.yes('Отмена');
  assert.equal(b.q('.sheet'), null);
  assert.ok(card(b), 'карточка осталась');
  b.done();
});

test('такая привычка уже есть — «Уже вместе»; у одинаковых в минимуме видно, кто сегодня сделал', async () => {
  const me = life({ more: [{ name: 'холодный душ', on: '2026-10-15' }] });
  const w = world({ Саша: life({ done: 'all', more: [cold] }), Ира: life({ done: 1 }), Лёва: null }, { me, friends: ['Саша', 'Ира', 'Лёва'] });
  const a = await start(w);
  assert.match(sp(card(a).textContent), /новая привычка — как у тебя · сегодня/);
  assert.ok(a.find('Уже вместе', '.fresh-btn'));
  assert.equal(a.all('.fresh-btn').some(b => b.textContent === 'Взять себе'), false);
  const tog = name => a.row(name).querySelector('.tog');
  assert.equal(sp(tog('холодный душ').getAttribute('aria-label')), 'вместе: Саша — сделано');
  assert.equal(sp(tog('Шторы + умыться').getAttribute('aria-label')), 'вместе: Саша — сделано, Ира — сделано');
  assert.equal(sp(tog('Спорт').getAttribute('aria-label')), 'вместе: Саша — сделано, Ира');
  assert.deepEqual([...tog('Спорт').querySelectorAll('.avatar')].map(x => x.classList.contains('wait')), [false, true], 'ещё не отметил — серым');
  assert.equal(sp(tog('Тренировка').getAttribute('aria-label')), 'вместе: Саша, Ира', 'и у недельного счётчика');
  a.done();
});

// ---------- «дать пять»

test('«Дать пять» за новую привычку: видно сразу, уходит с её ключом; карточка остаётся до возвращения в приложение', async () => {
  const S = life({ more: [cold] });
  const w = world({ Саша: S }, { friends: ['Саша'] });
  const a = await start(w);
  const btn = () => a.q('.fresh-btn.five');
  assert.equal(btn().getAttribute('aria-pressed'), 'false');
  a.net.slow = 40;
  btn().click();
  await wait(15);
  assert.equal(w.server.fives.length, 0, 'сервер ещё не ответил');
  assert.equal(btn().getAttribute('aria-pressed'), 'true');
  assert.equal(sp(btn().textContent), 'Пять!');
  await wait(60);
  a.net.slow = 0;
  assert.deepEqual(w.server.fives.map(f => [f.from, f.to, f.item]), [[w.P.Бао.id, w.P.Саша.id, itemKey(S.items.at(-1).id)]]);
  btn().click();
  await wait(40);
  assert.equal(w.server.fives.length, 1, 'второй раз — ничего');
  assert.ok(card(a), 'можно ещё «Взять себе»');
  await a.visibility('hidden');
  await a.visibility('visible');
  assert.equal(card(a), null);
  a.done();
});

test('«Дать пять» за закрытый день: ладонь в строке друга и под его героем; нет сети — отметка снята, причина сказана', async () => {
  const w = world({ Саша: life({ done: 'all' }), Ира: life({ done: 3 }) }, { friends: ['Саша', 'Ира'] });
  const a = await start(w);
  await a.tab('Друзья');
  const palms = a.all('.list-friends .five-btn');
  assert.deepEqual(palms.map(b => b.getAttribute('aria-label')), ['Дать пять: Саша, за закрытый день'], 'ладонь — только у закрытого дня');
  w.server.mode = 'offline';
  a.net.slow = 40;
  palms[0].click();
  await wait(15);
  assert.equal(a.q('.five-btn').getAttribute('aria-pressed'), 'true');
  await wait(60);
  a.net.slow = 0;
  assert.equal(a.q('.five-btn').getAttribute('aria-pressed'), 'false');
  assert.match(a.bars(), /Нет связи/);
  w.server.mode = 'up';
  a.find('Саша', '.fr-open').click();
  assert.match(a.sheet(), /Дать пять за закрытый день/);
  a.find('Дать пять', '.sheet .row-five').click();
  await wait(40);
  assert.match(a.sheet(), /Пять за сегодня — есть/);
  assert.deepEqual(w.server.fives.map(f => [f.to, f.item]), [[w.P.Саша.id, '']]);
  assert.equal(a.q('.five-btn').getAttribute('aria-pressed'), 'true', 'и в строке');
  a.done();
});

test('«Пять!» от друзей — одной карточкой: кто и за что; «Дать в ответ» — всем, кому ещё не давали; второй раз не показывается', async () => {
  const me = life({ done: 'all', more: [{ name: 'Дневник', on: TODAY }] });
  const w = world({ Саша: life(), Ира: life() }, { me, friends: ['Саша', 'Ира'] });
  const key = itemKey(me.items.at(-1).id);
  const at = h => new Date(2026, 9, 21, h).toISOString();
  w.server.fives.push({ from: w.P.Саша.id, to: w.P.Бао.id, item: key, at: at(15) }, { from: w.P.Ира.id, to: w.P.Бао.id, item: '', at: at(16) });
  const a = await start(w);
  assert.match(sp(card(a).textContent), /Ира и Сашадают пятьПять!за привычку «Дневник» и закрытый день/);
  a.click('Дать в ответ', '.fresh-btn');
  await wait(60);
  assert.deepEqual(w.server.fives.slice(2).map(f => [f.from, f.to, f.item]), [[w.P.Бао.id, w.P.Ира.id, ''], [w.P.Бао.id, w.P.Саша.id, '']]);
  assert.match(a.bars(), /Пять — в ответ/);
  assert.equal(card(a), null);
  const b = await start(w, { storage: a.dump(), idb: a.idb });
  assert.equal(card(b), null, 'показанные «пять» телефон помнит');
  // пришла новая — снова карточка, только про неё
  w.server.fives.push({ from: w.P.Саша.id, to: w.P.Бао.id, item: '', at: at(17) });
  await b.sync();
  assert.match(sp(card(b).textContent), /Сашадаёт пятьПять!за закрытый день/);
  assert.equal(b.all('.fresh-btn').length, 0, 'в ответ сегодня уже дано');
  b.done();
  a.done();
});

// ---------- группа

test('группы нет: «Закрывайте дни вместе» → создать → код крупно → свои входят по коду', async () => {
  const w = world({ Ира: life({ done: 'all' }) });
  const a = await start(w);
  await a.tab('Друзья');
  assert.match(a.text(), /ГруппаЗакрывайте дни вместе/);
  a.click('Создать группу', '.btn-primary');
  assert.equal(a.q('#sheet-done').disabled, true, 'без названия — нельзя');
  assert.match(a.sheet(), /Все в группе видят прогресс друг друга/, 'что увидят — сказано до входа');
  a.click('Семья', '.chip');
  assert.equal(a.q('.sheet input[name="group-name"]').value, 'Семья');
  a.q('#sheet-done').click();
  await wait(80);
  assert.equal(a.q('.sheet'), null);
  assert.match(a.bars(), /Группа готова — скинь своим код/);
  const code = w.server.groups[0].code;
  assert.match(a.text(), new RegExp(`СемьяНастроитьОсталось позвать своих${code}`));
  w.server.enter(w.server.groups[0], w.P.Ира, new Date(+WED + 60e3).toISOString());
  await a.sync();
  assert.equal(a.all('.g-hero .g-arc').length, 2, 'дуга на человека');
  assert.match(a.text(), /День закрыли/);
  await a.tab('Сегодня');
  assert.match(sp(card(a).textContent), /Иратеперь в группеСемьяминимум — 8 пунктов/);
  a.click('Посмотреть', '.fresh-btn');
  assert.match(a.sheet(), /вместе в группе с 21 октября/);
  assert.doesNotMatch(a.sheet(), /Удалить из друзей/, 'не друг — удалять нечего');
  a.done();
});

test('войти по коду группы — в том же поле, что код друга: сначала — кто в ней; полная и чужая — понятный отказ', async () => {
  const w = world({ Ира: life({ done: 'all' }), Лёва: null });
  const g = w.server.gather('Зал', [w.P.Ира, w.P.Лёва]);
  const full = w.server.gather('Полная', Array.from({ length: 8 }, (_, i) => w.server.addProfile({ name: `П${i}` })));
  const a = await start(w);
  await a.tab('Друзья');
  const enter = async code => {
    a.type(a.q('#add-code'), code);
    assert.equal(a.q('#sheet-done').textContent, 'Дальше');
    a.q('#sheet-done').click();
    await wait(50);
  };
  a.click('У меня есть код', '.link');
  await enter(full.code);
  assert.match(a.sheet(), /В группе уже 8 человек — больше нельзя/);
  await enter('ZZZZZZ');
  assert.match(a.sheet(), /Такой группы нет — проверь буквы и цифры/);
  await enter(g.code.toLowerCase());
  assert.match(a.alert(), /Войти в группу «Зал»\?В ней Ира и Лёва\. Все в группе видят прогресс друг друга/);
  assert.equal(w.server.members.some(m => m.profile === w.P.Бао.id), false, 'до «Войти» — не в группе');
  a.yes('Войти');
  await wait(100);
  assert.equal(a.q('.sheet'), null);
  assert.match(a.bars(), /Вы вместе — группа «Зал»/);
  assert.deepEqual(a.all('.g-face').map(f => f.classList.contains('on')), [true, false, false]);
  assert.match(a.text(), /Лёваещё нет данных/);
  a.done();
});

test('общее кольцо: дуга — минимум человека; свой день закрыл последним — праздник крупнее и «День закрыт у всей группы»', async () => {
  const me = life({ done: 7 });
  const w = world({ Саша: life({ done: 'all' }), Ира: life({ done: 4 }) }, { me, group: ['Саша', 'Бао', 'Ира'] });
  const a = await start(w, { motion: true });
  await a.tab('Друзья');
  assert.equal(sp(a.q('.g-rings').getAttribute('aria-label')), 'Сегодня день закрыли 1 из 3');
  const len = a.all('.g-hero .g-arc').map(c => { const [dash] = c.style.strokeDasharray.match(/[\d.]+/); return 1 - parseFloat(c.style.strokeDashoffset) / parseFloat(dash); });
  assert.deepEqual(len.map(x => Math.round(x * 8)), [8, 7, 4], 'восьмые доли — по порядку входа');
  assert.equal(a.q('.g-hero.closed'), null);
  // Ира закрыла — остался мой
  w.P.Ира.snapshot = snap(life({ done: 'all' }));
  await a.sync();
  await a.tab('Сегодня');
  a.log.length = 0;
  a.row('Телефон на кухню').click();
  await wait();
  assert.match(a.bars(), /День закрыт у всей группы/);
  await a.tab('Друзья');
  assert.ok(a.q('.g-hero.closed'));
  assert.match(sp(a.q('.g-title').textContent), /День закрыт у всех/);
  assert.equal(a.all('.list-friends .five-btn').length, 2, 'и можно дать пять каждому');
  a.done();
});

test('картина недели: ряд — человек, плитка — закрытый день; в понедельник — прошлая целиком, со вторника — другая', async () => {
  const closed = d => d !== '2026-10-20';
  const w = world({ Саша: life({ closed: () => true, done: 'all' }) }, { me: life({ closed }), group: ['Саша', 'Бао'] });
  const a = await start(w);
  await a.tab('Друзья');
  const rows = x => { const c = x.all('.pic-card .pic-c').map(e => e.className.replace('pic-c ', '')); return [c.slice(0, 7), c.slice(7)]; };
  assert.deepEqual(rows(a), [
    ['closed', 'closed', 'closed', 'future', 'future', 'future', 'future'], ['closed', 'none', 'pending', 'future', 'future', 'future', 'future'],
  ]);
  assert.match(a.text(), /Картина неделиещё 5 дней/i);
  assert.match(a.say('.pic-card .stats'), /4 из 14кусочков1день все вместе\d+прошлая неделя/);
  assert.match(sp(a.q('.pic-box').getAttribute('aria-label')), /^Картина недели «Зонтики под дождём»: открыто 4 из 14\. Саша — 3 дня, Бао — 1 день/);
  assert.match(a.text(), /«Зонтики под дождём»\. Закрытый день открывает свой кусочек/);
  assert.match(a.q('.pic-box').className, /\bpair\b/, 'вдвоём плитки выше — картина входит целиком');
  const paths = a.all('.pic-bg path');
  assert.ok(paths.length > 20 && paths.every(p => /^(fill|fill:none;stroke):var\(--p-[a-z]+\)/.test(p.getAttribute('style'))), 'слои картины — красками из токенов');
  assert.match(a.q('.pic-bg').getAttribute('style'), /^background:var\(--pic-storm\)$/);
  const scene = a.q('.pic').className;
  a.done();
  // понедельник 26-го: вся прошлая неделя, у обоих закрыта
  const at = d => new Date(2026, 9, d, 12, 0);
  const next = (d, day) => world({ Саша: life({ today: day, closed: () => true }) }, { me: life({ today: day, closed: () => true }), group: ['Саша', 'Бао'], now: () => at(d) });
  const b = await start(next(26, '2026-10-26'), { when: at(26) });
  await b.tab('Друзья');
  assert.equal(b.q('.pic').className, scene, 'та же картина, что собирали всю неделю');
  assert.match(b.text(), /19–25 октября/);
  assert.match(b.say('.pic-card .stats'), /14 из 14кусочков7дней все вместе/);
  assert.match(b.text(), /Новая картина — завтра/);
  b.done();
  const c = await start(next(27, '2026-10-27'), { when: at(27) });
  await c.tab('Друзья');
  assert.notEqual(c.q('.pic').className, scene);
  assert.match(sp(c.text()), /«Тыквы и полная луна» — к Хэллоуину\. Закрытый день/);
  assert.match(c.text(), /ещё 6 дней/);
  c.done();
});

test('лист группы: ведущий переименовывает и убирает (код меняется), остальные — только выходят', async () => {
  const w = world({ Саша: life(), Ира: life() }, { group: ['Бао', 'Саша', 'Ира'] });
  const a = await start(w);
  await a.tab('Друзья');
  a.click('Настроить', '.link');
  assert.match(a.sheet(), /3 из 8 человек.*Код группы.*Баоэто ты · ведёт группу/);
  a.type(a.q('.sheet input[name="group-name"]'), 'Банда');
  a.q('#sheet-done').click();
  await wait(60);
  assert.equal(w.server.groups[0].name, 'Банда');
  assert.match(a.text(), /БандаНастроить/);
  a.click('Настроить', '.link');
  const code = w.server.groups[0].code;
  a.doc.querySelector('[aria-label="Убрать из группы: Ира"]').click();
  assert.match(a.alert(), /Ира и группа перестанут видеть прогресс друг друга. Код группы сменится/);
  a.yes('Убрать');
  await wait(60);
  assert.notEqual(w.server.groups[0].code, code);
  assert.doesNotMatch(a.sheet(), /Ира/);
  assert.match(a.sheet(), new RegExp(w.server.groups[0].code));
  a.click('Выйти из группы', '.sheet button');
  assert.match(a.alert(), /Выйти из группы «Банда»\?/);
  a.yes('Выйти');
  await wait(100);
  assert.equal(w.server.groups[0].owner, w.P.Саша.id, 'группу ведёт следующий');
  assert.match(a.text(), /Закрывайте дни вместе/);
  a.done();

  const b = await start(world({ Саша: life() }, { group: ['Саша', 'Бао'] }));
  await b.tab('Друзья');
  b.click('Настроить', '.link');
  assert.equal(b.q('.sheet input[name="group-name"]'), null, 'не ведёт — не правит');
  assert.equal(b.all('.sheet .restore').length, 0);
  assert.match(b.sheet(), /Сашаведёт группу/);
  b.done();
});

test('друг и участник — один раз: в группе; остальные — «Ещё друзья»; в гонке — все; из друзей, но не из группы — сказано', async () => {
  const w = world({ Саша: life(), Ира: life(), Дима: life() }, { group: ['Саша', 'Бао', 'Ира'], friends: ['Саша', 'Дима'] });
  const a = await start(w);
  assert.deepEqual(a.all('.race .race-row .name').map(e => sp(e.textContent)).sort(), ['Дима', 'Ира', 'Саша', 'Ты']);
  await a.tab('Друзья');
  const lists = a.all('.list-friends').map(l => [...l.querySelectorAll('.friend .name, .plus-row .name')].map(e => sp(e.textContent)));
  assert.deepEqual(lists, [['Саша', 'Бао', 'Ира', 'Позвать в группу'], ['Дима', 'Добавить друга']]);
  assert.match(a.text(), /Ещё друзья/);
  a.find('Саша', '.friend').click();
  a.click('Удалить из друзей', '.sheet button');
  assert.match(a.alert(), /Вы останетесь в одной группе/);
  a.done();
});

test('лист друга: «Взять себе» — «+» у того, чего нет, «есть» — у общего; скрытое — замком', async () => {
  const S = life({ more: [cold, { name: 'Тайное' }] });
  const w = world({ Саша: snap(S, { hidden: [S.items.at(-1).id] }) }, { friends: ['Саша'] });
  const a = await start(w);
  await a.tab('Друзья');
  a.find('Саша', '.friend').click();
  assert.equal(a.all('.sheet .take-row').length, 0);
  a.click('Взять себе', '.sheet .link');
  assert.deepEqual(a.all('.sheet .take-row').map(r => r.getAttribute('aria-label')), ['Взять себе: Холодный душ']);
  assert.match(a.sheet(), /Шторы \+ умытьсясразу как встал/);
  assert.equal(a.all('.sheet .row .value').filter(v => v.textContent === 'есть').length, 9, 'восемь пунктов и счётчик — общие');
  assert.ok(!a.all('.sheet .take-row').some(r => r.textContent.includes(HIDDEN_NAME)));
  a.q('.sheet .take-row').click();
  assert.equal(a.q('.sheet input[name="what"]').value, 'Холодный душ');
  a.click('Готово', '.sheet-act');
  await wait(40);
  assert.equal(activeItems(a.app.state).at(-1).name, 'Холодный душ');
  await a.tab('Сегодня');
  assert.match(sp(card(a).textContent), /как у тебя/);
  a.done();
});

test('сервер до миграции v64: ни группы, ни «пяти» — а карточка новой привычки и «вместе» работают', async () => {
  const w = world({ Саша: life({ done: 'all', more: [cold] }) }, { friends: ['Саша'] });
  w.server.groupsOn = false;
  const a = await start(w);
  assert.equal(a.say('.fresh-name'), 'Холодный душ');
  assert.equal(a.q('.fresh-btn.five'), null);
  assert.ok(a.q('.tog'));
  await a.tab('Друзья');
  assert.doesNotMatch(a.text(), /[Гг]рупп/);
  assert.equal(a.q('.five-btn'), null);
  a.click('Добавить друга', '.plus-row');
  a.type(a.q('#add-code'), 'ABC234');
  assert.equal(a.q('#sheet-done').disabled, true, 'шесть знаков — не код друга');
  a.done();
});

test('движение: карточка всплывает и искрит один раз, плитки картины открываются волной', async () => {
  const w = world({ Саша: life({ closed: () => true, done: 'all', more: [cold] }) }, { me: life({ closed: () => true }), group: ['Саша', 'Бао'] });
  const a = await start(w, { motion: true });
  const tile = a.log.filter(x => x.el.matches?.('.fresh-tile'));
  assert.equal(tile.length, 1);
  a.log.length = 0;
  a.row('Спорт').click();
  await wait();
  assert.equal(a.log.filter(x => x.el.matches?.('.fresh, .fresh-tile')).length, 0, 'перерисовка карточку не дёргает');
  await a.tab('Друзья');
  const open = a.log.filter(x => x.el.matches?.('.pic-c.closed > i'));
  assert.equal(open.length, 5, 'три дня Саши и два моих');
  assert.ok(open.every(x => Object.keys(x.frames[0]).every(k => ['opacity', 'transform'].includes(k))));
  a.done();
});
