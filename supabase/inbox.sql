-- «Минимум» · Пункты от Claude (v68, решение владельца). Запускать целиком в SQL Editor после friends.sql и daily.sql;
-- повторный запуск безопасен.
--
-- Как устроено:
--   * Claude (коннектор Supabase, роль владельца проекта) кладёт готовый пункт в minimum.inbox функцией minimum.add_item.
--     Она проверяет поля, поэтому опечатка в значке или цвете — ошибка сразу, а не чужой вид на телефоне.
--   * Телефон владельца при синхронизации забирает пункты через public.minimum_inbox (секрет устройства + флаг
--     minimum.profiles.daily, как у дневника), добавляет их себе и отвечает, что вышло. Источник истины — телефон.
--   * Только новые пункты: менять, убирать и отмечать отсюда нельзя.
--   * У остальных профилей функция отвечает on: false; у anon/authenticated нет прав ни на таблицу, ни на add_item.
--
-- Добавить (обязательно только name):
--   select minimum.add_item('{"name": "Растяжка", "note": "5 минут · перед душем", "icon": "heart", "color": "green",
--     "who": "человек, который заботится о себе", "after": "Турник"}');
--   Поля: name до 60 знаков, note до 120, icon и color — из списков ниже, who до 48 (то, что после «Я — »),
--   kind: daily (по умолчанию) | weekly, perWeek 1–7 (только weekly), beforeBed — минут до отбоя (только daily),
--   shared: false — друзьям «Личный пункт», after — после какого пункта поставить (нет — в конец).
--   Второй аргумент — с какого дня; по умолчанию завтра, чтобы не открыть заново почти закрытый день.
-- Что вышло:
--   select item->>'name' as name, start_on, result, done_at from minimum.inbox order by created_at desc;
--   result: пусто — телефон ещё не забрал; added — добавлен; restored — вернулся убранный с историей;
--   exists — такой уже есть; full — в минимуме уже 10 пунктов, решает владелец; bad — телефон не понял поля.
-- Передумали, пока телефон не забрал:
--   delete from minimum.inbox where id = '…' and result is null;

create table if not exists minimum.inbox (
  id         uuid primary key default gen_random_uuid(), -- он же id пункта на телефоне: повтор не даёт копии
  profile_id uuid not null references minimum.profiles (id) on delete cascade,
  item       jsonb not null,
  start_on   date not null,
  result     text,
  created_at timestamptz not null default now(),
  done_at    timestamptz,
  constraint inbox_item check (jsonb_typeof(item) = 'object'),
  constraint inbox_result check (result in ('added', 'restored', 'exists', 'full', 'bad'))
);
create index if not exists inbox_waiting on minimum.inbox (profile_id, created_at) where result is null;

alter table minimum.inbox enable row level security;
revoke all on minimum.inbox from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on minimum.inbox from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on minimum.inbox from authenticated';
  end if;
end
$$;

-- Название для сравнения: регистр, «ё», пробелы и знаки не важны (последнее слово — за телефоном, habitKey).
create or replace function minimum.item_key(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(replace(lower(coalesce(p_name, '')), 'ё', 'е'), '[[:space:][:punct:]«»—–·]+', '', 'g');
$$;
revoke all on function minimum.item_key(text) from public;

create or replace function minimum.add_item(p_item jsonb, p_start date default null)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  c_icons  constant text[] := array[
    'sunrise', 'sun', 'moon', 'bed', 'alarm', 'clock', 'dumbbell', 'pulse', 'bolt', 'heart', 'bike', 'target',
    'drop', 'bottle', 'pill', 'sparkles', 'eye', 'smile', 'glass', 'cup', 'apple', 'utensils', 'leaf', 'plant',
    'book', 'notebook', 'pencil', 'cap', 'bulb', 'globe', 'headphones', 'music', 'phone', 'phoneOff', 'tv', 'laptop',
    'people', 'chat', 'call', 'mail', 'gift', 'home', 'briefcase', 'wallet', 'coin', 'cart', 'calendar', 'checklist',
    'flag', 'star', 'trophy', 'hourglass', 'camera', 'shirt'];
  c_colors constant text[] := array['red', 'orange', 'yellow', 'green', 'mint', 'teal', 'blue', 'indigo', 'purple', 'pink', 'brown', 'gray'];
  c_keys   constant text[] := array['name', 'note', 'icon', 'color', 'who', 'kind', 'perWeek', 'beforeBed', 'shared', 'after'];
  v_me     uuid;
  v_snap   jsonb;
  v_kind   text := coalesce(p_item->>'kind', 'daily');
  v_key    text;
  v_bad    text;
  v_start  date;
  v_id     uuid;
begin
  if p_item is null or jsonb_typeof(p_item) <> 'object' then
    raise exception 'пункт — объект JSON';
  end if;
  select string_agg(k, ', ') into v_bad from jsonb_object_keys(p_item) k where k <> all (c_keys);
  if v_bad is not null then
    raise exception 'нет таких полей: %', v_bad;
  end if;
  select string_agg(e.key, ', ') into v_bad from jsonb_each(p_item) e
   where e.key in ('name', 'note', 'icon', 'color', 'who', 'kind', 'after') and jsonb_typeof(e.value) <> 'string';
  if v_bad is not null then
    raise exception 'должно быть строкой: %', v_bad;
  end if;
  if char_length(btrim(coalesce(p_item->>'name', ''))) not between 1 and 60 then
    raise exception 'name — от 1 до 60 знаков';
  end if;
  if char_length(coalesce(p_item->>'note', '')) > 120 then
    raise exception 'note — до 120 знаков, сейчас %', char_length(p_item->>'note');
  end if;
  if char_length(coalesce(p_item->>'who', '')) > 48 then
    raise exception 'who — до 48 знаков, сейчас %', char_length(p_item->>'who');
  end if;
  if coalesce(p_item->>'icon', 'star') <> all (c_icons) then
    raise exception 'нет значка %', p_item->>'icon';
  end if;
  if coalesce(p_item->>'color', 'blue') <> all (c_colors) then
    raise exception 'нет цвета %', p_item->>'color';
  end if;
  if v_kind not in ('daily', 'weekly') then
    raise exception 'kind — daily или weekly';
  end if;
  if p_item ? 'perWeek' and (v_kind <> 'weekly' or p_item->>'perWeek' !~ '^[1-7]$') then
    raise exception 'perWeek — от 1 до 7 и только у weekly';
  end if;
  if p_item ? 'beforeBed' and (v_kind <> 'daily' or p_item->>'beforeBed' !~ '^\d{1,3}$'
     or (p_item->>'beforeBed')::int not between 1 and 240) then
    raise exception 'beforeBed — от 1 до 240 минут и только у daily';
  end if;
  if p_item ? 'shared' and jsonb_typeof(p_item->'shared') <> 'boolean' then
    raise exception 'shared — true или false';
  end if;

  begin
    select p.id, p.snapshot into strict v_me, v_snap from minimum.profiles p where p.daily;
  exception when no_data_found or too_many_rows then
    raise exception 'профиль владельца (daily = true) должен быть ровно один';
  end;

  v_key := minimum.item_key(p_item->>'name');
  if exists (select 1 from minimum.inbox i where i.profile_id = v_me and i.result is null and minimum.item_key(i.item->>'name') = v_key) then
    raise exception 'такой пункт уже ждёт телефона';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(v_snap->'items', '[]') || coalesce(v_snap->'weekly', '[]')) x
              where x->>'archivedAt' is null and minimum.item_key(x->>'name') = v_key) then
    raise exception 'такой пункт уже есть в «Минимуме»';
  end if;

  -- Логический день — с 04:00 по часам телефона.
  v_start := coalesce(p_start, ((now() at time zone coalesce(v_snap->'meta'->>'tz', 'America/Toronto')) - interval '4 hours')::date + 1);
  insert into minimum.inbox (profile_id, item, start_on) values (v_me, p_item, v_start) returning id into v_id;
  return jsonb_build_object('id', v_id, 'start', v_start);
end
$$;
revoke all on function minimum.add_item(jsonb, date) from public;

-- Телефон: ответить, что вышло (p_done: [{ "id", "result" }], можно пустой), и забрать то, что ещё ждёт.
create or replace function public.minimum_inbox(p_secret text, p_done jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := minimum.auth(p_secret);
begin
  if not exists (select 1 from minimum.profiles p where p.id = v_me and p.daily) then
    return jsonb_build_object('on', false, 'items', '[]'::jsonb);
  end if;
  if jsonb_typeof(p_done) = 'array' then
    update minimum.inbox i set result = d->>'result', done_at = now()
      from jsonb_array_elements(p_done) d
     where i.profile_id = v_me and i.result is null and i.id::text = d->>'id'
       and d->>'result' in ('added', 'restored', 'exists', 'full', 'bad');
  end if;
  return jsonb_build_object('on', true, 'items', coalesce((
    select jsonb_agg(w.item || jsonb_build_object('id', w.id, 'start', w.start_on) order by w.created_at)
      from (select * from minimum.inbox i where i.profile_id = v_me and i.result is null order by i.created_at limit 20) w
  ), '[]'::jsonb));
end
$$;

revoke all on function public.minimum_inbox(text, jsonb) from public;
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('grant execute on function public.minimum_inbox(text, jsonb) to %I', r);
    end if;
  end loop;
end
$$;

notify pgrst, 'reload schema';
