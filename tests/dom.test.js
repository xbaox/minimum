process.env.TZ = 'America/Toronto';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';
import { IDBFactory } from 'fake-indexeddb';
import { boot } from '../app.js';
import { normalize, seed, addDays, range, activeIds, logicalDate, addSection } from '../domain.js';
import { fakeSupabase } from './fake-supabase.js';
import { baoSeed } from './fixtures.js';

const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const WED = new Date(2026, 8, 30, 9, 0); // среда 30 сентября, утро
const sp = s => s.replace(/ /g, ' '); // неразрывные пробелы → обычные для сравнения
const wait = ms => new Promise(r => setTimeout(r, ms));

// Окна закрываются и после упавшего теста — иначе таймеры приложения держат процесс.
const open = new Set();
afterEach(() => {
  for (const w of open) w.close();
  open.clear();
});

// Состояние с историей: посев за back дней до today, closed — дни, где отмечено всё.
function stateWith(today, back, { closed = [], ui = { welcomeSeen: true, news: 'v53', lastExport: '' }, edit } = {}) {
  let n = 0;
  const S = baoSeed(addDays(today, -back), () => 'i' + ++n);
  Object.assign(S.ui, ui);
  const ids = activeIds(S);
  for (const d of range(S.createdAt, addDays(today, -1))) S.days[d] = { plan: ids.slice(), done: closed.includes(d) ? ids.slice() : [] };
  edit?.(S, ids);
  return { 'minimum.v2': JSON.stringify(S) };
}

// Новый телефон с пунктами БАО (прежний шаблон): на них написаны тесты отметок, героя, Прогресса и Настроек.
// Сам шаблон нового телефона (базовый) проверяет тест первого старта.
const fresh = () => stateWith('2026-09-30', 0, { ui: { welcomeSeen: false, news: '', lastExport: '' } });

// Без storage — новый телефон, уже прошедший первую настройку с шаблоном (как посев до v58): на нём написаны
// тесты отметок, ночи, итогов и листов. Саму первую настройку проверяет setup.test.js.
const planted = when => {
  const S = seed(logicalDate(when));
  S.ui.setup = false;
  return { 'minimum.v2': JSON.stringify(S) };
};

// Подмена Web Animations: всё «доигрывает» сразу, ключевые кадры записываются.
function recordMotion(win, { hold = false } = {}) {
  const log = [];
  log.release = () => {};
  const waiting = [];
  if (hold) log.release = () => waiting.splice(0).forEach(f => f());
  win.Element.prototype.animate = function (frames, opts) {
    const a = {
      el: this, frames, opts, state: 'running',
      finished: hold ? new Promise(ok => waiting.push(ok)) : Promise.resolve(),
      cancel() { this.state = 'cancelled'; }, pause() { this.state = 'paused'; }, play() { this.state = 'running'; },
    };
    log.push(a);
    return a;
  };
  return log;
}

// cloud — сервер друзей: по умолчанию выключен (как без адреса и ключа), в тестах друзей — фейковый Supabase.
async function start(when, { storage = planted(when), idb = new IDBFactory(), motion = false, holdMotion = false, cloud = { url: '', key: '' } } = {}) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Not implemented: navigation/.test(e.message)) errors.push(e); });
  vc.on('error', e => errors.push(e));
  const dom = new JSDOM(HTML, { url: 'https://xbaox.github.io/minimum/', pretendToBeVisual: true, virtualConsole: vc });
  const win = dom.window;
  open.add(win);
  for (const [k, v] of Object.entries(storage)) win.localStorage.setItem(k, v);
  const motionLog = motion || holdMotion ? recordMotion(win, { hold: holdMotion }) : null;
  const t = { now: when };
  const app = await boot({ win, now: () => t.now, idb, cloud });
  const doc = win.document;
  const dump = () => {
    const o = {};
    for (let i = 0; i < win.localStorage.length; i++) { const k = win.localStorage.key(i); o[k] = win.localStorage.getItem(k); }
    return o;
  };
  const all = sel => [...doc.querySelectorAll(sel)];
  const find = (text, sel = 'button, label') => {
    const el = all(sel).find(e => sp(e.textContent).includes(text));
    assert.ok(el, 'не найдено: ' + text);
    return el;
  };
  const click = (text, sel) => find(text, sel).click();
  const type = (el, value) => { el.value = value; el.dispatchEvent(new win.Event('input', { bubbles: true })); };
  const rows = () => doc.querySelectorAll('.list-min > .row');
  const text = () => sp(doc.querySelector('.screen').textContent);
  const sheet = () => doc.querySelector('.sheet');
  const alertBox = () => doc.querySelector('.alert');
  const alertBtn = label => [...alertBox().querySelectorAll('button')].find(b => b.textContent === label).click();
  const ptr = (el, type) => el.dispatchEvent(new win.MouseEvent(type, { bubbles: true, button: 0 }));
  // Удержание как на iPhone: касание, 450 мс, отпускание и клик касания (detail 1) — его глотает приложение.
  const hold = async el => {
    ptr(el, 'pointerdown');
    await wait(500);
    ptr(el, 'pointerup');
    el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
  };
  const touch = (el, type, y) => {
    const ev = new win.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'touches', { value: type === 'touchend' ? [] : [{ clientY: y }] });
    el.dispatchEvent(ev);
  };
  const cell = d => all('.chain .cell').find(c => sp(c.getAttribute('aria-label') || '').includes(d));
  const done = () => { assert.deepEqual(errors.map(String), []); win.close(); open.delete(win); };
  return { win, doc, app, t, idb, dump, all, find, click, type, rows, text, sheet, alertBox, alertBtn, hold, touch, cell, done, errors, motionLog };
}

const reboot = async (prev, when = prev.t.now) => {
  const storage = prev.dump();
  prev.done();
  return start(when, { storage, idb: prev.idb });
};

test('первый старт со старыми ключами: стёрто, первая настройка с шаблоном, после неё — 5 строк и без приветствий', async () => {
  const idb = new IDBFactory();
  await new Promise(ok => { const r = idb.open('minimum', 1); r.onupgradeneeded = () => r.result.createObjectStore('x'); r.onsuccess = () => { r.result.close(); ok(); }; });
  const a = await start(WED, {
    idb,
    storage: { 'minimum:data': '{"old":1}', 'minimum:data:corrupt': 'x', 'minimum:data:wiped': '1', 'englishSummer.v2': 'соседи' },
  });
  const keys = Object.keys(a.dump()).sort();
  assert.deepEqual(keys, ['englishSummer.v2', 'minimum.v2']);
  assert.ok(!(await idb.databases()).some(d => d.name === 'minimum'));
  assert.ok(a.doc.querySelector('main.setup'), 'новый телефон — первая настройка');
  assert.equal(a.doc.querySelector('.tabbar'), null, 'без вкладок');
  for (const b of ['Настроить', 'Дальше', 'Дальше', 'Начать']) a.click(b, '.setup-foot button');
  assert.equal(a.doc.querySelector('main.setup'), null);
  assert.equal(a.rows().length, 5);
  assert.deepEqual([...a.rows()].map(r => r.querySelector('.name').textContent), ['Стакан воды', 'Зарядка', 'План на завтра', 'Телефон на кухню', 'Чтение']);
  assert.match(a.text(), /среда, 30 сентября/);
  assert.match(a.text(), /Отбой 01:00 · 6 ч 30 мин сна/); // днём — сколько сна по шагу
  assert.match(a.text(), /телефон на кухню до 00:30 · подъём 7:30/);
  assert.equal(a.doc.querySelectorAll('.list-week > .row').length, 0); // недельные счётчики новичок добавит сам
  assert.doesNotMatch(a.text(), /На неделе/);
  assert.equal(a.doc.querySelectorAll('.tile svg path').length >= 5, true); // значки, а не эмодзи
  assert.doesNotMatch(a.text(), /Новый минимум|Что нового/); // настройка уже всё объяснила
  assert.equal(a.app.state.ui.news, 'v66');
  const b = await reboot(a);
  assert.doesNotMatch(b.text(), /Новый минимум|Что нового/);
  assert.equal(b.doc.querySelector('main.setup'), null);
  assert.equal(b.rows().length, 5);
  b.done();
});

test('«Что нового» — один раз для тех, кто уже пользовался, с сервером друзей и без', async () => {
  const off = await start(WED, { storage: stateWith('2026-09-30', 3, { ui: { welcomeSeen: true, news: 'v57', lastExport: '' } }) });
  assert.match(off.text(), /Что нового/);
  assert.equal(off.doc.querySelectorAll('.news li').length, 8);
  assert.doesNotMatch(off.text(), /Группа друзей|Новая привычка друга/, 'друзей нет — и новостей о них нет');
  off.done();
  const a = await start(WED, { cloud: fakeSupabase(), storage: stateWith('2026-09-30', 3, { ui: { welcomeSeen: true, news: 'v57', lastExport: '' } }) });
  assert.match(a.text(), /Что нового/);
  assert.equal(a.doc.querySelectorAll('.news li').length, 11);
  assert.match(a.text(), /«Кто я»: у привычки — своё «я»/);
  assert.match(a.text(), /«План на завтра» — прямо здесь/);
  assert.match(a.text(), /Не каждый день\?/);
  assert.match(a.text(), /Ещё темы — «Новый год» \(гирлянда и снег/);
  assert.match(a.text(), /Группа друзей по одному коду/);
  a.click('Понятно');
  assert.doesNotMatch(a.text(), /Что нового/);
  const b = await reboot(a);
  assert.doesNotMatch(b.text(), /Что нового/);
  b.done();
  // видевший новости v62 — только новое, без приглашения выбрать «я»
  const c = await start(WED, { storage: stateWith('2026-09-30', 3, { ui: { welcomeSeen: true, news: 'v62', lastExport: '' } }) });
  assert.deepEqual([...c.doc.querySelectorAll('.news li')].map(li => li.textContent.slice(0, 14)), ['«Что помогает»', 'День после про', 'Ещё тема — «Фо']);
  assert.equal(c.all('.news-acts button').map(x => x.textContent).join('|'), 'Понятно');
  c.done();
  // видевший v64 — картины недели и фонарики, а без сервера друзей — только фонарики
  const seen = () => stateWith('2026-09-30', 3, { ui: { welcomeSeen: true, news: 'v64', lastExport: '' } });
  const d = await start(WED, { cloud: fakeSupabase(), storage: seen() });
  assert.deepEqual([...d.doc.querySelectorAll('.news li')].map(li => li.textContent.slice(0, 13)), ['Картин недели', 'Ещё тема — «Ф']);
  d.done();
  const e = await start(WED, { storage: seen() });
  assert.deepEqual([...e.doc.querySelectorAll('.news li')].map(li => li.textContent.slice(0, 13)), ['Ещё тема — «Ф']);
  e.done();
  // видевший последнюю версию — без карточки
  const f = await start(WED, { cloud: fakeSupabase(), storage: stateWith('2026-09-30', 3, { ui: { welcomeSeen: true, news: 'v66', lastExport: '' } }) });
  assert.doesNotMatch(f.text(), /Что нового/);
  f.done();
});

test('в разметке нет текста «null», «undefined», «NaN» — на вкладках, в листах и подтверждениях', async () => {
  const a = await start(WED, { storage: stateWith('2026-09-30', 20, { closed: ['2026-09-27', '2026-09-28'] }) });
  const clean = where => assert.doesNotMatch(a.doc.getElementById('app').textContent, /null|undefined|NaN/, where);
  for (const tab of ['Сегодня', 'Прогресс', 'Настройки']) {
    a.click(tab, '.tab');
    clean(tab);
  }
  a.click('Правила', '.row'); clean('правила'); a.click('Готово', '.sheet-act');
  a.click('Добавить пункт'); clean('новый пункт'); a.click('Отмена', '.sheet-act');
  a.click('Добавить счётчик'); clean('новый счётчик'); a.click('Отмена', '.sheet-act');
  a.find('Спорт', '.row').click(); clean('пункт'); a.click('Убрать из минимума', '.sheet button'); clean('подтверждение'); a.alertBtn('Отмена');
  a.click('Отмена', '.sheet-act');
  a.find('Тренировка', '.row').click(); clean('счётчик'); a.click('Отмена', '.sheet-act');
  a.click('Прогресс', '.tab');
  for (const d of ['28 сентября', '29 сентября', '30 сентября', '14 сентября']) {
    a.cell(d).click(); clean('день ' + d); a.click('Готово', '.sheet-act');
  }
  a.doc.querySelector('.rate').click(); clean('детали из прогресса'); a.click('Отмена', '.sheet-act');
  a.t.now = new Date(2026, 9, 4, 20, 0);
  a.click('Сегодня', '.tab');
  a.click('Итоги недели', '.banner button'); clean('итоги');
  a.done();
});

test('базовый шаблон с историей: нигде нет «null», «undefined», «NaN»; два кольца, первый счётчик даёт третье', async () => {
  let n = 0;
  const S = seed('2026-09-10', () => 'b' + ++n);
  S.ui = { welcomeSeen: true, news: 'v57', lastExport: '' };
  const ids = activeIds(S);
  for (const d of range(S.createdAt, '2026-09-29')) S.days[d] = { plan: ids.slice(), done: ['2026-09-27', '2026-09-28'].includes(d) ? ids.slice() : [] };
  const a = await start(WED, { storage: { 'minimum.v2': JSON.stringify(S) } });
  const clean = where => assert.doesNotMatch(a.doc.getElementById('app').textContent, /null|undefined|NaN/, where);
  assert.equal(a.rows().length, 5);
  assert.equal(a.doc.querySelectorAll('.hero .rings .tr-train').length, 0, 'без недельных счётчиков — только минимум и сон');
  assert.equal(a.doc.querySelectorAll('.hero .rings .tr-sun, .hero .rings .tr-sleep').length, 2);
  assert.doesNotMatch(a.text(), /На неделе/);
  for (const tab of ['Сегодня', 'Прогресс', 'Настройки']) {
    a.click(tab, '.tab');
    clean(tab);
  }
  a.click('Правила', '.row'); clean('правила'); a.click('Готово', '.sheet-act');
  a.find('Зарядка', '.row').click(); clean('пункт'); a.click('Отмена', '.sheet-act');
  a.click('Прогресс', '.tab');
  for (const d of ['28 сентября', '29 сентября', '30 сентября', '14 сентября']) {
    a.cell(d).click(); clean('день ' + d); a.click('Готово', '.sheet-act');
  }
  a.doc.querySelector('.rate').click(); clean('детали из прогресса'); a.click('Отмена', '.sheet-act');
  a.click('Настройки', '.tab');
  a.click('Добавить счётчик');
  a.type(a.sheet().querySelector('input[name="what"]'), 'Бег');
  a.doc.getElementById('sheet-done').click();
  assert.equal(a.app.state.weekly.length, 1);
  a.click('Сегодня', '.tab');
  assert.equal(a.doc.querySelectorAll('.hero .rings .tr-train').length, 1, 'первый счётчик — третье кольцо');
  assert.match(a.text(), /На неделе.*Бег/);
  a.click('Прогресс', '.tab');
  a.t.now = new Date(2026, 9, 4, 20, 0); // воскресенье — итоги недели
  a.click('Сегодня', '.tab');
  a.click('Итоги недели', '.banner button'); clean('итоги');
  a.done();
});

test('тап отмечает и снимает, узлы живут; 8 из 8 → закатный герой и «День закрыт»', async () => {
  const a = await start(WED, { storage: fresh() });
  const r0 = a.rows()[0];
  const hero = a.doc.querySelector('.hero');
  r0.click();
  assert.equal(a.rows()[0], r0, 'строка — тот же узел: переходы CSS работают');
  assert.equal(r0.getAttribute('aria-pressed'), 'true');
  assert.ok(r0.classList.contains('done'));
  assert.match(a.text(), /1 из 8/);
  assert.match(a.text(), /минимум · осталось 7/);
  assert.equal(r0.querySelector('.check path').getAttribute('pathLength'), '1'); // галочка дорисовывается
  r0.click();
  assert.equal(r0.getAttribute('aria-pressed'), 'false');
  assert.match(a.text(), /0 из 8/);
  for (let i = 0; i < 8; i++) a.rows()[i].click();
  assert.match(a.text(), /8 из 8/);
  assert.match(a.text(), /День закрыт/);
  assert.equal(a.doc.querySelector('.hero'), hero);
  assert.ok(hero.classList.contains('closed'));
  assert.equal(hero.querySelectorAll('.arc-w1, .arc-w2, .arc-w3').length, 3); // белые кольца заката
  assert.equal(a.doc.querySelectorAll('.seg.on').length, 8);
  assert.equal(a.doc.querySelector('.topbar .streak').getAttribute('aria-label'), 'Серия 1');
  a.app.render();
  assert.ok(a.doc.querySelector('.hero').classList.contains('closed'));
  a.rows()[3].click();
  assert.equal(hero.classList.contains('closed'), false);
  a.done();
});

test('круглая дата серии: «Серия 7 дней»', async () => {
  const closed = range('2026-09-24', '2026-09-29');
  const a = await start(WED, { storage: stateWith('2026-09-30', 10, { closed }) });
  assert.equal(a.doc.querySelector('.topbar .streak').getAttribute('aria-label'), 'Серия 6');
  for (const r of a.rows()) r.click();
  assert.match(a.text(), /Серия 7 дней/);
  assert.equal(a.doc.querySelector('.topbar .streak').getAttribute('aria-label'), 'Серия 7');
  a.done();
});

test('у «Телефон на кухню» дедлайн от шага: до 00:30', async () => {
  const a = await start(WED);
  const phone = [...a.rows()].find(r => r.textContent.includes('Телефон на кухню'));
  assert.match(sp(phone.textContent), /будильник заведён — и на кухню · до 00:30/);
  a.done();
});

test('название пункта внутри фразы: строчная первая буква, аббревиатуры не трогаем', async () => {
  const a = await start(WED, { storage: fresh() });
  const S = a.app.state;
  assert.match(a.text(), /телефон на кухню до 00:30/);
  S.items.find(i => i.beforeBed).name = 'iPhone на кухню';
  S.weekly[0].name = 'ЕГЭ-тренировка';
  a.app.render();
  assert.match(a.text(), /iPhone на кухню до 00:30/);
  a.click('Прогресс', '.tab');
  assert.match(a.doc.querySelector('.dots-legend').textContent, /ЕГЭ-тренировка/);
  a.done();
});

test('герой: кольца минимума, сна и тренировок; панель сверху повторяет прогресс', async () => {
  const a = await start(WED, { storage: fresh() });
  const S = a.app.state;
  const label = () => sp(a.doc.querySelector('.rings').getAttribute('aria-label'));
  assert.equal(label(), 'Минимум 0 из 8, сон — нет данных, Тренировка 0 из 3');
  a.rows()[0].click();
  a.find('Тренировка', '.list-week .row').click();
  S.sleep.nights['2026-09-30'] = { bed: '00:50', wake: '07:30' };
  a.app.render();
  assert.equal(label(), 'Минимум 1 из 8, сон 1 из 1 в цель, Тренировка 1 из 3');
  assert.deepEqual([...a.doc.querySelectorAll('.hero .lg-val')].map(e => sp(e.textContent)), ['1/1 в цель', '1/3']);
  assert.match(a.doc.querySelector('.list-week').textContent, /✓ 1 из 3/);
  assert.equal(a.doc.querySelectorAll('.hero .arc:not(.arc-w1):not(.arc-w2):not(.arc-w3)').length, 3);
  assert.match(sp(a.doc.querySelector('.topbar .tb-c').textContent), /1 из 8/);
  assert.equal(a.doc.querySelectorAll('.list-week .pill.on').length, 1);
  a.done();
});

test('вечером в герое — отсчёт до отбоя и до «телефона на кухню»', async () => {
  const a = await start(new Date(2026, 8, 30, 21, 0));
  const line = () => sp(a.doc.querySelector('.sleep-btn').textContent);
  assert.match(line(), /Отбой 01:00 · через 4 ч/);
  assert.match(line(), /телефон на кухню до 00:30 · через 3 ч 30 мин/);
  assert.doesNotMatch(line(), /прошлая ночь/, 'в первый день прошлой ночи в приложении ещё не было');
  a.t.now = new Date(2026, 9, 1, 0, 40); // тот же логический день
  a.app.render();
  assert.match(line(), /Отбой 01:00 · через 20 мин/);
  assert.ok(a.doc.querySelector('.sl1 .warn'), 'меньше 30 минут — акцент');
  assert.match(line(), /телефон на кухню — пора/);
  const phone = [...a.rows()].find(r => r.textContent.includes('Телефон на кухню'));
  phone.click();
  assert.match(line(), /телефон на кухню ✓ · подъём 7:30/);
  a.t.now = new Date(2026, 9, 1, 1, 20);
  a.app.render();
  assert.match(line(), /Отбой 01:00 · пора спать/);
  a.t.now = new Date(2026, 9, 1, 21, 0); // на следующий вечер ночь уже могла быть отмечена
  a.app.render();
  assert.match(line(), /прошлая ночь не отмечена/);
  a.done();
});

test('ночь: чипы утром, итог в карточке, «Готово» → строка героя; вечером — «не отмечена»', async () => {
  const a = await start(WED);
  const group = label => a.doc.querySelector(`.sleep-card [role=group][aria-label="${label}"]`);
  const chip = (label, v) => [...group(label).querySelectorAll('button')].find(b => b.textContent === v);
  assert.ok(chip('Отбой', '01:00').classList.contains('mark'));
  assert.deepEqual([...group('Отбой').querySelectorAll('button')].map(b => b.textContent), ['00:00', '00:30', '01:00', '01:30', '02:00', '02:30', '03:00']);
  assert.deepEqual([...group('Подъём').querySelectorAll('button')].map(b => b.textContent), ['6:30', '7:00', '7:30', '8:00', '8:30', '9:00']);
  chip('Отбой', '01:00').click();
  chip('Подъём', '7:30').click();
  // карточка остаётся открытой и показывает итог
  assert.match(sp(a.doc.querySelector('.strip').textContent), /Сон 6 ч 30 мин · в цель/);
  chip('Отбой', '01:30').click();
  assert.match(sp(a.doc.querySelector('.strip').textContent), /Сон 6 ч · на 30 мин позже шага/);
  a.click('Готово', '.sec-h button');
  assert.equal(a.doc.querySelector('.sleep-card'), null);
  assert.match(a.text(), /прошлая ночь 6 ч · на 30 мин позже шага/);
  // тап по строке сна — снова правка
  a.doc.querySelector('.sleep-btn').click();
  assert.ok(a.doc.querySelector('.sleep-card'));
  // «Другое» — родной выбор времени (не в фокусе — применяется сразу)
  const other = group('Отбой').querySelector('input[type=time]');
  other.value = '01:10';
  other.dispatchEvent(new a.win.Event('change', { bubbles: true }));
  assert.match(sp(a.doc.querySelector('.strip').textContent), /на 10 мин позже шага/);
  assert.equal(a.app.state.sleep.nights['2026-09-30'].bed, '01:10');
  assert.match(sp(group('Отбой').querySelector('.chip-other').textContent), /01:10/);
  // вечер следующего дня: ночь не отмечена
  a.t.now = new Date(2026, 9, 1, 19, 0);
  a.app.render();
  assert.equal(a.doc.querySelector('.sleep-card'), null);
  assert.match(a.text(), /прошлая ночь не отмечена/);
  a.done();
});

test('ночь: обе отметки — карточка сама сворачивается в строку героя', async () => {
  const a = await start(WED);
  const chip = (label, v) => [...a.doc.querySelector(`.sleep-card [aria-label="${label}"]`).querySelectorAll('button')].find(b => b.textContent === v);
  chip('Подъём', '7:30').click();
  await wait(1700);
  assert.ok(a.doc.querySelector('.sleep-card'), 'одна отметка — ждём вторую');
  chip('Отбой', '01:00').click();
  assert.ok(a.doc.querySelector('.sleep-card'));
  await wait(1700);
  assert.equal(a.doc.querySelector('.sleep-card'), null);
  assert.match(a.text(), /прошлая ночь 6 ч 30 мин · в цель/);
  a.done();
});

test('барабан времени в фокусе: выбор ждёт закрытия, поле остаётся на месте', async () => {
  const a = await start(WED);
  const input = a.doc.querySelector('.sleep-card [aria-label="Отбой: другое время"]');
  input.focus();
  assert.equal(a.doc.activeElement, input);
  input.value = '01:20';
  input.dispatchEvent(new a.win.Event('change', { bubbles: true }));
  assert.equal(a.app.state.sleep.nights['2026-09-30'], undefined);
  input.blur();
  assert.equal(a.app.state.sleep.nights['2026-09-30'].bed, '01:20');
  assert.equal(input.isConnected, true); // узел живёт — без мигания
  assert.match(sp(a.doc.querySelector('.sleep-card [aria-label="Отбой"] .chip-other').textContent), /01:20/);
  a.done();
});

test('выбор из барабана не теряется, если экран перерисовался до его закрытия', async () => {
  const a = await start(WED);
  const input = a.doc.querySelector('.sleep-card [aria-label="Подъём: другое время"]');
  input.focus();
  input.value = '07:10';
  input.dispatchEvent(new a.win.Event('change', { bubbles: true }));
  a.app.render(); // например, пришло обновление или сменился день
  assert.equal(a.app.state.sleep.nights['2026-09-30'].wake, '07:10');
  // Настройки: поле подъёма в фокусе — значение сохраняется, экран не перерисован
  a.click('Настройки', '.tab');
  const wake = a.doc.querySelector('.time-row input[aria-label="Подъём"]');
  wake.focus();
  wake.value = '07:00';
  wake.dispatchEvent(new a.win.Event('change', { bubbles: true }));
  assert.equal(wake.isConnected, true);
  wake.blur();
  assert.equal(a.app.state.sleep.goalWake, '07:00');
  assert.match(sp(wake.closest('.time-row').textContent), /7:00/);
  a.done();
});

test('карточка ночи сворачивается, когда приложение уходит в фон', async () => {
  const a = await start(WED);
  const chip = (label, v) => [...a.doc.querySelector(`.sleep-card [aria-label="${label}"]`).querySelectorAll('button')].find(b => b.textContent === v);
  chip('Отбой', '01:00').click();
  chip('Подъём', '7:30').click();
  assert.ok(a.doc.querySelector('.sleep-card'));
  Object.defineProperty(a.doc, 'visibilityState', { configurable: true, get: () => 'hidden' });
  a.doc.dispatchEvent(new a.win.Event('visibilitychange'));
  Object.defineProperty(a.doc, 'visibilityState', { configurable: true, get: () => 'visible' });
  a.doc.dispatchEvent(new a.win.Event('visibilitychange'));
  assert.equal(a.doc.querySelector('.sleep-card'), null);
  assert.match(a.text(), /прошлая ночь 6 ч 30 мин · в цель/);
  a.done();
});

test('вчера можно доотметить, позавчера — нет', async () => {
  const a = await start(WED, { storage: fresh() });
  a.t.now = new Date(2026, 9, 1, 9, 0);
  a.app.render();
  a.click('Вчера: 0 из 8');
  assert.match(a.text(), /доотметить можно до 4:00/);
  const yRows = () => a.doc.querySelectorAll('.yesterday .row[aria-pressed]');
  assert.equal(yRows().length, 8);
  yRows()[0].click();
  assert.match(a.text(), /Вчера: 1 из 8/);
  assert.deepEqual(a.app.state.days['2026-09-30'].done.length, 1);
  // вчера целиком — счётчики в листе дня (разделов и плана нет — о них ни слова)
  a.click('Весь вчерашний день — счётчики');
  assert.match(sp(a.sheet().textContent), /Среда, 30 сентября/);
  assert.match(sp(a.sheet().textContent), /На неделе · можно отметить/);
  a.click('Готово', '.sheet-act');
  await wait(10);
  a.t.now = new Date(2026, 9, 2, 9, 0);
  a.app.render();
  assert.match(a.text(), /Вчера: 0 из 8/); // 1 октября
  assert.doesNotMatch(a.text(), /Вчера: 1 из 8/);
  assert.match(a.text(), /Вчера пропуск — сегодня не пропускай дважды/);
  a.done();
});

test('удержание пункта — его детали: серия, рекорд, доля и 6 недель; отметки при этом нет', async () => {
  const closed = ['2026-09-22', '2026-09-23', '2026-09-24', '2026-09-27', '2026-09-28', '2026-09-29'];
  const a = await start(WED, { storage: stateWith('2026-09-30', 16, { closed }) });
  const sport = [...a.rows()].find(r => r.textContent.includes('Спорт'));
  await a.hold(sport);
  assert.equal(sport.getAttribute('aria-pressed'), 'false', 'удержание не отмечает');
  assert.equal(a.sheet().getAttribute('aria-label'), 'Пункт');
  const stats = [...a.sheet().querySelectorAll('.stat')].map(s => sp(s.textContent));
  assert.deepEqual(stats, ['3дня подряд', '3рекорд', '38%за 4 недели']); // 6 из 16 дней в плане
  assert.equal(a.sheet().querySelectorAll('.heat .hc').length, 42);
  assert.equal(a.sheet().querySelectorAll('.heat .hc-done').length, 6);
  assert.equal(a.sheet().querySelectorAll('.heat .hc-pending.hc-today').length, 1);
  assert.equal(a.sheet().querySelector('.icons'), null, 'значки свёрнуты в строку');
  a.click('Сменить', '.sheet button');
  assert.ok(a.sheet().querySelector('.icons'));
  a.click('Отмена', '.sheet-act');
  // недельный счётчик — 8 недель
  await a.hold(a.doc.querySelector('.list-week .row'));
  assert.equal(a.sheet().getAttribute('aria-label'), 'Счётчик');
  assert.equal(a.sheet().querySelectorAll('.w8-col').length, 8);
  assert.equal(a.app.state.weekMarks[a.app.state.weekly[0].id], undefined);
  a.done();
});

test('Прогресс: день из цепи — лист дня; вчера можно отметить, раньше — только смотреть', async () => {
  const a = await start(WED, { storage: stateWith('2026-09-30', 10, { closed: ['2026-09-27'] }) });
  a.click('Прогресс', '.tab');
  a.cell('29 сентября').click();
  assert.equal(sp(a.sheet().getAttribute('aria-label')), 'Вторник, 29 сентября');
  assert.match(sp(a.sheet().textContent), /Пропуск · 0 из 8/); // 28 и 29 — два пропуска подряд
  assert.match(sp(a.sheet().textContent), /Пункты · можно отметить/);
  const yRows = () => a.sheet().querySelectorAll('.list-day button.row');
  assert.equal(yRows().length, 8);
  for (const r of yRows()) r.click();
  assert.match(sp(a.sheet().textContent), /День закрыт · 8 из 8/);
  assert.equal(a.app.state.days['2026-09-29'].done.length, 8);
  a.click('Готово', '.sheet-act');
  assert.equal(a.cell('29 сентября').classList.contains('closed'), true);
  a.cell('27 сентября').click();
  assert.match(sp(a.sheet().textContent), /День закрыт · 8 из 8/);
  assert.equal(a.sheet().querySelectorAll('.list-day button').length, 0);
  assert.equal(a.sheet().querySelectorAll('.list-day .row.done').length, 8);
  a.click('Готово', '.sheet-act');
  // кружок недели тоже открывает день
  assert.equal(a.all('.week-rings button').length, 3); // пн–ср: будущие дни не нажимаются
  a.all('.week-rings button')[2].click();
  assert.equal(sp(a.sheet().getAttribute('aria-label')), 'Среда, 30 сентября');
  assert.match(sp(a.sheet().textContent), /Идёт сейчас/);
  a.done();
});

test('Прогресс: тап по столбику сна — подпись ночи; строка пункта открывает детали', async () => {
  const a = await start(WED, {
    storage: stateWith('2026-09-30', 10, { edit: S => { S.sleep.nights['2026-09-29'] = { bed: '01:30', wake: '08:00' }; } }),
  });
  a.click('Прогресс', '.tab');
  assert.ok(a.doc.querySelector('.chart-legend'));
  a.doc.querySelector('.chart .hit').dispatchEvent(new a.win.MouseEvent('click', { bubbles: true }));
  assert.match(sp(a.doc.querySelector('.chart-cap').textContent), /вт, 29 сентября · 01:30 → 8:00 · 6 ч 30 мин · на 30 мин позже шага/);
  assert.ok(a.doc.querySelector('.chart.has-sel'));
  a.doc.querySelector('.chart-cap').click();
  assert.equal(a.doc.querySelector('.chart-cap'), null);
  assert.ok(a.doc.querySelector('.chart-legend'));
  a.find('Спорт', '.rate').click();
  assert.equal(a.sheet().getAttribute('aria-label'), 'Пункт');
  assert.ok(a.sheet().querySelector('.heat'));
  a.done();
});

test('лист: тап мимо и свайп вниз закрывают; введённое переспрашивает', async () => {
  const a = await start(WED);
  a.click('Настройки', '.tab');
  a.click('Добавить пункт');
  const main = a.doc.querySelector('main');
  assert.equal(main.hasAttribute('inert'), true, 'экран под листом недоступен');
  assert.equal(a.doc.querySelector('.tabbar').getAttribute('aria-hidden'), 'true');
  a.doc.querySelector('.sheet-back').click(); // ничего не введено — закрывается
  assert.equal(a.sheet(), null);
  assert.equal(main.hasAttribute('inert'), false);
  a.click('Добавить пункт');
  a.type(a.sheet().querySelector('input[name=what]'), 'Растяжка');
  a.doc.querySelector('.sheet-back').click();
  assert.match(sp(a.alertBox().textContent), /Закрыть без сохранения\?/);
  a.alertBtn('Отмена');
  assert.ok(a.sheet());
  assert.equal(a.sheet().querySelector('input[name=what]').value, 'Растяжка');
  // свайп за шапку
  const head = a.sheet().querySelector('.sheet-head');
  a.touch(head, 'touchstart', 100);
  a.touch(head, 'touchmove', 130);
  a.touch(head, 'touchmove', 500);
  a.touch(head, 'touchend');
  assert.ok(a.alertBox());
  a.alertBtn('Закрыть');
  assert.equal(a.sheet(), null);
  assert.ok(!a.app.state.items.some(i => i.name === 'Растяжка'));
  // без изменений свайп закрывает сразу
  a.click('Правила', '.row');
  const h2 = a.sheet().querySelector('.sheet-head');
  a.touch(h2, 'touchstart', 100);
  a.touch(h2, 'touchmove', 130);
  a.touch(h2, 'touchmove', 500);
  a.touch(h2, 'touchend');
  assert.equal(a.sheet(), null);
  a.done();
});

test('воскресенье: баннер → итоги → выбор → новый шаг; с понедельника строка 1%', async () => {
  const a = await start(WED);
  const S = a.app.state;
  for (const d of ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04']) S.sleep.nights[d] = { bed: '00:50', wake: '07:30' };
  a.t.now = new Date(2026, 9, 4, 20, 0); // вс 4 октября
  a.app.render();
  // «Отмена» — ничего не сохраняется
  a.click('Итоги недели', '.banner button');
  assert.ok(a.sheet());
  a.click('Раньше на 30 минут', '.sheet button');
  a.click('Отмена', '.sheet-act');
  assert.equal(a.sheet(), null);
  assert.deepEqual(S.reviews, {});
  a.click('Итоги недели', '.banner button');
  const close = () => a.find('Закрыть неделю', '.sheet button');
  assert.equal(close().disabled, true);
  assert.match(sp(a.sheet().textContent), /Выбор нужен, чтобы закрыть неделю\. Цель — 23:30\./);
  assert.match(sp(a.sheet().textContent), /В цель 4 из 4/);
  assert.equal(a.sheet().querySelectorAll('.mini').length, 7);
  const rec = a.sheet().querySelector('.opt.rec');
  assert.match(sp(rec.textContent), /Раньше на 30 минут/);
  assert.match(sp(rec.textContent), /рекомендовано/);
  assert.match(sp(rec.textContent), /отбой 00:30 · 7 ч сна · телефон на кухню до 00:00/);
  rec.click();
  assert.ok(rec.querySelector('.tick'));
  assert.equal(close().disabled, false);
  assert.match(sp(a.sheet().textContent), /С ближайшей ночи отбой 00:30\. Передвинь сигнал «Телефон на кухню» на 00:00\./);
  a.type(a.sheet().querySelector('textarea'), 'держал отбой');
  a.click('Книга в кровать вместо телефона', '.sheet button');
  assert.equal(a.sheet().querySelector('input[aria-label="1% на следующую неделю"]').value, 'Книга в кровать вместо телефона');
  assert.equal(a.sheet().querySelector('textarea').value, 'держал отбой'); // черновик пережил перерисовку
  a.sheet().querySelector('[role=switch]').click();
  assert.equal(a.sheet().querySelector('[role=switch]').getAttribute('aria-checked'), 'true');
  close().click();
  assert.equal(a.sheet(), null);
  assert.match(a.doc.querySelector('.bars').textContent, /Неделя закрыта/);
  assert.equal(S.reviews['2026-09-28'].sleep.to, '00:30');
  assert.equal(S.reviews['2026-09-28'].good, 'держал отбой');
  assert.equal(S.reviews['2026-09-28'].notesDone, true);
  assert.deepEqual(S.sleep.targets.at(-1), { from: '2026-10-05', bed: '00:30' });
  assert.equal(a.doc.querySelector('.banner'), null);
  assert.match(a.text(), /Отбой 00:30/);
  const b = await reboot(a, new Date(2026, 9, 5, 9, 0));
  assert.match(b.text(), /1% недели/);
  assert.match(b.text(), /Книга в кровать вместо телефона/);
  assert.match(b.text(), /до 00:00/);
  assert.doesNotMatch(b.text(), /Итоги прошлой недели/);
  b.t.now = new Date(2026, 9, 12, 9, 0); // через неделю строка уходит, а незакрытая прошлая — баннер
  b.app.render();
  assert.doesNotMatch(b.text(), /1% недели/);
  assert.match(b.text(), /Итоги прошлой недели/);
  b.done();
});

test('итоги: незаполненные ночи дозаполняются по памяти; введённый разбор переспрашивает', async () => {
  const a = await start(WED);
  a.t.now = new Date(2026, 9, 4, 20, 0);
  a.app.render();
  a.click('Итоги недели', '.banner button');
  assert.match(sp(a.sheet().textContent), /Ночи по памяти/);
  const night = [...a.sheet().querySelectorAll('.sleep-card')].find(c => sp(c.textContent).includes('чт, 1 октября'));
  [...night.querySelectorAll('[aria-label="Отбой"] button')].find(b => b.textContent === '00:30').click();
  assert.equal(a.app.state.sleep.nights['2026-10-01'].bed, '00:30');
  assert.ok(a.sheet()); // лист остался открытым
  a.type(a.sheet().querySelector('textarea'), 'черновик');
  a.doc.querySelector('.sheet-back').click();
  assert.match(sp(a.alertBox().textContent), /Закрыть без сохранения\?/);
  a.alertBtn('Отмена');
  assert.equal(a.sheet().querySelector('textarea').value, 'черновик');
  a.done();
});

test('детали пункта: «за 4 недели» — с неразрывным пробелом', async () => {
  const a = await start(WED);
  a.app.state.items[0].addedAt = '2026-09-01';
  a.app.render();
  const row = a.doc.querySelector('.list-min .row');
  row.dispatchEvent(new a.win.MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  await new Promise(r => setTimeout(r, 520));
  row.dispatchEvent(new a.win.MouseEvent('pointerup', { bubbles: true, button: 0 }));
  assert.ok(a.sheet(), 'лист «Пункт» открылся');
  assert.ok(a.sheet().textContent.includes('за 4\u00a0недели'));
  assert.ok(!a.sheet().textContent.includes('за 4 недели'));
  a.done();
});

test('итоги: выбранный шаг сна или «Notes разобраны» — тоже начатый разбор, тап мимо переспрашивает', async () => {
  const a = await start(WED);
  a.t.now = new Date(2026, 9, 4, 20, 0);
  a.app.render();
  a.click('Итоги недели', '.banner button');
  a.sheet().querySelector('.opt').click();
  a.doc.querySelector('.sheet-back').click();
  assert.match(sp(a.alertBox().textContent), /Закрыть без сохранения\?/);
  a.alertBtn('Отмена');
  a.sheet().querySelector('.opt[aria-pressed="true"]').click(); // выбор остался
  assert.ok(a.sheet());
  a.done();
  const b = await start(WED);
  b.t.now = new Date(2026, 9, 4, 20, 0);
  b.app.render();
  b.click('Итоги недели', '.banner button');
  b.sheet().querySelector('.switch-row').click();
  b.doc.querySelector('.sheet-back').click();
  assert.match(sp(b.alertBox().textContent), /Закрыть без сохранения\?/);
  b.done();
});

test('Настройки: добавить (11-й — переспрос), переименовать, ↑↓, убрать и вернуть', async () => {
  const a = await start(WED, { storage: fresh() });
  a.click('Настройки', '.tab');
  const names = () => [...a.all('.screen > .group')[1].querySelectorAll('.row .name')].map(n => n.textContent).filter(n => n !== 'Добавить пункт' && n !== 'Из подсказок'); // первая группа — «Кто я»
  const doneBtn = () => a.doc.getElementById('sheet-done');
  const add = name => {
    a.type(a.sheet().querySelector('input[name=what]'), name);
    doneBtn().click();
  };
  a.click('Добавить пункт');
  assert.equal(doneBtn().disabled, true); // пустое название
  a.type(a.sheet().querySelector('input[name=what]'), '   ');
  assert.equal(doneBtn().disabled, true);
  a.doc.querySelector('.sheet [aria-label="красный"]').click(); // цвет и значок
  a.doc.querySelector('.sheet [aria-label="стакан"]').click();
  add('Вода');
  const water = a.app.state.items.find(i => i.name === 'Вода');
  assert.deepEqual([water.icon, water.color], ['glass', 'red']);
  a.click('Добавить пункт');
  add('Ещё');
  assert.equal(names().length, 10);
  a.click('Добавить пункт');
  assert.equal(a.sheet(), null);
  assert.match(sp(a.alertBox().textContent), /В минимуме уже 10 пунктов/);
  assert.match(sp(a.alertBox().textContent), /Минимум должен выполняться в худший день\. Всё равно добавить\?/);
  a.alertBtn('Добавить');
  add('Одиннадцатый');
  assert.equal(names().length, 11);
  // переименовать
  const rowsBefore = [...a.all('.screen > .group')[1].querySelectorAll('.row')];
  a.find('Шторы + умыться', '.row').click();
  a.type(a.sheet().querySelector('input[name=what]'), 'Шторы');
  assert.equal(a.sheet().querySelector('.pv-name').textContent, 'Шторы'); // превью без перерисовки
  doneBtn().click();
  assert.equal(names()[0], 'Шторы');
  // ↑↓ — в режиме «Изменить»
  a.click('Изменить', '.head-action');
  a.doc.querySelector('[aria-label="Шторы: ниже"]').click();
  assert.equal(names()[1], 'Шторы');
  a.doc.querySelector('[aria-label="Шторы: выше"]').click();
  assert.equal(names()[0], 'Шторы');
  assert.equal(a.doc.querySelector('[aria-label="Шторы: выше"]').disabled, true);
  a.click('Готово', '.head-action');
  const rowsAfter = [...a.all('.screen > .group')[1].querySelectorAll('.row')];
  assert.notEqual(rowsAfter[1], rowsBefore[1]); // режим правки меняет тег строки — замена, а не появление
  a.app.render();
  assert.equal([...a.all('.screen > .group')[1].querySelectorAll('.row')][1], rowsAfter[1], 'перерисовка строки не пересоздаёт');
  // убрать через подтверждение и вернуть
  a.find('Спорт', '.row').click();
  a.click('Убрать из минимума', '.sheet button');
  a.alertBtn('Отмена');
  assert.ok(a.sheet());
  a.click('Убрать из минимума', '.sheet button');
  assert.match(sp(a.alertBox().textContent), /Убрать «Спорт»\?/);
  a.alertBtn('Убрать');
  assert.equal(a.sheet(), null);
  assert.ok(!names().includes('Спорт'));
  assert.match(a.text(), /Убранные/);
  a.doc.querySelector('[aria-label="Вернуть «Спорт»"]').click();
  a.alertBtn('Вернуть'); // активных уже 10
  assert.ok(names().includes('Спорт'));
  a.click('Сегодня', '.tab');
  assert.equal(a.rows().length, 11);
  assert.match(a.text(), /Шторы/);
  a.done();
});

test('Настройки: недельный счётчик — раз в неделю 1–7', async () => {
  const a = await start(WED, { storage: fresh() });
  a.click('Настройки', '.tab');
  a.find('Тренировка', '.row').click();
  assert.equal(a.sheet().getAttribute('aria-label'), 'Счётчик');
  a.click('4', '.sheet .chip');
  a.doc.getElementById('sheet-done').click();
  assert.equal(a.app.state.weekly[0].perWeek, 4);
  assert.match(a.text(), /4 раза/);
  a.done();
});

test('Настройки: сон в часах — шаг и цель степпером, «сразу на цель» с подтверждением; подъём сдвигает отбой, часы те же', async () => {
  const a = await start(WED); // 30 сентября, 9:00 — шаг 01:00, цель 23:30, подъём 7:30
  a.click('Настройки', '.tab');
  const S = a.app.state;
  const row = label => a.doc.querySelector(`.sleep-row [role=group][aria-label="${label}"]`).closest('.sleep-row');
  const btn = (label, more) => a.doc.querySelector(`[aria-label="${label}: ${more ? 'больше' : 'меньше'} на 15 минут"]`);
  assert.match(sp(row('Текущий шаг').textContent), /^6 ч 30 мин\s*текущий шаг · отбой 01:00$/);
  assert.match(sp(row('Цель сна').textContent), /^8 ч\s*цель · отбой 23:30$/);
  assert.match(a.text(), /Новый отбой — с ближайшей ночи/);
  btn('Текущий шаг', true).click();
  btn('Текущий шаг', true).click();
  assert.deepEqual(S.sleep.targets.at(-1), { from: '2026-10-01', bed: '00:30' }, 'днём — с ближайшей ночи');
  assert.match(sp(row('Текущий шаг').textContent), /^7 ч\s*текущий шаг · отбой 00:30$/);
  // цель ниже текущего шага — шаг опускается вместе с ней
  for (let i = 0; i < 5; i++) btn('Цель сна', false).click();
  assert.equal(S.sleep.goalBed, '00:45');
  assert.match(sp(row('Цель сна').textContent), /^6 ч 45 мин/);
  assert.match(sp(row('Текущий шаг').textContent), /^6 ч 45 мин\s*текущий шаг · отбой 00:45$/);
  assert.equal(btn('Текущий шаг', true).disabled, true, 'больше цели — нельзя');
  for (let i = 0; i < 5; i++) btn('Цель сна', true).click();
  assert.equal(S.sleep.goalBed, '23:30');
  // «Сразу на цель» — через подтверждение
  a.click('Сразу на цель — 8 ч');
  assert.match(sp(a.alertBox().textContent), /Сразу 8 ч сна\?Отбой 23:30 с ближайшей ночи, вместо шагов к цели\. Сейчас по шагу — 6 ч 45 мин\./);
  a.alertBtn('Отмена');
  assert.equal(S.sleep.targets.at(-1).bed, '00:45', 'отмена — шаг прежний');
  a.click('Сразу на цель — 8 ч');
  a.alertBtn('Поставить');
  assert.deepEqual(S.sleep.targets.at(-1), { from: '2026-10-01', bed: '23:30' });
  assert.doesNotMatch(a.text(), /Сразу на цель/, 'уже на цели');
  // подъём на полчаса раньше — отбой тоже, часы сна те же
  const wake = a.doc.querySelector('.time-row input[aria-label="Подъём"]');
  wake.value = '07:00';
  wake.dispatchEvent(new a.win.Event('change', { bubbles: true }));
  assert.equal(S.sleep.goalWake, '07:00');
  assert.equal(S.sleep.goalBed, '23:00');
  assert.deepEqual(S.sleep.targets.at(-1), { from: '2026-10-01', bed: '23:00' });
  assert.match(sp(row('Текущий шаг').textContent), /^8 ч/);
  a.click('Сегодня', '.tab');
  assert.match(a.text(), /Отбой 23:00 · 8 ч сна — цель достигнута/);
  assert.match(a.text(), /подъём 7:00/);
  // ночью, когда отбой этой ночью уже прошёл, — с ночи на пятницу; передумал — «+» вернул прежний
  a.t.now = new Date(2026, 9, 1, 0, 30); // логически ещё среда 30 сентября
  a.click('Настройки', '.tab');
  btn('Текущий шаг', false).click(); // 23:15
  assert.deepEqual(S.sleep.targets.at(-1), { from: '2026-10-02', bed: '23:15' });
  assert.match(sp(row('Текущий шаг').textContent), /отбой 23:15 с ночи на пятницу/);
  assert.match(a.text(), /Этой ночью отбой прежний — 23:00/);
  btn('Текущий шаг', true).click(); // снова 23:00 — запись на пятницу уходит, как не было
  assert.deepEqual(S.sleep.targets.at(-1), { from: '2026-10-01', bed: '23:00' });
  assert.match(sp(row('Текущий шаг').textContent), /^8 ч\s*текущий шаг · отбой 23:00$/);
  a.done();
});

test('Правила открываются листом', async () => {
  const a = await start(WED);
  a.click('Настройки', '.tab');
  a.click('Правила', '.row');
  assert.equal(a.sheet().querySelectorAll('.rules-list .row').length, 8);
  assert.match(a.sheet().textContent, /Каждая отметка — голос за того, кем становишься/);
  assert.match(a.sheet().textContent, /Работа, учёба и хобби — в разделах/);
  assert.match(a.sheet().textContent, /Не пропускай дважды/);
  a.click('Готово', '.sheet-act');
  assert.equal(a.sheet(), null);
  a.done();
});

test('экспорт отдаёт валидный JSON с датой копии, импорт старого файла отклоняется, сброс — через подтверждение', async () => {
  const a = await start(WED, { storage: fresh() });
  a.rows()[0].click();
  let file, name;
  a.win.URL.createObjectURL = f => { file = f; return 'blob:x'; };
  a.win.URL.revokeObjectURL = () => {};
  a.win.HTMLAnchorElement.prototype.click = function () { name = this.download; };
  a.click('Настройки', '.tab');
  assert.match(sp(a.find('Экспорт в файл').textContent), /ещё не было/);
  a.click('Экспорт в файл');
  await wait(20);
  assert.equal(name, 'minimum-2026-09-30.json');
  const text = await new Promise(ok => { const r = new a.win.FileReader(); r.onload = () => ok(r.result); r.readAsText(file); });
  const parsed = JSON.parse(text);
  assert.deepEqual(normalize(parsed, '2026-09-30'), a.app.state);
  assert.equal(parsed.ui.lastExport, '2026-09-30');
  assert.equal(parsed.days['2026-09-30'].done.length, 1);
  assert.equal(parsed.items[0].icon, 'sunrise');
  assert.match(sp(a.find('Экспорт в файл').textContent), /сегодня/);

  const input = a.doc.querySelector('input[type=file]');
  const pick = async content => {
    Object.defineProperty(input, 'files', { configurable: true, value: [new a.win.File([content], 'x.json')] });
    input.dispatchEvent(new a.win.Event('change', { bubbles: true }));
    await wait(20);
  };
  await pick(JSON.stringify({ version: 'minimum-v50', data: {} }));
  assert.match(a.text(), /Это файл старой версии — импорт не поддерживается/);
  const other = JSON.parse(text);
  other.items[0].name = 'Из файла';
  await pick(JSON.stringify(other));
  assert.match(sp(a.alertBox().textContent), /Заменить все данные\?/);
  a.alertBtn('Заменить');
  assert.equal(a.app.state.items[0].name, 'Из файла');

  a.click('Начать заново');
  a.alertBtn('Отмена');
  assert.equal(a.app.state.items[0].name, 'Из файла');
  a.click('Начать заново');
  assert.match(sp(a.alertBox().textContent), /откроется первая настройка/);
  a.alertBtn('Стереть');
  assert.ok(a.doc.querySelector('main.setup'), '«Начать заново» — первая настройка');
  assert.equal(a.app.state.items[0].name, 'Стакан воды'); // шаблон уже выбран
  assert.deepEqual([a.app.state.items.length, a.app.state.weekly.length], [5, 0]);
  assert.deepEqual(a.app.state.days['2026-09-30'].done, []);
  for (const b of ['Настроить', 'Дальше', 'Дальше', 'Начать']) a.click(b, '.setup-foot button');
  assert.equal(a.rows().length, 5);
  a.done();
});

test('Настройки: давно без копии — напоминание', async () => {
  const a = await start(WED, { storage: stateWith('2026-09-30', 10) });
  a.click('Настройки', '.tab');
  const row = () => a.find('Экспорт в файл');
  assert.match(sp(row().textContent), /ещё не было/);
  assert.ok(row().querySelector('.value.warn'));
  assert.match(a.text(), /Данные живут только на этом телефоне — время сделать копию в файл/);
  a.done();
  const b = await start(WED, { storage: stateWith('2026-09-30', 30, { ui: { welcomeSeen: true, news: 'v53', lastExport: '2026-09-10' } }) });
  b.click('Настройки', '.tab');
  assert.match(sp(b.find('Экспорт в файл').textContent), /20 дней назад/);
  assert.ok(b.find('Экспорт в файл').querySelector('.value.warn'));
  b.done();
  const c = await start(WED, { storage: stateWith('2026-09-30', 30, { ui: { welcomeSeen: true, news: 'v53', lastExport: '2026-09-29' } }) });
  c.click('Настройки', '.tab');
  assert.match(sp(c.find('Экспорт в файл').textContent), /вчера/);
  assert.equal(c.find('Экспорт в файл').querySelector('.value.warn'), null);
  assert.doesNotMatch(c.text(), /время сделать копию/);
  c.done();
});

test('Прогресс рисуется: серия, цепь 6 недель, неделя, сон 14 ночей, пункты, недели', async () => {
  const a = await start(WED, { storage: fresh() });
  a.app.state.sleep.nights['2026-09-30'] = { bed: '00:40', wake: '07:30' };
  a.click('Прогресс', '.tab');
  assert.match(a.text(), /В системе с 30 сентября · 1 день/); // новый телефон — «в системе» с сегодня
  assert.match(a.text(), /Один пропуск прощается, два подряд — серия с нуля/);
  assert.equal(a.doc.querySelectorAll('.chain .cell').length, 42);
  assert.equal(a.doc.querySelectorAll('.chain .cell.today').length, 1);
  assert.equal(a.doc.querySelectorAll('.week-rings .mini').length, 7);
  assert.match(a.text(), /0 из 1дней закрыто—ночей в цель0 из 3тренировка/, 'неделя цифрами под кольцами');
  assert.ok(a.doc.querySelector('svg.chart'));
  assert.equal(a.doc.querySelectorAll('svg.chart rect.bar-ok').length, 1);
  assert.equal(a.doc.querySelectorAll('.rate').length, 8);
  assert.match(a.text(), /Тренировка · 8 недель/);
  assert.match(a.text(), /Закрытых недель пока нет/);
  a.done();
});

test('пустой минимум — не тупик: «Из подсказок» и «Свой пункт» на «Сегодня», пустые «Прогресс» и лист дня', async () => {
  const S = seed('2026-09-30');
  Object.assign(S, { items: [] });
  Object.assign(S.ui, { setup: false, welcomeSeen: true, news: 'v66' });
  const a = await start(WED, { storage: { 'minimum.v2': JSON.stringify(S) } });
  const clean = where => assert.doesNotMatch(a.doc.getElementById('app').textContent, /null|undefined|NaN/, where);
  assert.equal(a.rows().length, 0);
  assert.equal(sp(a.doc.querySelector('.topbar .tb-progress').textContent), 'Минимум пуст', 'не «0 из 0»');
  assert.equal(a.doc.querySelector('.hero .count').textContent, '—');
  assert.match(a.text(), /минимум пуст/);
  assert.match(a.text(), /МинимумИз подсказок11 пунктов на выборСвой пункт/);
  assert.match(a.text(), /Пока он пуст, день не закрывается и серия не растёт/);
  assert.doesNotMatch(a.text(), /Настройках/, 'не отсылаем в Настройки — добавить можно прямо здесь');
  clean('сегодня');
  // «Прогресс» и лист сегодняшнего дня — без «0 из 0»
  a.click('Прогресс', '.tab');
  assert.match(a.text(), /Минимум пуст — пункты добавляются на «Сегодня» и в Настройках/);
  a.cell('30 сентября').click();
  assert.equal(sp(a.sheet().querySelector('.day-status').textContent), 'Без минимума');
  assert.match(sp(a.sheet().textContent), /Минимум пуст.*Минимум пока пуст/);
  clean('лист дня');
  a.click('Готово', '.sheet-act');
  a.click('Сегодня', '.tab');
  // подсказки: выбор — в листе, «Добавить» — только с выбором, случайный тап мимо переспрашивает
  a.click('Из подсказок', '.row');
  assert.equal(sp(a.sheet().querySelector('.sheet-title').textContent), 'Подсказки');
  assert.equal(a.sheet().querySelectorAll('.pick').length, 11);
  assert.equal(a.sheet().querySelectorAll('.pick[aria-pressed="true"]').length, 0);
  const add = () => a.doc.getElementById('sheet-done');
  assert.equal(add().disabled, true);
  a.click('Растяжка', '.sheet .pick');
  a.click('Стакан воды', '.sheet .pick');
  assert.equal(add().disabled, false);
  a.doc.querySelector('.sheet-back').click();
  assert.match(sp(a.alertBox().textContent), /Закрыть без сохранения/);
  a.alertBtn('Отмена');
  clean('подсказки');
  add().click();
  await wait(10);
  assert.equal(a.sheet(), null);
  assert.deepEqual([...a.rows()].map(r => r.querySelector('.name').textContent), ['Стакан воды', 'Растяжка'], 'по порядку подсказок');
  assert.equal(a.doc.querySelector('.min-empty'), null);
  assert.equal(sp(a.doc.querySelector('.topbar .tb-progress').textContent), '0 из 2');
  // в Настройках — рядом с «Добавить пункт»; больше десяти — переспрос; все подсказки взяты — строки нет
  a.click('Настройки', '.tab');
  assert.match(a.text(), /Добавить пунктИз подсказок9 пунктов на выбор/);
  a.click('Из подсказок', '.row');
  for (const p of [...a.sheet().querySelectorAll('.pick')]) p.click();
  add().click();
  assert.match(sp(a.alertBox().textContent), /В минимуме будет 11 пунктов/);
  a.alertBtn('Добавить');
  await wait(10);
  assert.equal(a.app.state.items.length, 11);
  assert.doesNotMatch(a.text(), /Из подсказок/);
  a.done();
});

test('подсказка, убранная раньше, возвращается своим пунктом — с историей, в конец минимума', async () => {
  const a = await start(WED);
  const water = a.app.state.items.find(i => i.name === 'Стакан воды');
  a.click('Настройки', '.tab');
  a.find('Стакан воды', '.row').click();
  a.click('Убрать из минимума', '.sheet button');
  a.alertBtn('Убрать');
  await wait(10);
  a.click('Из подсказок', '.row');
  a.click('Стакан воды', '.sheet .pick');
  a.doc.getElementById('sheet-done').click();
  await wait(10);
  const act = a.app.state.items.filter(i => !i.archivedAt);
  assert.equal(act.at(-1), water, 'тот же пункт, не копия');
  assert.equal(a.app.state.items.filter(i => i.name === 'Стакан воды').length, 1);
  assert.doesNotMatch(a.text(), /Убранные/);
  a.done();
});

test('название пункта и раздела — не поле «name»: iOS не предлагает «Автозаполнение контакта»', async () => {
  const a = await start(WED);
  a.click('Настройки', '.tab');
  for (const [open, sheet] of [['Добавить пункт', 'пункт'], ['Добавить раздел', 'раздел']]) {
    a.click(open);
    assert.equal(a.sheet().querySelector('[name="name"]'), null, sheet);
    for (const f of a.sheet().querySelectorAll('input:not([type]), textarea')) assert.equal(f.getAttribute('autocomplete'), 'off', `${sheet}: ${f.name}`);
    a.click('Отмена', '.sheet-act');
  }
  a.done();
});

test('отказ записи → постоянная полоса', async () => {
  const a = await start(WED);
  a.win.Storage.prototype.setItem = () => { throw new Error('quota'); };
  a.rows()[0].click();
  assert.match(a.doc.querySelector('.bars').textContent, /Не удалось сохранить — сделай экспорт в Настройках/);
  a.done();
});

test('с движением: только transform, opacity и stroke-dashoffset; листы, подтверждения и карточки уходят анимацией', async () => {
  const a = await start(WED, { motion: true, cloud: fakeSupabase(), storage: stateWith('2026-09-30', 12, { closed: range('2026-09-24', '2026-09-29'), ui: { welcomeSeen: true, news: '', lastExport: '' } }) });
  const log = a.motionLog;
  const tick = () => wait(5);
  assert.ok(log.some(x => x.el.matches('main.screen')), 'экран появляется');
  // «Что нового» уходит, соседи съезжают
  a.click('Понятно');
  await tick();
  assert.doesNotMatch(a.text(), /Что нового/);
  // закрытие дня: блик, толчок колец, конфетти, огонёк серии
  for (const r of a.rows()) r.click();
  assert.ok(log.some(x => x.el.matches('.hero .rings')), 'кольца вздрагивают');
  assert.ok(log.some(x => x.el.matches('.topbar .streak')));
  const fx = a.doc.querySelector('body > .fx');
  assert.ok(fx);
  await tick();
  assert.equal(fx.children.length, 0, 'конфетти убраны');
  assert.match(a.text(), /Серия 7 дней/);
  // удержание → лист пункта; смена цвета; закрытие — анимацией, после неё листа нет
  await a.hold(a.rows()[1]);
  assert.ok(a.sheet());
  a.doc.querySelector('.sheet [aria-label="мятный"]').click();
  a.click('Отмена', '.sheet-act');
  assert.ok(a.sheet(), 'лист ещё уезжает');
  a.click('Отмена', '.sheet-act'); // повторное нажатие во время ухода ничего не ломает
  await tick();
  assert.equal(a.sheet(), null);
  // вкладки, лист дня, подтверждение
  a.click('Прогресс', '.tab');
  assert.ok(log.some(x => x.el.matches('.tab[aria-current] .gl')));
  assert.ok(log.some(x => x.el.matches('.chain .cell')));
  assert.ok(log.some(x => x.el.matches('.week-rings .mini .arc')), 'кольца недели дорисовываются');
  assert.ok(!log.some(x => x.el.matches('.arc.zero')), 'пустые дуги не трогаем');
  a.cell('29 сентября').click();
  a.click('Готово', '.sheet-act');
  await tick();
  assert.equal(a.sheet(), null);
  a.click('Настройки', '.tab');
  a.click('Начать заново');
  a.alertBtn('Отмена');
  assert.ok(a.alertBox(), 'подтверждение ещё гаснет');
  await tick();
  assert.equal(a.alertBox(), null);
  const keys = new Set(log.flatMap(x => x.frames.flatMap(f => Object.keys(f))));
  // offset и easing — не свойства, а место и кривая участка (у плашки голоса и звёзд, v61).
  for (const k of keys) assert.ok(['transform', 'opacity', 'strokeDashoffset', 'offset', 'easing'].includes(k), 'анимируется ' + k);
  a.done();
});

test('праздник закрытия дня укладывается в 1,3 с; ушедшая карточка не остаётся невидимой', async () => {
  const a = await start(WED, { motion: true, storage: stateWith('2026-09-30', 12, { closed: range('2026-09-24', '2026-09-29') }) });
  const log = a.motionLog;
  const rows = [...a.rows()];
  for (const r of rows.slice(0, -1)) r.click();
  const from = log.length;
  rows.at(-1).click();
  const ends = log.slice(from).map(x => (x.opts?.delay || 0) + (typeof x.opts === 'number' ? x.opts : x.opts?.duration || 0));
  assert.ok(ends.length > 20);
  assert.ok(Math.max(...ends) <= 1300, 'дольше 1,3 с: ' + Math.max(...ends));
  a.done();
  // карточка ночи: передумали во время ухода — она остаётся и видна
  const b = await start(WED, { holdMotion: true });
  const chip = (label, v) => [...b.doc.querySelector(`.sleep-card [aria-label="${label}"]`).querySelectorAll('button')].find(x => x.textContent === v);
  chip('Отбой', '01:00').click();
  chip('Подъём', '7:30').click();
  b.click('Готово', '.sec-h button'); // уход начался
  const fades = b.motionLog.filter(x => x.opts?.fill === 'forwards');
  assert.ok(fades.length >= 2);
  chip('Подъём', '7:30').click(); // сняли отметку — ночь неполная, утром карточка нужна
  b.motionLog.release();
  await wait(5);
  assert.ok(b.doc.querySelector('.sleep-card'));
  assert.ok(fades.every(x => x.state === 'cancelled'), 'затухание снято');
  b.done();
});

// Места элементов на экране 428×926: jsdom раскладки не считает — отвечаем за него. Герой закрытого дня выше на grow.
function layout(a, { grow = 0, sheet = 0 } = {}) {
  const se = a.doc.documentElement, rows = [...a.rows()];
  const box = (top, height, left = 0, width = 428) => ({ top, left, width, height, bottom: top + height, right: left + width });
  a.win.Element.prototype.getBoundingClientRect = function () {
    const at = y => y - se.scrollTop;
    if (this.matches('.topbar')) return box(0, 52);
    if (this.matches('.tabbar')) return box(860, 66);
    if (this.matches('.sheet-head')) return box(40, 56);
    if (this.matches('.day-rings')) return box(130 - sheet, 100, 40, 100);
    if (this.matches('.rings')) return box(at(120), 132, 32, 132);
    const day = this.closest('.sheet .list-day > .row');
    if (day) return box(260 - sheet + 62 * [...day.parentNode.children].indexOf(day), 62, 16, 396);
    const row = this.closest('.list-min > .row');
    if (!row) return box(0, 0);
    const top = at(1000 + 62 * rows.indexOf(row) + (a.doc.querySelector('.hero.closed') ? grow : 0));
    return this.matches('.check') ? box(top + 18, 26, 354, 26) : box(top, 62, 16, 396);
  };
  return se;
}
const sparks = (log, rise) => log.map(x => x.el).filter(el => el.classList?.contains('spark') && el.classList.contains('spark-rise') === rise).map(el => [el.style.left, el.style.top].join(' '));

test('колец не видно (экран прокручен) — салют из строки, которой коснулись, звёзды над отметками на виду; строка не уезжает из-под пальца (v67)', async () => {
  const seed = () => stateWith('2026-09-30', 12, { closed: range('2026-09-24', '2026-09-29') });
  const close = (a, opts, y) => {
    const se = layout(a, opts), rows = [...a.rows()];
    se.scrollTop = y;
    for (const r of rows.slice(0, -1)) r.click();
    a.motionLog.length = 0;
    rows.at(-1).click();
    return se;
  };
  // кольца на виду — как раньше: салют от них, прокрутка прежняя
  const a = await start(WED, { motion: true, storage: seed() });
  let se = close(a, { grow: 54 }, 0);
  assert.deepEqual([...new Set(sparks(a.motionLog, false))], ['98px 186px'], 'от колец');
  assert.equal(se.scrollTop, 0, 'сверху экран не двигаем');
  a.done();
  // прокручено: первая строка под шапкой, последняя — на виду; герой закрытого дня вырос на 54
  const b = await start(WED, { motion: true, storage: seed() });
  se = close(b, { grow: 54 }, 1010);
  const n = b.rows().length;
  assert.equal(se.scrollTop, 1064, 'прокрутка сдвинулась на рост героя — строка на месте');
  assert.deepEqual([...new Set(sparks(b.motionLog, false))], [`214px ${1000 + 62 * (n - 1) - 1010 + 31}px`], 'из строки под пальцем');
  assert.ok(sparks(b.motionLog, false).length >= 28);
  assert.equal(sparks(b.motionLog, true).length, n - 1, 'звезда над каждой отметкой на виду — первая под шапкой');
  const ends = b.motionLog.map(x => (x.opts?.delay || 0) + (typeof x.opts === 'number' ? x.opts : x.opts?.duration || 0));
  assert.ok(Math.max(...ends) <= 1300, 'дольше 1,3 с: ' + Math.max(...ends));
  b.done();
  // лист дня: кольца уехали под его шапку — тоже из строки
  for (const [sheet, from] of [[0, '90px 180px'], [200, null]]) {
    const c = await start(WED, { motion: true, storage: seed() });
    for (const r of [...c.rows()].slice(0, -1)) r.click();
    c.click('Прогресс', '.tab');
    c.cell('30 сентября').click();
    layout(c, { sheet });
    const last = c.sheet().querySelector('.list-day .row:not(.done)'), i = [...last.parentNode.children].indexOf(last);
    c.motionLog.length = 0;
    last.click();
    assert.deepEqual([...new Set(sparks(c.motionLog, false))], [from || `214px ${260 - sheet + 62 * i + 31}px`]);
    c.done();
  }
});

test('уезжающий лист и гаснущее подтверждение не принимают касаний', async () => {
  const a = await start(WED, { holdMotion: true, storage: fresh() });
  a.click('Настройки', '.tab');
  a.find('Спорт', '.row').click();
  a.type(a.sheet().querySelector('input[name=what]'), 'Спорт+');
  a.doc.getElementById('sheet-done').click(); // сохранено, лист уезжает
  assert.equal(a.app.state.items.find(i => i.name === 'Спорт+') != null, true);
  assert.equal(a.sheet().inert, true);
  a.doc.querySelector('.sheet-back').click(); // второй тап попал в подложку
  assert.equal(a.alertBox(), null, 'без «Закрыть без сохранения?» после сохранения');
  a.motionLog.release();
  await wait(5);
  assert.equal(a.sheet(), null);
  // двойной тап по «Стереть» — действие один раз: записей столько же, сколько от одного тапа
  let saves = 0;
  const setItem = a.win.Storage.prototype.setItem;
  a.win.Storage.prototype.setItem = function (k, v) { if (k === 'minimum.v2') saves++; return setItem.call(this, k, v); };
  const reset = async taps => {
    a.click('Начать заново');
    a.motionLog.release();
    await wait(5);
    const yes = [...a.alertBox().querySelectorAll('button')].find(x => x.textContent === 'Стереть');
    saves = 0;
    yes.click();
    assert.equal(a.alertBox().inert, true, 'гаснущее подтверждение недоступно');
    for (let i = 1; i < taps; i++) yes.click();
    a.motionLog.release();
    await wait(5);
    assert.equal(a.alertBox(), null);
    assert.ok(a.doc.querySelector('main.setup'), 'открылась первая настройка');
    const n = saves;
    for (const b of ['Настроить', 'Дальше', 'Дальше', 'Начать']) a.click(b, '.setup-foot button');
    a.click('Настройки', '.tab');
    return n;
  };
  const one = await reset(1);
  assert.ok(one >= 1);
  assert.equal(await reset(2), one);
  a.done();
});

test('ночь не сворачивается, пока крутят барабан «Другое»', async () => {
  const a = await start(WED);
  const chip = (label, v) => [...a.doc.querySelector(`.sleep-card [aria-label="${label}"]`).querySelectorAll('button')].find(x => x.textContent === v);
  chip('Отбой', '01:30').click();
  chip('Подъём', '7:30').click();
  const input = a.doc.querySelector('.sleep-card [aria-label="Отбой: другое время"]');
  input.focus();
  await wait(1800);
  assert.ok(a.doc.querySelector('.sleep-card'), 'карточка ждёт');
  assert.equal(input.isConnected, true);
  assert.equal(a.doc.activeElement, input);
  input.value = '01:10';
  input.dispatchEvent(new a.win.Event('change', { bubbles: true }));
  input.blur();
  assert.equal(a.app.state.sleep.nights['2026-09-30'].bed, '01:10');
  await wait(1800);
  assert.equal(a.doc.querySelector('.sleep-card'), null);
  a.done();
});

// ---------- план дня (v61) и «Не каждый день?»

test('план на завтра (v61): карточка — только с пунктом «План на завтра»; лист — строки по важности, «↑», «Готово» отмечает пункт', async () => {
  const bao = await start(WED, { storage: stateWith('2026-09-30', 3) });
  assert.equal(bao.doc.querySelector('.list-plan'), null, 'у БАО такого пункта нет — карточки нет');
  bao.done();
  const EVE = new Date(2026, 8, 30, 20, 0);
  const a = await start(EVE);
  const card = () => sp(a.doc.querySelector('.list-plan').textContent);
  assert.match(card(), /План на завтрадо шести дел — по важности/);
  assert.doesNotMatch(card(), /План на сегодня/, 'вечером план на сегодня не предлагаем');
  a.click('План на завтра', '.plan-row');
  assert.match(sp(a.sheet().textContent), /Четверг, 1 октября/);
  assert.match(sp(a.sheet().textContent), /По «Готово» пункт «План на завтра» в минимуме отметится сам/);
  const areas = () => [...a.doc.querySelectorAll('.sheet .pl-area')];
  assert.equal(areas().length, 1);
  a.type(areas()[0], 'Отчёт');
  assert.equal(areas().length, 2, 'заполнили строку — снизу новая');
  a.type(areas()[1], 'Банк');
  a.type(areas()[2], 'Корм');
  a.doc.querySelectorAll('.sheet .plan-line')[2].querySelector('.icon-btn').click(); // «Корм» — выше
  assert.deepEqual(areas().map(t => t.value), ['Отчёт', 'Корм', 'Банк', '']);
  for (const [i, t] of ['Четыре', 'Пять', 'Шесть'].entries()) a.type(areas()[3 + i], t);
  assert.equal(areas().length, 6, 'не больше шести');
  a.type(areas()[5], ''); a.type(areas()[4], '');
  a.click('Готово', '.sheet-act');
  await wait(10);
  const S = a.app.state;
  assert.deepEqual(S.tasks['2026-10-01'].map(t => t.text), ['Отчёт', 'Корм', 'Банк', 'Четыре']);
  const link = S.items.find(i => i.name === 'План на завтра');
  assert.ok(S.days['2026-09-30'].done.includes(link.id), 'пункт минимума отмечен сам');
  assert.match(card(), /План на завтра4 дела · первое — Отчёт/);
  // утро: дела с галочками, «сейчас» — первое несделанное; удержание — лист плана на сегодня
  a.t.now = new Date(2026, 9, 1, 9, 0);
  a.app.render();
  assert.match(a.text(), /План на сегодня · 0 из 4Изменить/);
  const tasks = () => [...a.doc.querySelectorAll('.list-plan .task')];
  assert.equal(tasks().length, 4);
  assert.match(tasks()[0].textContent, /сейчас/);
  tasks()[0].click();
  assert.equal(a.app.state.tasks['2026-10-01'][0].done, true);
  assert.match(tasks()[1].textContent, /сейчас/);
  assert.doesNotMatch(tasks()[0].textContent, /сейчас/);
  assert.match(a.text(), /План на сегодня · 1 из 4/);
  assert.doesNotMatch(card(), /План на сегодня/, 'план на сегодня есть — строки «составить» нет');
  await a.hold(tasks()[2]);
  assert.equal(a.app.state.tasks['2026-10-01'][2].done, false, 'удержание — без отметки');
  assert.match(sp(a.sheet().querySelector('.sheet-title').textContent), /План на сегодня/);
  assert.equal(a.doc.querySelectorAll('.sheet .plan-line.done').length, 1);
  a.click('Отмена', '.sheet-act');
  await wait(10);
  // вечером несделанное — в план на завтра одним касанием; тап мимо с набранным — переспрашивает
  a.t.now = new Date(2026, 9, 1, 21, 0);
  a.app.render();
  a.click('План на завтра', '.plan-row');
  a.click('Перенести несделанное за сегодня', '.carry-row');
  assert.deepEqual(areas().map(t => t.value), ['Корм', 'Банк', 'Четыре', '']);
  assert.equal(a.doc.querySelector('.carry-row'), null, 'перенесено — строки нет');
  a.doc.querySelector('.sheet-back').click();
  assert.match(a.alertBox().textContent, /Закрыть без сохранения/);
  a.alertBtn('Отмена');
  a.click('Готово', '.sheet-act');
  await wait(10);
  assert.deepEqual(a.app.state.tasks['2026-10-02'].map(t => t.text), ['Корм', 'Банк', 'Четыре']);
  // лист дня: вчерашний план можно доотметить, вчерашний день целиком — «…и план»
  a.t.now = new Date(2026, 9, 2, 9, 0);
  a.app.render();
  a.click('Прогресс', '.tab');
  a.cell('1 октября').click();
  assert.match(sp(a.sheet().textContent), /План · можно отметить1 из 4/);
  a.sheet().querySelectorAll('.list-plan .task')[1].click();
  assert.equal(a.app.state.tasks['2026-10-01'][1].done, true);
  a.done();
});

test('план дня — сверх минимума: серия и герой те же; «Начать заново» стирает и планы', async () => {
  const a = await start(new Date(2026, 8, 30, 12, 0));
  const hero = () => sp(a.doc.querySelector('.hero .count').textContent);
  const before = hero();
  a.click('План на сегодня', '.plan-row');
  a.type(a.doc.querySelector('.sheet .pl-area'), 'Дело');
  a.click('Готово', '.sheet-act');
  await wait(10);
  a.doc.querySelector('.list-plan .task').click();
  assert.equal(hero(), before, 'дела плана не двигают минимум');
  assert.equal(a.app.state.days['2026-09-30']?.done.length || 0, 0, 'план на сегодня не отмечает «План на завтра»');
  a.click('Настройки', '.tab');
  a.click('Начать заново');
  assert.match(a.alertBox().textContent, /планы/);
  a.alertBtn('Стереть');
  await wait(10);
  assert.deepEqual(a.app.state.tasks, {});
  a.done();
});

test('«Не каждый день?» (v61): пункт минимума → «3 раза в неделю» или в раздел; отметки переходят, прошлое не меняется', async () => {
  const a = await start(WED, { storage: stateWith('2026-09-30', 10, {
    closed: ['2026-09-28', '2026-09-29'],
    edit: S => addSection(S, { name: 'Работа', icon: 'briefcase', color: 'blue' }, '2026-09-25', () => 'sec-w'),
  }) });
  await a.hold(a.find('Спорт', '.list-min .row'));
  assert.equal(a.doc.querySelector('.sheet .chip'), null, 'свёрнуто');
  a.click('Не каждый день?', '.sheet button');
  [...a.doc.querySelectorAll('.sheet .chip')].find(c => c.textContent === '3').click();
  assert.match(sp(a.alertBox().textContent), /«Спорт» — 3 раза в неделю\?/);
  a.alertBtn('Перевести');
  await wait(10);
  let S = a.app.state;
  const w = S.weekly.find(x => x.name === 'Спорт');
  assert.equal(w.perWeek, 3);
  assert.deepEqual(S.weekMarks[w.id], ['2026-09-28', '2026-09-29']);
  assert.equal(S.items.find(i => i.name === 'Спорт').archivedAt, '2026-09-30');
  assert.equal(a.rows().length, 7);
  assert.match(a.text(), /Спорт5 отжиманий · 5 подтягиваний · вис2 из 3/);
  assert.equal(S.days['2026-09-29'].plan.length, 8, 'вчерашний минимум — как был');
  assert.match(sp(a.doc.querySelector('.bars').textContent), /«Спорт» — 3 раза в неделю/);
  // в раздел: отметки не раньше раздела
  await a.hold(a.find('Развитие', '.list-min .row'));
  a.click('Не каждый день?', '.sheet button');
  a.click('Работа', '.sheet .chip');
  assert.match(sp(a.alertBox().textContent), /Перенести «Развитие» в «Работа»\?/);
  a.alertBtn('Перенести');
  await wait(10);
  S = a.app.state;
  const x = S.sections[0].items.find(i => i.name === 'Развитие');
  assert.deepEqual(S.secMarks[x.id], ['2026-09-28', '2026-09-29']);
  assert.equal(x.addedAt, '2026-09-25');
  assert.equal(a.rows().length, 6);
  assert.match(a.text(), /Работа0 из 1Развитие/);
  // у счётчика и пункта раздела «Не каждый день?» нет
  await a.hold(a.find('Тренировка', '.list-week .row'));
  assert.doesNotMatch(sp(a.sheet().textContent), /Не каждый день/);
  a.done();
});

// ---------- «Кто я» (v61)

test('«Кто я»: отметка привычки с «я» — голос («1-й голос за: …»), закрытый день — голос за «я» дня в герое', async () => {
  const a = await start(WED); // новый телефон: шаблон со своими «я»
  a.find('Зарядка', '.list-min .row').click();
  assert.match(sp(a.doc.querySelector('.bar-toast').textContent), /^1-й голос за: спортивный человек$/, 'без движения — полосой');
  a.find('Зарядка', '.list-min .row').click(); // сняли — голоса нет
  for (const r of a.rows()) r.click();
  const who = a.doc.querySelector('.hero.closed .hero-who');
  assert.ok(who, 'день закрыт — «я» дня в герое');
  assert.equal(sp(who.textContent), '1-й голос за' + 'дисциплинированный человек');
  a.done();
  // с движением — плашка над строкой, диктору — живой областью
  const b = await start(WED, { motion: true });
  b.find('Чтение', '.list-min .row').click();
  const pill = b.motionLog.map(x => x.el).find(el => el.classList?.contains('vote'));
  assert.ok(pill, 'плашка голоса');
  assert.equal(pill.querySelector('.vote-over').textContent, '1-й голос за');
  assert.equal(pill.querySelector('.vote-who').textContent, 'читающий человек');
  assert.equal(b.doc.querySelector('.sr[role="status"]').textContent, '1-й голос за: читающий человек');
  assert.equal(b.doc.querySelector('.bar-toast'), null, 'полосы нет — есть плашка');
  b.done();
});

test('«Кто я»: лист — «я» дня и привычек, подборка, своё и «Без «я»»; в листе пункта — с черновиком', async () => {
  const a = await start(WED);
  a.click('Настройки', '.tab');
  assert.match(sp(a.find('Кто я', '.who-set').textContent), /день — дисциплинированный человек · привычки — 5 из 5/);
  a.click('Кто я', '.who-set');
  assert.equal(sp(a.sheet().querySelector('.sheet-title').textContent), 'Кто я');
  const row = name => a.find(name, '.sheet .who-set');
  row('Зарядка').click();
  assert.match(sp(a.sheet().querySelector('.who-pick').textContent), /Подходитспортивный человексильный человек/);
  a.find('сильный человек', '.sheet .who-chip').click();
  const zar = () => a.app.state.items.find(i => i.name === 'Зарядка');
  assert.equal(zar().who, 'сильный человек', 'сразу в силе');
  assert.equal(a.sheet().querySelector('.who-pick'), null, 'выбрали — свернулось');
  assert.match(sp(row('Зарядка').textContent), /голос за: сильный человек/);
  // своё — полем «Я — …»
  row('Чтение').click();
  const input = a.sheet().querySelector('input[name="who"]');
  a.type(input, '  Я — Книжный Червь ');
  input.dispatchEvent(new a.win.FocusEvent('blur'));
  assert.equal(a.app.state.items.find(i => i.name === 'Чтение').who, 'книжный Червь');
  // вся подборка и «Без «я»»
  row('Закрытый день').click();
  a.click('Вся подборка', '.sheet .who-all');
  assert.ok(a.sheet().querySelectorAll('.who-chip').length >= 40);
  a.click('Без «я»', '.sheet .who-none');
  assert.equal(a.app.state.dayWho, '');
  a.click('Готово', '.sheet-act');
  await wait(10);
  // лист пункта: «я» — в черновике, уходит по «Готово»
  a.click('Сегодня', '.tab');
  await a.hold(a.find('Стакан воды', '.list-min .row'));
  assert.match(sp(a.sheet().querySelector('.pv-who').textContent), /голос за: человек, который бережёт здоровье/);
  a.click('человек, который бережёт здоровье', '.sheet .who-set');
  a.find('человек, который правильно питается', '.sheet .who-chip').click();
  assert.equal(a.app.state.items[0].who, 'человек, который бережёт здоровье', 'до «Готово» — черновик');
  a.click('Готово', '.sheet-act');
  await wait(10);
  assert.equal(a.app.state.items[0].who, 'человек, который правильно питается');
  // пустой день — в герое без «я»
  for (const r of a.rows()) r.click();
  assert.equal(a.doc.querySelector('.hero-who'), null);
  a.done();
});

test('«Кто я»: «Кем становлюсь» на «Прогрессе», голоса недели в итогах, голос раздела; без «я» — приглашение', async () => {
  const a = await start(new Date(2026, 9, 4, 20, 0), { storage: stateWith('2026-10-04', 8, {
    closed: range('2026-09-28', '2026-10-03'),
    edit: (S, ids) => {
      S.items[0].who = 'ранняя пташка';
      S.dayWho = 'человек слова';
      addSection(S, { name: 'Учёба', icon: 'cap', color: 'purple', who: 'человек, который учится каждый день' }, '2026-09-28', () => 'sec-u');
    },
  }) });
  a.click('Прогресс', '.tab');
  const card = sp(a.doc.querySelector('.who-card').textContent);
  assert.match(card, /Я — ранняя пташкаШторы \+ умыться/);
  assert.match(card, /Я — человек словазакрытый день/);
  assert.match(card, /Я — человек, который учится каждый деньУчёба0голосов/, 'у раздела голосов ещё нет — но «я» на месте');
  // «Что сделано» в разделе — первый голос за его «я»
  a.click('Сегодня', '.tab');
  a.doc.querySelector('[data-sd="sec-u"] .sd-check').click();
  assert.match(sp(a.doc.querySelector('.bar-toast').textContent), /^1-й голос за: человек, который учится каждый день$/);
  // итоги недели (воскресенье): голоса недели
  a.click('Итоги недели', '.banner .row');
  assert.match(sp(a.sheet().textContent), /Голоса неделиЯ — ранняя пташка6 голосов/);
  assert.match(sp(a.sheet().textContent), /Я — человек слова6 голосов/);
  a.done();
  // ни одного «я»: приглашение на «Прогрессе» и в «Что нового»
  const b = await start(WED, { storage: stateWith('2026-09-30', 3, { ui: { welcomeSeen: true, news: 'v60', lastExport: '' } }) });
  b.click('Выбрать «я»', '.news-acts button');
  assert.equal(sp(b.sheet().querySelector('.sheet-title').textContent), 'Кто я');
  assert.equal(b.app.state.ui.news, 'v66', 'новость прочитана');
  b.click('Готово', '.sheet-act');
  await wait(10);
  b.click('Прогресс', '.tab');
  assert.match(sp(b.find('Выбрать «я»', '.who-card .who-set').textContent), /каждая отметка станет голосом/);
  b.done();
});

// ---------- тема и круглые голоса (v61)

test('тема (v61): по сезону по умолчанию, выбор — сразу в силе; без движения — только цвет неба', async () => {
  const a = await start(WED); // 30 сентября — осень
  const sky = () => a.doc.querySelector('.sky');
  assert.equal(sky().dataset.kind, 'autumn');
  assert.equal(a.doc.querySelectorAll('.sky-fall .sky-p').length, 0, 'без движения частиц нет');
  a.click('Настройки', '.tab');
  const opts = () => [...a.doc.querySelectorAll('.theme-opt')];
  assert.deepEqual(opts().map(o => sp(o.querySelector('.theme-name').textContent)), ['По сезону', 'Зима', 'Весна', 'Лето', 'Осень', 'Новый год', 'Фонарики', 'Дождь', 'Без темы']);
  assert.match(sp(a.find('Новый год', '.theme-opt').textContent), /гирлянда/);
  assert.match(sp(a.find('Дождь', '.theme-opt').textContent), /капли/);
  assert.equal(opts()[0].getAttribute('aria-pressed'), 'true');
  assert.match(sp(opts()[0].textContent), /сейчас осень/);
  a.find('Зима', '.theme-opt').click();
  assert.equal(a.app.state.ui.theme, 'winter');
  assert.equal(sky().dataset.kind, 'winter');
  assert.equal(opts()[1].getAttribute('aria-pressed'), 'true');
  // Новый год без движения: гирлянда горит ровно за экраном, снега нет
  a.find('Новый год', '.theme-opt').click();
  assert.equal(sky().dataset.kind, 'newyear');
  const lights = a.doc.querySelector('body > .sky-lights');
  assert.ok(lights && lights.querySelectorAll('.sky-bulb').length >= 8, 'гирлянда');
  assert.ok(lights.querySelector('.sky-wire path').getAttribute('d').includes('Q'), 'провод дугами');
  assert.ok(lights.compareDocumentPosition(a.doc.getElementById('app')) & 4, 'за экраном: до #app');
  assert.equal(a.doc.querySelectorAll('.sky-fall .sky-p').length, 0);
  // Фонарики (v66) без движения: висят на том же проводе прямо, лампочек и небесных фонариков нет
  assert.match(sp(a.find('Фонарики', '.theme-opt').textContent), /китайский Новый год/);
  a.find('Фонарики', '.theme-opt').click();
  assert.equal(sky().dataset.kind, 'lunar');
  const lanterns = a.doc.querySelector('body > .sky-lights');
  assert.ok(lanterns.querySelectorAll('.sky-lantern').length >= 8, 'фонарики');
  assert.ok(lanterns.querySelector('.sky-wire path') && lanterns.compareDocumentPosition(a.doc.getElementById('app')) & 4, 'на проводе, за экраном');
  assert.equal(a.doc.querySelectorAll('.sky-lights').length, 1, 'гирлянды больше нет');
  assert.equal(a.doc.querySelectorAll('.sky-bulb, .sky-fall .sky-p').length, 0);
  a.find('Без темы', '.theme-opt').click();
  assert.equal(sky().dataset.kind, 'none');
  assert.equal(a.doc.querySelector('.sky-lights'), null, 'гирлянда убрана');
  assert.equal(a.dump()['minimum.v2'].includes('"theme":"none"'), true, 'сохранено');
  a.done();
  // По сезону с 20 декабря — Новый год
  const ny = await start(new Date(2026, 11, 24, 12, 0));
  assert.equal(ny.doc.querySelector('.sky').dataset.kind, 'newyear');
  ny.click('Настройки', '.tab');
  assert.match(sp(ny.doc.querySelector('.theme-opt').textContent), /сейчас Новый год/);
  ny.done();
  // а в недели китайского Нового года — фонарики
  const cny = await start(new Date(2027, 1, 6, 12, 0));
  assert.equal(cny.doc.querySelector('.sky').dataset.kind, 'lunar');
  cny.click('Настройки', '.tab');
  assert.match(sp(cny.doc.querySelector('.theme-opt').textContent), /сейчас фонарики/);
  cny.done();
  // с движением: частицы по кругу, только transform и opacity; смена темы — небо заново
  const b = await start(WED, { motion: true });
  const parts = b.motionLog.filter(x => x.el.classList?.contains('sky-p'));
  assert.ok(parts.length >= 10, 'листья осени');
  assert.ok(parts.every(x => x.opts.iterations === Infinity && x.opts.delay <= 0), 'по кругу, сразу на всём экране');
  assert.ok(parts.every(x => x.frames.every(f => Object.keys(f).every(k => ['transform', 'opacity', 'offset', 'easing'].includes(k)))));
  b.app.render();
  assert.equal(b.motionLog.filter(x => x.el.classList?.contains('sky-p')).length, parts.length, 'перерисовка небо не трогает');
  assert.ok(b.motionLog.some(x => x.el.matches('.sky-fall') && x.frames[0].opacity === 0), 'небо проявляется мягко');
  // падение ровное: между кадрами — прямая, высота растёт равными шагами
  const ys = parts[0].frames.map(f => +f.transform.match(/translate\([^,]+,\s*(-?[\d.]+)px/)[1]);
  const steps = ys.slice(1).map((y, i) => y - ys[i]);
  assert.ok(parts[0].opts.easing === 'linear' && !parts[0].frames.some(f => f.easing), 'без рывков на кадрах');
  assert.ok(steps.every(s => Math.abs(s - steps[0]) < 0.2), 'шаги падения равные');
  b.click('Настройки', '.tab');
  b.find('Зима', '.theme-opt').click();
  assert.equal(b.doc.querySelector('.sky').dataset.kind, 'winter');
  assert.ok(b.motionLog.some(x => x.el.matches('.sky[data-kind="autumn"]') && x.frames.at(-1).opacity === 0), 'прежнее небо тает');
  await wait(5);
  assert.ok(parts.every(x => x.state === 'cancelled'), 'старое небо остановлено');
  assert.equal(b.doc.querySelectorAll('.sky').length, 1, 'призрак прежнего неба убран');
  assert.equal(b.doc.querySelectorAll('.sky-fall').length, 1);
  assert.ok(b.doc.querySelectorAll('.sky-fall .sky-snow').length >= 20, 'снег');
  // дождь — косыми штрихами: штрих повёрнут вдоль падения, снос влево ровный
  let from = b.motionLog.length;
  b.find('Дождь', '.theme-opt').click();
  const drops = b.motionLog.slice(from).filter(x => x.el.classList?.contains('sky-rain'));
  assert.ok(drops.length >= 20, 'дождь');
  const tr = drops[0].frames.map(f => f.transform.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\) rotate\((-?\d+)deg\)/).slice(1).map(Number));
  assert.ok(tr.every(([, , r]) => r === 11), 'наклон вдоль падения');
  assert.ok(tr.every(([x, y]) => Math.abs(x + 0.2 * (y - tr[0][1])) < 0.2), 'снос пропорционален падению');
  // Новый год: снег и гирлянда за экраном; лампочки дышат волной (до старта — горят ровно)
  from = b.motionLog.length;
  b.find('Новый год', '.theme-opt').click();
  const breaths = b.motionLog.slice(from).filter(x => x.el.classList?.contains('sky-bulb'));
  assert.ok(breaths.length >= 8, 'лампочки');
  assert.ok(breaths.every((x, i) => x.opts.iterations === Infinity && x.opts.delay === i * 300), 'волна по порядку');
  assert.deepEqual(breaths[0].frames.map(f => f.opacity), [1, 0.45, 1]);
  assert.ok(b.motionLog.slice(from).some(x => x.el.classList?.contains('sky-snow')), 'и снег');
  assert.ok(b.motionLog.slice(from).some(x => x.el.matches('.sky-lights') && x.frames[0].opacity === 0), 'гирлянда проявляется');
  // Фонарики (v66): качаются вокруг крючка той же волной, начиная и кончая прямо; небесные медленно поднимаются
  from = b.motionLog.length;
  b.find('Фонарики', '.theme-opt').click();
  const swings = b.motionLog.slice(from).filter(x => x.el.classList?.contains('sky-lantern'));
  assert.ok(swings.length >= 8 && swings.every((x, i) => x.opts.iterations === Infinity && x.opts.delay === i * 300), 'волна по порядку');
  const tilt = swings[0].frames.map(f => +f.transform.match(/^rotate\((-?[\d.]+)deg\)$/)[1]);
  assert.ok(Math.abs(tilt[0]) < 0.01 && Math.abs(tilt.at(-1)) < 0.01, 'начинает и кончает прямо');
  assert.ok(Math.max(...tilt) === 5 && Math.min(...tilt) === -5, 'в обе стороны поровну');
  const lamps = b.motionLog.slice(from).filter(x => x.el.classList?.contains('sky-lamp'));
  const height = f => +f.transform.match(/translate\([^,]+,\s*(-?[\d.]+)px/)[1];
  assert.ok(lamps.length >= 8 && lamps.every(x => height(x.frames[0]) > height(x.frames.at(-1)) && x.opts.duration >= 15000), 'вверх и не спеша');
  await wait(5);
  assert.equal(b.doc.querySelectorAll('.sky-lights').length, 1, 'гирлянда растаяла');
  b.done();
});

test('круглые голоса (v61): 10-й голос — плашка закатом с салютом; «я» дня на круглом — в герое «круглое число»', async () => {
  const storage = stateWith('2026-09-30', 9, {
    closed: range('2026-09-21', '2026-09-29'), // 9 закрытых дней — 9 голосов
    edit: S => { S.items[0].who = 'ранняя пташка'; S.dayWho = 'человек слова'; },
  });
  const a = await start(WED, { storage });
  a.rows()[0].click();
  assert.match(sp(a.doc.querySelector('.bar-toast').textContent), /^10-й голос за: ранняя пташка — круглое число$/);
  for (const r of [...a.rows()].slice(1)) r.click();
  const who = a.doc.querySelector('.hero-who');
  assert.ok(who.classList.contains('round'));
  assert.match(sp(who.textContent), /10-й голос за — круглое числочеловек слова/);
  a.done();
  const b = await start(WED, { motion: true, storage });
  const from = b.motionLog.length;
  b.rows()[0].click();
  const pill = b.motionLog.slice(from).map(x => x.el).find(el => el.classList?.contains('vote'));
  assert.ok(pill.classList.contains('round'), 'плашка закатом');
  assert.ok(b.motionLog.slice(from).some(x => x.el.classList?.contains('spark-leaf')), 'в салюте — листья осени');
  b.done();
  // с фонариками (v66) — золотые: красных на закатной карточке не видно
  const S = JSON.parse(storage['minimum.v2']);
  S.ui.theme = 'lunar';
  const c = await start(WED, { motion: true, storage: { 'minimum.v2': JSON.stringify(S) } });
  const at = c.motionLog.length;
  c.rows()[0].click();
  const lamps = c.motionLog.slice(at).map(x => x.el).filter(el => el.classList?.contains('spark-lantern'));
  assert.ok(lamps.length >= 4 && lamps.every(el => /--lan-gold|--lamp-fire/.test(el.getAttribute('style'))), 'в салюте — золотые фонарики');
  c.done();
});

// ---------- «Что помогает» и возвращение (v64)

// Восемь недель до среды 30 сентября: каждая четвёртая ночь — поздняя, и после половины поздних не хватило одного —
// «Телефона на кухню».
const eightWeeks = () => stateWith('2026-09-30', 57, {
  closed: range('2026-08-04', '2026-09-29'),
  ui: { welcomeSeen: true, news: 'v64', lastExport: '2026-09-30' },
  edit(S, ids) {
    for (let n = 57; n > 0; n--) {
      const d = addDays('2026-09-30', -n);
      S.sleep.nights[d] = { bed: n % 4 ? '00:30' : '02:15', wake: '07:30' };
      if (n % 8 === 0) S.days[d].done = ids.filter(id => id !== ids[7]);
    }
  },
});

test('«Что помогает» на «Прогрессе»: сон двумя полосами, слабое звено ведёт в детали пункта; мало дней — блока нет', async () => {
  const a = await start(WED, { storage: eightWeeks() });
  a.click('Прогресс', '.tab');
  const box = a.doc.querySelector('.helps');
  const text = sp(box.textContent);
  assert.match(text, /Сон в цель — день закрывается чаще/);
  assert.match(text, /после ночи в цель100% · 42 из 42/);
  assert.match(text, /после поздней50% · 7 из 14/);
  assert.deepEqual(a.all('.helps .hb-fill').map(f => f.getAttribute('style')), ['--p:1.000', '--p:0.500']);
  assert.match(text, /Слабое звено — «Телефон на кухню»без отметки в 7 из 7 пропусков · 7 дней не закрылись только из-за него/);
  assert.match(a.text(), /Что помогает8 недель/);
  assert.match(a.text(), /Это связь по твоим отметкам, а не доказанная причина/);
  box.querySelector('button').click();
  assert.match(sp(a.sheet().textContent), /Телефон на кухню.*за 4 недели/);
  a.done();
  const b = await start(WED, { storage: stateWith('2026-09-30', 10, { closed: range('2026-09-20', '2026-09-28') }) });
  b.click('Прогресс', '.tab');
  assert.equal(b.doc.querySelector('.helps'), null);
  assert.doesNotMatch(b.text(), /Что помогает/);
  b.done();
  // приложению три недели — срок назван честно
  const c = await start(WED, { storage: stateWith('2026-09-30', 21, {
    closed: range('2026-09-09', '2026-09-29'),
    edit(S, ids) { for (const d of ['2026-09-12', '2026-09-18', '2026-09-24']) S.days[d].done = ids.slice(1); },
  }) });
  c.click('Прогресс', '.tab');
  assert.match(c.text(), /Что помогает21 день.*Слабое звено — «Шторы \+ умыться»без отметки в 3 из 3 пропусков/);
  c.done();
});

test('итоги недели: сон — фактом к шагу отбоя, слабое звено — готовой фразой к «1%»; без данных — ни того ни другого', async () => {
  const a = await start(WED, { storage: eightWeeks() });
  a.click('Итоги прошлой недели', '.banner button');
  assert.equal(sp(a.doc.querySelector('.rv-fact').textContent), 'За 8 недель: после ночи в цель день закрыт 42 раза из 42, после поздней — 7 из 14.');
  const chip = a.sheet().querySelector('.chip-hint');
  assert.equal(chip.textContent, 'Упростить «Телефон на кухню» на один шаг', 'первая из подсказок');
  chip.click();
  assert.equal(a.sheet().querySelector('.one-input').value, 'Упростить «Телефон на кухню» на один шаг');
  a.done();
  const b = await start(WED, { storage: stateWith('2026-09-30', 10, { closed: range('2026-09-20', '2026-09-28') }) });
  b.click('Итоги прошлой недели', '.banner button');
  assert.equal(b.doc.querySelector('.rv-fact'), null);
  assert.doesNotMatch(sp(b.sheet().textContent), /Упростить «/);
  b.done();
});

test('возвращение: закрытый день после пропуска — своя строка в герое и праздник крупнее; без пропуска — обычный', async () => {
  const day = async (closed, motion = false) => {
    const a = await start(WED, { motion, storage: stateWith('2026-09-30', 10, { closed }) });
    const before = a.doc.querySelector('.hero-back');
    for (const r of [...a.rows()]) r.click();
    return { a, before, said: sp(a.doc.querySelector('.hero-back')?.textContent || ''), sparks: a.doc.querySelectorAll('.fx > *').length };
  };
  const one = await day(range('2026-09-20', '2026-09-28'));
  assert.equal(one.before, null, 'пока день не закрыт — ни слова о пропуске');
  assert.equal(one.said, 'возвращениеНе два пропуска подряд — серия жива');
  one.a.rows()[0].click();
  assert.equal(one.a.doc.querySelector('.hero-back'), null, 'отметку сняли — строки нет');
  one.a.done();
  const two = await day(range('2026-09-20', '2026-09-27'));
  assert.equal(two.said, 'возвращениеСнова в строю после 2 дней паузы');
  two.a.done();
  // закрыт только сегодняшний, вчера — единственный пропуск после первого, не считанного дня
  const first = await day([], false);
  assert.match(first.said, /Снова в строю после 9 дней паузы/);
  first.a.done();
  const none = await day(range('2026-09-20', '2026-09-29'));
  assert.equal(none.said, '');
  none.a.done();
  const big = await day(range('2026-09-20', '2026-09-28'), true), usual = await day(range('2026-09-21', '2026-09-29'), true);
  assert.ok(big.sparks > usual.sparks, `салют крупнее: ${big.sparks} против ${usual.sparks}`);
  big.a.done();
  usual.a.done();
});
