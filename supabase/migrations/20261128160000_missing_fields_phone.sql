-- The profile reminder email lists what a creator still has to fill in. On 2026-11-28 the portal
-- added profiles.phone as an 11th factor in creator_profile_completeness(), so this list has to
-- name it too, or the email can say "73% complete" while listing nothing missing. Keep the two
-- functions in step. Requires 20261026000000 and the portal's phone migration. Safe to run twice.

create or replace function public.creator_missing_profile_fields(m public.mentor_profiles)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select array_remove(array[
    case when coalesce((select nullif(btrim(p.avatar_url), '') is null from public.profiles p where p.id = m.id), true)
         then 'Profile photo' end,
    case when coalesce((select nullif(btrim(p.phone), '') is null from public.profiles p where p.id = m.id), true)
         then 'Phone number' end,
    case when nullif(btrim(m.specialization), '') is null then 'Specialization' end,
    case when nullif(btrim(m.bio), '') is null then 'Bio' end,
    case when nullif(btrim(m.category), '') is null then 'Category' end,
    case when coalesce(m.experience_years, 0) <= 0 then 'Years of experience' end,
    case when coalesce(m.price_per_hour, 0) <= 0 then 'Price per hour' end,
    case when coalesce(cardinality(m.skills), 0) = 0 then 'Skills' end,
    case when nullif(btrim(m.location), '') is null then 'Location' end,
    case when nullif(btrim(m.cover_image_url), '') is null then 'Cover image' end,
    case when coalesce(nullif(btrim(m.linkedin_url), ''), nullif(btrim(m.instagram_url), ''),
                       nullif(btrim(m.youtube_url), ''), nullif(btrim(m.x_url), ''),
                       nullif(btrim(m.twitter_url), ''), nullif(btrim(m.website), '')) is null
         then 'A social link' end
  ], null);
$$;

revoke all on function public.creator_missing_profile_fields(public.mentor_profiles) from public, anon, authenticated;
