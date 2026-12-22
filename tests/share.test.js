process.env.TZ = 'America/Toronto';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../domain.js';
import { baoSeed } from './fixtures.js';
import {
  shareOf, readShare, summaryOf, changes, logicalDateIn, clean, weekScore, scoreLeft, ranked, itemKey, newsOf, bundled, togetherOf, groupWeek, HIDDEN_NAME, NIGHTS_KEEP, SEC_DAYS,
} from '../share.js';

const ids = () => { let n = 0; return () => 'uuid-' + ++n + '-xxxxxxxxxxxxxxxx'; };
const mk = createdAt => baoSeed(createdAt, ids());
const closeDay = (s, d) => { s.days[d] = { plan: D.activeIds(s), done: D.activeIds(s) }; };
const missDay = (s, d) => { s.days[d] = { plan: D.activeIds(s), done: [] }; };
const TODAY = '2026-10-21'; // среда
const at = (iso, h = 12) => new Date(`${iso}T${String(h).padStart(2, '0')}:00:00-04:00`); // Торонто, летнее время

// Живое состояние: 3 недели истории, сон, недельные отметки, закрытая неделя с разбором.
function life() {
  const s = mk('2026-09-30');
  for (const d of D.range('2026-09-30', '2026-10-20')) (d === '2026-10-08' ? missDay : closeDay)(s, d);
  s.days[TODAY] = { plan: D.activeIds(s), done: D.activeIds(s).slice(0, 3) };
  for (const d of D.range('2026-10-01', TODAY)) s.sleep.nights[d] = { bed: '00:45', wake: '07:30' };
  s.weekMarks[s.weekly[0].id] = ['2026-10-19', '2026-10-20'];
  s.reviews['2026-10-12'] = {
    closedAt: '2026-10-18T23:10:00.000Z', good: 'тайное хорошее', bad: 'тайное плохое', learned: 'тайный урок', notesDone: true,
    improvement: 'Книга в кровать', sleep: { from: '01:00', to: '00:30', choice: 'earlier30' },
  };
  D.setStep(s, '00:30', '2026-10-18');
  return s;
}

test('логический день в поясе друга: граница 04:00, неизвестный пояс — по часам устройства', () => {
  const t = at('2026-10-21', 22); // 22:00 в Торонто = 05:00 22-го в Москве
  assert.equal(logicalDateIn('America/Toronto', t), '2026-10-21');
  assert.equal(logicalDateIn('Europe/Moscow', t), '2026-10-22');
  const t2 = at('2026-10-21', 20); // 03:00 в Москве — ещё вчерашний логический день
  assert.equal(logicalDateIn('Europe/Moscow', t2), '2026-10-21');
  assert.equal(logicalDateIn('Not/AZone', t), D.logicalDate(t));
  assert.equal(logicalDateIn('', t), D.logicalDate(t));
  // полночь в h23 — «00», не «24»
  assert.equal(logicalDateIn('America/Toronto', new Date('2026-10-22T04:00:00Z')), '2026-10-21');
});

test('снимок: без разбора недели и uuid, скрытый пункт — «Личный пункт», отметки на месте', () => {
  const s = life();
  const lak = s.items.find(i => i.name === 'Лак на ногти');
  const snap = shareOf(s, TODAY, { tz: 'America/Toronto', hidden: [lak.id, 'нет-такого'] });
  const text = JSON.stringify(snap);
  for (const secret of ['тайное хорошее', 'тайное плохое', 'тайный урок', 'Лак на ногти', 'после душа', 'uuid-']) assert.ok(!text.includes(secret), secret);
  assert.deepEqual(snap.items.map(i => i.id), ['0', '1', '2', '3', '4', '5', '6', '7']);
  assert.equal(snap.weekly[0].id, '8');
  const masked = snap.items[6];
  assert.deepEqual([masked.name, masked.note, masked.color, masked.icon, masked.beforeBed], [HIDDEN_NAME, '', 'gray', 'star', null]);
  assert.deepEqual(snap.meta, { v: 1, tz: 'America/Toronto', day: TODAY, hidden: ['6'], sleep: true, onepct: true });
  assert.deepEqual(snap.plans, [['0', '1', '2', '3', '4', '5', '6', '7']]);
  assert.deepEqual(snap.days[TODAY], [0, '11100000']);
  assert.deepEqual(snap.days['2026-10-20'], [0, '11111111'], 'отметки скрытого пункта остаются');
  assert.deepEqual(snap.days['2026-10-08'], [0, '00000000']);
  assert.deepEqual(snap.weekMarks, { 8: ['2026-10-19', '2026-10-20'] });
  assert.equal(snap.reviews['2026-10-12'].improvement, 'Книга в кровать');
  assert.equal(snap.reviews['2026-10-12'].good, undefined);
  assert.equal(snap.reviews['2026-10-12'].notesDone, undefined);
});

test('снимок: сон и 1% — по выбору; ночи — только последние 6 недель', () => {
  const s = life();
  s.sleep.nights['2026-08-01'] = { bed: '02:00', wake: '09:00' };
  const off = shareOf(s, TODAY, { sleep: false, onepct: false });
  assert.deepEqual(off.sleep, { targets: [], nights: {} });
  assert.equal(off.reviews['2026-10-12'].improvement, '');
  assert.deepEqual(off.reviews['2026-10-12'].sleep, {});
  assert.equal(JSON.stringify(off).includes('00:45'), false);
  const on = shareOf(s, TODAY);
  assert.equal(on.sleep.nights['2026-08-01'], undefined);
  assert.ok(Object.keys(on.sleep.nights).every(d => d >= D.addDays(TODAY, -(NIGHTS_KEEP - 1))));
  assert.deepEqual(on.sleep.targets.map(t => t.bed), ['01:00', '00:30']);
});

test('друг видит ровно то, что показал бы твой телефон: «3 из 9», серия, рекорд, сон, счётчик', () => {
  const s = life();
  const v = readShare(JSON.parse(JSON.stringify(shareOf(s, TODAY, { tz: 'America/Toronto' }))), at(TODAY, 18));
  assert.equal(v.today, TODAY);
  const mine = summaryOf(s, TODAY), theirs = summaryOf(v.F, v.today);
  for (const k of ['k', 'n', 'closed', 'streak', 'best', 'wc']) assert.equal(theirs[k], mine[k], k);
  assert.deepEqual(theirs.sh, mine.sh);
  assert.equal(theirs.w.name, 'Тренировка');
  assert.deepEqual(D.history(v.F, TODAY).marks, D.history(s, TODAY).marks);
  assert.deepEqual([mine.k, mine.n, mine.streak], [3, 8, 20]); // одиночный пропуск 8 октября прощён
});

test('друг не открывал приложение: у него уже новый день — сегодня «идёт», вчера закрыт или пропуск', () => {
  const s = life();
  closeDay(s, TODAY);
  const doc = JSON.parse(JSON.stringify(shareOf(s, TODAY, { tz: 'America/Toronto' })));
  const v = readShare(doc, at('2026-10-22', 9));
  assert.equal(v.today, '2026-10-22');
  assert.equal(v.day, TODAY);
  const sum = summaryOf(v.F, v.today);
  assert.deepEqual([sum.k, sum.closed], [0, false]);
  assert.equal(D.status(v.F, TODAY, v.today), 'closed');
  assert.equal(sum.streak, 21);
  // часы смотрящего отстали на сутки — день снимка всё равно «сегодня»
  assert.equal(readShare(doc, at('2026-10-20', 9)).today, TODAY);
});

test('чужой снимок — недоверенные данные: мусор → null, поля чистятся normalize', () => {
  for (const bad of [null, 5, 'x', [], { schema: 2 }, { meta: {} }]) assert.equal(readShare(bad), null);
  const s = life();
  const doc = JSON.parse(JSON.stringify(shareOf(s, TODAY)));
  doc.items[0].name = 'Я'.repeat(500);
  doc.items[0].color = 'url(javascript:alert(1))';
  doc.items[0].icon = '<img onerror=alert(1)>';
  doc.meta.hidden = ['0', 5, '999'];
  doc.meta.tz = 'Не/Пояс';
  const v = readShare(doc, at(TODAY, 12));
  assert.equal(v.F.items[0].name.length, 60);
  assert.equal(v.F.items[0].color, 'blue');
  assert.equal(v.F.items[0].icon, 'star');
  assert.deepEqual([...v.hidden], ['0']);
  assert.equal(v.today, TODAY);
});

test('лента: новые и убранные пункты, шаг отбоя, 1% недели, круглые серии, неделя счётчика — свежие сверху', () => {
  const s = life();
  const it = D.addItem(s, { name: 'Растяжка', note: 'перед сном', icon: 'heart', color: 'pink' }, false, '2026-10-19');
  D.archiveItem(s, s.items.find(i => i.name === 'Vocabulary').id, '2026-10-20');
  s.weekMarks[s.weekly[0].id].push('2026-10-21');
  const lak = s.items.find(i => i.name === 'Лак на ногти');
  D.addItem(s, { name: 'Тайный пункт', icon: 'eye', color: 'red' }, false, '2026-10-21');
  const secretId = s.items.at(-1).id;
  const v = readShare(JSON.parse(JSON.stringify(shareOf(s, TODAY, { tz: 'America/Toronto', hidden: [lak.id, secretId] }))), at(TODAY, 20));
  const feed = changes(v);
  const brief = feed.map(e => `${e.date} ${e.kind}` + (e.n ? ` ${e.n}` : '') + (e.item ? ` ${e.item.name}` : '') + (e.to ? ` ${e.from}→${e.to}` : '') + (e.text ? ` ${e.text}` : '') + (e.hidden ? ' (скрыт)' : ''));
  assert.deepEqual(brief, [
    `2026-10-21 week Тренировка`,
    `2026-10-21 add ${HIDDEN_NAME} (скрыт)`,
    '2026-10-20 remove Vocabulary',
    '2026-10-19 add Растяжка',
    '2026-10-18 step 01:00→00:30',
    '2026-10-18 onepct Книга в кровать',
    '2026-10-14 streak 14',
    '2026-10-06 streak 7',
    '2026-10-02 streak 3',
  ]);
  assert.equal(it.name, 'Растяжка');
  assert.equal(changes(v, 3).length, 3);
  // пункты шаблона в день посева — не «новые»
  assert.ok(!feed.some(e => e.kind === 'add' && e.date === '2026-09-30'));
  // сон и 1% скрыты — их нет в ленте
  const quiet = readShare(JSON.parse(JSON.stringify(shareOf(s, TODAY, { sleep: false, onepct: false }))), at(TODAY, 20));
  assert.ok(!changes(quiet).some(e => e.kind === 'step' || e.kind === 'onepct'));
});

test('снимок трёх лет жизни лёгкий: меньше 60 КБ (влезает в keepalive), лимит сервера — 256 КБ', () => {
  const s = mk('2023-10-21');
  for (let i = 0; i < 4; i++) D.addItem(s, { name: 'Пункт ' + i, note: 'подпись подлиннее, чем обычно бывает' }, false, '2024-01-0' + (i + 1));
  for (const d of D.range('2023-10-21', '2026-10-20')) {
    s.days[d] = { plan: D.activeIds(s), done: D.activeIds(s).filter((_, i) => (i + d.length + +d.slice(-2)) % 3) };
    s.sleep.nights[d] = { bed: '00:30', wake: '07:30' };
    if (+d.slice(-2) % 2) (s.weekMarks[s.weekly[0].id] ||= []).push(d);
  }
  const text = JSON.stringify(shareOf(s, TODAY, { tz: 'America/Toronto' }));
  assert.ok(new TextEncoder().encode(text).length < 60000, `${text.length} байт`);
  // и читается обратно: история — в окне трёх лет, последние недели — как у владельца
  const v = readShare(JSON.parse(text), at(TODAY, 12));
  assert.equal(v.F.createdAt, D.addDays(TODAY, -1095));
  const mine = D.history(s, TODAY).marks, theirs = D.history(v.F, TODAY).marks;
  for (const d of D.range(D.addDays(TODAY, -60), TODAY)) assert.equal(theirs[d], mine[d], d);
  const names = (st, ids) => ids.map(id => D.findItem(st, id).name);
  assert.deepEqual(names(v.F, v.F.days['2025-05-05'].done), names(s, s.days['2025-05-05'].done));
  assert.deepEqual(names(v.F, v.F.days['2025-05-05'].plan), names(s, s.days['2025-05-05'].plan));
});

test('битые дни в чужом снимке пропускаются, остальное читается', () => {
  const s = life();
  const doc = JSON.parse(JSON.stringify(shareOf(s, TODAY)));
  doc.days['2026-10-01'] = [7, '1111'];
  doc.days['2026-10-02'] = 'мусор';
  doc.days['2026-10-03'] = [0.5, '1'];
  doc.days['не-дата'] = [0, '1'];
  const v = readShare(doc, at(TODAY, 12));
  assert.equal(v.F.days['2026-10-01'], undefined);
  assert.equal(v.F.days['2026-10-02'], undefined);
  assert.equal(v.F.days['2026-10-03'], undefined);
  assert.equal(v.F.days['не-дата'], undefined);
  assert.deepEqual(v.F.days['2026-10-04'].done.length, 8);
  assert.equal(readShare({ ...doc, plans: 'x' }, at(TODAY, 12)).F.days[TODAY], undefined);
});

test('сон скрыт — «до 00:30» у пунктов не уходит; неделя закрыта — только день, без минут', () => {
  const s = life();
  const phone = s.items.find(i => i.beforeBed);
  const off = shareOf(s, TODAY, { tz: 'America/Toronto', sleep: false });
  assert.equal(off.items.find(i => i.name === phone.name).beforeBed, null);
  const on = shareOf(s, TODAY, { tz: 'America/Toronto' });
  assert.equal(on.items.find(i => i.name === phone.name).beforeBed, 30);
  assert.equal(on.reviews['2026-10-12'].closedAt, '2026-10-18');
  const v = readShare(JSON.parse(JSON.stringify(on)), at(TODAY, 20));
  assert.ok(changes(v).some(e => e.kind === 'onepct' && e.date === '2026-10-18'));
});

test('чужой снимок не подвесит вкладку: 1900 год, 3000 пунктов и день из будущего обрезаются', () => {
  const s = life();
  const doc = JSON.parse(JSON.stringify(shareOf(s, TODAY)));
  doc.createdAt = '1900-01-01';
  for (let i = 0; i < 3000; i++) doc.items.push({ id: 'x' + i, name: 'мусор' + i, icon: 'star', color: 'red', addedAt: '1900-01-01', archivedAt: null });
  doc.meta.day = '2099-01-01';
  const t0 = performance.now();
  const v = readShare(doc, at(TODAY, 12));
  const sum = summaryOf(v.F, v.today);
  changes(v);
  assert.ok(performance.now() - t0 < 1500, `${Math.round(performance.now() - t0)} мс`);
  assert.equal(v.today, TODAY, 'день из будущего не принят');
  assert.equal(v.F.items.length, 60);
  assert.ok(v.F.createdAt >= D.addDays(TODAY, -1095));
  assert.ok(sum.n <= 60);
});

test('чистка текста: без \\u0000 и половинок суррогатных пар, целые эмодзи остаются', () => {
  assert.equal(clean('a\u0000b\u0007c'), 'abc');
  assert.equal(clean('ok 😀'), 'ok 😀');
  assert.equal(clean('\uD83D'), '�');
  assert.equal(clean('\uDE00x'), '�x');
});

test('гонка недели: очко за закрытый день, ночь в цель и дело сверх минимума; у друга — из его снимка', () => {
  const s = life(); // пн 19 и вт 20 закрыты и отмечена «Тренировка», сегодня 3 из 8; шаг с 19-го — 00:30, отбой 00:45 — мимо
  const me = { F: s, today: TODAY, sleep: true };
  assert.deepEqual(weekScore(me, '2026-10-19'), { closed: 2, nights: 0, extra: 2, score: 4 });
  // прошлая неделя целиком: 7 закрытых дней, 7 ночей в цель (шаг тогда был 01:00), сверх минимума — ничего
  assert.deepEqual(weekScore(me, '2026-10-12'), { closed: 7, nights: 7, extra: 0, score: 14 });
  // тот же счёт — у друга из снимка; скрыл сон — ночи не в счёт
  const v = readShare(shareOf(s, TODAY, { tz: 'America/Toronto' }), at(TODAY, 20));
  assert.deepEqual(weekScore(v, '2026-10-12'), { closed: 7, nights: 7, extra: 0, score: 14 });
  assert.deepEqual(weekScore(v, '2026-10-19'), weekScore(me, '2026-10-19'));
  const hidden = readShare(shareOf(s, TODAY, { tz: 'America/Toronto', sleep: false }), at(TODAY, 20));
  assert.equal(hidden.sleep, false);
  assert.deepEqual(weekScore(hidden, '2026-10-12'), { closed: 7, nights: 0, extra: 0, score: 7 });
  // что ещё даст очки сегодня: день не закрыт, ночь отмечена, сверх минимума — ещё нет
  assert.deepEqual(scoreLeft(me), { day: true, night: false, extra: true });
  // сегодня закрыт и отмечена тренировка — +2 сразу; будущие дни недели не считаются
  closeDay(s, TODAY);
  D.toggleWeekMark(s, s.weekly[0].id, TODAY, TODAY);
  assert.deepEqual(weekScore(me, '2026-10-19'), { closed: 3, nights: 0, extra: 3, score: 6 });
  assert.deepEqual(scoreLeft(me), { day: false, night: false, extra: false });
  // новичок с середины недели: дни до посева и утро посева — не в счёт; сверх минимума ему негде — не предлагаем
  const fresh = D.seed(TODAY);
  fresh.sleep.nights['2026-10-20'] = { bed: '23:00', wake: '07:00' };
  assert.deepEqual(weekScore({ F: fresh, today: TODAY, sleep: true }, '2026-10-19'), { closed: 0, nights: 0, extra: 0, score: 0 });
  assert.deepEqual(scoreLeft({ F: fresh, today: TODAY, sleep: true }), { day: true, night: true, extra: false });
  // неделя, которая ещё не началась у этого «сегодня», — ноль
  assert.deepEqual(weekScore(me, '2026-10-26'), { closed: 0, nights: 0, extra: 0, score: 0 });
});

test('гонка недели: места по счёту, при равном — общее место, выше тот, у кого больше закрытых дней', () => {
  const r = ranked([
    { id: 'me', score: 3, closed: 2 }, { id: 'a', score: 4, closed: 2 }, { id: 'b', score: 3, closed: 3 }, { id: 'c', score: 0, closed: 0 },
  ]);
  assert.deepEqual(r.map(p => [p.id, p.place]), [['a', 1], ['b', 2], ['me', 2], ['c', 4]]);
  assert.deepEqual(ranked([{ id: 'me', score: 2, closed: 2 }, { id: 'a', score: 2, closed: 2 }]).map(p => [p.id, p.place]), [['me', 1], ['a', 1]]);
  assert.deepEqual(ranked([]), []);
});

test('закрытые разделы (v58) друзьям не уходят: ни названий, ни пунктов, ни отметок; счёт гонки тот же', () => {
  const s = life();
  const before = shareOf(s, TODAY, { tz: 'America/Toronto' });
  const sec = D.addSection(s, { name: 'Секретная работа', icon: 'briefcase', color: 'blue' }, TODAY, () => 'sec-1');
  const it = D.addSecItem(s, sec.id, { name: 'Тайный проект', note: 'никому' }, TODAY, () => 'sec-item-1');
  D.toggleSecMark(s, it.id, TODAY, TODAY);
  const snap = shareOf(s, TODAY, { tz: 'America/Toronto' });
  assert.deepEqual(snap, before, 'снимок не изменился');
  const text = JSON.stringify(snap);
  for (const secret of ['Секретная работа', 'Тайный проект', 'никому', 'sec-1', 'sec-item-1', 'secMarks', 'sections']) assert.ok(!text.includes(secret), secret);
  const v = readShare(JSON.parse(text), at(TODAY, 20));
  assert.deepEqual([v.F.sections, v.F.secMarks], [[], {}]);
  assert.deepEqual(weekScore(v, '2026-10-19'), weekScore(readShare(JSON.parse(JSON.stringify(before)), at(TODAY, 20)), '2026-10-19'));
});

test('чужой снимок с id «constructor» не роняет сводку и гонку', () => {
  const snap = JSON.parse(JSON.stringify(shareOf(life(), TODAY, { tz: 'America/Toronto' })));
  snap.weekly.unshift({ id: 'constructor', name: 'ловушка', perWeek: 3, icon: 'star', color: 'red', addedAt: '2026-09-30' });
  snap.items.push({ id: 'toString', name: 'ловушка', icon: 'star', color: 'red', addedAt: '2026-09-30' });
  const v = readShare(snap, at(TODAY, 20));
  assert.ok(v);
  assert.doesNotThrow(() => summaryOf(v.F, v.today));
  assert.doesNotThrow(() => weekScore(v, '2026-10-19'));
  assert.ok(!v.F.weekly.some(w => w.id === 'constructor') && !v.F.items.some(i => i.id === 'toString'));
});

test('открытый раздел уходит с пунктами и отметками за три недели; закрытый и выключенный — нет', () => {
  const s = life();
  const id = (() => { let n = 0; return () => 'sec-' + ++n; })();
  const work = D.addSection(s, { name: 'Работа', icon: 'briefcase', color: 'blue' }, '2026-10-01', id);
  const focus = D.addSecItem(s, work.id, { name: 'Фокус', note: '90 минут', icon: 'clock', color: 'indigo' }, '2026-10-01', id);
  const mail = D.addSecItem(s, work.id, { name: 'Почта' }, '2026-10-01', id);
  const hobby = D.addSection(s, { name: 'Тайное хобби' }, '2026-10-01', id);
  D.addSecItem(s, hobby.id, { name: 'Тайный пункт' }, '2026-10-01', id);
  const off = D.addSection(s, { name: 'Выключенный' }, '2026-10-01', id);
  off.on = false;
  s.secMarks[focus.id] = ['2026-09-29', '2026-10-02', '2026-10-08', '2026-10-15', '2026-10-21'];
  s.secMarks[mail.id] = ['2026-10-20'];
  const snap = shareOf(s, TODAY, { tz: 'America/Toronto', sections: [work.id, off.id, 'нет такого'] });
  assert.equal(snap.sections.length, 1);
  const text = JSON.stringify(snap);
  for (const secret of ['Тайное хобби', 'Тайный пункт', 'Выключенный', 'sec-']) assert.ok(!text.includes(secret), secret);
  const [sec] = snap.sections;
  assert.deepEqual([sec.name, sec.icon, sec.color, sec.items.length], ['Работа', 'briefcase', 'blue', 2]);
  assert.equal(sec.items[0].m, '010000010000001000001', 'три недели: 01.10 — первая буква, 21.10 — последняя');
  assert.equal(sec.items[0].m.length, SEC_DAYS);
  assert.equal(sec.d, '0'.repeat(SEC_DAYS), 'день раздела без записей — нули');
  assert.equal('t' in sec, false, 'записей с текстом нет — поля нет');
  assert.equal(new Set([...snap.items, ...snap.weekly, sec, ...sec.items].map(x => x.id)).size, snap.items.length + snap.weekly.length + 3, 'id не пересекаются');
  const v = readShare(JSON.parse(text), at(TODAY, 20));
  assert.equal(v.F.sections.length, 1);
  const [fs] = v.F.sections;
  assert.deepEqual(fs.items.map(i => i.name), ['Фокус', 'Почта']);
  assert.deepEqual(v.F.secMarks[fs.items[0].id], ['2026-10-02', '2026-10-08', '2026-10-15', '2026-10-21'], 'старше трёх недель — не уходит');
  assert.deepEqual(D.secDay(v.F, fs, v.today), { items: fs.items, k: 1, n: 2, rec: null, active: true });
  // гонка: открытый раздел — дело сверх минимума (сегодня 21-го), закрытый — нет
  const closed = readShare(JSON.parse(JSON.stringify(shareOf(s, TODAY, { tz: 'America/Toronto' }))), at(TODAY, 20));
  assert.deepEqual([weekScore(v, '2026-10-19').extra, weekScore(closed, '2026-10-19').extra], [3, 2]);
  // без открытых разделов снимок прежний — без поля sections
  assert.equal('sections' in shareOf(s, TODAY, { tz: 'America/Toronto' }), false);
});

test('чужие разделы — недоверенные данные: строка отметок обрезается, дни из будущего и мусор выброшены', () => {
  const snap = JSON.parse(JSON.stringify(shareOf(life(), TODAY, { tz: 'America/Toronto' })));
  snap.sections = [
    { id: 's1', name: 'Хобби', icon: 'heart', color: 'orange', items: [{ id: 's2', name: 'Гитара', m: '1'.repeat(500) }, { id: '__proto__', name: 'x', m: '1' }, { id: 's3', name: 'y', m: 42 }] },
    'мусор',
  ];
  const v = readShare(snap, at(TODAY, 20));
  assert.deepEqual(v.F.sections.map(x => x.items.map(i => i.id)), [['s2', 's3']]);
  assert.equal(v.F.secMarks.s2.length, SEC_DAYS, 'не больше трёх недель');
  assert.equal(v.F.secMarks.s2.at(-1), TODAY);
  assert.equal(v.F.secMarks.s3, undefined);
  assert.equal(Object.getPrototypeOf(v.F.secMarks), Object.prototype);
  // день раздела: строка обрезается, текст — только строкой и не длиннее SEC_NOTE_MAX, мусор — пустая отметка
  snap.sections = [{ id: 's1', name: 'Учёба', d: '1'.repeat(500), t: { [TODAY]: 'х'.repeat(900), '2026-10-20': 42, 'не дата': 'x', constructor: 'x' } }];
  const w = readShare(snap, at(TODAY, 20));
  const days = w.F.secDays.s1;
  assert.equal(Object.keys(days).length, SEC_DAYS);
  assert.equal(days[TODAY].length, D.SEC_NOTE_MAX);
  assert.equal(days['2026-10-20'], '');
  assert.equal(Object.getPrototypeOf(w.F.secDays), Object.prototype);
});

test('«Что сделано» друзьям (v60): у открытого раздела — отметки дня за три недели и записи за неделю; в ленте — записи', () => {
  const s = life();
  const study = D.addSection(s, { name: 'Учёба', icon: 'cap', color: 'purple' }, '2026-10-01', () => 'sec-study');
  const secret = D.addSection(s, { name: 'Тайный раздел' }, '2026-10-01', () => 'sec-secret');
  s.secDays[study.id] = { '2026-10-10': 'давняя запись', '2026-10-16': '', '2026-10-19': 'домашка', [TODAY]: 'ф'.repeat(250) };
  s.secDays[secret.id] = { [TODAY]: 'никому' };
  const snap = shareOf(s, TODAY, { tz: 'America/Toronto', sections: [study.id] });
  const text = JSON.stringify(snap);
  for (const x of ['Тайный раздел', 'никому', 'давняя запись']) assert.ok(!text.includes(x), x);
  const [sec] = snap.sections;
  assert.equal(sec.d.length, SEC_DAYS);
  assert.equal(sec.d.slice(-6), '100101', '16.10, 19.10 и сегодня');
  assert.deepEqual(Object.keys(sec.t).sort(), ['2026-10-19', TODAY], 'тексты — за неделю, пустая отметка — без текста');
  assert.equal(sec.t[TODAY].length, 200);
  const v = readShare(JSON.parse(text), at(TODAY, 20));
  const [fs] = v.F.sections;
  assert.deepEqual(v.F.secDays[fs.id], { '2026-10-10': '', '2026-10-16': '', '2026-10-19': 'домашка', [TODAY]: 'ф'.repeat(200) }, 'старая запись — только отметкой');
  assert.deepEqual(D.secDay(v.F, fs, v.today), { items: [], k: 0, n: 0, rec: 'ф'.repeat(200), active: true });
  const notes = changes(v).filter(e => e.kind === 'note');
  assert.deepEqual(notes.map(e => [e.date, e.section.name, e.text.length]), [[TODAY, 'Учёба', 200], ['2026-10-19', 'Учёба', 7]]);
  // эмодзи на стыке 199/200: половинка в jsonb — отказ сервера, поэтому режем до половинки, а не посреди неё
  s.secDays[study.id][TODAY] = 'а'.repeat(199) + '📚' + 'б'.repeat(50);
  const t = shareOf(s, TODAY, { tz: 'America/Toronto', sections: [study.id] }).sections[0].t[TODAY];
  assert.equal(t, 'а'.repeat(199));
  assert.doesNotMatch(t, /[\uD800-\uDFFF]/);
  // в ленте — не больше трёх свежих записей: ежедневные записи не вытесняют новые пункты
  for (const d of D.range('2026-10-15', TODAY)) s.secDays[study.id][d] = 'каждый день ' + d;
  const feed = changes(readShare(JSON.parse(JSON.stringify(shareOf(s, TODAY, { tz: 'America/Toronto', sections: [study.id] }))), at(TODAY, 20)));
  assert.equal(feed.filter(e => e.kind === 'note').length, 3);
  assert.deepEqual(feed.filter(e => e.kind === 'note').map(e => e.date), [TODAY, '2026-10-20', '2026-10-19']);
  // раздел без пунктов — тоже сверх минимума: 19-го уже была тренировка, сегодня — запись
  assert.deepEqual(weekScore(v, '2026-10-19').extra, 3);
});

// ---------- вместе (v64): новое у друзей, одинаковые привычки, неделя группы

const NOW = at(TODAY, 18);
// Человек, каким его видит друг: снимок по проводу и обратно.
const seen = (s, o = {}) => readShare(JSON.parse(JSON.stringify(shareOf(s, o.day || TODAY, { tz: o.tz || 'America/Toronto', hidden: o.hidden || [] }))), o.now || NOW);
const friend = (s, o = {}) => ({ id: o.id || 'p-1', name: o.name || 'Саша', view: s && seen(s, o), since: o.since || '', joined: o.joined || '' });
const add = (s, name, date, over = {}, weekly = false) => {
  const it = D.addItem(s, { icon: 'drop', name, note: '', color: 'blue', beforeBed: null, perWeek: 3, who: '', ...over }, weekly, date);
  if (!weekly && s.days[date]) s.days[date].plan = D.activeIds(s);
  return it;
};

test('ключ новой привычки: постоянный, не выдаёт uuid; в снимке — только у видимых, добавленных за неделю', () => {
  const s = life();
  const it = add(s, 'Холодный душ', TODAY), old = add(s, 'Давняя', '2026-10-14'), week = add(s, 'Бег', '2026-10-16', {}, true), priv = add(s, 'Тайна', TODAY);
  assert.match(itemKey(it.id), /^[a-z0-9]{1,8}$/);
  assert.notEqual(itemKey(it.id), itemKey(old.id));
  const snap = shareOf(s, TODAY, { tz: 'America/Toronto', hidden: [priv.id] });
  const keys = Object.values(snap.meta.fresh);
  assert.deepEqual(keys.sort(), [itemKey(it.id), itemKey(week.id)].sort(), 'неделя прошла — ключа нет; скрытому — тоже');
  assert.ok(!JSON.stringify(snap).includes(it.id), 'uuid не уходит');
  assert.equal(shareOf(life(), TODAY, { tz: 'America/Toronto' }).meta.fresh, undefined, 'нет новых — снимок прежний');
  // чужие ключи — недоверенные: только известные номера и короткая латиница
  const raw = JSON.parse(JSON.stringify(snap));
  raw.meta.fresh = { ...raw.meta.fresh, 99: 'abc', 0: '<b>', 1: 'x'.repeat(20) };
  assert.deepEqual(Object.values(readShare(raw, NOW).fresh).sort(), keys.sort());
  assert.deepEqual(readShare({ ...raw, meta: { ...raw.meta, fresh: ['a'] } }, NOW).fresh, {});
});

test('новое у друзей: новая привычка — три дня, свежие сверху; скрытая, стартовый набор и переезд под тем же именем — не новость', () => {
  const s = life();
  const it = add(s, 'Холодный душ', TODAY, { note: 'после зарядки' }), run = add(s, 'Бег', '2026-10-20', {}, true);
  const priv = add(s, 'Тайна', TODAY);
  add(s, 'Старое', '2026-10-18');
  D.updateItem(s, s.items[1].id, { ...s.items[1], name: 'Растяжка' });
  add(s, 'растяжка!', TODAY, {}, true); // пункт стал счётчиком — не новость
  const news = newsOf([friend(s, { hidden: [priv.id] })]);
  assert.deepEqual(news.map(e => [e.kind, e.item?.name, e.weekly, e.date]), [['add', 'Холодный душ', false, TODAY], ['add', 'Бег', true, '2026-10-20']]);
  assert.deepEqual(news.map(e => e.five), [itemKey(it.id), itemKey(run.id)]);
  assert.equal(news[0].person.name, 'Саша');
  // ключ карточки — один и тот же, пока привычка та же: переставили пункты — карточка не вернётся
  s.items.unshift(s.items.pop());
  assert.deepEqual(newsOf([friend(s, { hidden: [priv.id] })]).map(e => e.key).sort(), news.map(e => e.key).sort());
  assert.equal(newsOf([friend(mk(TODAY))]).length, 0, 'первый день друга: весь его минимум — не новости');
  assert.deepEqual(newsOf([friend(null)]), [], 'снимка ещё нет');
});

test('новое у друзей: раньше, чем стали видеть друг друга, — не новость; вошёл в группу — новость и без снимка', () => {
  const s = life();
  add(s, 'Вчерашняя', '2026-10-20');
  add(s, 'Сегодняшняя', TODAY);
  assert.deepEqual(newsOf([friend(s, { since: at(TODAY, 9).toISOString() })]).map(e => e.item.name), ['Сегодняшняя']);
  const joined = at(TODAY, 10).toISOString();
  const [j, ...rest] = newsOf([{ ...friend(null, { id: 'p-2', name: 'Ира' }), since: joined, joined }], NOW);
  assert.deepEqual([j.kind, j.date, j.person.name, rest.length], ['join', TODAY, 'Ира', 0]);
  // и живёт те же три дня — со снимком и без
  for (const S of [null, life()]) {
    const on = d => newsOf([friend(S, { since: at(d, 10).toISOString(), joined: at(d, 10).toISOString() })], NOW).filter(e => e.kind === 'join').length;
    assert.deepEqual(['2026-10-18', '2026-10-19'].map(on), [0, 1]);
  }
});

test('новое у друзей: перебрал минимум — одна карточка на все новые привычки; одна-две — каждая своя', () => {
  const s = life(), other = life();
  add(s, 'Первая', '2026-10-20');
  add(s, 'Вторая', '2026-10-20');
  const two = newsOf([friend(s)]);
  assert.deepEqual(bundled(two), two);
  const last = add(s, 'Третья', TODAY);
  add(other, 'Чужая', TODAY);
  const news = newsOf([friend(s), friend(other, { id: 'p-2', name: 'Ира' })]), [many, one, ...rest] = bundled(news);
  assert.deepEqual([many.kind, many.person.name, one.kind, one.item.name, rest.length], ['many', 'Саша', 'add', 'Чужая', 0]);
  assert.deepEqual(many.list.map(e => e.item.name), ['Третья', 'Первая', 'Вторая'], 'свежие сверху');
  assert.deepEqual(many.keys, news.filter(e => e.person === many.person).map(e => e.key), 'закрывается разом');
  assert.deepEqual([many.five, many.date], [itemKey(last.id), TODAY]);
});

test('новое у друзей: круглая серия — с недели, в свой день и назавтра; ключ — на серию', () => {
  const s = mk('2026-10-14');
  for (const d of D.range('2026-10-14', TODAY)) closeDay(s, d);
  D.toggleDone(s, TODAY, s.items[0].id, TODAY); // сегодня ещё не закрыт — серия 7 со вчера
  const [e] = newsOf([friend(s)]);
  assert.deepEqual([e.kind, e.n, e.date, e.five], ['streak', 7, '2026-10-20', '']);
  D.toggleDone(s, TODAY, s.items[0].id, TODAY);
  assert.deepEqual(newsOf([friend(s)]), [], '8 — не круглая');
  const three = mk('2026-10-19');
  for (const d of D.range('2026-10-19', TODAY)) closeDay(three, d);
  assert.deepEqual(newsOf([friend(three)]), [], 'серия 3 — у каждого, не новость');
});

test('«Вместе»: у кого та же привычка и отмечена ли сегодня — по его дню; скрытая не выдаётся', () => {
  const a = life(), b = mk('2026-10-01');
  const book = a.items[2]; // «Развитие» — третья, у a сегодня отмечена
  D.updateItem(b, b.items[4].id, { ...b.items[4], name: ' развитие ' });
  b.days[TODAY] = { plan: D.activeIds(b), done: [] };
  const map = togetherOf([friend(a, { id: 'a' }), friend(b, { id: 'b' }), friend(null, { id: 'c' })]);
  assert.deepEqual(map.get(D.habitKey(book.name)).map(x => [x.person.id, x.done]), [['a', true], ['b', false]]);
  assert.deepEqual(map.get(D.habitKey('Тренировка')).map(x => [x.person.id, x.done]), [['a', false], ['b', false]], 'счётчики — тоже');
  const lak = a.items.find(i => i.name === 'Лак на ногти');
  const hid = togetherOf([friend(a, { hidden: [lak.id] })]);
  assert.equal(hid.has(D.habitKey('Лак на ногти')), false);
  assert.equal(hid.has(D.habitKey(HIDDEN_NAME)), false);
});

test('неделя группы: плитка — закрытый день; пропуск — просто закрытая плитка; «все вместе» — только когда у всех', () => {
  const a = life(), b = mk('2026-10-20'); // b — со вторника
  closeDay(b, '2026-10-20');
  closeDay(b, TODAY);
  const w = groupWeek([seen(a), seen(b), null], '2026-10-19');
  assert.deepEqual(w.rows[0], ['closed', 'closed', 'pending', 'future', 'future', 'future', 'future']);
  assert.deepEqual(w.rows[1], ['none', 'closed', 'closed', 'future', 'future', 'future', 'future']);
  assert.deepEqual(w.rows[2], Array(7).fill('none'), 'снимка ещё нет');
  assert.deepEqual([w.closed, w.can], [4, 7 + 6]);
  assert.deepEqual(w.all, Array(7).fill(false), 'третий молчит — «все» не скажем');
  assert.deepEqual(groupWeek([seen(a), seen(b)], '2026-10-19').all, [false, true, false, false, false, false, false]);
  const past = groupWeek([seen(a), seen(a)], '2026-10-05');
  assert.equal(past.rows[0][3], 'none', '8 октября — пропуск: без красного, как «ещё не было»');
  assert.deepEqual([past.closed, past.can], [12, 14]);
  assert.deepEqual(groupWeek([seen(a)], '2026-10-05').all, Array(7).fill(false), 'один — ещё не «все»');
});
