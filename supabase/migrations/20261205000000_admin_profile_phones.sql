-- Lets the admin panel show phone numbers. profiles.phone is private: the portal's phone
-- migration takes SELECT on it away from anon and authenticated, so the panel (which signs in as
-- an authenticated admin) cannot read the column directly. This function returns phones only to
-- admins, for the profile ids asked for, at most 500 at a time. Everyone else gets an error.
-- Changes no table and no data. Safe to run twice.

create or replace function public.admin_get_profile_phones(p_ids uuid[])
returns table (id uuid, phone text)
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
    raise exception 'ask for at most 500 profiles at a time';
  end if;

  return query
  select p.id, nullif(btrim(p.phone), '')
  from public.profiles p
  where p.id = any(coalesce(p_ids, '{}'));
end;
$$;

revoke all on function public.admin_get_profile_phones(uuid[]) from public, anon;
grant execute on function public.admin_get_profile_phones(uuid[]) to authenticated;

notify pgrst, 'reload schema';
