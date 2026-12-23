-- Voice budget + service alerts (2026-12-23).
--
-- ONE-TIME MANUAL STEP: paste this whole file into the Supabase SQL editor for project leqbcbtlltvinizbkiya
-- (https://supabase.com/dashboard/project/leqbcbtlltvinizbkiya/sql/new) and run it once. Safe to re-run.
-- Needs supabase/admin_auth.sql to have been applied already (it uses public.admin_ok, like the other admin_* functions).
--
-- What it adds:
--   * voice_usage        characters of tutor speech sent to ElevenLabs, per student per day (the ai-speak function writes it)
--   * service_settings   the numbers you can change without code: plan allowance, per-student limit, day the ElevenLabs plan renews
--   * service_alerts     "something needs Aaron" notes (plan at 80/95 %, a student at the safety limit, Anthropic credits out,
--                        ElevenLabs quota out). The hourly sync task reads them and sends you ONE push, then marks them done.
--   * voice_take()       called by ai-speak with the student's own login: counts the text and says whether it is allowed
--   * report_service_alert()  lets the AI functions flag "credits out" (whitelisted kinds only, at most one per 6 hours)
--   * admin_* functions  how Claude reads usage / alerts and changes a setting (admin_ok protected, like everything else)
--
-- Nobody can read or write these tables directly (RLS on, no policies, no grants); everything goes through the functions below.

create table if not exists public.service_settings (
  key   text primary key,
  value text not null
);

-- Defaults match ElevenLabs Starter: 150,000 Flash characters a month, renewing on the 24th. Change with admin_set_service_setting.
insert into public.service_settings (key, value) values
  ('voice_plan_chars', '150000'),   -- characters included in the ElevenLabs plan per cycle (0 = no plan warning)
  ('voice_user_limit', '120000'),   -- safety limit per student per cycle (about 1.7 x the heaviest user in Dec 2026); 0 = no limit
  ('voice_cycle_day',  '24')        -- day of the month the ElevenLabs credits reset (1-28)
on conflict (key) do nothing;

create table if not exists public.voice_usage (
  user_id uuid   not null,
  day     date   not null default current_date,
  chars   int    not null default 0,
  primary key (user_id, day)
);

create table if not exists public.service_alerts (
  id          bigserial primary key,
  kind        text not null,
  detail      text not null default '',
  created_at  timestamptz not null default now(),
  notified_at timestamptz
);

alter table public.service_settings enable row level security;
alter table public.voice_usage      enable row level security;
alter table public.service_alerts   enable row level security;
revoke all on public.service_settings from anon, authenticated;
revoke all on public.voice_usage      from anon, authenticated;
revoke all on public.service_alerts   from anon, authenticated;
revoke all on sequence public.service_alerts_id_seq from anon, authenticated;

-- First day of the current ElevenLabs cycle (UTC).
create or replace function public.voice_cycle_start()
returns date
language sql
stable
as $$
  select case
           when extract(day from current_date)::int >= d then (date_trunc('month', current_date)::date + (d - 1))
           else ((date_trunc('month', current_date) - interval '1 month')::date + (d - 1))
         end
  from (
    select least(28, greatest(1, coalesce((select value::int from public.service_settings where key = 'voice_cycle_day'), 24))) as d
  ) s;
$$;

-- ai-speak calls this (with the student's own token) before it asks ElevenLabs to read p_chars characters.
-- Returns {allowed, used, limit}. When allowed it has already counted the characters. Raises alerts at 80 % / 95 % of the plan
-- and when a student reaches the safety limit (each at most once per cycle).
create or replace function public.voice_take(p_chars int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid   := auth.uid();
  v_since date   := public.voice_cycle_start();
  v_plan  bigint := coalesce((select value::bigint from public.service_settings where key = 'voice_plan_chars'), 0);
  v_limit bigint := coalesce((select value::bigint from public.service_settings where key = 'voice_user_limit'), 0);
  v_used  bigint;
  v_total bigint;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  p_chars := greatest(1, least(coalesce(p_chars, 1), 1000));

  select coalesce(sum(chars), 0) into v_used from public.voice_usage where user_id = v_uid and day >= v_since;

  if v_limit > 0 and v_used + p_chars > v_limit then
    if not exists (
      select 1 from public.service_alerts
      where kind = 'voice_user_limit' and detail like v_uid::text || '%' and created_at >= v_since
    ) then
      insert into public.service_alerts (kind, detail)
      values ('voice_user_limit', v_uid::text || ' reached ' || v_used || ' of ' || v_limit || ' characters this cycle');
    end if;
    return jsonb_build_object('allowed', false, 'used', v_used, 'limit', v_limit);
  end if;

  insert into public.voice_usage (user_id, day, chars) values (v_uid, current_date, p_chars)
  on conflict (user_id, day) do update set chars = public.voice_usage.chars + excluded.chars;

  if v_plan > 0 then
    select coalesce(sum(chars), 0) into v_total from public.voice_usage where day >= v_since;
    if v_total >= v_plan * 0.95 then
      if not exists (select 1 from public.service_alerts where kind = 'voice_plan_95' and created_at >= v_since) then
        insert into public.service_alerts (kind, detail) values ('voice_plan_95', v_total || ' of ' || v_plan || ' characters used this cycle');
      end if;
    elsif v_total >= v_plan * 0.8 then
      if not exists (select 1 from public.service_alerts where kind = 'voice_plan_80' and created_at >= v_since) then
        insert into public.service_alerts (kind, detail) values ('voice_plan_80', v_total || ' of ' || v_plan || ' characters used this cycle');
      end if;
    end if;
  end if;

  return jsonb_build_object('allowed', true, 'used', v_used + p_chars, 'limit', v_limit);
end;
$$;

-- The AI functions call this when the provider refuses because credits / quota ran out. Whitelisted kinds, one per 6 hours.
create or replace function public.report_service_alert(p_kind text, p_detail text default '')
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  if p_kind not in ('ai_credits', 'voice_quota') then
    return;
  end if;
  if exists (select 1 from public.service_alerts where kind = p_kind and created_at > now() - interval '6 hours') then
    return;
  end if;
  insert into public.service_alerts (kind, detail) values (p_kind, left(coalesce(p_detail, ''), 200));
end;
$$;

revoke all on function public.voice_take(int)                  from public, anon;
revoke all on function public.report_service_alert(text, text) from public, anon;
grant execute on function public.voice_take(int)                  to authenticated;
grant execute on function public.report_service_alert(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Admin side (same admin_ok() gate as the other admin_* functions)
-- ---------------------------------------------------------------------------

create or replace function public.admin_voice_usage(admin_secret text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_since date := public.voice_cycle_start();
begin
  if not public.admin_ok(admin_secret) then
    raise exception 'unauthorized';
  end if;
  return jsonb_build_object(
    'since',      v_since,
    'plan',       coalesce((select value::bigint from public.service_settings where key = 'voice_plan_chars'), 0),
    'user_limit', coalesce((select value::bigint from public.service_settings where key = 'voice_user_limit'), 0),
    'total',      coalesce((select sum(chars) from public.voice_usage where day >= v_since), 0),
    'students',   coalesce((
      select jsonb_agg(jsonb_build_object('user_id', t.user_id, 'chars', t.c) order by t.c desc)
      from (select user_id, sum(chars) as c from public.voice_usage where day >= v_since group by user_id) t
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_list_service_alerts(admin_secret text)
returns setof public.service_alerts
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.admin_ok(admin_secret) then
    raise exception 'unauthorized';
  end if;
  return query select * from public.service_alerts where notified_at is null order by id;
end;
$$;

create or replace function public.admin_ack_service_alerts(admin_secret text, p_ids bigint[])
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.admin_ok(admin_secret) then
    raise exception 'unauthorized';
  end if;
  update public.service_alerts set notified_at = now() where id = any(p_ids) and notified_at is null;
end;
$$;

create or replace function public.admin_set_service_setting(admin_secret text, p_key text, p_value text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.admin_ok(admin_secret) then
    raise exception 'unauthorized';
  end if;
  if p_key not in ('voice_plan_chars', 'voice_user_limit', 'voice_cycle_day') then
    raise exception 'unknown setting';
  end if;
  if p_value !~ '^[0-9]{1,9}$' then
    raise exception 'value must be a whole number';
  end if;
  insert into public.service_settings (key, value) values (p_key, p_value)
  on conflict (key) do update set value = excluded.value;
end;
$$;
