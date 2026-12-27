// Минимум — друзья через Supabase. Личность — секрет устройства (256 бит; на сервере — только его sha256):
// ни почты, ни паролей, ни сессий, которые истекают. Отметки живут на телефоне и работают без сети;
// на сервер уходит только снимок для друзей (share.js) — после изменений, при открытии и уходе в фон.
// Группа (v64) — те же снимки, но по одному коду на всех; «пять» — кому и за какую привычку, без текста.
// Без supabase-js: POST /rest/v1/rpc/minimum_* с publishable-ключом в заголовке apikey (роль anon).
// Все проверки — в функциях базы (supabase/friends.sql): таблицы снаружи не видны вовсе.

import { logicalDate, addDays } from './domain.js';
import { shareOf, deviceZone } from './share.js';
import { createDoc } from './store.js';
import { logRows, LOG_RECENT, LOG_BATCH } from './log.js';

// Проект Supabase. Адрес и publishable-ключ публичны по замыслу: данные защищают функции базы, не ключ.
// Пусто — «Друзей» в приложении нет. Secret-ключ (sb_secret_…) сюда не попадает никогда.
export const SUPABASE_URL = 'https://yoefpifnclqsmcogrfcf.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_tSJvd-I_bXATaaYT2xYBdw_074BGarN';

export const CLOUD_KEY = 'minimum.cloud';
export const CACHE_KEY = 'minimum.cloud-cache';
export const DAILY_KEY = 'minimum.daily'; // дневник для Daily (v63): что уже ушло на сервер
const DAILY_RECHECK = 864e5; // дневник выключен на сервере — спрашиваем снова не чаще раза в сутки
export const CODE_RE = /^[2-9A-HJ-NP-Z]{5}$/;
export const GROUP_CODE_RE = /^[2-9A-HJ-NP-Z]{6}$/; // код группы на знак длиннее: поле ввода одно, путаницы нет
export const NAME_MAX = 40;
export const GROUP_NAME_MAX = 24;
export const GROUP_MAX = 8;
const SEEN_MAX = 80; // закрытых карточек «Новое» помним столько: карточка всё равно живёт три дня
const PUBLISH_DELAY = 2500; // отметки подряд уходят одним снимком
const SYNC_GAP = 8000; // чаще не спрашиваем сервер без нужды
const TIMEOUT = 15000;
const KEEPALIVE_MAX = 60000; // запрос с keepalive переживает уход в фон, но не больше 64 КБ
const ACTION_ERRORS = ['bad_name', 'bad_secret', 'bad_snapshot', 'bad_days', 'too_large', 'rate_limited', 'busy', 'full'];
const DISK_WAIT = 1500; // зеркало IndexedDB может зависнуть — интерфейс его не ждёт дольше

// Кириллица-двойник → латиница: на русской раскладке «К7М2Р» — тот же код, что «K7M2P».
const LOOKALIKE = { А: 'A', В: 'B', С: 'C', Е: 'E', Н: 'H', К: 'K', М: 'M', О: 'O', Р: 'P', Т: 'T', Х: 'X', У: 'Y', З: '3' };
// Код друга из ввода: «k7m-2p» → «K7M2P». Имя — как его почистит сервер.
export const cleanCode = s => String(s ?? '').toUpperCase().replace(/[А-ЯЁ]/g, ch => LOOKALIKE[ch] || '').replace(/[^0-9A-Z]/g, '');
export const cleanName = s => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);

export const cleanGroupName = s => [...cleanName(s)].slice(0, GROUP_NAME_MAX).join('').trim();

export class CloudError extends Error {
  constructor(kind, status = 0) {
    super(kind);
    this.kind = kind; // offline | down | config | lost | bad_name | rate_limited | … | error
    this.status = status;
  }
}

// FNV-1a: понять, изменился ли снимок, не храня его копию.
export function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + '.' + s.length.toString(36);
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const SECRET_RE = /^[A-Za-z0-9_-]{32,128}$/;

// Документ устройства: секрет, профиль, что видят друзья, отпечаток последнего отправленного снимка.
function normDoc(raw) {
  const o = isObj(raw) ? raw : {};
  const secret = SECRET_RE.test(o.secret) ? o.secret : '';
  const id = secret ? str(o.id, 64) : '';
  return {
    v: 1,
    secret,
    id,
    code: id && CODE_RE.test(o.code) ? o.code : '',
    name: cleanName(o.name),
    hidden: Array.isArray(o.hidden) ? [...new Set(o.hidden.filter(x => typeof x === 'string' && x))].slice(0, 500) : [],
    // Разделы друзьям — только открытые явно (v58): новый раздел закрыт.
    sections: Array.isArray(o.sections) ? [...new Set(o.sections.filter(x => typeof x === 'string' && x))].slice(0, 50) : [],
    sleep: o.sleep !== false,
    onepct: o.onepct !== false,
    sent: id ? str(o.sent, 40) : '',
    // Карточки «Новое у друзей», которые закрыли, и до какого мига показаны «Дают пять» (v64).
    seen: Array.isArray(o.seen) ? o.seen.filter(x => typeof x === 'string' && x).map(x => x.slice(0, 40)).slice(-SEEN_MAX) : [],
    fiveSeen: typeof o.fiveSeen === 'string' && !Number.isNaN(Date.parse(o.fiveSeen)) ? o.fiveSeen : '',
  };
}

// Ответ сервера о друзьях — тоже недоверенные данные: только ожидаемые поля и типы.
const list = (a, f) => (Array.isArray(a) ? a.filter(isObj).map(f).filter(x => x.id) : []);
const time = v => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : '');

// Группа (v64): код, имя, кто создал и участники в порядке входа (и я тоже; мой снимок и снимки друзей сервер не повторяет).
function normGroup(g) {
  if (!isObj(g) || !GROUP_CODE_RE.test(g.code)) return null;
  return {
    id: str(g.id, 64), code: g.code, name: cleanGroupName(g.name) || 'Группа', owner: str(g.owner, 64),
    members: list(g.members, m => ({
      id: str(m.id, 64), name: cleanName(m.name) || '—', snapshot: isObj(m.snapshot) ? m.snapshot : null, seenAt: time(m.seenAt), since: time(m.since),
    })).slice(0, GROUP_MAX),
  };
}

function normCache(raw) {
  if (!isObj(raw)) return null;
  const five = f => ({ id: str(f.id, 64), item: /^[a-z0-9]{1,8}$/.test(f.item) ? f.item : '', at: time(f.at) });
  return {
    at: time(raw.at),
    now: time(raw.now),
    friends: list(raw.friends, f => ({
      id: str(f.id, 64), code: str(f.code, 8), name: cleanName(f.name) || '—',
      snapshot: isObj(f.snapshot) ? f.snapshot : null, seenAt: time(f.seenAt), since: time(f.since),
    })),
    incoming: list(raw.incoming, f => ({ id: str(f.id, 64), code: str(f.code, 8), name: cleanName(f.name) || '—', at: time(f.at) })),
    outgoing: list(raw.outgoing, f => ({ id: str(f.id, 64), code: str(f.code, 8), at: time(f.at) })),
    groups: raw.groups === true, // сервер умеет группы (до миграции v64 — нет, и на экране их нет)
    group: normGroup(raw.group),
    fives: list(raw.fives, five).filter(f => f.at).slice(0, 100),
    gave: list(raw.gave, five).filter(f => f.at).slice(0, 100),
  };
}

// Дневник для Daily: включён ли он на сервере (on | off | '' — ещё не спрашивали), когда спрашивали,
// ушла ли вся история и отпечатки отправленных дней. Неотправленный день — тот, чей отпечаток другой: это и есть
// очередь без сети.
function normDaily(raw) {
  const o = isObj(raw) ? raw : {};
  const sent = {};
  if (isObj(o.sent)) for (const [d, h] of Object.entries(o.sent)) if (/^\d{4}-\d{2}-\d{2}$/.test(d) && typeof h === 'string') sent[d] = h.slice(0, 40);
  return {
    on: o.on === 'on' || o.on === 'off' ? o.on : '',
    checked: Number.isFinite(o.checked) ? o.checked : 0,
    full: o.full === true,
    sent,
  };
}

function base64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// win — окно (fetch, crypto, localStorage, таймеры); getState — текущее состояние; onChange — перерисовать.
// url, key, fetch подменяются в тестах и превью.
// paused() → true — снимок не уходит (идёт первая настройка: полунастроенный телефон друзьям не показываем),
// друзья и запросы при этом работают.
// onInbox(пункты) → [{ id, result }] — пункты от Claude (v68): приложение добавляет их себе и говорит, что вышло.
export function createCloud({ win, idb, getState, now = () => new Date(), onChange = () => {}, paused = () => false, onInbox = () => [], url = SUPABASE_URL, key = SUPABASE_KEY, fetch: fetchFn } = {}) {
  const enabled = !!(url && key);
  let ls;
  try {
    ls = win.localStorage;
  } catch {}
  const docStore = createDoc({ ls, idb, key: CLOUD_KEY });
  // Кэш друзей — только в IndexedDB: localStorage общий со всеми PWA домена, его место — для отметок.
  const cacheStore = createDoc({ idb, key: CACHE_KEY, local: false });
  const dailyStore = createDoc({ ls, idb, key: DAILY_KEY });
  const go = fetchFn || (typeof win.fetch === 'function' ? win.fetch.bind(win) : null);
  const t = () => now().getTime();

  let doc = normDoc(null), cache = null, daily = normDaily(null), dailyLoaded = false;
  let status = 'idle', lastOk = 0, skew = 0, notice = '', stuck = '';
  let given = []; // «пять» этого запуска (v64): ответ синхронизации, начатой раньше касания, их ещё не знает
  let pubTimer = 0, lastSync = -Infinity, syncQueued = false;
  let chain = Promise.resolve();
  const serial = fn => {
    const p = chain.then(fn);
    chain = p.catch(() => {});
    return p;
  };
  const joined = () => enabled && !!(doc.secret && doc.id);
  const saveDoc = () => docStore.save(JSON.stringify(doc));
  const saveCache = () => cacheStore.save(cache ? JSON.stringify(cache) : null);
  const saveDaily = () => dailyStore.save(JSON.stringify(daily));

  async function rpc(fn, args, { keepalive = false } = {}) {
    if (!go) throw new CloudError('offline');
    const body = JSON.stringify(args);
    const headers = { apikey: key, 'Content-Type': 'application/json' };
    if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`; // старый anon-ключ — это JWT
    const bytes = typeof win.TextEncoder === 'function' ? new win.TextEncoder().encode(body).length : body.length * 3;
    const ctl = typeof win.AbortController === 'function' ? new win.AbortController() : null;
    const timer = ctl ? win.setTimeout(() => ctl.abort(), TIMEOUT) : 0;
    try {
      let res;
      try {
        res = await go(`${url}/rest/v1/rpc/${fn}`, {
          method: 'POST', headers, body, signal: ctl?.signal, cache: 'no-store', credentials: 'omit',
          keepalive: keepalive && bytes < KEEPALIVE_MAX,
        });
      } catch {
        throw new CloudError('offline');
      }
      let data = null, parsed = true;
      try {
        const text = await res.text();
        data = text ? JSON.parse(text) : null;
      } catch {
        parsed = false;
      }
      if (res.ok && parsed) return data;
      const msg = typeof data?.message === 'string' ? data.message : '';
      if (msg === 'unknown_secret') throw new CloudError('lost', res.status);
      if (ACTION_ERRORS.includes(msg)) throw new CloudError(msg, res.status);
      if (res.status >= 500 || res.ok) throw new CloudError('down', res.status); // 5xx, спящий проект, HTML вместо JSON
      if (res.status === 401 || res.status === 403 || res.status === 404) throw new CloudError('config', res.status);
      throw new CloudError('error', res.status);
    } finally {
      if (timer) win.clearTimeout(timer);
    }
  }

  // Сервер не узнал секрет (профиль удалили, база новая или адрес проекта перепутали): профиль забываем,
  // а секрет, имя и видимость пунктов — нет. «Включить заново» с тем же секретом вернёт прежний профиль,
  // если он на сервере всё-таки есть, и создаст новый, если нет.
  function lose() {
    doc = { ...doc, id: '', code: '', sent: '' };
    cache = null;
    given = [];
    daily = normDaily(null);
    notice = 'lost';
    saveDoc();
    saveCache();
    saveDaily();
  }

  // Ошибка запроса → состояние связи; «потерянный» профиль — сразу забываем.
  function fail(e) {
    const kind = e instanceof CloudError ? e.kind : 'error';
    if (kind === 'lost') lose();
    else if (kind === 'offline' || kind === 'down' || kind === 'config') status = kind;
    return kind;
  }

  function snapshot() {
    const today = logicalDate(now());
    const obj = shareOf(getState(), today, { tz: deviceZone(), hidden: doc.hidden, sleep: doc.sleep, onepct: doc.onepct, sections: doc.sections });
    return { obj, h: hash(JSON.stringify(obj)) };
  }

  const ok = () => {
    const was = status;
    status = 'ok';
    lastOk = t();
    return was !== 'ok';
  };

  // Друзья, запросы и (если снимок поменялся) публикация — одним запросом.
  function sync({ force = false } = {}) {
    if (!joined()) return Promise.resolve();
    if (syncQueued || (!force && t() - lastSync < SYNC_GAP)) return chain;
    syncQueued = true;
    return serial(async () => {
      syncQueued = false;
      if (!joined()) return;
      lastSync = t();
      const args = { p_secret: doc.secret };
      let h = '';
      if (!paused()) {
        const snap = snapshot();
        h = snap.h;
        if (h !== doc.sent && h !== stuck) args.p_snapshot = snap.obj;
      }
      try {
        let r;
        try {
          r = await rpc('minimum_sync', args);
        } catch (e) {
          // Сервер отверг сам снимок (4xx, не связь и не профиль) — друзей всё равно обновим,
          // а этот снимок больше не шлём, пока он не изменится.
          if (!args.p_snapshot || !(e instanceof CloudError) || ['offline', 'down', 'config', 'lost'].includes(e.kind)) throw e;
          stuck = h;
          delete args.p_snapshot;
          r = await rpc('minimum_sync', args);
        }
        if (args.p_snapshot) {
          doc.sent = h;
          stuck = '';
        }
        if (isObj(r?.me) && CODE_RE.test(r.me.code)) {
          doc.code = r.me.code;
          doc.name = cleanName(r.me.name) || doc.name;
        }
        cache = normCache({ ...r, groups: isObj(r) && 'group' in r, at: new Date(t()).toISOString() });
        cache.gave = [...given, ...cache.gave];
        const srv = Date.parse(r?.now);
        if (!Number.isNaN(srv)) skew = srv - t();
        ok();
        notice = '';
        saveDoc();
        saveCache();
      } catch (e) {
        fail(e);
      }
      onChange();
    }).then(() => logSync()).then(() => inbox());
  }

  // Пункты от Claude (v68): только у владельца дневника (daily.on) и только при живой связи. Забрали → приложение
  // добавило → ответили. Ответ не дошёл — пункт придёт снова, а id у него тот же: копии не будет.
  function inbox() {
    return serial(async () => {
      if (!joined() || paused() || daily.on !== 'on' || status !== 'ok') return;
      try {
        const r = await rpc('minimum_inbox', { p_secret: doc.secret, p_done: [] });
        const done = onInbox(list(r?.items, v => ({ ...v, id: str(v.id, 64) })));
        if (done.length) await rpc('minimum_inbox', { p_secret: doc.secret, p_done: done });
      } catch (e) {
        // Ящика на сервере ещё нет (404) или он ответил ошибкой — друзьям и дневнику это не мешает.
        if (e instanceof CloudError && ['offline', 'down', 'lost'].includes(e.kind)) fail(e);
      }
    });
  }

  // Дневник для Daily (v63): дни, которые изменились с прошлой отправки, — пачками в minimum_log.
  // Сервер пишет только профилю, которому дневник включён (minimum.profiles.daily); остальным отвечает on: false,
  // и телефон спрашивает снова не раньше чем через сутки — дни друзей на сервер не уходят вовсе.
  // Без сети отпечаток не обновляется — день уйдёт при следующей связи. keepalive — уход в фон: одна пачка.
  function logSync({ keepalive = false } = {}) {
    return serial(async () => {
      if (!joined() || paused()) return;
      if (!dailyLoaded) {
        try {
          const text = await dailyStore.load(DISK_WAIT);
          if (text) daily = normDaily(JSON.parse(text));
        } catch {}
        dailyLoaded = true;
      }
      if (daily.on === 'off' && t() - daily.checked < DAILY_RECHECK) return;
      try {
        if (daily.on !== 'on') {
          const r = await rpc('minimum_log', { p_secret: doc.secret, p_days: {} }, { keepalive });
          daily.on = r?.on === true ? 'on' : 'off';
          daily.checked = t();
          saveDaily();
          if (daily.on !== 'on') return;
        }
        const today = logicalDate(now());
        const S = getState();
        const rows = logRows(S, today, daily.full ? addDays(today, -(LOG_RECENT - 1)) : null);
        const dirty = [];
        for (const [d, row] of Object.entries(rows)) {
          const h = hash(JSON.stringify(row));
          if (daily.sent[d] !== h) dirty.push([d, row, h]);
        }
        for (let i = 0; i < dirty.length; i += LOG_BATCH) {
          const part = dirty.slice(i, i + LOG_BATCH);
          const r = await rpc('minimum_log', { p_secret: doc.secret, p_days: Object.fromEntries(part.map(([d, row]) => [d, row])) }, { keepalive });
          if (r?.on !== true) {
            daily = { ...normDaily(null), on: 'off', checked: t() };
            saveDaily();
            return;
          }
          for (const [d, , h] of part) daily.sent[d] = h;
          saveDaily();
          if (keepalive) break;
        }
        if (!keepalive || dirty.length <= LOG_BATCH) daily.full = true;
        // Отпечатки старше окна не нужны: те дни заморожены и уже на сервере.
        const keep = addDays(today, -(LOG_RECENT - 1));
        if (daily.full) for (const d of Object.keys(daily.sent)) if (d < keep) delete daily.sent[d];
        saveDaily();
        ok();
      } catch (e) {
        // Функции minimum_log на сервере ещё нет (404) — это не поломка друзей: дневник просто выключен.
        if (e instanceof CloudError && e.kind === 'config') {
          daily = { ...daily, on: 'off', checked: t() };
          saveDaily();
        } else fail(e);
      }
    });
  }

  // Своё изменилось — отправим снимок чуть позже, когда отметки улягутся.
  function changed() {
    if (!joined() || paused()) return;
    win.clearTimeout(pubTimer);
    pubTimer = win.setTimeout(() => {
      pubTimer = 0;
      publish();
      logSync();
    }, PUBLISH_DELAY);
  }

  function publish({ keepalive = false } = {}) {
    return serial(async () => {
      if (!joined() || paused()) return;
      const { obj, h } = snapshot();
      if (h === doc.sent || h === stuck) return;
      try {
        await rpc('minimum_publish', { p_secret: doc.secret, p_snapshot: obj }, { keepalive });
        doc.sent = h;
        stuck = '';
        saveDoc();
        if (ok()) onChange();
      } catch (e) {
        if (e instanceof CloudError && !['offline', 'down', 'config', 'lost'].includes(e.kind)) stuck = h;
        fail(e);
        onChange();
      }
    });
  }

  // Уход в фон: снимок — сейчас (keepalive), секрет — на диск.
  function flush() {
    docStore.flush();
    if (!joined()) return;
    if (pubTimer) {
      win.clearTimeout(pubTimer);
      pubTimer = 0;
    }
    publish({ keepalive: true });
    logSync({ keepalive: true });
  }

  // Действие с ответом для интерфейса: ошибка «потерянного» профиля или связи — тоже в состояние.
  async function act(fn, args) {
    try {
      return await serial(() => rpc(fn, { p_secret: doc.secret, ...args }));
    } catch (e) {
      fail(e);
      onChange();
      throw e;
    }
  }

  return {
    enabled,
    get joined() {
      return joined();
    },
    get me() {
      return { id: doc.id, code: doc.code, name: doc.name };
    },
    get prefs() {
      return { hidden: doc.hidden.slice(), sleep: doc.sleep, onepct: doc.onepct, sections: doc.sections.slice() };
    },
    get status() {
      return status;
    },
    get notice() {
      return notice;
    },
    get cache() {
      return cache;
    },
    // Все, чей прогресс виден: друзья, потом участники группы, которые не в друзьях. since — с какого мига видим друг
    // друга; joined — когда человек вошёл в группу, если это случилось при мне.
    get people() {
      if (!cache) return [];
      const g = cache.group, mine = g?.members.find(m => m.id === doc.id);
      const later = m => !!mine && Date.parse(m.since) > Date.parse(mine.since); // вошёл после меня
      const at = m => (later(m) || !mine ? m.since : mine.since);
      const joined = m => (later(m) ? m.since : '');
      const out = cache.friends.map(f => {
        const m = g?.members.find(x => x.id === f.id);
        if (!m) return { ...f, friend: true, member: false, joined: '' };
        const seen = at(m); // в группе могли видеть друг друга и раньше, чем подружились
        return { ...f, since: Date.parse(seen) < Date.parse(f.since) ? seen : f.since, friend: true, member: true, joined: joined(m) };
      });
      for (const m of g?.members || []) {
        if (m.id !== doc.id && !out.some(f => f.id === m.id)) out.push({ ...m, code: '', since: at(m), friend: false, member: true, joined: joined(m) });
      }
      return out;
    },
    // Сервер умеет группы и «пять» (миграция v64 на месте).
    get groups() {
      return !!cache?.groups;
    },
    get group() {
      return cache?.group || null;
    },
    get seen() {
      return doc.seen;
    },
    get fiveSeen() {
      return doc.fiveSeen;
    },
    // Дневник для Daily: on | off | '' (ещё не спрашивали сервер).
    get daily() {
      return daily.on;
    },
    get lastOk() {
      return lastOk;
    },
    // Сервер не принимает текущий снимок — друзья видят прежний.
    get stuck() {
      return !!stuck;
    },
    // Время сервера: «обновлено N мин назад» не врёт, даже если часы телефона сбиты.
    serverNow: () => t() + skew,

    async load() {
      if (!enabled) return;
      const before = doc;
      try {
        const text = await docStore.load(DISK_WAIT);
        if (text && doc === before) doc = normDoc(JSON.parse(text)); // пока читали, «Включить» уже записало своё
      } catch {}
      if (!doc.id) return;
      try {
        const text = await cacheStore.load(DISK_WAIT);
        if (text && doc.id && !cache) cache = normCache(JSON.parse(text));
      } catch {}
    },

    sync,
    changed,
    flush,

    // Включить друзей. Секрет пишется на диск до запроса: если ответ потеряется, повтор вернёт тот же профиль.
    async join(name) {
      const n = cleanName(name);
      if (!n) throw new CloudError('bad_name');
      if (!enabled) throw new CloudError('config');
      try {
        await serial(async () => {
          if (!doc.secret) {
            const b = new Uint8Array(32);
            win.crypto.getRandomValues(b);
            doc.secret = base64url(b);
          }
          doc = { ...doc, name: n, id: '', code: '', sent: '' };
          notice = '';
          saveDoc();
          await docStore.flush(DISK_WAIT);
          const me = await rpc('minimum_join', { p_secret: doc.secret, p_name: n });
          if (!isObj(me) || !me.id || !CODE_RE.test(me.code)) throw new CloudError('down');
          doc.id = str(me.id, 64);
          doc.code = me.code;
          doc.name = cleanName(me.name) || n;
          ok();
          saveDoc();
        });
      } catch (e) {
        fail(e);
        onChange();
        throw e;
      }
      onChange();
      await sync({ force: true });
    },

    // → sent | friends | pending | already | self | not_found | limit | rate_limited
    async request(code) {
      const c = cleanCode(code);
      if (!CODE_RE.test(c)) return 'not_found';
      if (c === doc.code) return 'self';
      const r = await act('minimum_request', { p_code: c });
      await sync({ force: true });
      return typeof r === 'string' ? r : 'error';
    },

    // → true, если приняли; false — запрос уже отменили.
    async accept(id) {
      if (cache) cache.incoming = cache.incoming.filter(f => f.id !== id);
      onChange();
      try {
        return (await act('minimum_accept', { p_id: id })) === true;
      } finally {
        await sync({ force: true });
      }
    },

    // Отклонить, отменить или удалить из друзей.
    async remove(id) {
      if (cache) for (const k of ['friends', 'incoming', 'outgoing']) cache[k] = cache[k].filter(f => f.id !== id);
      saveCache();
      onChange();
      try {
        await act('minimum_remove', { p_id: id });
      } finally {
        await sync({ force: true });
      }
    },

    async rename(name) {
      const n = cleanName(name);
      if (!n) throw new CloudError('bad_name');
      const me = await act('minimum_rename', { p_name: n });
      doc.name = cleanName(me?.name) || n;
      saveDoc();
      onChange();
    },

    // Выключить друзей: профиль, снимок и связи стираются с сервера; без связи — не выключаем.
    async leave() {
      try {
        await act('minimum_leave', {});
      } catch (e) {
        if (!(e instanceof CloudError) || e.kind !== 'lost') throw e;
      }
      doc = normDoc({ hidden: doc.hidden, sleep: doc.sleep, onepct: doc.onepct, sections: doc.sections });
      cache = null;
      given = [];
      daily = normDaily(null); // дневник на сервере остаётся: это история владельца, не профиль друзей
      saveDaily();
      notice = '';
      stuck = '';
      status = 'idle';
      saveDoc();
      saveCache();
      onChange();
    },

    // ---------- группа и «пять» (v64)

    // → created | already
    async createGroup(name) {
      const n = cleanGroupName(name);
      if (!n) throw new CloudError('bad_name');
      const r = await act('minimum_group_create', { p_name: n });
      await sync({ force: true });
      return r;
    },

    // Кто в группе — показать до входа. → { status: ok | full | already | other | not_found | rate_limited, name, members }
    async peekGroup(code) {
      const c = cleanCode(code);
      if (!GROUP_CODE_RE.test(c)) return { status: 'not_found', name: '', members: [] };
      const r = await act('minimum_group_peek', { p_code: c });
      return {
        status: typeof r?.status === 'string' ? r.status : 'error', name: cleanGroupName(r?.name),
        members: Array.isArray(r?.members) ? r.members.map(cleanName).filter(Boolean).slice(0, GROUP_MAX) : [],
      };
    },

    // → joined | already | other | full | not_found | rate_limited
    async joinGroup(code) {
      const r = await act('minimum_group_join', { p_code: cleanCode(code) });
      await sync({ force: true });
      return typeof r === 'string' ? r : 'error';
    },

    async leaveGroup() {
      try {
        await act('minimum_group_leave', {});
      } finally {
        await sync({ force: true });
      }
    },

    async renameGroup(name) {
      const n = cleanGroupName(name);
      if (!n) throw new CloudError('bad_name');
      const r = await act('minimum_group_rename', { p_name: n });
      await sync({ force: true });
      return r === true;
    },

    // Убрать человека из своей группы: код группы при этом меняется.
    async removeMember(id) {
      try {
        return (await act('minimum_group_remove', { p_id: id })) === true;
      } finally {
        await sync({ force: true });
      }
    },

    // «Дать пять»: видно сразу, не ушло — отметка снимается. item — ключ новой привычки или пусто (за день).
    async five(id, item = '') {
      if (!cache) return false;
      const mark = { id, item, at: new Date(t() + skew).toISOString() };
      given = [mark, ...given];
      cache.gave = [mark, ...cache.gave];
      saveCache();
      onChange();
      const undo = () => {
        given = given.filter(g => g !== mark);
        if (cache) cache.gave = cache.gave.filter(g => g !== mark);
        saveCache();
        onChange();
      };
      try {
        const ok = (await act('minimum_five', { p_id: id, p_item: item })) === true;
        if (!ok) undo();
        return ok;
      } catch (e) {
        undo();
        throw e;
      }
    },

    // Карточки «Новое» закрыли — больше не показываем.
    dismiss(...keys) {
      doc.seen = [...doc.seen.filter(k => !keys.includes(k)), ...keys].slice(-SEEN_MAX);
      saveDoc();
    },
    seeFives(at) {
      if (!(Date.parse(at) > (Date.parse(doc.fiveSeen) || 0))) return;
      doc.fiveSeen = at;
      saveDoc();
    },

    // Что видят друзья: скрытые пункты, сон, «1% недели».
    setHidden(id, hide) {
      const set = new Set(doc.hidden);
      if (hide) set.add(id);
      else set.delete(id);
      doc.hidden = [...set];
      saveDoc();
      changed();
    },
    // Раздел друзьям: открыть или закрыть (по умолчанию закрыт).
    setSectionShared(id, on) {
      const set = new Set(doc.sections);
      if (on) set.add(id);
      else set.delete(id);
      doc.sections = [...set];
      saveDoc();
      changed();
    },
    setShare(what, on) {
      if (what !== 'sleep' && what !== 'onepct') return;
      doc[what] = !!on;
      saveDoc();
      changed();
    },
    clearNotice() {
      notice = '';
    },
  };
}
