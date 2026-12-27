// Фейковый Supabase для тестов и превью: те же функции minimum_* и те же ответы и ошибки, что у
// supabase/friends.sql под PostgREST (200 + JSON, 400 + {code:'P0001', message}, 404 без функции, 401 без ключа).
// Секреты хранятся как есть — это тестовый двойник, не сервер.

const ALPHA = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE_RE = /^[2-9A-HJ-NP-Z]{5}$/;
const GROUP_FULL = 8;

export function fakeSupabase({ url = 'https://demo.supabase.co', key = 'sb_publishable_demo', now = () => new Date() } = {}) {
  const profiles = [], links = [], attempts = [], calls = [], groups = [], members = [], fives = [], inbox = [];
  const days = new Map(); // дневник для Daily: «id профиля|дата» → строка (профиль удалят — строки остаются)
  let mode = 'up', seq = 0, rnd = 12345;
  const iso = () => now().toISOString();
  const ms = () => now().getTime();
  const random = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
  const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  const fail = message => {
    const e = new Error(message);
    e.sql = true;
    throw e;
  };
  const cleanName = s => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const LOOK = { А: 'A', В: 'B', С: 'C', Е: 'E', Н: 'H', К: 'K', М: 'M', О: 'O', Р: 'P', Т: 'T', Х: 'X', У: 'Y', З: '3' };
  const cleanCode = s => String(s ?? '').replace(/[а-яё]/gi, ch => LOOK[ch.toUpperCase()] || ch).replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  const okSecret = s => typeof s === 'string' && s.length >= 32 && s.length <= 128;
  const auth = s => (okSecret(s) && profiles.find(p => p.secret === s)) || fail('unknown_secret');
  const me = p => ({ id: p.id, code: p.code, name: p.name });
  const other = (l, id) => (l.from === id ? l.to : l.from);
  const byId = id => profiles.find(p => p.id === id);
  // Как Postgres: jsonb не принимает \u0000 и половинки суррогатных пар (ошибка 22P05/22P02, не P0001),
  // а размер считается по jsonb::text — с пробелами после «:» и «,».
  const badText = v => typeof v === 'string' && (/\u0000/.test(v) || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(v));
  const walk = (v, f) => { f(v); if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { f(k); walk(x, f); } };
  const jsonbText = v => (Array.isArray(v) ? `[${v.map(jsonbText).join(', ')}]`
    : v && typeof v === 'object' ? `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${jsonbText(x)}`).join(', ')}}` : JSON.stringify(v));
  const checkSnapshot = s => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) fail('bad_snapshot');
    if (api.rejectSnapshots) fail('too_large'); // тест: сервер не принимает снимок
    walk(s, v => { if (badText(v)) { const e = new Error('unsupported Unicode escape sequence'); e.pg = '22P05'; throw e; } });
    if (new TextEncoder().encode(jsonbText(s)).length > 131072) fail('too_large');
  };
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const ARGS = {
    minimum_join: ['p_secret', 'p_name'], minimum_publish: ['p_secret', 'p_snapshot'], minimum_sync: ['p_secret', 'p_snapshot'],
    minimum_request: ['p_secret', 'p_code'], minimum_accept: ['p_secret', 'p_id'], minimum_remove: ['p_secret', 'p_id'],
    minimum_rename: ['p_secret', 'p_name'], minimum_leave: ['p_secret'], minimum_log: ['p_secret', 'p_days'], minimum_inbox: ['p_secret', 'p_done'],
    minimum_group_create: ['p_secret', 'p_name'], minimum_group_peek: ['p_secret', 'p_code'], minimum_group_join: ['p_secret', 'p_code'],
    minimum_group_leave: ['p_secret'], minimum_group_rename: ['p_secret', 'p_name'], minimum_group_remove: ['p_secret', 'p_id'],
    minimum_five: ['p_secret', 'p_id', 'p_item'],
  };
  const newCode = (len = 5, list = profiles) => {
    for (;;) {
      let c = '';
      for (let i = 0; i < len; i++) c += ALPHA[Math.floor(random() * 32)];
      if (!list.some(p => p.code === c)) return c;
    }
  };
  // Попытки ввести код — друга или группы — на человека общие: 20 в час.
  const attempt = p => {
    if (attempts.filter(a => a.id === p.id && ms() - a.at < 3600e3).length >= 20) return false;
    attempts.push({ id: p.id, at: ms() });
    return true;
  };
  const groupOf = id => groups.find(g => members.some(m => m.profile === id && m.group === g.id)) || null;
  const membersOf = g => members.filter(m => m.group === g.id).sort((a, b) => a.seq - b.seq);
  const areFriends = (a, b) => links.some(l => l.accepted && ((l.from === a && l.to === b) || (l.from === b && l.to === a)));
  const linked = (a, b) => areFriends(a, b) || (!!groupOf(a) && groupOf(a) === groupOf(b));
  const groupName = s => [...cleanName(s)].slice(0, 24).join('').trim();
  const join = (g, p, since = iso()) => members.push({ group: g.id, profile: p.id, since, seq: ++seq });
  const drop = id => {
    const i = members.findIndex(m => m.profile === id);
    if (i < 0) return false;
    const g = groups.find(x => x.id === members[i].group);
    members.splice(i, 1);
    const rest = membersOf(g);
    if (!rest.length) groups.splice(groups.indexOf(g), 1);
    else if (!rest.some(m => m.profile === g.owner)) g.owner = rest[0].profile;
    return true;
  };
  const groupJson = p => {
    const g = groupOf(p.id);
    return g && {
      id: g.id, code: g.code, name: g.name, owner: g.owner, since: g.since,
      members: membersOf(g).map(m => {
        const x = byId(m.profile);
        return { id: x.id, name: x.name, seenAt: x.seenAt, since: m.since, snapshot: x === p || areFriends(p.id, x.id) ? null : x.snapshot };
      }),
    };
  };

  function addProfile({ name, code = newCode(), secret = 'secret-' + String(++seq).padStart(40, '0'), snapshot = null, seenAt = iso(), createdAt = iso() }) {
    const p = { id: uuid(), code, secret, name: cleanName(name), snapshot, snapshotAt: snapshot ? seenAt : null, seenAt, createdAt };
    profiles.push(p);
    return p;
  }

  const fns = {
    minimum_join({ p_secret, p_name }) {
      if (!okSecret(p_secret)) fail('bad_secret');
      const name = cleanName(p_name);
      if (!name) fail('bad_name');
      const had = profiles.find(p => p.secret === p_secret);
      if (had) return me(had);
      if (profiles.filter(p => ms() - Date.parse(p.createdAt) < 3600e3).length >= 30) fail('rate_limited');
      for (const p of profiles.slice()) {
        const g = groupOf(p.id);
        if (ms() - Date.parse(p.seenAt) > 14 * 864e5 && !links.some(l => l.from === p.id || l.to === p.id) && !(g && membersOf(g).length > 1)) {
          drop(p.id);
          profiles.splice(profiles.indexOf(p), 1);
        }
      }
      if (profiles.length >= 500) fail('full');
      return me(addProfile({ name, secret: p_secret }));
    },
    minimum_publish({ p_secret, p_snapshot }) {
      const p = auth(p_secret);
      checkSnapshot(p_snapshot);
      p.snapshot = JSON.parse(JSON.stringify(p_snapshot));
      p.snapshotAt = p.seenAt = iso();
      return { at: iso() };
    },
    minimum_sync({ p_secret, p_snapshot = null }) {
      const p = auth(p_secret);
      if (p_snapshot !== null && p_snapshot !== undefined) {
        checkSnapshot(p_snapshot);
        p.snapshot = JSON.parse(JSON.stringify(p_snapshot));
        p.snapshotAt = iso();
      }
      p.seenAt = iso();
      const mine = links.filter(l => l.from === p.id || l.to === p.id);
      return {
        now: iso(),
        me: me(p),
        friends: mine.filter(l => l.accepted).sort((a, b) => (a.acceptedAt < b.acceptedAt ? -1 : a.acceptedAt > b.acceptedAt ? 1 : 0)).map(l => {
          const f = byId(other(l, p.id));
          return { id: f.id, code: f.code, name: f.name, snapshot: f.snapshot, snapshotAt: f.snapshotAt, seenAt: f.seenAt, since: l.acceptedAt };
        }),
        incoming: mine.filter(l => !l.accepted && l.to === p.id).map(l => {
          const f = byId(l.from);
          return { id: f.id, code: f.code, name: f.name, at: l.createdAt };
        }),
        outgoing: mine.filter(l => !l.accepted && l.from === p.id).map(l => ({ id: l.to, code: byId(l.to).code, at: l.createdAt })),
        // api.groupsOn = false — сервер до миграции v64: этих ключей в ответе нет
        ...(api.groupsOn ? {
          group: groupJson(p),
          fives: fives.filter(f => f.to === p.id && ms() - Date.parse(f.at) < 3 * 864e5 && linked(p.id, f.from)).map(f => ({ id: f.from, item: f.item, at: f.at })).reverse(),
          gave: fives.filter(f => f.from === p.id && ms() - Date.parse(f.at) < 3 * 864e5).map(f => ({ id: f.to, item: f.item, at: f.at })).reverse(),
        } : {}),
      };
    },
    minimum_request({ p_secret, p_code }) {
      const p = auth(p_secret);
      if (!attempt(p)) return 'rate_limited';
      const code = cleanCode(p_code);
      if (!CODE_RE.test(code)) return 'not_found';
      const to = profiles.find(x => x.code === code);
      if (!to) return 'not_found';
      if (to.id === p.id) return 'self';
      const l = links.find(x => (x.from === p.id && x.to === to.id) || (x.from === to.id && x.to === p.id));
      if (l) {
        if (l.accepted) return 'already';
        if (l.from === p.id) return 'pending';
        l.accepted = true;
        l.acceptedAt = iso();
        return 'friends';
      }
      if (links.filter(x => x.from === p.id || (x.to === p.id && x.accepted)).length >= 50 || links.filter(x => x.to === to.id && !x.accepted).length >= 20) return 'limit';
      links.push({ from: p.id, to: to.id, accepted: false, createdAt: iso(), acceptedAt: null });
      return 'sent';
    },
    minimum_accept({ p_secret, p_id }) {
      const p = auth(p_secret);
      const l = links.find(x => x.from === p_id && x.to === p.id && !x.accepted);
      if (!l) return false;
      l.accepted = true;
      l.acceptedAt = iso();
      return true;
    },
    minimum_remove({ p_secret, p_id }) {
      const p = auth(p_secret);
      const i = links.findIndex(x => (x.from === p.id && x.to === p_id) || (x.from === p_id && x.to === p.id));
      if (i < 0) return false;
      links.splice(i, 1);
      return true;
    },
    minimum_rename({ p_secret, p_name }) {
      const p = auth(p_secret);
      const name = cleanName(p_name);
      if (!name) fail('bad_name');
      p.name = name;
      return me(p);
    },
    // Дневник для Daily: только профилю с daily = true; пустой p_days — просто спросить, включён ли.
    minimum_log({ p_secret, p_days }) {
      const p = auth(p_secret);
      if (!p.daily) return { on: false, n: 0 };
      if (!p_days || typeof p_days !== 'object' || Array.isArray(p_days)) fail('bad_days');
      const list = Object.entries(p_days);
      if (list.length > 120 || new TextEncoder().encode(jsonbText(p_days)).length > 262144) fail('too_large');
      const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
      const okTime = v => v == null || TIME.test(v);
      for (const [d, r] of list) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !r || typeof r !== 'object' || !['closed', 'pending', 'miss', 'none'].includes(r.status)
          || !Array.isArray(r.items) || r.items.length > 60 || !Array.isArray(r.weekly) || !okTime(r.bed) || !okTime(r.wake) || !okTime(r.targetBed)) fail('bad_days');
      }
      for (const [d, r] of list) days.set(`${p.id}|${d}`, { ...r, updatedAt: iso() });
      return { on: true, n: list.length };
    },
    // Пункты от Claude (v68): ответ телефона и то, что ещё ждёт.
    minimum_inbox({ p_secret, p_done }) {
      const p = auth(p_secret);
      if (!p.daily) return { on: false, items: [] };
      for (const d of Array.isArray(p_done) ? p_done : []) {
        const x = inbox.find(i => i.id === d.id && i.profile === p.id && !i.result);
        if (x && ['added', 'restored', 'exists', 'full', 'bad'].includes(d.result)) x.result = d.result;
      }
      return { on: true, items: inbox.filter(i => i.profile === p.id && !i.result).slice(0, 20).map(i => ({ ...i.item, id: i.id, start: i.start })) };
    },
    minimum_group_create({ p_secret, p_name }) {
      const p = auth(p_secret), name = groupName(p_name);
      if (!name) fail('bad_name');
      if (groupOf(p.id)) return 'already';
      const g = { id: uuid(), code: newCode(6, groups), name, owner: p.id, since: iso() };
      groups.push(g);
      join(g, p);
      return 'created';
    },
    minimum_group_peek({ p_secret, p_code }) {
      const p = auth(p_secret);
      if (!attempt(p)) return { status: 'rate_limited' };
      const g = groups.find(x => x.code === cleanCode(p_code));
      if (!g) return { status: 'not_found' };
      const mine = groupOf(p.id), names = membersOf(g).map(m => byId(m.profile).name);
      return { status: mine === g ? 'already' : mine ? 'other' : names.length >= GROUP_FULL ? 'full' : 'ok', name: g.name, members: names };
    },
    minimum_group_join({ p_secret, p_code }) {
      const p = auth(p_secret);
      if (!attempt(p)) return 'rate_limited';
      const g = groups.find(x => x.code === cleanCode(p_code));
      if (!g) return 'not_found';
      const mine = groupOf(p.id);
      if (mine) return mine === g ? 'already' : 'other';
      if (membersOf(g).length >= GROUP_FULL) return 'full';
      join(g, p);
      return 'joined';
    },
    minimum_group_leave({ p_secret }) {
      return drop(auth(p_secret).id);
    },
    minimum_group_rename({ p_secret, p_name }) {
      const p = auth(p_secret), name = groupName(p_name);
      if (!name) fail('bad_name');
      const g = groups.find(x => x.owner === p.id);
      if (g) g.name = name;
      return !!g;
    },
    minimum_group_remove({ p_secret, p_id }) {
      const p = auth(p_secret), g = groups.find(x => x.owner === p.id);
      if (!g || p_id === p.id || !members.some(m => m.group === g.id && m.profile === p_id)) return false;
      drop(p_id);
      g.code = newCode(6, groups);
      return true;
    },
    minimum_five({ p_secret, p_id, p_item = '' }) {
      const p = auth(p_secret), item = p_item ?? '';
      if (!/^[a-z0-9]{0,8}$/.test(item) || p_id === p.id || !linked(p.id, p_id)) return false;
      if (fives.filter(f => f.from === p.id && f.to === p_id && ms() - Date.parse(f.at) < 864e5).length >= 10) return false;
      fives.push({ from: p.id, to: p_id, item, at: iso() });
      return true;
    },
    minimum_leave({ p_secret }) {
      const p = auth(p_secret);
      drop(p.id);
      for (let i = fives.length - 1; i >= 0; i--) if (fives[i].from === p.id || fives[i].to === p.id) fives.splice(i, 1);
      profiles.splice(profiles.indexOf(p), 1);
      for (let i = links.length - 1; i >= 0; i--) if (links[i].from === p.id || links[i].to === p.id) links.splice(i, 1);
      return true;
    },
  };

  const res = (status, text) => ({ ok: status >= 200 && status < 300, status, text: async () => text });
  const prefix = `${url}/rest/v1/rpc/`;

  async function fetch(u, init = {}) {
    const body = init.body ? JSON.parse(init.body) : {};
    const fn = u.startsWith(prefix) ? u.slice(prefix.length) : '';
    calls.push({ fn, body, headers: init.headers || {}, keepalive: !!init.keepalive, method: init.method });
    if (mode === 'offline') throw new TypeError('Failed to fetch');
    if (mode === 'down') return res(503, '<html>Service Unavailable</html>');
    if (init.method !== 'POST' || (init.headers || {}).apikey !== key) return res(401, JSON.stringify({ message: 'Invalid API key' }));
    // PostgREST ищет функцию по именам аргументов: лишний или незнакомый — «нет такой функции».
    const missing = !api.groupsOn && (fn.startsWith('minimum_group') || fn === 'minimum_five');
    if (!fns[fn] || missing || Object.keys(body).some(k => !ARGS[fn].includes(k))) return res(404, JSON.stringify({ code: 'PGRST202', message: `Could not find the function public.${fn}` }));
    if ('p_id' in body && !UUID.test(String(body.p_id))) return res(400, JSON.stringify({ code: '22P02', message: 'invalid input syntax for type uuid' }));
    try {
      return res(200, JSON.stringify(fns[fn](body) ?? null));
    } catch (e) {
      if (e.sql) return res(400, JSON.stringify({ code: 'P0001', details: null, hint: null, message: e.message }));
      if (e.pg) return res(400, JSON.stringify({ code: e.pg, details: null, hint: null, message: e.message }));
      throw e;
    }
  }

  // Подружить напрямую (для превью и тестов).
  function befriend(a, b, accepted = true) {
    links.push({ from: a.id, to: b.id, accepted, createdAt: iso(), acceptedAt: accepted ? iso() : null });
  }

  // Собрать группу напрямую: первый — создатель.
  function gather(name, people, since = iso()) {
    const g = { id: uuid(), code: newCode(6, groups), name, owner: people[0].id, since };
    groups.push(g);
    for (const p of people) join(g, p, since);
    return g;
  }

  // Claude кладёт пункт (minimum.add_item): проверка полей — в supabase/inbox.sql.
  function addItem(p, item, start) {
    const x = { id: uuid(), profile: p.id, item, start, result: null };
    inbox.push(x);
    return x;
  }

  const api = {
    url, key, fetch, calls, profiles, links, days, groups, members, fives, inbox, addItem, addProfile, befriend, gather, enter: join, rejectSnapshots: false, groupsOn: true,
    get mode() {
      return mode;
    },
    set mode(m) {
      mode = m;
    },
  };
  return api;
}
