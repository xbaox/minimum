-- «Минимум» · Друзья — схема Supabase. Запускать целиком в SQL Editor; повторный запуск безопасен.
--
-- Как устроено:
--   * Таблицы лежат в закрытой схеме minimum — Data API её не видит, у anon/authenticated нет даже USAGE.
--   * Снаружи доступны только функции public.minimum_*. Каждая первым делом проверяет секрет устройства
--     (256 бит, в базе — только sha256) и работает от владельца (security definer, пустой search_path).
--   * Почта, пароли и сессии не нужны: личность — это секрет, который живёт на телефоне.
--   * Друг видит снимок только после взаимного согласия: запрос по коду → принять.
--   * Группа (v64): один код — и все её участники видят снимки друг друга. Войти по коду — это и есть согласие:
--     приложение заранее показывает, кто в группе. Человек — в одной группе, в группе — до 8 человек.
--   * Снимок — то, что приложение само решило показать друзьям (без разбора недели, со скрытыми пунктами).
--   * Рост базы ограничен: не больше 500 профилей, снимок до 128 КБ (≈ 64 МБ при пределе бесплатного проекта
--     500 МБ); профиль без друзей и без группы, не заходивший 14 дней, освобождает место при следующей регистрации.

create schema if not exists minimum;
revoke all on schema minimum from public;

-- ---------- таблицы

create table if not exists minimum.profiles (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,
  secret_hash bytea not null unique,
  name        text not null,
  snapshot    jsonb,
  snapshot_at timestamptz,
  seen_at     timestamptz not null default now(),
  created_at  timestamptz not null default now(),
  constraint profiles_code_format check (code ~ '^[2-9A-HJ-NP-Z]{5}$'),
  constraint profiles_name_length check (char_length(name) between 1 and 40),
  constraint profiles_snapshot_object check (snapshot is null or jsonb_typeof(snapshot) = 'object')
);
create index if not exists profiles_created_at on minimum.profiles (created_at);
create index if not exists profiles_seen_at on minimum.profiles (seen_at);

-- Пара людей — одна строка: from_id отправил запрос, to_id принял (accepted).
create table if not exists minimum.links (
  from_id     uuid not null references minimum.profiles (id) on delete cascade,
  to_id       uuid not null references minimum.profiles (id) on delete cascade,
  accepted    boolean not null default false,
  created_at  timestamptz not null default now(),
  accepted_at timestamptz,
  primary key (from_id, to_id),
  constraint links_not_self check (from_id <> to_id)
);
create unique index if not exists links_pair on minimum.links (least(from_id, to_id), greatest(from_id, to_id));
create index if not exists links_to on minimum.links (to_id);

-- Попытки добавить по коду — против перебора кодов (не больше 20 в час).
create table if not exists minimum.attempts (
  profile_id uuid not null references minimum.profiles (id) on delete cascade,
  at         timestamptz not null default now()
);
create index if not exists attempts_profile_at on minimum.attempts (profile_id, at);
create index if not exists attempts_at on minimum.attempts (at);

-- Группа друзей (v64). owner_id — кто создал: переименовать и убрать человека может только он.
create table if not exists minimum.groups (
  id         uuid primary key default gen_random_uuid(),
  code       text not null unique,
  name       text not null,
  owner_id   uuid references minimum.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint groups_code_format check (code ~ '^[2-9A-HJ-NP-Z]{6}$'),
  constraint groups_name_length check (char_length(name) between 1 and 24)
);

-- Участник: первичный ключ — человек, поэтому группа у него одна.
create table if not exists minimum.members (
  profile_id uuid primary key references minimum.profiles (id) on delete cascade,
  group_id   uuid not null references minimum.groups (id) on delete cascade,
  joined_at  timestamptz not null default now()
);
create index if not exists members_group on minimum.members (group_id, joined_at);

-- «Дать пять» (v64): кому и за что. item — короткий ключ привычки из снимка или пусто (просто за день):
-- ни названий, ни текста здесь нет.
create table if not exists minimum.fives (
  from_id uuid not null references minimum.profiles (id) on delete cascade,
  to_id   uuid not null references minimum.profiles (id) on delete cascade,
  item    text not null default '',
  at      timestamptz not null default now(),
  constraint fives_not_self check (from_id <> to_id),
  constraint fives_item_format check (item ~ '^[a-z0-9]{0,8}$')
);
create index if not exists fives_to_at on minimum.fives (to_id, at);
create index if not exists fives_from_at on minimum.fives (from_id, at);

-- Вторая линия защиты: даже если кто-то выдаст права на таблицы, без политик RLS строк не видно.
alter table minimum.profiles enable row level security;
alter table minimum.links enable row level security;
alter table minimum.attempts enable row level security;
alter table minimum.groups enable row level security;
alter table minimum.members enable row level security;
alter table minimum.fives enable row level security;
revoke all on all tables in schema minimum from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema minimum from anon';
    execute 'revoke all on all tables in schema minimum from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on schema minimum from authenticated';
    execute 'revoke all on all tables in schema minimum from authenticated';
  end if;
end
$$;

-- ---------- служебное (снаружи недоступно)

-- Секрет → id профиля; неизвестный секрет — ошибка unknown_secret.
create or replace function minimum.auth(p_secret text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_secret is not null and char_length(p_secret) between 32 and 128 then
    select p.id into v_id
      from minimum.profiles p
     where p.secret_hash = sha256(convert_to(p_secret, 'UTF8'));
  end if;
  if v_id is null then
    raise exception 'unknown_secret' using errcode = 'P0001';
  end if;
  return v_id;
end
$$;

-- Имя для друзей: без управляющих символов, пробелы схлопнуты, 1–40 символов.
create or replace function minimum.clean_name(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(btrim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', '', 'g'), '\s+', ' ', 'g')), 40)
$$;

-- Код друга из ввода: кириллица-двойник → латиница (русская раскладка: «К7М2Р» = «K7M2P»),
-- дальше только буквы и цифры, верхний регистр.
create or replace function minimum.clean_code(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select upper(regexp_replace(
    translate(coalesce(p_code, ''), 'АВСЕНКМОРТХУЗавсенкмортхуз', 'ABCEHKMOPTXY3ABCEHKMOPTXY3'),
    '[^0-9A-Za-z]', '', 'g'))
$$;

create or replace function minimum.me_json(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', p.id, 'code', p.code, 'name', p.name)
    from minimum.profiles p
   where p.id = p_id
$$;

-- Попытка ввести код (друга или группы): не больше 20 в час на человека. false — слишком часто.
create or replace function minimum.attempt(p_me uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from minimum.attempts a where a.at < now() - interval '1 day';
  if (select count(*) from minimum.attempts a where a.profile_id = p_me and a.at > now() - interval '1 hour') >= 20 then
    return false;
  end if;
  insert into minimum.attempts (profile_id) values (p_me);
  return true;
end
$$;

-- Видят ли двое прогресс друг друга: приняты в друзья или в одной группе.
create or replace function minimum.linked(p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from minimum.links l
                  where l.accepted and ((l.from_id = p_a and l.to_id = p_b) or (l.from_id = p_b and l.to_id = p_a)))
      or exists (select 1 from minimum.members a join minimum.members b on b.group_id = a.group_id
                  where a.profile_id = p_a and b.profile_id = p_b)
$$;

-- Код группы: 6 символов того же алфавита, что у друга (32 знака — каждый байт даёт знак без перекоса).
create or replace function minimum.new_group_code()
returns text
language sql
volatile
set search_path = ''
as $$
  select string_agg(substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ', 1 + get_byte(u.b, i) % 32, 1), '' order by i)
    from (select uuid_send(gen_random_uuid()) as b) u, generate_series(0, 5) as i
$$;

-- Группа глазами p_me или null. Снимок друга уже лежит в friends — здесь его не повторяем; свой не нужен.
create or replace function minimum.group_json(p_me uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'id', g.id, 'code', g.code, 'name', g.name, 'owner', g.owner_id, 'since', g.created_at,
           'members', (
             select jsonb_agg(jsonb_build_object(
                      'id', p.id, 'name', p.name, 'seenAt', p.seen_at, 'since', x.joined_at,
                      'snapshot', case when p.id = p_me or exists (
                          select 1 from minimum.links l
                           where l.accepted and ((l.from_id = p_me and l.to_id = p.id) or (l.from_id = p.id and l.to_id = p_me)))
                        then null else p.snapshot end)
                    order by x.joined_at, p.id)
               from minimum.members x
               join minimum.profiles p on p.id = x.profile_id
              where x.group_id = g.id))
    from minimum.members m
    join minimum.groups g on g.id = m.group_id
   where m.profile_id = p_me
$$;

-- После ухода участника: пустая группа удаляется, а группа без создателя переходит к тому, кто в ней дольше всех.
create or replace function minimum.tidy_group(p_group uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- под замком: кто-то мог войти ровно в эту секунду — тогда группа уже не пустая
  perform 1 from minimum.groups g where g.id = p_group for update;
  delete from minimum.groups g
   where g.id = p_group and not exists (select 1 from minimum.members m where m.group_id = g.id);
  update minimum.groups g
     set owner_id = (select m.profile_id from minimum.members m where m.group_id = g.id order by m.joined_at, m.profile_id limit 1)
   where g.id = p_group
     and not exists (select 1 from minimum.members m where m.group_id = g.id and m.profile_id = g.owner_id);
end
$$;

revoke all on function minimum.auth(text) from public;
revoke all on function minimum.clean_name(text) from public;
revoke all on function minimum.clean_code(text) from public;
revoke all on function minimum.me_json(uuid) from public;
revoke all on function minimum.attempt(uuid) from public;
revoke all on function minimum.linked(uuid, uuid) from public;
revoke all on function minimum.new_group_code() from public;
revoke all on function minimum.group_json(uuid) from public;
revoke all on function minimum.tidy_group(uuid) from public;

-- ---------- API: функции для приложения

-- Регистрация устройства. Повтор с тем же секретом (ответ потерялся в сети) возвращает тот же профиль.
create or replace function public.minimum_join(p_secret text, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash  bytea;
  v_name  text := minimum.clean_name(p_name);
  v_id    uuid;
  v_code  text;
  v_alpha constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_try   int := 0;
begin
  if p_secret is null or char_length(p_secret) not between 32 and 128 then
    raise exception 'bad_secret' using errcode = 'P0001';
  end if;
  if v_name = '' then
    raise exception 'bad_name' using errcode = 'P0001';
  end if;
  v_hash := sha256(convert_to(p_secret, 'UTF8'));
  select p.id into v_id from minimum.profiles p where p.secret_hash = v_hash;
  if v_id is not null then
    return minimum.me_json(v_id);
  end if;
  if (select count(*) from minimum.profiles p where p.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;
  -- место: профиль без друзей, запросов и соседей по группе, не заходивший 14 дней, уступает его новому
  delete from minimum.profiles p
   where p.seen_at < now() - interval '14 days'
     and not exists (select 1 from minimum.links l where l.from_id = p.id or l.to_id = p.id)
     and not exists (select 1 from minimum.members a join minimum.members b on b.group_id = a.group_id
                      where a.profile_id = p.id and b.profile_id <> p.id);
  delete from minimum.groups g where not exists (select 1 from minimum.members m where m.group_id = g.id);
  if (select count(*) from minimum.profiles) >= 500 then
    raise exception 'full' using errcode = 'P0001';
  end if;
  loop
    v_try := v_try + 1;
    if v_try > 20 then
      raise exception 'busy' using errcode = 'P0001';
    end if;
    v_code := '';
    for i in 1..5 loop
      v_code := v_code || substr(v_alpha, 1 + floor(random() * 32)::int, 1);
    end loop;
    begin
      insert into minimum.profiles (code, secret_hash, name)
      values (v_code, v_hash, v_name)
      returning id into v_id;
      return minimum.me_json(v_id);
    exception when unique_violation then
      -- занят код — пробуем другой; занят секрет — это параллельный повтор того же устройства
      select p.id into v_id from minimum.profiles p where p.secret_hash = v_hash;
      if v_id is not null then
        return minimum.me_json(v_id);
      end if;
    end;
  end loop;
end
$$;

-- Опубликовать свой снимок (фоновая отправка после отметки — без загрузки друзей).
create or replace function public.minimum_publish(p_secret text, p_snapshot jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := minimum.auth(p_secret);
begin
  if p_snapshot is null or jsonb_typeof(p_snapshot) <> 'object' then
    raise exception 'bad_snapshot' using errcode = 'P0001';
  end if;
  if octet_length(p_snapshot::text) > 131072 then
    raise exception 'too_large' using errcode = 'P0001';
  end if;
  update minimum.profiles
     set snapshot = p_snapshot, snapshot_at = now(), seen_at = now()
   where id = v_me;
  return jsonb_build_object('at', now());
end
$$;

-- Синхронизация: (необязательно) опубликовать снимок и получить друзей, входящие и исходящие запросы,
-- группу и «пять» за три дня. Снимки отдаются только принятым друзьям и участникам своей группы. Имя у исходящего
-- запроса не раскрывается — только код. Приложение до v64 лишних ключей (group, fives, gave) не читает.
create or replace function public.minimum_sync(p_secret text, p_snapshot jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := minimum.auth(p_secret);
begin
  if p_snapshot is not null then
    if jsonb_typeof(p_snapshot) <> 'object' then
      raise exception 'bad_snapshot' using errcode = 'P0001';
    end if;
    if octet_length(p_snapshot::text) > 131072 then
      raise exception 'too_large' using errcode = 'P0001';
    end if;
    update minimum.profiles
       set snapshot = p_snapshot, snapshot_at = now(), seen_at = now()
     where id = v_me;
  else
    update minimum.profiles set seen_at = now() where id = v_me;
  end if;

  return jsonb_build_object(
    'now', now(),
    'me', minimum.me_json(v_me),
    'friends', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'code', p.code, 'name', p.name, 'snapshot', p.snapshot,
               'snapshotAt', p.snapshot_at, 'seenAt', p.seen_at, 'since', l.accepted_at)
             order by l.accepted_at, p.id)
        from minimum.links l
        join minimum.profiles p on p.id = case when l.from_id = v_me then l.to_id else l.from_id end
       where l.accepted and (l.from_id = v_me or l.to_id = v_me)
    ), '[]'::jsonb),
    'incoming', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'code', p.code, 'name', p.name, 'at', l.created_at)
             order by l.created_at, p.id)
        from minimum.links l
        join minimum.profiles p on p.id = l.from_id
       where l.to_id = v_me and not l.accepted
    ), '[]'::jsonb),
    'outgoing', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'code', p.code, 'at', l.created_at)
             order by l.created_at, p.id)
        from minimum.links l
        join minimum.profiles p on p.id = l.to_id
       where l.from_id = v_me and not l.accepted
    ), '[]'::jsonb),
    'group', minimum.group_json(v_me),
    'fives', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.from_id, 'item', x.item, 'at', x.at) order by x.at desc, x.from_id)
        from (select f.from_id, f.item, f.at
                from minimum.fives f
               where f.to_id = v_me and f.at > now() - interval '3 days' and minimum.linked(v_me, f.from_id)
               order by f.at desc
               limit 100) x
    ), '[]'::jsonb),
    'gave', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.to_id, 'item', x.item, 'at', x.at) order by x.at desc, x.to_id)
        from (select f.to_id, f.item, f.at
                from minimum.fives f
               where f.from_id = v_me and f.at > now() - interval '3 days'
               order by f.at desc
               limit 100) x
    ), '[]'::jsonb)
  );
end
$$;

-- Запрос в друзья по коду. Ответ: sent | friends (встречный запрос — сразу друзья) | pending | already |
-- self | not_found | limit | rate_limited.
create or replace function public.minimum_request(p_secret text, p_code text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me   uuid := minimum.auth(p_secret);
  v_code text := minimum.clean_code(p_code);
  v_to   uuid;
  v_link minimum.links%rowtype;
begin
  if not minimum.attempt(v_me) then
    return 'rate_limited';
  end if;

  if v_code !~ '^[2-9A-HJ-NP-Z]{5}$' then
    return 'not_found';
  end if;
  select p.id into v_to from minimum.profiles p where p.code = v_code;
  if v_to is null then
    return 'not_found';
  end if;
  if v_to = v_me then
    return 'self';
  end if;

  select * into v_link
    from minimum.links l
   where (l.from_id = v_me and l.to_id = v_to) or (l.from_id = v_to and l.to_id = v_me);
  if found then
    if v_link.accepted then
      return 'already';
    end if;
    if v_link.from_id = v_me then
      return 'pending';
    end if;
    -- встречный запрос уже ждёт — значит, оба хотят дружить
    update minimum.links set accepted = true, accepted_at = now()
     where from_id = v_to and to_id = v_me and not accepted;
    if found then
      return 'friends';
    end if;
    -- его только что отменили — тогда это обычный новый запрос
  end if;

  -- свои пределы: исходящие и друзья (чужие запросы к тебе не съедают твой лимит);
  -- у адресата — не больше 20 ждущих запросов, чтобы его не завалили
  if (select count(*) from minimum.links l where l.from_id = v_me or (l.to_id = v_me and l.accepted)) >= 50
     or (select count(*) from minimum.links l where l.to_id = v_to and not l.accepted) >= 20 then
    return 'limit';
  end if;

  begin
    insert into minimum.links (from_id, to_id) values (v_me, v_to);
  exception when unique_violation then
    -- встречный запрос пришёл в ту же секунду — значит, оба хотят дружить
    update minimum.links set accepted = true, accepted_at = coalesce(accepted_at, now())
     where from_id = v_to and to_id = v_me;
    if found then
      return 'friends';
    end if;
    return 'pending';
  end;
  return 'sent';
end
$$;

-- Принять входящий запрос от p_id.
create or replace function public.minimum_accept(p_secret text, p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := minimum.auth(p_secret);
begin
  update minimum.links set accepted = true, accepted_at = now()
   where from_id = p_id and to_id = v_me and not accepted;
  return found;
end
$$;

-- Убрать связь с p_id в любую сторону: отклонить входящий, отменить исходящий, удалить из друзей.
create or replace function public.minimum_remove(p_secret text, p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := minimum.auth(p_secret);
begin
  delete from minimum.links l
   where (l.from_id = v_me and l.to_id = p_id) or (l.from_id = p_id and l.to_id = v_me);
  return found;
end
$$;

-- Сменить имя для друзей.
create or replace function public.minimum_rename(p_secret text, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me   uuid := minimum.auth(p_secret);
  v_name text := minimum.clean_name(p_name);
begin
  if v_name = '' then
    raise exception 'bad_name' using errcode = 'P0001';
  end if;
  update minimum.profiles set name = v_name where id = v_me;
  return minimum.me_json(v_me);
end
$$;

-- Создать группу. Ответ: created | already (уже в группе).
create or replace function public.minimum_group_create(p_secret text, p_name text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me    uuid := minimum.auth(p_secret);
  v_name  text := btrim(left(minimum.clean_name(p_name), 24));
  v_group uuid;
  v_try   int := 0;
begin
  if v_name = '' then
    raise exception 'bad_name' using errcode = 'P0001';
  end if;
  if exists (select 1 from minimum.members m where m.profile_id = v_me) then
    return 'already';
  end if;
  loop
    v_try := v_try + 1;
    if v_try > 20 then
      raise exception 'busy' using errcode = 'P0001';
    end if;
    begin
      insert into minimum.groups (code, name, owner_id)
      values (minimum.new_group_code(), v_name, v_me)
      returning id into v_group;
      exit;
    exception when unique_violation then
      null; -- код занят — пробуем другой
    end;
  end loop;
  insert into minimum.members (profile_id, group_id) values (v_me, v_group) on conflict do nothing;
  if not found then
    -- второе касание в ту же секунду уже создало группу
    delete from minimum.groups g where g.id = v_group;
    return 'already';
  end if;
  return 'created';
end
$$;

-- Кто в группе с этим кодом — показать до входа: после него все увидят прогресс друг друга.
-- Ответ: { status: ok | full | already | other | not_found | rate_limited, name, members: [имена] }.
create or replace function public.minimum_group_peek(p_secret text, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me    uuid := minimum.auth(p_secret);
  v_code  text := minimum.clean_code(p_code);
  v_group minimum.groups%rowtype;
  v_mine  uuid;
  v_names jsonb;
begin
  if not minimum.attempt(v_me) then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  select * into v_group from minimum.groups g where g.code = v_code;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  select m.group_id into v_mine from minimum.members m where m.profile_id = v_me;
  select coalesce(jsonb_agg(p.name order by m.joined_at, p.id), '[]'::jsonb) into v_names
    from minimum.members m join minimum.profiles p on p.id = m.profile_id
   where m.group_id = v_group.id;
  return jsonb_build_object(
    'status', case when v_mine = v_group.id then 'already' when v_mine is not null then 'other'
                   when jsonb_array_length(v_names) >= 8 then 'full' else 'ok' end,
    'name', v_group.name, 'members', v_names);
end
$$;

-- Войти в группу по коду. Ответ: joined | already | other (сначала выйди из своей) | full | not_found | rate_limited.
create or replace function public.minimum_group_join(p_secret text, p_code text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me    uuid := minimum.auth(p_secret);
  v_code  text := minimum.clean_code(p_code);
  v_group uuid;
  v_mine  uuid;
begin
  if not minimum.attempt(v_me) then
    return 'rate_limited';
  end if;
  -- строка группы — под замком: двое, вошедшие разом, не займут одно последнее место
  select g.id into v_group from minimum.groups g where g.code = v_code for update;
  if v_group is null then
    return 'not_found';
  end if;
  select m.group_id into v_mine from minimum.members m where m.profile_id = v_me;
  if v_mine = v_group then
    return 'already';
  end if;
  if v_mine is not null then
    return 'other';
  end if;
  if (select count(*) from minimum.members m where m.group_id = v_group) >= 8 then
    return 'full';
  end if;
  insert into minimum.members (profile_id, group_id) values (v_me, v_group) on conflict do nothing;
  return case when found then 'joined' else 'other' end;
end
$$;

-- Выйти из группы. Последний закрывает её за собой.
create or replace function public.minimum_group_leave(p_secret text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me    uuid := minimum.auth(p_secret);
  v_group uuid;
begin
  delete from minimum.members m where m.profile_id = v_me returning m.group_id into v_group;
  if v_group is null then
    return false;
  end if;
  perform minimum.tidy_group(v_group);
  return true;
end
$$;

-- Переименовать группу — только её создатель.
create or replace function public.minimum_group_rename(p_secret text, p_name text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me   uuid := minimum.auth(p_secret);
  v_name text := btrim(left(minimum.clean_name(p_name), 24));
begin
  if v_name = '' then
    raise exception 'bad_name' using errcode = 'P0001';
  end if;
  update minimum.groups g set name = v_name where g.owner_id = v_me;
  return found;
end
$$;

-- Убрать человека из группы — только создатель. Код меняется: по старому обратно не войти.
create or replace function public.minimum_group_remove(p_secret text, p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me    uuid := minimum.auth(p_secret);
  v_group uuid;
  v_try   int := 0;
begin
  select g.id into v_group from minimum.groups g where g.owner_id = v_me for update;
  if v_group is null or p_id = v_me then
    return false;
  end if;
  delete from minimum.members m where m.profile_id = p_id and m.group_id = v_group;
  if not found then
    return false;
  end if;
  loop
    v_try := v_try + 1;
    if v_try > 20 then
      raise exception 'busy' using errcode = 'P0001';
    end if;
    begin
      update minimum.groups g set code = minimum.new_group_code() where g.id = v_group;
      return true;
    exception when unique_violation then
      null; -- код занят — пробуем другой
    end;
  end loop;
end
$$;

-- «Дать пять» другу или участнику группы: за привычку (её ключ из снимка) или просто за день (пусто).
-- Не больше десяти одному человеку в сутки; старше двух недель — стираются.
create or replace function public.minimum_five(p_secret text, p_id uuid, p_item text default '')
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me   uuid := minimum.auth(p_secret);
  v_item text := coalesce(p_item, '');
begin
  delete from minimum.fives f where f.at < now() - interval '14 days';
  if v_item !~ '^[a-z0-9]{0,8}$' or p_id = v_me or not minimum.linked(v_me, p_id) then
    return false;
  end if;
  if (select count(*) from minimum.fives f where f.from_id = v_me and f.to_id = p_id and f.at > now() - interval '1 day') >= 10 then
    return false;
  end if;
  insert into minimum.fives (from_id, to_id, item) values (v_me, p_id, v_item);
  return true;
end
$$;

-- Выключить друзей: профиль, снимок, все связи и место в группе удаляются с сервера.
create or replace function public.minimum_leave(p_secret text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me    uuid := minimum.auth(p_secret);
  v_group uuid;
begin
  delete from minimum.members m where m.profile_id = v_me returning m.group_id into v_group;
  delete from minimum.profiles where id = v_me;
  if v_group is not null then
    perform minimum.tidy_group(v_group);
  end if;
  return true;
end
$$;

-- ---------- права: снаружи — только функции API

revoke all on function public.minimum_join(text, text) from public;
revoke all on function public.minimum_publish(text, jsonb) from public;
revoke all on function public.minimum_sync(text, jsonb) from public;
revoke all on function public.minimum_request(text, text) from public;
revoke all on function public.minimum_accept(text, uuid) from public;
revoke all on function public.minimum_remove(text, uuid) from public;
revoke all on function public.minimum_rename(text, text) from public;
revoke all on function public.minimum_leave(text) from public;
revoke all on function public.minimum_group_create(text, text) from public;
revoke all on function public.minimum_group_peek(text, text) from public;
revoke all on function public.minimum_group_join(text, text) from public;
revoke all on function public.minimum_group_leave(text) from public;
revoke all on function public.minimum_group_rename(text, text) from public;
revoke all on function public.minimum_group_remove(text, uuid) from public;
revoke all on function public.minimum_five(text, uuid, text) from public;

do $$
declare
  f text;
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      foreach f in array array[
        'public.minimum_join(text, text)', 'public.minimum_publish(text, jsonb)', 'public.minimum_sync(text, jsonb)',
        'public.minimum_request(text, text)', 'public.minimum_accept(text, uuid)', 'public.minimum_remove(text, uuid)',
        'public.minimum_rename(text, text)', 'public.minimum_leave(text)',
        'public.minimum_group_create(text, text)', 'public.minimum_group_peek(text, text)', 'public.minimum_group_join(text, text)',
        'public.minimum_group_leave(text)', 'public.minimum_group_rename(text, text)', 'public.minimum_group_remove(text, uuid)',
        'public.minimum_five(text, uuid, text)'
      ] loop
        execute format('grant execute on function %s to %I', f, r);
      end loop;
      foreach f in array array[
        'minimum.auth(text)', 'minimum.clean_name(text)', 'minimum.clean_code(text)', 'minimum.me_json(uuid)',
        'minimum.attempt(uuid)', 'minimum.linked(uuid, uuid)', 'minimum.new_group_code()', 'minimum.group_json(uuid)', 'minimum.tidy_group(uuid)'
      ] loop
        execute format('revoke all on function %s from %I', f, r);
      end loop;
    end if;
  end loop;
end
$$;

-- PostgREST перечитывает схему, чтобы новые функции появились в API сразу.
notify pgrst, 'reload schema';
