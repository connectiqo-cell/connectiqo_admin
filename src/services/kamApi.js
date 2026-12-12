import { getSupabaseClient } from "./supabaseClientFactory.js";

/**
 * kam_users / kam_company_assignments are deliberately excluded from
 * adminApi's generic ALLOWED_TABLES CRUD (same reasoning as `admins`) — all
 * access here goes through dedicated functions instead, enforced server-side
 * by the admin_all_kam_users / admin_all_kam_company_assignments RLS
 * policies (see supabase/migrations/20261212000000_add_kam.sql in the main
 * web-portal repo, which owns this schema).
 */

export async function listKamUsers(config) {
  const supabase = getSupabaseClient(config);
  const { data, error } = await supabase
    .from("kam_users")
    .select("id, name, email, active, created_at")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data || [];
}

/**
 * Invites a new KAM by email via the invite-kam Edge Function (service-role
 * only — auth.admin.inviteUserByEmail isn't reachable with the anon key).
 * The function verifies the caller is an admin itself before doing anything.
 * If the email already has an account, that account is made a KAM instead and
 * the result has existing_account: true (no email is sent).
 */
export async function inviteKamUser(config, { email, name }) {
  const supabase = getSupabaseClient(config);
  const { data, error } = await supabase.functions.invoke("invite-kam", {
    body: { email: email.trim().toLowerCase(), name: name.trim() },
  });
  if (error) {
    // FunctionsHttpError's useful message is in the response body, not error.message.
    const detail = await error?.context?.json?.().catch(() => null);
    throw new Error(detail?.error || error.message || "Failed to invite KAM user");
  }
  return data;
}

export async function setKamUserActive(config, id, active) {
  const supabase = getSupabaseClient(config);
  const { data, error } = await supabase
    .from("kam_users")
    .update({ active })
    .eq("id", id)
    .select("id, name, email, active, created_at")
    .single();
  if (error) throw error;
  return data;
}

/**
 * Every brand/company with its current KAM assignment (if any) and a review-queue count.
 * Pass `kamUsers` when they're already loaded, to save a request.
 */
export async function listCompanyAssignments(config, kamUsers = null) {
  const supabase = getSupabaseClient(config);

  const [{ data: brands, error: brandsError }, { data: assignments, error: assignmentsError }, kams] =
    await Promise.all([
      supabase
        .from("brand_profiles")
        .select("id, company_name")
        .order("company_name", { ascending: true }),
      supabase.from("kam_company_assignments").select("company_id, kam_id, assigned_at"),
      kamUsers ? Promise.resolve(kamUsers) : listKamUsers(config),
    ]);
  if (brandsError) throw brandsError;
  if (assignmentsError) throw assignmentsError;

  const kamById = Object.fromEntries(kams.map((kam) => [kam.id, kam]));
  const assignmentByCompany = Object.fromEntries((assignments || []).map((a) => [a.company_id, a]));

  const companyIds = (brands || []).map((b) => b.id);
  const { data: pendingCounts, error: pendingError } = companyIds.length
    ? await supabase
        .from("campaign_applications")
        .select("campaign_id, campaigns!inner(brand_id)")
        .eq("kam_review_status", "pending")
        .in("campaigns.brand_id", companyIds)
    : { data: [], error: null };
  if (pendingError) throw pendingError;

  const pendingByCompany = {};
  (pendingCounts || []).forEach((row) => {
    const brandId = row.campaigns?.brand_id;
    if (!brandId) return;
    pendingByCompany[brandId] = (pendingByCompany[brandId] || 0) + 1;
  });

  return (brands || []).map((brand) => {
    const assignment = assignmentByCompany[brand.id];
    const kam = assignment ? kamById[assignment.kam_id] : null;
    return {
      companyId: brand.id,
      companyName: brand.company_name,
      kamId: assignment?.kam_id || null,
      kamName: kam?.name || null,
      kamActive: Boolean(kam?.active),
      assignedAt: assignment?.assigned_at || null,
      pendingReviewCount: pendingByCompany[brand.id] || 0,
    };
  });
}

/** Assign or reassign a company to a KAM (upsert on the company_id primary key). */
export async function assignCompanyToKam(config, { companyId, kamId, assignedBy }) {
  const supabase = getSupabaseClient(config);
  const { data, error } = await supabase
    .from("kam_company_assignments")
    .upsert({ company_id: companyId, kam_id: kamId, assigned_by: assignedBy, assigned_at: new Date().toISOString() })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function unassignCompany(config, companyId) {
  const supabase = getSupabaseClient(config);
  const { error } = await supabase.from("kam_company_assignments").delete().eq("company_id", companyId);
  if (error) throw error;
}
