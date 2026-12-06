-- «Минимум» · Дневник для Daily (v63, решение владельца). Запускать целиком в SQL Editor после friends.sql;
-- повторный запуск безопасен.
--
-- Как устроено:
--   * Строка на логический день: пункты минимума с отметками (настоящими названиями), недельные счётчики,
--     статус дня (closed | pending | miss | none — как в приложении), сон (отбой, подъём, минуты сна, шаг отбоя).
--   * Пишет только телефон владельца: public.minimum_log проверяет секрет устройства (как все minimum_*)
--     и флаг minimum.profiles.daily. Флаг включается только вручную, SQL-ом; у остальных профилей функция отвечает
--     on: false, и их приложение больше ничего не шлёт (спрашивает снова раз в сутки).
--   * Таблица в закрытой схеме minimum: Data API её не видит, у anon/authenticated нет прав; RLS включён без политик.
--     Читает её Claude в Daily через коннектор Supabase (роль владельца проекта), удобнее — через minimum.daily_log.
--   * Строки не привязаны внешним ключом: «Выключить друзей» стирает профиль, но не историю дневника.

alter table minimum.profiles add column if not exists daily boolean not null default false;

create table if not exists minimum.days (
  profile_id  uuid not null,
  date        date not null,
  status      text not null,
  done        int  not null default 0,
  total       int  not null default 0,
  items       jsonb not null default '[]'::jsonb,  -- [{ "name": "Зарядка", "done": true }] в порядке плана
  weekly      jsonb not null default '[]'::jsonb,  -- названия недельных счётчиков, отмеченных в этот день
  bed         text,                                -- отбой HH:MM (ночь — под датой утра)
  wake        text,                                -- подъём HH:MM
  sleep_min   int,
  target_bed  text,                                -- шаг отбоя на эту ночь
  updated_at  timestamptz not null default now(),
  primary key (profile_id, date),
  constraint days_status check (status in ('closed', 'pending', 'miss', 'none')),
  constraint days_counts check (done between 0 and 100 and total between 0 and 100 and done <= total),
  constraint days_items check (jsonb_typeof(items) = 'array' and jsonb_typeof(weekly) = 'array'),
  constraint days_times check ((bed is null or bed ~ '^([01]\d|2[0-3]):[0-5]\d$')
                           and (wake is null or wake ~ '^([01]\d|2[0-3]):[0-5]\d$')
                           and (target_bed is null or target_bed ~ '^([01]\d|2[0-3]):[0-5]\d$')),
  constraint days_sleep check (sleep_min is null or sleep_min between 0 and 1440)
);

alter table minimum.days enable row level security;
revoke all on minimum.days from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on minimum.days from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on minimum.days from authenticated';
  end if;
end
$$;

-- Записать дни. p_days: { "YYYY-MM-DD": строка }, до 120 дней и 256 КБ за раз; пустой объект — только спросить,
-- включён ли дневник. Битая строка — отказ всей пачки (bad_days): телефон пришлёт её снова после исправления.
create or replace function public.minimum_log(p_secret text, p_days jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me  uuid := minimum.auth(p_secret);
  v_on  boolean;
  v_n   int;
begin
  select p.daily into v_on from minimum.profiles p where p.id = v_me;
  if not coalesce(v_on, false) then
    return jsonb_build_object('on', false, 'n', 0);
  end if;
  if p_days is null or jsonb_typeof(p_days) <> 'object' then
    raise exception 'bad_days' using errcode = 'P0001';
  end if;
  if octet_length(p_days::text) > 262144 or (select count(*) from jsonb_object_keys(p_days)) > 120 then
    raise exception 'too_large' using errcode = 'P0001';
  end if;
  begin
    insert into minimum.days as d (profile_id, date, status, done, total, items, weekly, bed, wake, sleep_min, target_bed, updated_at)
    select v_me, e.key::date, e.value->>'status',
           coalesce((e.value->>'done')::int, 0), coalesce((e.value->>'total')::int, 0),
           coalesce(e.value->'items', '[]'::jsonb), coalesce(e.value->'weekly', '[]'::jsonb),
           e.value->>'bed', e.value->>'wake', (e.value->>'sleepMin')::int, e.value->>'targetBed', now()
      from jsonb_each(p_days) e
    on conflict (profile_id, date) do update
       set status = excluded.status, done = excluded.done, total = excluded.total, items = excluded.items,
           weekly = excluded.weekly, bed = excluded.bed, wake = excluded.wake, sleep_min = excluded.sleep_min,
           target_bed = excluded.target_bed, updated_at = now();
  exception when check_violation or invalid_text_representation or invalid_datetime_format
            or datetime_field_overflow or not_null_violation or numeric_value_out_of_range then
    raise exception 'bad_days' using errcode = 'P0001';
  end;
  get diagnostics v_n = row_count;
  return jsonb_build_object('on', true, 'n', v_n);
end
$$;

revoke all on function public.minimum_log(text, jsonb) from public;
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('grant execute on function public.minimum_log(text, jsonb) to %I', r);
    end if;
  end loop;
end
$$;

-- Для Daily: дни владельцев дневника, по-человечески. Пример:
--   select * from minimum.daily_log where date >= current_date - 7 order by date;
create or replace view minimum.daily_log with (security_invoker = true) as
select p.name                                   as who,
       d.date,
       d.status,
       d.done || ' из ' || d.total               as minimum,
       (select string_agg(i->>'name', ', ') from jsonb_array_elements(d.items) i where (i->>'done')::boolean)     as done_items,
       (select string_agg(i->>'name', ', ') from jsonb_array_elements(d.items) i where not (i->>'done')::boolean) as missed_items,
       (select string_agg(w #>> '{}', ', ') from jsonb_array_elements(d.weekly) w)                                as weekly,
       d.bed, d.wake,
       round(d.sleep_min / 60.0, 2)            as sleep_hours,
       d.target_bed,
       d.updated_at
  from minimum.days d
  left join minimum.profiles p on p.id = d.profile_id;
revoke all on minimum.daily_log from public;

notify pgrst, 'reload schema';
