-- =====================================================================
-- MC Daily Follow Up: save only what changed, merge follow-up ticks
-- Run once in Supabase SQL Editor. Safe to run again.
--
-- Before: every save sent the whole customer row. Two people working on the
-- same customer at the same time overwrote each other (a tick, a note, or a
-- deposit total from the upload page could disappear).
-- After: the app sends only the changed columns, and the follow-up JSON
-- (follow_up, follow_up_by_month) is merged key by key inside one UPDATE,
-- so concurrent edits to different days/fields all survive.
-- Until this file is run, the app still works with a slower fallback.
-- =====================================================================

-- JSON merge patch (RFC 7396): keys in patch overwrite, null deletes, nested objects merge
create or replace function public.mc_jsonb_merge_patch(target jsonb, patch jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  k text;
  v jsonb;
  result jsonb;
begin
  if patch is null then
    return target;
  end if;
  if jsonb_typeof(patch) <> 'object' then
    return patch;
  end if;
  result := case when target is not null and jsonb_typeof(target) = 'object' then target else '{}'::jsonb end;
  for k, v in select * from jsonb_each(patch) loop
    if jsonb_typeof(v) = 'null' then
      result := result - k;
    else
      result := jsonb_set(result, array[k], public.mc_jsonb_merge_patch(result -> k, v), true);
    end if;
  end loop;
  return result;
end;
$$;

-- Applies one customer's changes atomically.
--   p_set                 changed plain columns, e.g. {"notes":"...","updated_by":"..."}
--   p_follow_up           merge patch for follow_up (null = unchanged)
--   p_follow_up_by_month  merge patch for follow_up_by_month (null = unchanged)
-- Returns false when the customer no longer exists (e.g. permanently deleted).
-- security invoker: the table's own RLS policies still decide who may update.
create or replace function public.mc_patch_customer(
  p_id bigint,
  p_set jsonb default '{}'::jsonb,
  p_follow_up jsonb default null,
  p_follow_up_by_month jsonb default null
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_sets text[] := array[]::text[];
  v_count int;
begin
  -- Only real, writable columns; never the key or the JSON columns (merged below)
  select coalesce(array_agg(format('%I = r.%I', c.column_name, c.column_name)), array[]::text[])
    into v_sets
  from information_schema.columns c
  where c.table_schema = 'public'
    and c.table_name = 'mc_customers'
    and c.column_name not in ('id', 'follow_up', 'follow_up_by_month')
    and coalesce(p_set, '{}'::jsonb) ? c.column_name;

  if p_follow_up is not null then
    v_sets := v_sets || 'follow_up = public.mc_jsonb_merge_patch(t.follow_up, $3)'::text;
  end if;
  if p_follow_up_by_month is not null then
    v_sets := v_sets || 'follow_up_by_month = public.mc_jsonb_merge_patch(t.follow_up_by_month, $4)'::text;
  end if;

  if array_length(v_sets, 1) is null then
    return exists (select 1 from public.mc_customers where id = p_id);
  end if;

  execute format(
    'update public.mc_customers t set %s from jsonb_populate_record(null::public.mc_customers, $1) r where t.id = $2',
    array_to_string(v_sets, ', ')
  ) using coalesce(p_set, '{}'::jsonb), p_id, p_follow_up, p_follow_up_by_month;

  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

grant execute on function public.mc_jsonb_merge_patch(jsonb, jsonb) to anon, authenticated;
grant execute on function public.mc_patch_customer(bigint, jsonb, jsonb, jsonb) to anon, authenticated;

-- Make the API see the new function right away
notify pgrst, 'reload schema';

-- Check (optional): should return true for an existing customer id and change nothing
-- select public.mc_patch_customer((select id from public.mc_customers limit 1), '{}'::jsonb);
