-- Copy of connectiqo_web-portal's supabase/migrations/20261212000000_add_kam.sql, already applied
-- live on 2026-12-12. Kept here so the admin's KAM tests run against it. Do not run it again:
-- it is not safe to run twice. The fix is 20261212100000_kam_no_kam_fallback.sql.

-- KAM (Key Account Manager): a first-level reviewer sitting between a creator's
-- campaign application and the brand. Admin assigns companies to KAM users;
-- a KAM only ever sees applications for campaigns belonging to their assigned
-- companies, and a brand only ever sees applications a KAM has approved —
-- enforced by RLS below, not just by hiding things in whichever UI queries it.

-- 1. kam_users — one row per KAM staff account. Deliberately separate from
-- `profiles`: a KAM is not a creator or a brand, and never touches those
-- flows, so folding it into profiles.role would pollute that enum for no
-- benefit. Mirrors the existing `admins` table's shape/intent.
create table public.kam_users (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  email text not null,
  active boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create unique index kam_users_email_unique_idx on public.kam_users (lower(email));

alter table public.kam_users enable row level security;

create or replace function public.is_kam()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.kam_users where id = auth.uid() and active
  );
$$;

revoke all on function public.is_kam() from public;
grant execute on function public.is_kam() to authenticated;

create policy kam_users_select_own
  on public.kam_users for select
  using (id = auth.uid());

create policy admin_all_kam_users
  on public.kam_users for all
  using (is_admin())
  with check (is_admin());

-- 2. kam_company_assignments — one current KAM per company. Reassigning is
-- just an update of kam_id, not a new row; history isn't tracked here (add a
-- separate audit table later if that's ever needed).
create table public.kam_company_assignments (
  company_id uuid primary key references public.profiles(id) on delete cascade,
  kam_id uuid not null references public.kam_users(id) on delete cascade,
  assigned_by uuid references auth.users(id),
  assigned_at timestamptz not null default now()
);

create index kam_company_assignments_kam_id_idx on public.kam_company_assignments(kam_id);

alter table public.kam_company_assignments enable row level security;

create policy kam_company_assignments_select_own
  on public.kam_company_assignments for select
  using (kam_id = auth.uid());

create policy admin_all_kam_company_assignments
  on public.kam_company_assignments for all
  using (is_admin())
  with check (is_admin());

-- 3. campaign_applications gets a KAM review gate in front of the brand's
-- own existing status column. New rows default to 'pending' so every
-- application from here on needs an explicit KAM approval before a brand
-- can see or act on it.
alter table public.campaign_applications
  add column kam_review_status text not null default 'pending'
    check (kam_review_status in ('pending', 'approved', 'rejected')),
  add column kam_reviewed_by uuid references public.kam_users(id),
  add column kam_reviewed_at timestamptz;

-- Grandfather in every application that existed before KAM review did —
-- without this, every already-accepted/shortlisted/rejected application a
-- brand could already see would vanish from their dashboard the moment this
-- migration runs, since the column above defaults new and existing rows
-- alike to 'pending'.
update public.campaign_applications set kam_review_status = 'approved';

create index campaign_applications_kam_review_status_idx
  on public.campaign_applications(kam_review_status);

-- Brand's existing select/update policies now also require KAM approval —
-- a brand literally cannot query or act on an application that hasn't
-- cleared KAM review, not just have it hidden by the UI.
drop policy campaign_applications_select on public.campaign_applications;
create policy campaign_applications_select
  on public.campaign_applications for select
  using (
    creator_id = auth.uid()
    or is_admin()
    or exists (
      select 1 from public.campaigns c
      join public.kam_company_assignments a on a.company_id = c.brand_id
      where c.id = campaign_id and a.kam_id = auth.uid()
    )
    or (
      kam_review_status = 'approved'
      and exists (select 1 from public.campaigns c where c.id = campaign_id and c.brand_id = auth.uid())
    )
  );

drop policy campaign_applications_update_by_brand on public.campaign_applications;
create policy campaign_applications_update_by_brand
  on public.campaign_applications for update
  using (
    kam_review_status = 'approved'
    and exists (select 1 from public.campaigns c where c.id = campaign_id and c.brand_id = auth.uid())
  )
  with check (
    kam_review_status = 'approved'
    and exists (select 1 from public.campaigns c where c.id = campaign_id and c.brand_id = auth.uid())
  );

-- A KAM needs to read the campaign itself (title, brief, etc.) alongside an
-- application, including after it moves past 'published' (closed/completed) —
-- the existing campaigns_select_published policy only covers published ones
-- plus the owning brand, so a KAM would otherwise lose visibility right when
-- review typically happens (after the application deadline closes it out).
create policy campaigns_select_by_kam
  on public.campaigns for select
  using (
    exists (
      select 1 from public.kam_company_assignments a
      where a.company_id = brand_id and a.kam_id = auth.uid()
    )
  );

-- A KAM may only review applications for campaigns belonging to a company
-- currently assigned to them.
create policy campaign_applications_update_by_kam
  on public.campaign_applications for update
  using (
    exists (
      select 1 from public.campaigns c
      join public.kam_company_assignments a on a.company_id = c.brand_id
      where c.id = campaign_id and a.kam_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1 from public.campaigns c
      join public.kam_company_assignments a on a.company_id = c.brand_id
      where c.id = campaign_id and a.kam_id = auth.uid()
    )
  );
