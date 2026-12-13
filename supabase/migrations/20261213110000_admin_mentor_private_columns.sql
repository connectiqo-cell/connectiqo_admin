-- Lets the admin panel read the other mentor_profiles columns the portal locked.
-- The portal's protect_mentor_payout_columns migration took SELECT away from anon and
-- authenticated on 13 columns, not just the 4 payout ones that
-- admin_get_mentor_payout_details() returns. The other 9 are KYC/Razorpay status and the
-- email tracking fields. The admin panel signs in as an authenticated user, so it needs this
-- function for them: the Creators tab of Email Triggers uses the email tracking fields, and
-- the user profile view shows the KYC/Razorpay status.
--
-- Admins only. Pass mentor ids (at most 500), or null for every mentor (the Creators tab
-- lists them all). Changes no table and no data. Safe to run twice.

create or replace function public.admin_get_mentor_private_columns(p_ids uuid[] default null)
returns table (
  id uuid,
  kyc_status text,
  razorpay_account_id text,
  razorpay_contact_id text,
  razorpay_fund_account_id text,
  razorpay_account_status text,
  greeting_mail_sent boolean,
  greeting_mail_sent_at timestamptz,
  open_slots_mail_count integer,
  last_open_slots_mail_at timestamptz
)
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
  select mp.id, mp.kyc_status, mp.razorpay_account_id, mp.razorpay_contact_id,
         mp.razorpay_fund_account_id, mp.razorpay_account_status, mp.greeting_mail_sent,
         mp.greeting_mail_sent_at, mp.open_slots_mail_count, mp.last_open_slots_mail_at
  from public.mentor_profiles mp
  where p_ids is null or mp.id = any(p_ids);
end;
$$;

revoke all on function public.admin_get_mentor_private_columns(uuid[]) from public, anon;
grant execute on function public.admin_get_mentor_private_columns(uuid[]) to authenticated;

notify pgrst, 'reload schema';
