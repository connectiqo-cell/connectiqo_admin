-- Lets the admin panel show a mentor's payout details on the Withdrawals page.
-- mentor_profiles.bank_account/ifsc/upi_id/account_holder_name are private as of
-- the web portal's 20261213000000_protect_mentor_payout_columns.sql: that migration
-- revoked SELECT on those 4 columns from anon and authenticated (they were
-- previously readable by anyone, including unauthenticated requests — a real
-- data leak). The admin panel signs in as an authenticated user too (is_admin()
-- is an application-level check, not a separate Postgres role), so it can no
-- longer read these columns directly either. This function returns them only to
-- admins, for the mentor ids asked for, at most 500 at a time — same pattern as
-- admin_get_profile_phones (20261205000000_admin_profile_phones.sql). Changes no
-- table and no data. Safe to run twice.

create or replace function public.admin_get_mentor_payout_details(p_ids uuid[])
returns table (id uuid, account_holder_name text, bank_account text, ifsc text, upi_id text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'not authorized';
  end if;
  if coalesce(cardinality(p_ids), 0) > 500 then
    raise exception 'ask for at most 500 mentors at a time';
  end if;

  return query
  select mp.id, mp.account_holder_name, mp.bank_account, mp.ifsc, mp.upi_id
  from public.mentor_profiles mp
  where mp.id = any(coalesce(p_ids, '{}'));
end;
$$;

revoke all on function public.admin_get_mentor_payout_details(uuid[]) from public, anon;
grant execute on function public.admin_get_mentor_payout_details(uuid[]) to authenticated;

notify pgrst, 'reload schema';
