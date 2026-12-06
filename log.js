// Минимум — дневник для Daily (v63, решение владельца): строка на логический день — пункты минимума с отметками,
// недельные счётчики, статус дня, сон. Чистые функции: без сети и DOM. Уходит только владельцу на свой сервер
// (cloud.js → minimum_log), друзьям — никогда; телефон по-прежнему источник истины, сервер ничего не пишет в отметки.

import * as D from './domain.js';
import { clean } from './share.js';

export const LOG_RECENT = 60; // после первой полной отправки пересчитываем только последние 60 дней
export const LOG_BATCH = 100; // дней в одном запросе (сервер принимает до 120)

const name = (S, id) => clean(D.findItem(S, id)?.name || '').slice(0, 120) || '—';

// Строка дня date (сегодня — живой план). status: closed | pending | miss | none — как в приложении.
export function logRow(S, date, today) {
  const { plan } = D.progress(S, date, today);
  const done = new Set(D.doneOf(S, date));
  const items = plan.map(id => ({ name: name(S, id), done: done.has(id) }));
  const weekly = S.weekly.filter(it => (S.weekMarks[it.id] || []).includes(date)).map(it => name(S, it.id));
  const n = S.sleep.nights[date] || {};
  return {
    status: D.status(S, date, today),
    done: items.filter(i => i.done).length,
    total: items.length,
    items,
    weekly,
    bed: D.isTime(n.bed) ? n.bed : null,
    wake: D.isTime(n.wake) ? n.wake : null,
    sleepMin: D.duration(n),
    targetBed: D.targetFor(S, date),
  };
}

// Дни с from по today: { 'YYYY-MM-DD': строка }. Без from — вся история: с начала минимума,
// а если сон записан раньше — с первой записанной ночи.
export function logRows(S, today, from = null) {
  let start = S.createdAt;
  if (from) start = from > start ? from : start;
  else for (const d of Object.keys(S.sleep.nights)) if (d < start) start = d;
  const out = {};
  for (const d of D.range(start, today)) out[d] = logRow(S, d, today);
  return out;
}
