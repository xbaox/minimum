// Минимум v2 — чистая логика: даты, план дня, серия, сон, итоги недели. Без DOM.

import { ICON_IDS, ICON_GROUPS, DEFAULT_ICON } from './icons.js';

export const DAY_START_HOUR = 4;
export const MAX_DAILY = 10;
// Разделы (v58): «Работа», «Хобби» и свои — отдельно от минимума. Пределы — против мусора, не против человека.
export const MAX_SECTIONS = 8;
export const MAX_SEC_ITEMS = 20;
export const SECTION_NAME_MAX = 30;
export const SEC_NOTE_MAX = 300; // запись «Что сделано» — одна-две фразы
export const SINCE = '2026-07-20';
// Палитра плиток: под белый значок, контраст ≥ 3:1 (считает tests/style.test.js).
export const COLORS = ['red', 'orange', 'yellow', 'green', 'mint', 'teal', 'blue', 'indigo', 'purple', 'pink', 'brown', 'gray'];
export const DEFAULT_COLOR = 'blue';
export const LATEST_BED = '03:00';
export const EVENING_HOUR = 18; // вечер — с 18:00 до границы дня 04:00
export const CHOICES = ['earlier30', 'earlier15', 'keep', 'later15'];
// Круглые даты серии — праздник закрытия дня чуть больше. 66 — средний срок, за который действие становится привычкой.
export const MILESTONES = [3, 7, 14, 21, 30, 50, 66, 100];
export const isMilestone = n => MILESTONES.includes(n) || (n > 100 && n % 50 === 0);
// Круглые голоса «я» (v61) — праздник крупнее: голосов больше, чем дней серии, поэтому и шаг крупнее. Только
// круглые числа — подпись так и говорит: «100-й голос за — круглое число».
export const VOTE_MILESTONES = [10, 25, 50, 100, 150, 200, 250, 300, 400, 500];
export const isVoteMilestone = n => VOTE_MILESTONES.includes(n) || (n > 500 && n % 250 === 0);

// Тема (v61): небо за экраном — по сезону (по умолчанию) или своя. Сезоны — северные, по месяцу логического дня;
// с 20 декабря по 10 января сезон — Новый год (гирлянда и снег), в четыре недели китайского Нового года — красные
// фонарики (v66). Дождь — только своим выбором.
export const THEME_IDS = ['season', 'winter', 'spring', 'summer', 'autumn', 'newyear', 'lunar', 'rain', 'none'];
export const seasonOf = date => {
  const m = +String(date).slice(5, 7), d = +String(date).slice(8, 10);
  if ((m === 12 && d >= 20) || (m === 1 && d <= 10)) return 'newyear';
  if (lunarWeek(date) >= 0) return 'lunar';
  return m === 12 || m <= 2 ? 'winter' : m <= 5 ? 'spring' : m <= 8 ? 'summer' : 'autumn';
};
export const skyOf = (theme, date) => (theme === 'none' ? '' : THEME_IDS.includes(theme) && theme !== 'season' ? theme : seasonOf(date));

// ---------- даты: календарная арифметика по YYYY-MM-DD через UTC, переходы времени не сдвигают дни

const pad = n => String(n).padStart(2, '0');
const toUTC = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const fromUTC = ms => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
export const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && fromUTC(toUTC(s)) === s;
export const isTime = s => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
export const addDays = (s, n) => fromUTC(toUTC(s) + n * 864e5);
export const diffDays = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 864e5);
export const weekday = s => (new Date(toUTC(s)).getUTCDay() + 6) % 7; // 0 = пн … 6 = вс
export const weekStart = s => addDays(s, -weekday(s));
export const range = (a, b) => {
  const out = [];
  for (let d = a; d <= b; d = addDays(d, 1)) out.push(d);
  return out;
};
const minD = (a, b) => (a < b ? a : b);
const maxD = (a, b) => (a > b ? a : b);

// Китайский Новый год — четыре недели: приготовления, сам праздник, гулянья и Праздник фонарей на пятнадцатый день.
// Дата плавает по луне, поэтому списком; кончится список — эти недели будут обычными. По ним — и красные фонарики на
// экране (seasonOf), и картины недели группы (pictures.js).
const LUNAR = ['2026-02-17', '2027-02-06', '2028-01-26', '2029-02-13', '2030-02-03', '2031-01-23', '2032-02-11', '2033-01-31', '2034-02-19', '2035-02-08',
  '2036-01-28', '2037-02-15', '2038-02-04', '2039-01-24', '2040-02-12', '2041-02-01', '2042-01-22', '2043-02-10', '2044-01-30', '2045-02-17'];
const lunar = new Map(LUNAR.flatMap(day => [0, 1, 2, 3].map(n => [addDays(weekStart(day), 7 * (n - 1)), n])));
// Какая это неделя праздника: 0…3; не праздник — −1.
export const lunarWeek = date => lunar.get(weekStart(date)) ?? -1;

export function logicalDate(now = new Date()) {
  const cal = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return now.getHours() < DAY_START_HOUR ? addDays(cal, -1) : cal;
}

// Через сколько мс наступит следующий логический день (локальный конструктор сам учитывает переход времени).
export function msToNextDay(now = new Date()) {
  const [y, m, d] = addDays(logicalDate(now), 1).split('-').map(Number);
  return new Date(y, m - 1, d, DAY_START_HOUR).getTime() - now.getTime();
}

// ---------- время HH:MM

export const toMin = t => +t.slice(0, 2) * 60 + +t.slice(3, 5);
export const norm = t => (toMin(t) < 720 ? toMin(t) + 1440 : toMin(t)); // ночь идёт после вечера
export const fmtTime = m => {
  m = ((Math.round(m) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
};
export const shiftTime = (t, d) => fmtTime(toMin(t) + d);
export const deadline = (step, before) => shiftTime(step, -before);
// Минуты «сейчас» в шкале norm(): после полуночи — продолжение вечера.
export const nowNorm = d => {
  const m = d.getHours() * 60 + d.getMinutes();
  return m < 720 ? m + 1440 : m;
};
// Сколько минут до HH:MM этой ночью (меньше нуля — уже прошло).
export const untilMin = (d, t) => norm(t) - nowNorm(d);

// ---------- пункты

export const makeId = () =>
  globalThis.crypto?.randomUUID?.() ?? 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2);

export const activeItems = s => s.items.filter(i => !i.archivedAt);
export const activeIds = s => activeItems(s).map(i => i.id);
export const findItem = (s, id) => s.items.find(i => i.id === id) || s.weekly.find(i => i.id === id);

// Неразрывный пробел держит число с единицей и «до» со временем на одной строке.
const NB = '\u00a0';
// Шаблон нового телефона — базовый минимум, который выполним в плохой день; подпись — «когда / после чего».
// Свои пункты и недельные счётчики человек добавляет сам. «Телефон на кухню» держит дедлайн перед отбоем.
const TEMPLATE_ITEMS = [ // по ходу дня; подписи без «встал/лёг» — пол человека неизвестен; последнее — «я» пункта (v61)
  ['glass', 'Стакан воды', 'сразу после подъёма', 'teal', null, 'человек, который бережёт здоровье'],
  ['dumbbell', 'Зарядка', `5${NB}минут · после воды`, 'red', null, 'спортивный человек'],
  ['notebook', 'План на завтра', `3${NB}главных дела · после ужина`, 'yellow', null, 'организованный человек'],
  ['phone', 'Телефон на кухню', 'будильник заведён — и на кухню', 'indigo', 30, 'человек, который высыпается'],
  ['book', 'Чтение', `10${NB}страниц · в кровати вместо телефона`, 'purple', null, 'читающий человек'],
];
const TEMPLATE_WEEKLY = [];
// Первая настройка предлагает ещё шесть пунктов — того же рода: малые, с «когда / после чего».
const EXTRA_ITEMS = [
  ['heart', 'Растяжка', `5${NB}минут · перед душем`, 'green', null, 'человек, который заботится о себе'],
  ['globe', 'Английский', `10${NB}минут · после завтрака`, 'blue', null, 'человек, который говорит по-английски'],
  ['leaf', 'Прогулка', `15${NB}минут · на воздухе`, 'mint', null, 'человек, который много двигается'],
  ['pencil', 'Дневник', `3${NB}строки · перед сном`, 'brown', null, 'осознанный человек'],
  ['shirt', 'Одежда на завтра', 'с вечера', 'pink', null, 'собранный человек'],
  ['pill', 'Витамины', 'с завтраком', 'orange', null, 'человек, который бережёт здоровье'],
];
// Подсказки первой настройки: сначала шаблон (он уже выбран), потом ещё шесть на выбор.
export const SUGGESTIONS = [...TEMPLATE_ITEMS, ...EXTRA_ITEMS].map(([icon, name, note, color, beforeBed, who]) => ({ icon, name, note, color, beforeBed, who }));
// «Я» закрытого дня у нового телефона (v61): закрыл весь минимум — голос за него.
export const DAY_WHO = 'дисциплинированный человек';

// since — «в системе с»: у нового телефона — сегодня; сброс к шаблону передаёт прежнюю дату.
// ui.setup — новый телефон начинает с первой настройки (v58).
export function seed(today, id = makeId, since = today) {
  return {
    schema: 1,
    createdAt: today,
    since: isDate(since) ? since : today,
    items: TEMPLATE_ITEMS.map(([icon, name, note, color, beforeBed, who]) =>
      ({ id: id(), icon, name, note, color, beforeBed, who, addedAt: today, archivedAt: null })),
    weekly: TEMPLATE_WEEKLY.map(([icon, name, note, color, perWeek]) =>
      ({ id: id(), icon, name, note, color, perWeek, addedAt: today, archivedAt: null })),
    days: {},
    weekMarks: {},
    sleep: { goalBed: '23:30', goalWake: '07:30', targets: [{ from: today, bed: '01:00' }], nights: {} },
    reviews: {},
    sections: [],
    secMarks: {},
    secDays: {},
    tasks: {},
    dayWho: DAY_WHO,
    ui: { welcomeSeen: false, news: '', lastExport: '', setup: true, theme: 'season' },
  };
}

// Обрезка по длине без половинки эмодзи (суррогатной пары) на конце.
const cut = (s, max) => {
  s = s.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(s) ? s.slice(0, -1) : s;
};

// Поля формы → чистые значения; null, если название пустое.
export function cleanFields(f, weekly) {
  // Одна строка: из поля могли вставить переносы. Неразрывные пробелы («5 минут») остаются.
  const line = v => String(v ?? '').replace(/[\t\n\v\f\r\u2028\u2029]+/g, ' ').trim();
  const name = cut(line(f.name), 60);
  if (!name) return null;
  const out = {
    icon: ICON_IDS.includes(f.icon) ? f.icon : DEFAULT_ICON,
    name,
    note: cut(line(f.note), 120),
    color: COLORS.includes(f.color) ? f.color : DEFAULT_COLOR,
    who: cleanWho(f.who),
  };
  if (weekly) out.perWeek = Math.min(7, Math.max(1, Math.round(+f.perWeek) || 3));
  else {
    const b = Math.round(+f.beforeBed);
    out.beforeBed = f.beforeBed == null || f.beforeBed === '' || !(b >= 1) ? null : Math.min(240, b);
  }
  return out;
}

export function addItem(s, f, weekly, today, id = makeId) {
  const c = cleanFields(f, weekly);
  if (!c) return null;
  const item = { id: id(), ...c, addedAt: today, archivedAt: null };
  (weekly ? s.weekly : s.items).push(item);
  return item;
}

export function updateItem(s, id, f) {
  const item = findItem(s, id);
  const c = item && cleanFields(f, s.weekly.includes(item));
  if (!c) return false;
  if (f.who === undefined) c.who = item.who; // правка без «я» его не стирает
  Object.assign(item, c);
  return true;
}

// Сдвиг среди активных пунктов своего списка: dir = −1 вверх, +1 вниз.
export function moveItem(s, id, dir) {
  const list = s.items.some(i => i.id === id) ? s.items : s.weekly;
  const act = list.filter(i => !i.archivedAt);
  const k = act.findIndex(i => i.id === id);
  const other = act[k + dir];
  if (k < 0 || !other) return false;
  const a = list.indexOf(act[k]), b = list.indexOf(other);
  [list[a], list[b]] = [list[b], list[a]];
  return true;
}

export function archiveItem(s, id, today) {
  const item = findItem(s, id);
  if (!item || item.archivedAt) return false;
  item.archivedAt = today;
  return true;
}

export function restoreItem(s, id) {
  const item = findItem(s, id);
  if (!item || !item.archivedAt) return false;
  item.archivedAt = null;
  return true;
}

// Пункт от Claude (v68, решение владельца): из ящика на сервере (supabase/inbox.sql) — в минимум или в счётчики.
// → added | restored (убранный раньше вернулся с историей) | exists | full (11-й пункт — решает владелец) | bad,
// '' — ещё рано: день не наступил или сегодня уже закрыто (новый пункт открыл бы его заново).
// id пункта — id из ящика: ответ серверу потерялся — повтор копии не даст.
export function takeInbox(s, v, today) {
  const weekly = v?.kind === 'weekly', c = cleanFields(v || {}, weekly);
  if (!c || badId(v.id)) return 'bad';
  if (findItem(s, v.id)) return 'added';
  const key = habitKey(c.name), same = i => habitKey(i.name) === key;
  if ([...s.items, ...s.weekly].some(i => !i.archivedAt && same(i))) return 'exists';
  if (isDate(v.start) && v.start > today) return '';
  if (!weekly && status(s, today, today) === 'closed') return '';
  if (!weekly && activeItems(s).length >= MAX_DAILY) return 'full';
  const list = weekly ? s.weekly : s.items;
  const old = list.find(same);
  const item = old || { id: v.id, ...c, addedAt: today, archivedAt: null };
  if (old) {
    Object.assign(old, c, { archivedAt: null, note: c.note || old.note, who: c.who || old.who });
    list.splice(list.indexOf(old), 1);
  }
  const k = v.after ? list.findIndex(i => !i.archivedAt && habitKey(i.name) === habitKey(v.after)) : -1;
  list.splice(k < 0 ? list.length : k + 1, 0, item);
  return old ? 'restored' : 'added';
}

// ---------- разделы (v58): «Работа», «Хобби» и свои. Отдельно от минимума: план дня, серия, кольца и итоги
// их не видят; друзьям — только открытые. Отметка пункта — дата в secMarks; пропусков нет — раздел не обязательство.
// «Что сделано» (v60) — отметка дня самого раздела и запись одной строкой, без пунктов: secDays[id][дата] = текст
// (пустой — просто отметка). В гонке день с делом в разделе или недельным счётчиком — очко «сверх минимума».

export const findSection = (s, id) => s.sections.find(x => x.id === id) || null;

export function findSecItem(s, id) {
  for (const section of s.sections) {
    const item = section.items.find(i => i.id === id);
    if (item) return { section, item };
  }
  return null;
}

// Поля раздела → чистые значения; null, если название пустое.
export function cleanSection(f) {
  const c = cleanFields({ name: f?.name, icon: f?.icon, color: f?.color, who: f?.who }, false);
  return c && { name: cut(c.name, SECTION_NAME_MAX), icon: c.icon, color: c.color, who: c.who };
}

// Пункт раздела — как пункт минимума, только без привязки к отбою.
function secFields(f) {
  const c = cleanFields(f, false);
  if (!c) return null;
  delete c.beforeBed;
  delete c.who; // «я» — у раздела целиком
  return c;
}

export function addSection(s, f, today, id = makeId) {
  const c = cleanSection(f);
  if (!c || s.sections.length >= MAX_SECTIONS) return null;
  const sec = { id: id(), ...c, on: true, addedAt: today, items: [] };
  s.sections.push(sec);
  return sec;
}

export function updateSection(s, id, f) {
  const sec = findSection(s, id);
  const c = sec && cleanSection(f);
  if (!c) return false;
  if (f.who === undefined) c.who = sec.who;
  Object.assign(sec, c);
  return true;
}

// Выключенный раздел пропадает с «Сегодня», пункты и отметки остаются.
export function setSectionOn(s, id, on) {
  const sec = findSection(s, id);
  if (!sec) return false;
  sec.on = !!on;
  return true;
}

// Удалить раздел — вместе с пунктами, их отметками и записями дня (в интерфейсе — через подтверждение).
export function removeSection(s, id) {
  const k = s.sections.findIndex(x => x.id === id);
  if (k < 0) return false;
  for (const it of s.sections[k].items) delete s.secMarks[it.id];
  delete s.secDays[id];
  s.sections.splice(k, 1);
  return true;
}

const swap = (list, k, dir) => {
  const j = k + dir;
  if (k < 0 || j < 0 || j >= list.length) return false;
  [list[k], list[j]] = [list[j], list[k]];
  return true;
};

export const moveSection = (s, id, dir) => swap(s.sections, s.sections.findIndex(x => x.id === id), dir);

export function addSecItem(s, sectionId, f, today, id = makeId) {
  const sec = findSection(s, sectionId);
  const c = sec && secFields(f);
  if (!c || sec.items.length >= MAX_SEC_ITEMS) return null;
  const item = { id: id(), ...c, addedAt: today };
  sec.items.push(item);
  return item;
}

export function updateSecItem(s, id, f) {
  const hit = findSecItem(s, id);
  const c = hit && secFields(f);
  if (!c) return false;
  Object.assign(hit.item, c);
  return true;
}

export function removeSecItem(s, id) {
  const hit = findSecItem(s, id);
  if (!hit) return false;
  hit.section.items.splice(hit.section.items.indexOf(hit.item), 1);
  delete s.secMarks[id];
  return true;
}

export function moveSecItem(s, id, dir) {
  const hit = findSecItem(s, id);
  return !!hit && swap(hit.section.items, hit.section.items.indexOf(hit.item), dir);
}

export const secDone = (s, id, date) => (s.secMarks[id] || []).includes(date);

// Отметка пункта раздела — в те же дни, что у минимума: сегодня и вчера; до появления пункта — нельзя.
export function toggleSecMark(s, id, date, today) {
  const hit = findSecItem(s, id);
  if (!hit || !canEdit(s, date, today) || date < hit.item.addedAt) return false;
  const m = (s.secMarks[id] ||= []);
  const i = m.indexOf(date);
  if (i >= 0) m.splice(i, 1);
  else {
    m.push(date);
    m.sort();
  }
  if (!m.length) delete s.secMarks[id];
  return true;
}

// Запись дня раздела: текст (пустой — просто отметка) или null — день не отмечен.
export const secRec = (s, secId, date) => s.secDays[secId]?.[date] ?? null;

// Запись — одна строка: переносы схлопываются, длина — до SEC_NOTE_MAX без половинки эмодзи.
export const cleanNote = t => cut(String(t ?? '').replace(/\s+/g, ' ').trim(), SEC_NOTE_MAX);

// Отметить день раздела (text — строка, можно пустую) или снять (null). Дни — как у минимума: сегодня и вчера,
// не раньше самого раздела.
export function setSecRec(s, secId, date, today, text) {
  const sec = findSection(s, secId);
  if (!sec || !canEdit(s, date, today) || date < sec.addedAt) return false;
  const days = (s.secDays[secId] ||= {});
  if (text == null) delete days[date];
  else days[date] = cleanNote(text);
  if (!Object.keys(days).length) delete s.secDays[secId];
  return true;
}

// День в разделе: пункты, которые уже были, сколько отмечено, запись дня и было ли хоть какое-то дело.
export function secDay(s, sec, date) {
  const items = sec.items.filter(i => i.addedAt <= date);
  const k = items.filter(i => secDone(s, i.id, date)).length, rec = secRec(s, sec.id, date);
  return { items, k, n: items.length, rec, active: rec != null || k > 0 };
}

// Было ли в этот день дело в разделе: запись дня или отметка любого его пункта.
export const secActive = (s, sec, date) => secRec(s, sec.id, date) != null || sec.items.some(i => secDone(s, i.id, date));

// Записи с текстом за дни from…to, свежие первыми: [[дата, текст]].
export function secNotes(s, sec, from, to) {
  return Object.entries(s.secDays[sec.id] || {}).filter(([d, t]) => t && d >= from && d <= to).sort((a, b) => (a[0] < b[0] ? 1 : -1));
}

// Сверх минимума (гонка): в этот день отмечен недельный счётчик или было дело во включённом разделе.
export const extraDay = (s, date) =>
  s.weekly.some(w => (s.weekMarks[w.id] || []).includes(date)) || s.sections.some(sec => sec.on && secActive(s, sec, date));

// Детали пункта раздела: эта неделя, 4 недели, всего и клетки 6 недель (пн–вс) — done | none | off | future.
export function secStats(s, id, today) {
  const hit = findSecItem(s, id);
  if (!hit) return null;
  const marks = new Set((s.secMarks[id] || []).filter(d => d <= today));
  const cur = weekStart(today);
  const count = (a, b) => range(a, b).filter(d => marks.has(d)).length;
  return {
    week: count(cur, today),
    month: count(addDays(today, -27), today),
    total: marks.size,
    cells: range(addDays(cur, -35), addDays(cur, 6)).map(d => ({
      date: d, st: d > today ? 'future' : marks.has(d) ? 'done' : d < hit.item.addedAt ? 'off' : 'none',
    })),
  };
}

// «Прогресс» раздела: 8 недель пн–вс до сегодня — сколько дней было дело (запись или отметка пункта)
// и сколько дней раздел уже был (0 — неделя до раздела).
export function secWeeks(s, sec, today, n = 8) {
  const cur = weekStart(today);
  return Array.from({ length: n }, (_, i) => {
    const monday = addDays(cur, -7 * (n - 1 - i));
    const from = maxD(monday, sec.addedAt), last = minD(addDays(monday, 6), today);
    const days = from <= last ? range(from, last) : [];
    return { monday, count: days.filter(d => secActive(s, sec, d)).length, possible: days.length };
  });
}

// Доля дней с отметкой за 4 недели до вчера — по дням, когда пункт уже был (как «Пункты · 4 недели» у минимума).
export function secRates(s, sec, today) {
  const y = addDays(today, -1);
  return sec.items.map(item => {
    const from = maxD(addDays(today, -28), item.addedAt);
    const days = from <= y ? range(from, y) : [];
    const done = days.filter(d => secDone(s, item.id, d)).length;
    return { item, days: days.length, done, rate: days.length ? done / days.length : null };
  });
}

// ---------- план дня (v61): метод Айви Ли — с вечера до шести дел по важности, утром — с первого и по порядку;
// несделанное переносится в следующий план. Сверх минимума: на статус, серию, кольца, итоги и гонку не влияет,
// друзьям не уходит. tasks[дата] = [{ text, done }] — порядок и есть важность. Составлять — на сегодня и на завтра,
// отмечать — в те же дни, что минимум: сегодня и вчера.

export const TASKS_MAX = 6;
export const TASK_MAX = 120;
export const cleanTask = t => cut(String(t ?? '').replace(/\s+/g, ' ').trim(), TASK_MAX);
export const tasksOf = (s, date) => s.tasks[date] || [];
const taskKey = t => cleanTask(t).toLocaleLowerCase('ru').replace(/ё/g, 'е');
// Одна и та же привычка у разных людей (v64) — по названию: регистр, «ё», пробелы и знаки не важны.
export const habitKey = name => {
  const t = taskKey(name);
  return t.replace(/[^\p{L}\p{N}]+/gu, ' ').trim() || t; // название из одних эмодзи — как есть
};

// Пункт минимума, к которому привязан план: «План на завтра» из шаблона или свой с этими словами в названии.
// Есть такой — на «Сегодня» есть и карточка плана; составил план на завтра — пункт отмечается сам.
export const planItem = s => activeItems(s).find(i => taskKey(i.name).includes('план на завтра')) || null;

// План на сегодня или на завтра. Пустые строки выбрасываются, лишние после шестой — тоже; пустой план — удаляется.
export function setTasks(s, date, list, today) {
  if (date !== today && date !== addDays(today, 1)) return false;
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    const text = cleanTask(x?.text);
    if (text && out.length < TASKS_MAX) out.push({ text, done: x.done === true });
  }
  if (out.length) s.tasks[date] = out;
  else delete s.tasks[date];
  return true;
}

export function toggleTask(s, date, i, today) {
  const t = s.tasks[date]?.[i];
  if (!t || !canEdit(s, date, today)) return false;
  t.done = !t.done;
  return true;
}

// Несделанное из плана накануне — то, чего ещё нет в списке (по Айви Ли — в новый список, в конец дня).
export function carryOver(s, date, list = []) {
  const have = new Set(list.map(x => taskKey(x?.text)).filter(Boolean));
  return tasksOf(s, addDays(date, -1)).filter(t => !t.done && !have.has(taskKey(t.text))).map(t => t.text);
}

// Дело, с которого начать: первое несделанное (по Айви Ли — пока оно не сделано, за второе не браться).
export const taskNow = list => list.findIndex(t => !t.done);

// ---------- «Не каждый день?» (v61): дней недели у минимума нет — пол одинаков каждый день. Пункт, который
// не на каждый день, переходит в недельный счётчик («N раз в неделю») или в раздел (когда получается, без пропусков).
// Отметки переходят с ним; сам пункт уходит из минимума сегодняшним днём — прошлые дни минимума остаются как были.

const doneDates = (s, id, from, today) => Object.keys(s.days).filter(d => d >= from && d <= today && s.days[d].done.includes(id)).sort();
const liveItem = (s, id) => s.items.find(i => i.id === id && !i.archivedAt) || null;

export function toWeekly(s, id, perWeek, today, newId = makeId) {
  const it = liveItem(s, id);
  if (!it) return null;
  const w = { id: newId(), icon: it.icon, name: it.name, note: it.note, color: it.color, who: it.who, perWeek: cleanFields({ ...it, perWeek }, true).perWeek, addedAt: it.addedAt, archivedAt: null };
  const marks = doneDates(s, id, w.addedAt, today);
  s.weekly.push(w);
  if (marks.length) s.weekMarks[w.id] = marks;
  it.archivedAt = today;
  return w;
}

export function toSection(s, id, secId, today, newId = makeId) {
  const it = liveItem(s, id), sec = findSection(s, secId);
  if (!it || !sec || sec.items.length >= MAX_SEC_ITEMS) return null;
  const x = { id: newId(), icon: it.icon, name: it.name, note: it.note, color: it.color, addedAt: maxD(it.addedAt, sec.addedAt) };
  const marks = doneDates(s, id, x.addedAt, today);
  sec.items.push(x);
  if (marks.length) s.secMarks[x.id] = marks;
  it.archivedAt = today;
  return x;
}

// ---------- «Кто я» (v61): по Клиру каждое действие — голос за того, кем становишься. У пункта минимума, счётчика и
// раздела — своё «я» (who), у закрытого дня — главное (dayWho). Голос — отметка пункта или счётчика, день раздела с делом
// и закрытый день. Голоса считаются из отметок и нигде не хранятся; друзьям «я» не уходит.

export const WHO_MAX = 48;

// «Я — …»: хранится только то, что после тире. «Я спортсмен» и «Я — Спортсмен» → «спортсмен».
export function cleanWho(t) {
  if (typeof t !== 'string') return ''; // битое поле — без «я»
  let w = t.replace(/\s+/g, ' ').trim().replace(/^я(\s*[—–-]\s*|\s+)/i, '').replace(/^[—–-]\s*/, '');
  w = cut(w, WHO_MAX).trim();
  const lo = c => c.toLocaleLowerCase('ru');
  if (w.length === 1 || (w.length > 1 && w[1] === lo(w[1]))) w = lo(w[0]) + w.slice(1); // «IT-специалист» — как есть
  return w;
}
export const whoKey = w => String(w || '').toLocaleLowerCase('ru').replace(/ё/g, 'е');

// Подборка — без рода: «человек, который…», «… человек» (приложением пользуются друзья, пол неизвестен).
export const WHO_GROUPS = [
  ['Тело', ['спортивный человек', 'сильный человек', 'человек, который тренируется', 'человек, который не пропускает тренировки', 'человек, который много двигается', 'человек, который не курит']],
  ['Здоровье и сон', ['человек, который бережёт здоровье', 'человек, который заботится о себе', 'человек, который правильно питается', 'человек, который высыпается', 'человек, который ложится вовремя', 'ранняя пташка']],
  ['Ум', ['читающий человек', 'человек, который учится каждый день', 'любознательный человек', 'человек, который говорит по-английски', 'думающий человек', 'творческий человек']],
  ['Характер', ['дисциплинированный человек', 'человек слова', 'человек дела', 'целеустремлённый человек', 'надёжный человек', 'человек, который доводит до конца']],
  ['Порядок', ['организованный человек', 'собранный человек', 'человек, который планирует день', 'человек, который начинает с главного', 'человек, который управляет своим временем', 'человек, у которого всё на своих местах']],
  ['Спокойствие', ['спокойный человек', 'осознанный человек', 'внимательный человек', 'благодарный человек', 'человек, который не залипает в телефоне', 'человек, который умеет отдыхать']],
  ['Люди и дело', ['внимательный друг', 'добрый человек', 'человек, на которого можно положиться', 'профессионал', 'трудолюбивый человек', 'человек, который откладывает деньги']],
];

// Что подходит к привычке: сначала по словам названия, потом по группе значка, потом по подписи (в ней чаще
// «когда», а не «что»: «после подъёма» — ещё не про сон).
const WHO_WORDS = [
  [/зарядк|трениров|турник|подтяг|отжим|спорт|бег|пресс|присед|плаван|растяж|йог|гантел/, ['спортивный человек', 'сильный человек', 'человек, который тренируется']],
  [/план|список|задач/, ['организованный человек', 'человек, который планирует день', 'человек, который начинает с главного']],
  [/чтени|книг|читат|страниц/, ['читающий человек', 'любознательный человек']],
  [/англ|english|язык/, ['человек, который говорит по-английски', 'человек, который учится каждый день']],
  [/учёб|учеб|урок|домашк|курс|экзам/, ['человек, который учится каждый день', 'целеустремлённый человек']],
  [/телефон|экран|соцсет|тикток|ютуб|youtube/, ['человек, который не залипает в телефоне', 'человек, который высыпается']],
  [/сон|спать|отбой|кроват|подъём|подъем|будильник/, ['человек, который высыпается', 'ранняя пташка', 'человек, который ложится вовремя']],
  [/вода|воды|витамин|овощ|фрукт|завтрак|еда|сахар/, ['человек, который бережёт здоровье', 'человек, который правильно питается']],
  [/медитац|дыхан|дневник|благодар/, ['осознанный человек', 'спокойный человек', 'благодарный человек']],
  [/работ|проект|клиент/, ['профессионал', 'трудолюбивый человек', 'человек дела']],
  [/деньг|бюджет|копил|отклад/, ['человек, который откладывает деньги', 'организованный человек']],
  [/курен|сигарет|не кур/, ['человек, который не курит']],
  [/прогулк|шаг|ходьб|велосип/, ['человек, который много двигается', 'спортивный человек']],
  [/уборк|порядок|посуд|одежд/, ['собранный человек', 'человек, у которого всё на своих местах']],
  [/мам|пап|друз|звон|семь|родн/, ['внимательный друг', 'человек, на которого можно положиться']],
];
const WHO_BY_GROUP = {
  'Утро и сон': ['человек, который высыпается', 'ранняя пташка', 'человек, который ложится вовремя'],
  'Тело и спорт': ['спортивный человек', 'сильный человек', 'человек, который тренируется'],
  'Уход и здоровье': ['человек, который заботится о себе', 'человек, который бережёт здоровье'],
  'Еда и вода': ['человек, который бережёт здоровье', 'человек, который правильно питается'],
  'Учёба и развитие': ['человек, который учится каждый день', 'читающий человек', 'любознательный человек'],
  'Звук и экран': ['человек, который не залипает в телефоне', 'внимательный человек'],
  'Люди и дом': ['внимательный друг', 'добрый человек', 'человек, на которого можно положиться'],
  'Дела и деньги': ['организованный человек', 'профессионал', 'трудолюбивый человек'],
  'Разное': ['дисциплинированный человек', 'целеустремлённый человек', 'человек дела'],
};
export const DAY_WHO_SUGGEST = [DAY_WHO, 'человек слова', 'человек, который доводит до конца', 'надёжный человек'];

export function whoSuggest(f, n = 4) {
  const words = t => WHO_WORDS.filter(([re]) => re.test(String(t || '').toLocaleLowerCase('ru'))).flatMap(([, list]) => list);
  const g = ICON_GROUPS.find(([, ids]) => ids.includes(f?.icon));
  return uniq([...words(f?.name), ...(g ? WHO_BY_GROUP[g[0]] || [] : []), ...words(f?.note), ...DAY_WHO_SUGGEST]).slice(0, n);
}

// Все голоса: ключ «я» → { who, key, color, icon, names (действующие привычки), day (это «я» дня), days: дата → голосов }.
// Цвет и значок — у первой привычки с этим «я»; у одного «я» дня — закат.
export function whoVotes(s, today) {
  const map = new Map();
  const at = (who, src) => {
    const key = whoKey(who);
    let v = map.get(key);
    if (!v) map.set(key, (v = { who, key, color: null, icon: null, names: [], day: false, days: new Map() }));
    if (!src) v.day = true;
    else {
      if (!v.color) [v.color, v.icon] = [src.color, src.icon];
      if (!src.archivedAt && src.on !== false && !v.names.includes(src.name)) v.names.push(src.name);
    }
    return v;
  };
  const vote = (v, d) => v.days.set(d, (v.days.get(d) || 0) + 1);
  for (const it of s.items) {
    if (!it.who) continue;
    const v = at(it.who, it);
    for (const [d, r] of Object.entries(s.days)) if (d <= today && r.done.includes(it.id)) vote(v, d);
  }
  for (const w of s.weekly) {
    if (!w.who) continue;
    const v = at(w.who, w);
    for (const d of s.weekMarks[w.id] || []) if (d <= today) vote(v, d);
  }
  for (const sec of s.sections) {
    if (!sec.who) continue;
    const v = at(sec.who, sec);
    for (const d of range(sec.addedAt, today)) if (secActive(s, sec, d)) vote(v, d);
  }
  if (s.dayWho) {
    const v = at(s.dayWho, null);
    for (const d of range(s.createdAt, today)) if (status(s, d, today) === 'closed') vote(v, d);
  }
  return map;
}

const sumVotes = (v, from = '') => { let n = 0; for (const [d, k] of v.days) if (d >= from) n += k; return n; };

// Сколько голосов у «я» всего — с только что отданным («47-й голос за…»).
export const whoCount = (s, who, today) => { const v = whoVotes(s, today).get(whoKey(who)); return v ? sumVotes(v) : 0; };

// «Кем становлюсь» на «Прогрессе»: голоса за 4 недели, всего и клетки этой недели (пн–вс). Только «я» действующих
// привычек и дня: «я» убранной привычки с прошлыми голосами — в её истории, не здесь.
export function whoStats(s, today) {
  const from = addDays(today, -27), mon = weekStart(today);
  return [...whoVotes(s, today).values()].filter(v => v.names.length || v.day).map(v => ({
    ...v, month: sumVotes(v, from), total: sumVotes(v),
    week: range(mon, addDays(mon, 6)).map(d => (d > today ? 'future' : v.days.has(d) ? 'on' : 'off')),
  })).sort((a, b) => b.month - a.month || b.total - a.total);
}

// Голоса недели W (итоги): «я» с голосами с пн по вс, больше — выше.
export function whoWeek(s, monday, today) {
  const to = minD(addDays(monday, 6), today);
  return [...whoVotes(s, today).values()].map(v => {
    let n = 0;
    for (const [d, k] of v.days) if (d >= monday && d <= to) n += k;
    return { who: v.who, color: v.color, icon: v.icon, day: v.day, n };
  }).filter(v => v.n > 0).sort((a, b) => b.n - a.n);
}

// ---------- первая настройка (v58)

// Убрать пункт бесследно — только в первой настройке: у нового телефона ещё нет истории, которую надо беречь.
export function dropItem(s, id) {
  const k = s.items.findIndex(i => i.id === id);
  if (k < 0) return false;
  s.items.splice(k, 1);
  for (const r of Object.values(s.days)) {
    r.plan = r.plan.filter(x => x !== id);
    r.done = r.done.filter(x => x !== id);
  }
  return true;
}

// Первый шаг отбоя — с первой ночи: прошлого, которое он мог бы переписать, ещё нет.
export function setFirstStep(s, bed) {
  if (!isTime(bed)) return false;
  s.sleep.targets = [{ from: s.createdAt, bed }];
  return true;
}

// Настройка закончена. Отметок ещё нет — приложение начинается сегодня: день посева, «в системе с» у нового
// телефона (после «Начать заново» — прежняя дата), пункты, разделы и первый шаг сна; дни самой настройки не в счёт.
export function finishSetup(s, today) {
  const blank = !Object.values(s.days).some(r => r.done.length) && !Object.keys(s.sleep.nights).length &&
    !Object.values(s.weekMarks).some(a => a.length) && !Object.values(s.secMarks).some(a => a.length) && !Object.keys(s.secDays).length;
  if (blank) {
    const bed = targetFor(s, addDays(today, 1));
    if (s.since === s.createdAt) s.since = today;
    s.createdAt = today;
    s.days = {};
    for (const it of [...s.items, ...s.weekly]) if (!it.archivedAt) it.addedAt = today;
    for (const sec of s.sections) {
      sec.addedAt = today;
      for (const it of sec.items) it.addedAt = today;
    }
    s.sleep.targets = [{ from: today, bed }];
  }
  s.ui.setup = false;
  s.ui.welcomeSeen = true;
  return blank;
}

// ---------- план и статус дня

// Сегодня — живой план; прошлые дни — свой снимок; день без записи (и вчера тоже) восстанавливается по
// addedAt/archivedAt: пункт, добавленный сегодня, не попадает во вчера — пустой вчера минимум не становится пропуском.
export function planOf(s, date, today) {
  if (date === today) return activeIds(s);
  const rec = s.days[date];
  if (rec) return rec.plan;
  return s.items.filter(i => i.addedAt <= date && (!i.archivedAt || i.archivedAt > date)).map(i => i.id);
}

// Первый день минимума: день посева, а если минимум начинали пустым — день первого пункта.
// Незакрытым он не пропуск: пункты могли появиться и вечером.
export function firstDay(s) {
  let d = '';
  for (const i of s.items) if (!d || i.addedAt < d) d = i.addedAt;
  return d > s.createdAt ? d : s.createdAt;
}

export const doneOf = (s, date) => s.days[date]?.done || [];

export function progress(s, date, today) {
  const plan = planOf(s, date, today), done = doneOf(s, date);
  return { plan, k: plan.filter(id => done.includes(id)).length, n: plan.length };
}

export function status(s, date, today) {
  if (date < s.createdAt || date > today) return 'none';
  const { k, n } = progress(s, date, today);
  if (!n) return 'none';
  if (k === n) return 'closed';
  if (date === today) return 'pending';
  return date === s.createdAt || date === firstDay(s) ? 'none' : 'miss';
}

export const canEdit = (s, date, today) => date >= s.createdAt && (date === today || date === addDays(today, -1));

// Снимок сегодняшнего плана — чтобы завтра он замёрз таким, каким был.
export function syncToday(s, today) {
  const plan = activeIds(s);
  const rec = s.days[today];
  if (!rec) {
    if (!plan.length) return false;
    s.days[today] = { plan, done: [] };
    return true;
  }
  if (rec.plan.join() === plan.join()) return false;
  rec.plan = plan;
  return true;
}

export function toggleDone(s, date, id, today) {
  if (!canEdit(s, date, today)) return false;
  const rec = (s.days[date] ||= { plan: planOf(s, date, today).slice(), done: [] });
  if (date === today) rec.plan = activeIds(s);
  const i = rec.done.indexOf(id);
  if (i >= 0) rec.done.splice(i, 1);
  else if (rec.plan.includes(id)) rec.done.push(id);
  else return false;
  return true;
}

// ---------- серия: «не пропускай дважды»

// Проход вперёд по [дата, статус]. Даёт текущую серию, рекорд и метку дня для цепи:
// closed | forgiven (одиночный пропуск) | break (два подряд) | pending | none.
function walkStreak(entries) {
  const marks = {};
  let run = 0, best = 0, misses = 0, firstMiss = null;
  for (const [d, st] of entries) {
    if (st === 'closed') {
      run++;
      misses = 0;
      best = Math.max(best, run);
      marks[d] = 'closed';
    } else if (st === 'miss') {
      misses++;
      if (misses === 1) {
        firstMiss = d;
        marks[d] = 'forgiven';
      } else {
        if (misses === 2) marks[firstMiss] = 'break';
        run = 0;
        marks[d] = 'break';
      }
    } else marks[d] = st;
  }
  return { streak: run, best, marks };
}

export const history = (s, today) => walkStreak(range(s.createdAt, today).map(d => [d, status(s, d, today)]));

// Статус одного пункта в день — по тем же правилам, что и статус дня.
export function itemStatus(s, id, date, today) {
  if (date < s.createdAt || date > today || !planOf(s, date, today).includes(id)) return 'none';
  if (doneOf(s, date).includes(id)) return 'closed';
  if (date === today) return 'pending';
  return date === s.createdAt || date === firstDay(s) ? 'none' : 'miss';
}

// ---------- недельные счётчики

export function weekCount(s, id, date) {
  const a = weekStart(date), b = addDays(a, 6);
  return (s.weekMarks[id] || []).filter(d => d >= a && d <= b).length;
}

// Отметка счётчика — в те же дни, что у минимума: сегодня и вчера (лист дня), не раньше самого счётчика.
export function toggleWeekMark(s, id, date, today = date) {
  const it = s.weekly.find(i => i.id === id);
  if (!it || !canEdit(s, date, today) || date < it.addedAt) return false;
  const m = (s.weekMarks[id] ||= []);
  const i = m.indexOf(date);
  if (i >= 0) m.splice(i, 1);
  else {
    m.push(date);
    m.sort();
  }
  if (!m.length) delete s.weekMarks[id];
  return true;
}

// ---------- сон (ночь хранится под датой утра)

export function targetFor(s, date) {
  const ts = s.sleep.targets;
  let bed = ts[0]?.bed ?? '01:00';
  for (const t of ts) if (t.from <= date) bed = t.bed;
  return bed;
}

export const stepTonight = (s, today) => targetFor(s, addDays(today, 1));

export function onTarget(s, date) {
  const n = s.sleep.nights[date];
  return !!n?.bed && norm(n.bed) <= norm(targetFor(s, date));
}

export function duration(n) {
  if (!n?.bed || !n?.wake) return null;
  const d = toMin(n.wake) + 1440 - norm(n.bed);
  return d > 0 ? d : null;
}

export function setNight(s, date, field, value) {
  const n = (s.sleep.nights[date] ||= {});
  if (isTime(value)) n[field] = value;
  else delete n[field];
  if (!n.bed && !n.wake) delete s.sleep.nights[date];
}

// Новый шаг действует с завтрашнего логического дня — то есть с ближайшей ночи (или с from, см. stepFrom).
// Решение заменяет все шаги с from и дальше: последнее слово — за последним решением.
export function setStep(s, bed, today, from = addDays(today, 1)) {
  if (!isTime(bed)) return false;
  const ts = s.sleep.targets.filter(t => t.from < from);
  if (targetFor({ sleep: { targets: ts } }, from) !== bed) ts.push({ from, bed });
  ts.sort((a, b) => (a.from < b.from ? -1 : 1));
  s.sleep.targets = ts;
  return true;
}

// Сколько минут сна от отбоя bed до подъёма wake (не меньше нуля — для странных пар времени).
export const sleepFor = (bed, wake) => Math.max(0, toMin(wake) + 1440 - norm(bed));

// С какой ночи действует новый отбой: с ближайшей, но если этой ночью отбой уже прошёл — новый или прежний
// (tonight), — со следующей. Задним числом ночь не становится ни «позже шага», ни «в цель».
// today — логический день, now — часы.
export function stepFrom(today, bed, now, tonight = bed) {
  const h = now.getHours();
  const night = h >= EVENING_HOUR || h < DAY_START_HOUR;
  const passed = nowNorm(now) >= Math.min(norm(bed), norm(tonight));
  return addDays(today, night && passed ? 2 : 1);
}

// Подъём меняется — часы сна те же: цель отбоя и шаги (с from) сдвигаются на ту же разницу.
// from — с какой ночи сдвигать шаг (stepFrom для нового отбоя); прошлые ночи не трогаем.
// Отбой не позже LATEST_BED: иначе «вечер» перевалил бы за границу дня 04:00.
export function setWake(s, wake, today, from = addDays(today, 1)) {
  if (!isTime(wake)) return false;
  const d = ((((toMin(wake) - toMin(s.sleep.goalWake)) % 1440) + 1440 + 720) % 1440) - 720;
  s.sleep.goalWake = wake;
  if (!d) return true;
  const move = t => {
    const m = shiftTime(t, d);
    return norm(m) > norm(LATEST_BED) ? LATEST_BED : m;
  };
  s.sleep.goalBed = move(s.sleep.goalBed);
  const at = targetFor(s, from);
  const keep = s.sleep.targets.filter(t => t.from < from);
  const later = s.sleep.targets.filter(t => t.from > from).map(t => ({ from: t.from, bed: move(t.bed) }));
  const ts = [...keep, { from, bed: move(at) }, ...later].sort((a, b) => (a.from < b.from ? -1 : 1));
  s.sleep.targets = ts.filter((t, i) => i === 0 || t.bed !== ts[i - 1].bed); // A → B → A не копит лишних шагов
  return true;
}

export function sleepStats(s, dates) {
  const beds = [], durs = [];
  for (const d of dates) {
    const n = s.sleep.nights[d];
    if (n?.bed) beds.push(norm(n.bed));
    const du = duration(n);
    if (du) durs.push(du);
  }
  const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const b = avg(beds), du = avg(durs);
  return { avgBed: b == null ? null : fmtTime(b), avgBedNorm: b, avgDur: du == null ? null : Math.round(du) };
}

// Утра для показа (кольцо «Сон», «Прогресс»): пустое утро — не в цель, но утро дня посева
// и сегодняшнее утро без записи не считаются — их ещё не успели отметить.
export function knownMornings(s, from, to, today) {
  const a = maxD(from, s.createdAt), b = minD(to, today);
  if (a > b) return [];
  return range(a, b).filter(d => (d !== today && d !== s.createdAt) || !!s.sleep.nights[d]?.bed);
}

// → { k, n }: сколько утр из показываемых — «в цель».
export function sleepHits(s, dates) {
  return { k: dates.filter(d => onTarget(s, d)).length, n: dates.length };
}

// ---------- итоги недели

// Учитываемые утра недели: не раньше дня после посева и не позже сегодня.
export function weekMornings(s, monday, today) {
  const a = maxD(monday, addDays(s.createdAt, 1)), b = minD(addDays(monday, 6), today);
  return a <= b ? range(a, b) : [];
}

export function proposal(s, monday, today) {
  const from = stepTonight(s, today);
  const E = weekMornings(s, monday, today);
  const K = E.filter(d => onTarget(s, d)).length;
  const goal = s.sleep.goalBed;
  const atGoal = norm(from) <= norm(goal);
  let opts, rec;
  if (!E.length) [opts, rec] = [['keep'], 'keep'];
  else if (K / E.length >= 0.7) [opts, rec] = [['earlier30', 'earlier15', 'keep'], 'earlier30'];
  else if (K / E.length >= 0.4) [opts, rec] = [['keep', 'earlier15'], 'keep'];
  else [opts, rec] = [['keep', 'later15'], 'keep'];
  if (atGoal) opts = opts.filter(c => !c.startsWith('earlier'));
  const f = norm(from), latest = norm(LATEST_BED);
  const to = {
    earlier30: fmtTime(Math.max(norm(goal), f - 30)),
    earlier15: fmtTime(Math.max(norm(goal), f - 15)),
    keep: from,
    later15: f >= latest ? from : fmtTime(Math.min(latest, f + 15)),
  };
  // У цели «−30» и «−15» совпали — оставляем честное «−15».
  if (to.earlier30 === to.earlier15 && opts.includes('earlier30')) {
    opts = opts.filter(c => c !== 'earlier30');
    if (!opts.includes('earlier15')) opts.unshift('earlier15');
    if (rec === 'earlier30') rec = 'earlier15';
  }
  // Упёрлись в границу — одинаковое время даёт одну кнопку, первую по порядку.
  const options = [];
  for (const c of opts) {
    const same = options.find(o => o.to === to[c]);
    if (same) {
      if (c === rec) rec = same.choice;
    } else options.push({ choice: c, to: to[c] });
  }
  if (!options.some(o => o.choice === rec)) rec = 'keep';
  return { from, E: E.length, K, atGoal, fewData: !E.length, options, recommended: rec };
}

export function pendingReview(s, today) {
  const cur = weekStart(today);
  if (weekday(today) === 6) return s.reviews[cur] ? null : { monday: cur, kind: 'sunday' };
  const prev = addDays(cur, -7);
  if (s.reviews[prev] || addDays(prev, 6) < s.createdAt) return null;
  return { monday: prev, kind: 'overdue' };
}

export const weekImprovement = (s, today) => s.reviews[addDays(weekStart(today), -7)]?.improvement || '';

export function closeWeek(s, monday, draft, choice, today, nowISO = new Date().toISOString()) {
  const p = proposal(s, monday, today);
  const opt = p.options.find(o => o.choice === choice);
  if (!opt) return false;
  const txt = v => String(v ?? '').trim();
  s.reviews[monday] = {
    closedAt: nowISO,
    good: txt(draft.good),
    bad: txt(draft.bad),
    learned: txt(draft.learned),
    notesDone: !!draft.notesDone,
    improvement: txt(draft.improvement),
    sleep: { from: p.from, to: opt.to, choice },
  };
  // Итоги закрывают ночью, когда отбой уже прошёл, — новый шаг со следующей ночи (stepFrom).
  setStep(s, opt.to, today, stepFrom(today, opt.to, new Date(nowISO), stepTonight(s, today)));
  return true;
}

export function weekSummary(s, monday, today) {
  const days = range(monday, addDays(monday, 6));
  const counted = days.filter(d => status(s, d, today) !== 'none');
  const E = weekMornings(s, monday, today);
  return {
    days,
    closed: counted.filter(d => status(s, d, today) === 'closed').length,
    total: counted.length,
    mornings: E,
    K: E.filter(d => onTarget(s, d)).length,
    missingNights: E.filter(d => duration(s.sleep.nights[d]) == null),
    ...sleepStats(s, E),
  };
}

// ---------- прогресс

// Первый активный недельный счётчик — его показывают кольца.
export const firstWeekly = s => s.weekly.find(i => !i.archivedAt) || null;

// Три кольца дня: доля минимума, ночь «в цель», отметка первого недельного счётчика. null — нет данных.
export function dayRings(s, date, today) {
  if (date > today || date < s.createdAt) return { min: null, sleep: null, week: null };
  const { k, n } = progress(s, date, today);
  const w = firstWeekly(s);
  return {
    min: n ? k / n : null,
    sleep: s.sleep.nights[date]?.bed ? onTarget(s, date) : null,
    week: w ? (s.weekMarks[w.id] || []).includes(date) : null,
  };
}

// Детали пункта. Ежедневный: серия и рекорд по правилу «не пропускай дважды», доля за 28 дней,
// сетка 6 недель (пн–вс) — done | miss | pending | off | future.
// Недельный: счёт этой недели и 8 недель, сколько завершённых недель в цель.
export function itemStats(s, id, today) {
  const item = findItem(s, id);
  if (!item) return null;
  const cur = weekStart(today);
  if (s.weekly.includes(item)) {
    const weeks = Array.from({ length: 8 }, (_, i) => addDays(cur, -7 * (7 - i)))
      .map(monday => ({ monday, count: weekCount(s, id, monday) }));
    const done = weeks.filter(w => w.monday < cur && w.monday >= weekStart(s.createdAt));
    return {
      weekly: true,
      thisWeek: weekCount(s, id, today),
      weeks,
      goalWeeks: done.filter(w => w.count >= item.perWeek).length,
      pastWeeks: done.length,
    };
  }
  const h = walkStreak(range(s.createdAt, today).map(d => [d, itemStatus(s, id, d, today)]));
  const MAP = { closed: 'done', miss: 'miss', pending: 'pending', none: 'off' };
  const cells = range(addDays(cur, -35), addDays(cur, 6))
    .map(d => ({ date: d, st: d > today ? 'future' : MAP[itemStatus(s, id, d, today)] }));
  let planned = 0, done = 0;
  for (const d of range(maxD(addDays(today, -28), s.createdAt), addDays(today, -1))) {
    if (!planOf(s, d, today).includes(id)) continue;
    planned++;
    if (doneOf(s, d).includes(id)) done++;
  }
  return { weekly: false, streak: h.streak, best: h.best, planned, done, rate: planned ? done / planned : null, cells };
}

// Доля выполнения каждого активного пункта за 28 дней до сегодня — по дням, где он был в плане.
export function itemRates(s, today) {
  const days = range(maxD(addDays(today, -28), s.createdAt), addDays(today, -1));
  return activeItems(s).map(item => {
    let planned = 0, done = 0;
    for (const d of days) {
      if (!planOf(s, d, today).includes(item.id)) continue;
      planned++;
      if (doneOf(s, d).includes(item.id)) done++;
    }
    return { item, planned, done, rate: planned ? done / planned : null };
  });
}

// ---------- «Что помогает» (v64): что в отметках связано с закрытыми днями — за восемь недель до вчера. Нигде не хранится.
// Это связь, а не доказанная причина, поэтому показываем только то, что вряд ли случайно: сон — с проверкой разницы
// долей, слабое звено — просто счёт. Дни недели не сравниваем: семи пятниц мало, разброс там — шум.
export const HELPS_DAYS = 56;
const HELPS_MIN = 14; // меньше двух недель — рано
const HELPS_SIDE = 5; // ночей «в цель» и «позже» — хотя бы по пять

// Больше ли доля a/n доли b/m не случайно: разница долей больше 1,64 своей ошибки (95 %, в одну сторону).
const clearlyMore = (a, n, b, m) => {
  const p = (a + b) / (n + m), se = Math.sqrt(p * (1 - p) * (1 / n + 1 / m));
  return se > 0 && (a / n - b / m) / se >= 1.64;
};

// → { n, sleep: { hit: [закрыто, ночей], late: [закрыто, ночей] } | null, weak: { item, out, of, solo } | null } или null.
// sleep — дни после ночи «в цель» и после поздней; weak — пункт, которого чаще всего нет в пропусках: out — в скольких
// пропусках он не отмечен, of — в скольких был в плане, solo — сколько дней не закрылись только из-за него.
export function helps(s, today) {
  const days = range(maxD(addDays(today, -HELPS_DAYS), s.createdAt), addDays(today, -1))
    .map(d => ({ d, st: status(s, d, today) })).filter(x => x.st === 'closed' || x.st === 'miss');
  if (days.length < HELPS_MIN) return null;
  const side = ok => {
    const a = days.filter(x => s.sleep.nights[x.d]?.bed && onTarget(s, x.d) === ok);
    return [a.filter(x => x.st === 'closed').length, a.length];
  };
  const hit = side(true), late = side(false);
  const sleep = hit[1] >= HELPS_SIDE && late[1] >= HELPS_SIDE && clearlyMore(...hit, ...late) ? { hit, late } : null;
  const missed = days.filter(x => x.st === 'miss').map(x => ({ plan: planOf(s, x.d, today), done: doneOf(s, x.d) }));
  const links = activeItems(s).map(item => {
    const of = missed.filter(x => x.plan.includes(item.id)), out = of.filter(x => !x.done.includes(item.id));
    return { item, out: out.length, of: of.length, solo: out.filter(x => x.plan.every(id => id === item.id || x.done.includes(id))).length };
  }).filter(l => l.of);
  const share = l => l.out / l.of;
  const top = links.slice().sort((a, b) => b.out - a.out || b.solo - a.solo || share(b) - share(a))[0];
  // Звено слабое, только если выделяется: в день, когда не сделано ничего, «не отмечен» каждый.
  const rest = links.filter(l => l !== top);
  const mean = rest.length ? rest.reduce((n, l) => n + share(l), 0) / rest.length : 1;
  const weak = top && top.out >= 3 && share(top) >= 0.5 && share(top) - mean >= 0.1 ? top : null;
  return { n: days.length, sleep, weak };
}

// Сколько пропусков подряд кончилось вчера: 0 — вчера не пропуск. Закрытый после них день — возвращение (v64).
export function missRun(s, today) {
  let n = 0;
  for (let d = addDays(today, -1); d >= s.createdAt && status(s, d, today) === 'miss'; d = addDays(d, -1)) n++;
  return n;
}

// ---------- нормализация (заготовка migrate под будущие схемы)

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const uniq = a => [...new Set(a)];
// id — ключ в обычных объектах (weekMarks, secMarks): «constructor», «__proto__» и прочие имена Object.prototype
// подменили бы массив отметок функцией и уронили бы экран — такие id (из файла или чужого снимка) отбрасываем.
const badId = id => typeof id !== 'string' || !id || id in Object.prototype;

function normItem(v, weekly, createdAt) {
  if (!v || typeof v !== 'object' || badId(v.id)) return null;
  const c = cleanFields(v, weekly);
  if (!c) return null;
  return {
    id: v.id,
    ...c,
    addedAt: isDate(v.addedAt) ? v.addedAt : createdAt,
    archivedAt: isDate(v.archivedAt) ? v.archivedAt : null,
  };
}

const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

// Признак файла v2: схема и характерные поля. Всё остальное — чужой или старый формат.
export const isV2 = raw => isObj(raw) && raw.schema === 1 && Array.isArray(raw.items) && Array.isArray(raw.weekly) && isObj(raw.sleep);

export function normalize(raw, today) {
  if (!isV2(raw)) return null;
  const createdAt = isDate(raw.createdAt) ? raw.createdAt : today;
  const seen = new Set();
  const list = (a, weekly) =>
    a.map(v => normItem(v, weekly, createdAt)).filter(i => i && !seen.has(i.id) && seen.add(i.id));
  const items = list(raw.items, false), weekly = list(raw.weekly, true);
  const days = {};
  for (const [d, r] of Object.entries(isObj(raw.days) ? raw.days : {})) {
    if (!isDate(d) || !isObj(r)) continue;
    const ids = a => (Array.isArray(a) ? uniq(a.filter(x => typeof x === 'string')) : []);
    days[d] = { plan: ids(r.plan), done: ids(r.done) };
  }
  const weekMarks = {};
  for (const [id, a] of Object.entries(isObj(raw.weekMarks) ? raw.weekMarks : {}))
    if (Array.isArray(a) && !badId(id)) weekMarks[id] = uniq(a.filter(isDate)).sort();
  const sl = raw.sleep;
  const targets = (Array.isArray(sl.targets) ? sl.targets : [])
    .filter(t => isObj(t) && isDate(t.from) && isTime(t.bed))
    .map(t => ({ from: t.from, bed: t.bed }))
    .sort((a, b) => (a.from < b.from ? -1 : 1));
  const nights = {};
  for (const [d, n] of Object.entries(isObj(sl.nights) ? sl.nights : {})) {
    if (!isDate(d) || !isObj(n)) continue;
    const o = {};
    if (isTime(n.bed)) o.bed = n.bed;
    if (isTime(n.wake)) o.wake = n.wake;
    if (o.bed || o.wake) nights[d] = o;
  }
  const reviews = {};
  for (const [d, r] of Object.entries(isObj(raw.reviews) ? raw.reviews : {})) {
    if (!isDate(d) || !isObj(r)) continue;
    const sr = isObj(r.sleep) ? r.sleep : {};
    reviews[d] = {
      closedAt: str(r.closedAt, 40),
      good: str(r.good, 2000),
      bad: str(r.bad, 2000),
      learned: str(r.learned, 2000),
      notesDone: r.notesDone === true,
      improvement: str(r.improvement, 500),
      sleep: {
        from: isTime(sr.from) ? sr.from : '',
        to: isTime(sr.to) ? sr.to : '',
        choice: CHOICES.includes(sr.choice) ? sr.choice : 'keep',
      },
    };
  }
  // Разделы: id не повторяют id пунктов и друг друга; отметки — только у известных пунктов разделов.
  const sections = [];
  for (const v of Array.isArray(raw.sections) ? raw.sections : []) {
    if (sections.length >= MAX_SECTIONS) break;
    if (!isObj(v) || badId(v.id) || seen.has(v.id)) continue;
    const c = cleanSection(v);
    if (!c) continue;
    seen.add(v.id);
    const items = [];
    for (const x of Array.isArray(v.items) ? v.items : []) {
      if (items.length >= MAX_SEC_ITEMS) break;
      if (!isObj(x) || badId(x.id) || seen.has(x.id)) continue;
      const f = secFields(x);
      if (!f) continue;
      seen.add(x.id);
      items.push({ id: x.id, ...f, addedAt: isDate(x.addedAt) ? x.addedAt : createdAt });
    }
    sections.push({ id: v.id, ...c, on: v.on !== false, addedAt: isDate(v.addedAt) ? v.addedAt : createdAt, items });
  }
  const known = new Set(sections.flatMap(x => x.items.map(i => i.id)));
  const secMarks = {};
  for (const [id, a] of Object.entries(isObj(raw.secMarks) ? raw.secMarks : {})) {
    if (!known.has(id) || !Array.isArray(a)) continue;
    const m = uniq(a.filter(isDate)).sort();
    if (m.length) secMarks[id] = m;
  }
  // Записи дня — только у известных разделов; текст — одна строка не длиннее SEC_NOTE_MAX.
  const secIds = new Set(sections.map(x => x.id));
  const secDays = {};
  for (const [id, o] of Object.entries(isObj(raw.secDays) ? raw.secDays : {})) {
    if (!secIds.has(id) || !isObj(o)) continue;
    const days = {};
    for (const [d, t] of Object.entries(o)) if (isDate(d) && typeof t === 'string') days[d] = cleanNote(t);
    if (Object.keys(days).length) secDays[id] = days;
  }
  // План дня: до шести дел, текст — одна строка не длиннее TASK_MAX; пустой план не хранится.
  const tasks = {};
  for (const [d, a] of Object.entries(isObj(raw.tasks) ? raw.tasks : {})) {
    if (!isDate(d) || !Array.isArray(a)) continue;
    const list = a.filter(isObj).map(x => ({ text: cleanTask(typeof x.text === 'string' ? x.text : ''), done: x.done === true }))
      .filter(x => x.text).slice(0, TASKS_MAX);
    if (list.length) tasks[d] = list;
  }
  return {
    schema: 1,
    createdAt,
    since: isDate(raw.since) ? raw.since : SINCE,
    items,
    weekly,
    days,
    weekMarks,
    sleep: {
      goalBed: isTime(sl.goalBed) ? sl.goalBed : '23:30',
      goalWake: isTime(sl.goalWake) ? sl.goalWake : '07:30',
      targets: targets.length ? targets : [{ from: createdAt, bed: '01:00' }],
      nights,
    },
    reviews,
    sections,
    secMarks,
    secDays,
    tasks,
    dayWho: cleanWho(raw.dayWho),
    ui: {
      welcomeSeen: raw.ui?.welcomeSeen === true,
      news: str(raw.ui?.news, 16),
      lastExport: isDate(raw.ui?.lastExport) ? raw.ui.lastExport : '',
      setup: raw.ui?.setup === true,
      theme: THEME_IDS.includes(raw.ui?.theme) ? raw.ui.theme : 'season', // не выбирали — по сезону
    },
  };
}

export const migrate = normalize;
