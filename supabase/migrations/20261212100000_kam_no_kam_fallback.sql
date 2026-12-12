-- KAM review only where a company has a KAM.
--
-- Requires the portal's 20261212000000_add_kam.sql (already live). That migration made every new
-- campaign application wait for KAM approval before its brand can see it, but most companies have
-- no KAM, so their applications were hidden with no one to approve them. This migration:
--
-- 1. New applications go straight to the brand ('approved') unless the company has an active KAM.
--    Set by the database, so a creator can't mark their own application approved.
-- 2. When a company loses its KAM (unassigned, reassigned to an inactive KAM, KAM deactivated or
--    deleted), its applications still waiting for review go to the brand, so none get stuck.
--    Applications a brand can already see stay visible when a KAM is assigned later.
-- 3. A deactivated KAM loses access: the KAM policies now require an active KAM.
-- 4. A KAM can change only the review (kam_review_status). Who reviewed and when are recorded
--    by the database. Brands and creators can't change the review at all.
-- 5. The daily "New applications" email counts only applications the brand can see, from the
--    moment it could see them.
--
-- The release in step 2 also runs once at the end for applications already waiting.
-- Deletes nothing. Safe to run twice.

-- Helpers --------------------------------------------------------------------------------------

create or replace function public.company_has_active_kam(p_company uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.kam_company_assignments a
    join public.kam_users k on k.id = a.kam_id
    where a.company_id = p_company and k.active
  );
$$;

-- Is the signed-in user the active KAM of this campaign's company?
create or replace function public.is_active_kam_for_campaign(p_campaign uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.campaigns c
    join public.kam_company_assignments a on a.company_id = c.brand_id
    join public.kam_users k on k.id = a.kam_id
    where c.id = p_campaign and a.kam_id = auth.uid() and k.active
  );
$$;

create or replace function public.is_active_kam_for_company(p_company uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.kam_company_assignments a
    join public.kam_users k on k.id = a.kam_id
    where a.company_id = p_company and a.kam_id = auth.uid() and k.active
  );
$$;

revoke all on function public.company_has_active_kam(uuid) from public, anon;
revoke all on function public.is_active_kam_for_campaign(uuid) from public, anon;
revoke all on function public.is_active_kam_for_company(uuid) from public, anon;
grant execute on function public.company_has_active_kam(uuid) to authenticated;
grant execute on function public.is_active_kam_for_campaign(uuid) to authenticated;
grant execute on function public.is_active_kam_for_company(uuid) to authenticated;

-- 1. New applications --------------------------------------------------------------------------

create or replace function public.campaign_application_set_kam_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.kam_review_status := case
    when public.company_has_active_kam((select c.brand_id from public.campaigns c where c.id = new.campaign_id))
      then 'pending'
    else 'approved'
  end;
  new.kam_reviewed_by := null;
  new.kam_reviewed_at := null;
  return new;
end;
$$;

drop trigger if exists campaign_application_set_kam_review on public.campaign_applications;
create trigger campaign_application_set_kam_review
  before insert on public.campaign_applications
  for each row execute function public.campaign_application_set_kam_review();

-- 2. Release waiting applications when a company has no active KAM -----------------------------

create or replace function public.release_unreviewed_applications(p_company uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if p_company is null or public.company_has_active_kam(p_company) then
    return 0;
  end if;
  update public.campaign_applications a
  set kam_review_status = 'approved', kam_reviewed_at = now(), kam_reviewed_by = null
  from public.campaigns c
  where c.id = a.campaign_id
    and c.brand_id = p_company
    and a.kam_review_status = 'pending';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.release_unreviewed_applications(uuid) from public, anon, authenticated;

create or replace function public.kam_assignment_release()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.release_unreviewed_applications(old.company_id);
  if tg_op = 'UPDATE' and new.company_id is distinct from old.company_id then
    perform public.release_unreviewed_applications(new.company_id);
  end if;
  return null;
end;
$$;

drop trigger if exists kam_assignment_release on public.kam_company_assignments;
create trigger kam_assignment_release
  after update or delete on public.kam_company_assignments
  for each row execute function public.kam_assignment_release();

create or replace function public.kam_user_release()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.active and not new.active then
    perform public.release_unreviewed_applications(a.company_id)
    from public.kam_company_assignments a
    where a.kam_id = new.id;
  end if;
  return null;
end;
$$;

drop trigger if exists kam_user_release on public.kam_users;
create trigger kam_user_release
  after update of active on public.kam_users
  for each row execute function public.kam_user_release();

-- 4. Who may change the review -----------------------------------------------------------------

create or replace function public.campaign_application_guard_kam_review()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kam_fields constant text[] := array['kam_review_status', 'kam_reviewed_by', 'kam_reviewed_at'];
begin
  -- The release above, the server (no signed-in user) and admins are not limited.
  if pg_trigger_depth() > 1 or auth.uid() is null or public.is_admin() then
    return new;
  end if;

  if public.is_active_kam_for_campaign(old.campaign_id) then
    if (to_jsonb(new) - v_kam_fields) is distinct from (to_jsonb(old) - v_kam_fields) then
      raise exception 'A KAM can only change the review of an application';
    end if;
    if new.kam_review_status is distinct from old.kam_review_status then
      new.kam_reviewed_by := auth.uid();
      new.kam_reviewed_at := now();
    else
      new.kam_reviewed_by := old.kam_reviewed_by;
      new.kam_reviewed_at := old.kam_reviewed_at;
    end if;
    return new;
  end if;

  if (to_jsonb(new) -> 'kam_review_status', to_jsonb(new) -> 'kam_reviewed_by', to_jsonb(new) -> 'kam_reviewed_at')
     is distinct from
     (to_jsonb(old) -> 'kam_review_status', to_jsonb(old) -> 'kam_reviewed_by', to_jsonb(old) -> 'kam_reviewed_at') then
    raise exception 'Only the company''s KAM can change the review of an application';
  end if;
  return new;
end;
$$;

drop trigger if exists campaign_application_guard_kam_review on public.campaign_applications;
create trigger campaign_application_guard_kam_review
  before update on public.campaign_applications
  for each row execute function public.campaign_application_guard_kam_review();

-- 3. KAM policies require an active KAM --------------------------------------------------------

drop policy if exists campaign_applications_select on public.campaign_applications;
create policy campaign_applications_select
  on public.campaign_applications for select
  using (
    creator_id = auth.uid()
    or is_admin()
    or public.is_active_kam_for_campaign(campaign_id)
    or (
      kam_review_status = 'approved'
      and exists (select 1 from public.campaigns c where c.id = campaign_id and c.brand_id = auth.uid())
    )
  );

drop policy if exists campaign_applications_update_by_kam on public.campaign_applications;
create policy campaign_applications_update_by_kam
  on public.campaign_applications for update
  using (public.is_active_kam_for_campaign(campaign_id))
  with check (public.is_active_kam_for_campaign(campaign_id));

drop policy if exists campaigns_select_by_kam on public.campaigns;
create policy campaigns_select_by_kam
  on public.campaigns for select
  using (public.is_active_kam_for_company(brand_id));

drop policy if exists kam_company_assignments_select_own on public.kam_company_assignments;
create policy kam_company_assignments_select_own
  on public.kam_company_assignments for select
  using (kam_id = auth.uid() and public.is_kam());

-- 5. Daily "New applications" email ------------------------------------------------------------
-- Same as 20261031150000 except the count: only applications the brand can see, counted from when
-- it could see them (KAM approval or release time; the application time otherwise).

create or replace function public.enqueue_brand_application_summaries()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.email_trigger_settings;
  v_count integer := 0;
  r record;
begin
  select * into s from public.email_trigger_settings where id;
  if s is null then
    return 0;
  end if;
  if not coalesce((select t.enabled from public.email_templates t where t.template = 'brand_new_applications'), true) then
    return 0;
  end if;

  for r in
    select b.id, b.company_name, totals.total, totals.campaigns
    from public.brand_profiles b
    join public.profiles p on p.id = b.id
    cross join lateral (
      select max(o.created_at) as last_at
      from public.email_outbox o
      where o.recipient_id = b.id
        and o.template = 'brand_new_applications'
        and o.status in ('pending', 'sending', 'sent')
    ) prev
    cross join lateral (
      select coalesce(sum(per.n), 0)::integer as total,
             coalesce(jsonb_agg(jsonb_build_object('title', per.title, 'count', per.n) order by per.n desc, per.title), '[]'::jsonb) as campaigns
      from (
        select c.id, c.title, count(*)::integer as n
        from public.campaigns c
        join public.campaign_applications a on a.campaign_id = c.id
        where c.brand_id = b.id
          and a.kam_review_status = 'approved'
          and coalesce(a.kam_reviewed_at, a.applied_at) > greatest(s.brand_emails_enabled_at, prev.last_at)
        group by c.id, c.title
      ) per
    ) totals
    where p.deleted_at is null
      and totals.total > 0
  loop
    perform public.enqueue_email(
      'brand', 'brand_new_applications', r.id,
      jsonb_build_object('company_name', r.company_name, 'total', r.total, 'campaigns', r.campaigns),
      'brand_new_applications:' || r.id || ':' || to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD'));
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function public.enqueue_brand_application_summaries() from public, anon, authenticated;

-- Release what is already waiting at companies with no active KAM ------------------------------

select public.release_unreviewed_applications(c.brand_id)
from (select distinct brand_id from public.campaigns where brand_id is not null) c;

notify pgrst, 'reload schema';
