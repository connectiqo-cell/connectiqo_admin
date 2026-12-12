// Invites a new KAM (Key Account Manager) user by email.
//
// This can't be done with the anon key — auth.admin.inviteUserByEmail needs
// the service-role key, which must never reach the browser. This function is
// the one privileged place that key is used: it verifies the caller is an
// admin (via their own JWT, which only proves who they are — not that they're
// allowed to do this), then does the invite + kam_users insert with the
// service-role client, which bypasses RLS entirely.
//
// Deploy: supabase functions deploy invite-kam --project-ref pkoaxfxejgaawtwnkhvk
// Called from connectiqo-admin via supabase.functions.invoke("invite-kam", ...).

import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Missing Authorization header" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // Scoped to the caller's own JWT — used only to verify who's asking.
  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });

  const { data: caller, error: callerError } = await callerClient.auth.getUser();
  if (callerError || !caller?.user) return json({ error: "Invalid session" }, 401);

  const { data: isAdmin, error: isAdminError } = await callerClient.rpc("is_admin");
  if (isAdminError) return json({ error: "Could not verify admin access" }, 500);
  if (!isAdmin) return json({ error: "Only admins can invite KAM users" }, 403);

  let body: { email?: string; name?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const email = body.email?.trim().toLowerCase();
  const name = body.name?.trim();
  if (!email || !name) return json({ error: "email and name are required" }, 400);

  const admin = createClient(supabaseUrl, serviceRoleKey);

  const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { name },
    redirectTo: Deno.env.get("KAM_APP_URL") || "https://kam.connectiqo.com/accept-invite",
  });
  if (inviteError) return json({ error: inviteError.message }, 400);

  const { data: kamUser, error: insertError } = await admin
    .from("kam_users")
    .insert({
      id: invited.user.id,
      name,
      email,
      created_by: caller.user.id,
    })
    .select()
    .single();

  if (insertError) {
    // The auth user now exists without a kam_users row — surface this clearly
    // rather than leaving the admin to guess why they can't invite again.
    return json(
      { error: `Invite sent but kam_users row failed: ${insertError.message}. Remove the auth user and retry, or add the row manually.` },
      500,
    );
  }

  return json(kamUser, 201);
});
