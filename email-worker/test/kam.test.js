/**
 * Runs the live KAM migration (copied from the portal) and its fix on a real Postgres engine
 * (PGlite, in-process), against a minimal stand-in for the live schema. Signed-in users are
 * simulated with `set role authenticated` and a session setting read by auth.uid().
 * Touches no external database and sends nothing.
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const read = (name) => readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), "utf8");
const addKam = read("20261212000000_add_kam.sql");
const fix = read("20261212100000_kam_no_kam_fallback.sql");

const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADMIN = U(1);
const BRAND_KAM = U(2); // company with a KAM
const BRAND_FREE = U(3); // company without one
const KAM1 = U(4);
const KAM2 = U(5);
const CREATOR = U(6);

let db;
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];

/** Runs fn as a signed-in user (RLS applies), then goes back to the superuser. */
async function as(uid, fn, { admin = false } = {}) {
  await db.exec(`set test.uid = '${uid}'; set test.is_admin = '${admin}'; set role authenticated`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; set test.uid = ''; set test.is_admin = 'false'`);
  }
}

const campaignOf = async (brand) =>
  (await one(`insert into campaigns (brand_id, title, status) values ($1, 'C', 'published') returning id`, [brand])).id;
const apply = (campaign, extra = "") =>
  as(CREATOR, () =>
    one(
      `insert into campaign_applications (campaign_id, creator_id, pitch ${extra ? ", kam_review_status" : ""})
       values ($1, $2, 'hi' ${extra ? ", $3" : ""}) returning id`,
      extra ? [campaign, CREATOR, extra] : [campaign, CREATOR]
    )
  );
const reviewOf = async (id) =>
  one(`select kam_review_status s, kam_reviewed_by by, kam_reviewed_at is not null at from campaign_applications where id = $1`, [id]);
const visibleTo = async (uid, id) =>
  (await as(uid, () => q(`select id from campaign_applications where id = $1`, [id]))).length === 1;

let freeCampaign;
let kamCampaign;
let waitingBeforeFix;

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create function public.is_admin() returns boolean language sql stable as
      $$ select coalesce(nullif(current_setting('test.is_admin', true), ''), 'false')::boolean $$;

    create table public.profiles (id uuid primary key, name text, deleted_at timestamptz);
    create table public.brand_profiles (id uuid primary key references profiles(id), company_name text);
    create table public.campaigns (id uuid primary key default gen_random_uuid(), brand_id uuid references profiles(id),
      title text, status text default 'draft', created_at timestamptz default now());
    create table public.campaign_applications (id uuid primary key default gen_random_uuid(),
      campaign_id uuid references campaigns(id), creator_id uuid, pitch text, status text default 'pending',
      applied_at timestamptz default now(), decided_at timestamptz);

    -- Live policies from before KAM (the KAM migration drops and replaces two of them).
    alter table public.campaigns enable row level security;
    alter table public.campaign_applications enable row level security;
    create policy campaigns_select_published on public.campaigns for select
      using (status = 'published' or brand_id = auth.uid() or is_admin());
    create policy admin_all_campaign_applications on public.campaign_applications for all using (is_admin());
    create policy campaign_applications_insert_own on public.campaign_applications for insert
      with check (creator_id = auth.uid());
    create policy campaign_applications_select on public.campaign_applications for select
      using (creator_id = auth.uid() or is_admin()
        or exists (select 1 from campaigns c where c.id = campaign_id and c.brand_id = auth.uid()));
    create policy campaign_applications_update_by_brand on public.campaign_applications for update
      using (exists (select 1 from campaigns c where c.id = campaign_id and c.brand_id = auth.uid()));

    -- Just enough of the email system for the daily summary.
    create table public.email_trigger_settings (id boolean primary key default true, brand_emails_enabled_at timestamptz);
    insert into public.email_trigger_settings values (true, now() - interval '30 days');
    create table public.email_templates (template text primary key, enabled boolean default true);
    create table public.email_outbox (recipient_id uuid, template text, status text default 'pending',
      payload jsonb, dedupe_key text unique, created_at timestamptz default now());
    create function public.enqueue_email(p_audience text, p_template text, p_recipient_id uuid, p_payload jsonb,
      p_dedupe_key text, p_send_after timestamptz default now()) returns void language sql as
      $$ insert into public.email_outbox (recipient_id, template, payload, dedupe_key)
         values (p_recipient_id, p_template, p_payload, p_dedupe_key) on conflict do nothing $$;
  `);
  await db.exec(`grant usage on schema public, auth to authenticated; grant execute on function auth.uid() to authenticated`);

  for (const [id, name] of [[ADMIN, "Admin"], [BRAND_KAM, "Kam Co"], [BRAND_FREE, "Free Co"], [CREATOR, "Asha"]]) {
    await q(`insert into profiles (id, name) values ($1, $2)`, [id, name]);
  }
  await q(`insert into brand_profiles values ($1, 'Kam Co'), ($2, 'Free Co')`, [BRAND_KAM, BRAND_FREE]);
  await q(`insert into auth.users (id) values ($1), ($2)`, [KAM1, KAM2]);

  await db.exec(addKam);
  await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated`);

  freeCampaign = await campaignOf(BRAND_FREE);
  kamCampaign = await campaignOf(BRAND_KAM);
  // Made while only the KAM migration was live: waiting, with no KAM to review it.
  waitingBeforeFix = (await one(`insert into campaign_applications (campaign_id, creator_id) values ($1, $2) returning id`, [freeCampaign, CREATOR])).id;
  assert.equal((await reviewOf(waitingBeforeFix)).s, "pending");

  await db.exec(fix);
  await db.exec(fix); // safe to run twice

  await q(`insert into kam_users (id, name, email) values ($1, 'Kam One', 'k1@x.co'), ($2, 'Kam Two', 'k2@x.co')`, [KAM1, KAM2]);
  await q(`insert into kam_company_assignments (company_id, kam_id) values ($1, $2)`, [BRAND_KAM, KAM1]);
});

test("applications already waiting at a company with no KAM go to the brand when the fix runs", async () => {
  assert.deepEqual(await reviewOf(waitingBeforeFix), { s: "approved", by: null, at: true });
  assert.ok(await visibleTo(BRAND_FREE, waitingBeforeFix));
});

test("a new application waits only where the company has an active KAM, whatever the creator sends", async () => {
  const free = (await apply(freeCampaign)).id;
  assert.equal((await reviewOf(free)).s, "approved");
  assert.ok(await visibleTo(BRAND_FREE, free));

  const sneaky = (await apply(kamCampaign, "approved")).id;
  assert.deepEqual(await reviewOf(sneaky), { s: "pending", by: null, at: false });
  assert.equal(await visibleTo(BRAND_KAM, sneaky), false, "brand can't see it before review");
  assert.ok(await visibleTo(KAM1, sneaky), "its KAM can");
  assert.equal(await visibleTo(KAM2, sneaky), false, "another KAM can't");
  assert.ok(await visibleTo(CREATOR, sneaky), "the creator can");
});

test("the KAM's approval is recorded by the database, and then the brand sees it", async () => {
  const id = (await apply(kamCampaign)).id;
  await as(KAM1, () => q(`update campaign_applications set kam_review_status = 'approved', kam_reviewed_by = $2 where id = $1`, [id, KAM2]));
  assert.deepEqual(await reviewOf(id), { s: "approved", by: KAM1, at: true });
  assert.ok(await visibleTo(BRAND_KAM, id));
});

test("a KAM can change only the review", async () => {
  const id = (await apply(kamCampaign)).id;
  for (const change of ["status = 'accepted'", "pitch = 'edited'", `creator_id = '${KAM1}'`]) {
    await assert.rejects(
      () => as(KAM1, () => q(`update campaign_applications set ${change} where id = $1`, [id])),
      /only change the review/,
      change
    );
  }
  // Changing who reviewed it, without reviewing, is put back.
  await as(KAM1, () => q(`update campaign_applications set kam_reviewed_by = $2 where id = $1`, [id, KAM2]));
  assert.deepEqual(await reviewOf(id), { s: "pending", by: null, at: false });
});

test("brands and creators can't change the review, but the brand still decides on approved ones", async () => {
  const id = (await apply(kamCampaign)).id;
  await as(KAM1, () => q(`update campaign_applications set kam_review_status = 'approved' where id = $1`, [id]));
  await assert.rejects(() => as(BRAND_KAM, () => q(`update campaign_applications set kam_review_status = 'rejected' where id = $1`, [id])));
  await as(BRAND_KAM, () => q(`update campaign_applications set status = 'accepted' where id = $1`, [id]));
  assert.equal((await one(`select status from campaign_applications where id = $1`, [id])).status, "accepted");
});

test("deactivating a KAM removes their access and sends their waiting applications to the brand", async () => {
  const id = (await apply(kamCampaign)).id;
  await as(ADMIN, () => q(`update kam_users set active = false where id = $1`, [KAM1]), { admin: true });

  assert.deepEqual(await reviewOf(id), { s: "approved", by: null, at: true });
  assert.ok(await visibleTo(BRAND_KAM, id));
  assert.equal(await visibleTo(KAM1, id), false, "no longer sees applications");
  assert.deepEqual(await as(KAM1, () => q(`select id from campaigns where id = $1 and status = 'draft'`, [kamCampaign])), []);
  assert.deepEqual(await as(KAM1, () => q(`select * from kam_company_assignments`)), [], "nor their assignments");
  await as(KAM1, () => q(`update campaign_applications set kam_review_status = 'rejected' where id = $1`, [id]));
  assert.equal((await reviewOf(id)).s, "approved", "and can't review");

  await as(ADMIN, () => q(`update kam_users set active = true where id = $1`, [KAM1]), { admin: true });
});

test("unassigning or reassigning to an inactive KAM releases waiting applications", async () => {
  let id = (await apply(kamCampaign)).id;
  await as(ADMIN, () => q(`delete from kam_company_assignments where company_id = $1`, [BRAND_KAM]), { admin: true });
  assert.equal((await reviewOf(id)).s, "approved");

  await q(`insert into kam_company_assignments (company_id, kam_id) values ($1, $2)`, [BRAND_KAM, KAM1]);
  id = (await apply(kamCampaign)).id;
  await q(`update kam_users set active = false where id = $1`, [KAM2]);
  // The admin panel's upsert: an update of kam_id.
  await as(ADMIN, () => q(`update kam_company_assignments set kam_id = $2 where company_id = $1`, [BRAND_KAM, KAM2]), { admin: true });
  assert.equal((await reviewOf(id)).s, "approved");

  await q(`update kam_users set active = true where id = $1`, [KAM2]);
  await q(`update kam_company_assignments set kam_id = $2 where company_id = $1`, [BRAND_KAM, KAM1]);
});

test("assigning a KAM later keeps what the brand already sees; only new applications wait", async () => {
  const before = (await apply(freeCampaign)).id;
  await q(`insert into kam_company_assignments (company_id, kam_id) values ($1, $2)`, [BRAND_FREE, KAM2]);
  assert.ok(await visibleTo(BRAND_FREE, before));
  const after = (await apply(freeCampaign)).id;
  assert.equal((await reviewOf(after)).s, "pending");
  await q(`delete from kam_company_assignments where company_id = $1`, [BRAND_FREE]);
});

test("the daily email counts only applications the brand can see, from when it could see them", async () => {
  // Everything from the earlier tests becomes old news: applied and reviewed 40 days ago.
  await db.exec(`delete from email_outbox;
    update campaign_applications set applied_at = now() - interval '40 days',
      kam_reviewed_at = case when kam_reviewed_at is null then null else now() - interval '40 days' end`);
  const id = (await apply(kamCampaign)).id;
  await db.exec(`update campaign_applications set applied_at = now() - interval '40 days' where id = '${id}'`);

  await q(`select enqueue_brand_application_summaries()`);
  assert.deepEqual(await q(`select * from email_outbox where recipient_id = $1`, [BRAND_KAM]), [], "waiting: not counted");

  // Applied long ago, approved now: counted, because the brand can only see it from now.
  await as(KAM1, () => q(`update campaign_applications set kam_review_status = 'approved' where id = $1`, [id]));
  await q(`select enqueue_brand_application_summaries()`);
  const sent = await q(`select payload from email_outbox where recipient_id = $1`, [BRAND_KAM]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.total, 1);
});

test("clients can't call the release function", async () => {
  await assert.rejects(() => as(BRAND_FREE, () => q(`select release_unreviewed_applications($1)`, [BRAND_KAM])));
});
