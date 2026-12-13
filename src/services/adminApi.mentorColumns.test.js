import { afterEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const tables = vi.hoisted(() => ({ rows: {}, selects: [] }));

vi.mock("./supabaseClientFactory.js", () => ({
  getSupabaseClient: () => ({
    rpc,
    from: (table) => {
      const query = {
        select: (columns) => {
          tables.selects.push([table, columns]);
          return query;
        },
        update: () => query,
        in: () => query,
        eq: () => query,
        then: (resolve) => resolve({ data: tables.rows[table] || [], error: null }),
      };
      return query;
    },
  }),
}));

import {
  MENTOR_PROFILE_COLUMNS,
  TABLE_SEARCH_COLUMNS,
  fetchMentorPrivateColumns,
  listCreatorEmailTracking,
  readableColumns,
  updateTableRow,
} from "./adminApi.js";

// The portal's protect_mentor_payout_columns migration took SELECT away on these. Asking for
// any of them, or for "*", gets "permission denied for table mentor_profiles".
const LOCKED = [
  "bank_account",
  "ifsc",
  "upi_id",
  "account_holder_name",
  "kyc_status",
  "razorpay_account_id",
  "razorpay_contact_id",
  "razorpay_fund_account_id",
  "razorpay_account_status",
  "greeting_mail_sent",
  "greeting_mail_sent_at",
  "open_slots_mail_count",
  "last_open_slots_mail_at",
];

const columnsOf = (list) => list.split(",").map((c) => c.trim());

afterEach(() => {
  vi.clearAllMocks();
  tables.rows = {};
  tables.selects = [];
});

describe("mentor_profiles locked columns", () => {
  it("never reads or searches a locked column, and never asks for *", () => {
    expect(readableColumns("mentor_profiles")).toBe(MENTOR_PROFILE_COLUMNS);
    const readable = columnsOf(MENTOR_PROFILE_COLUMNS);
    expect(readable.filter((c) => LOCKED.includes(c))).toEqual([]);
    expect(readable).not.toContain("*");
    const searched = [...TABLE_SEARCH_COLUMNS.mentor_profiles.text, ...TABLE_SEARCH_COLUMNS.mentor_profiles.uuid];
    expect(searched.filter((c) => LOCKED.includes(c))).toEqual([]);
  });

  it("reads back only readable columns after saving a row", async () => {
    await updateTableRow({}, "mentor_profiles", "m1", { bio: "hi" });
    expect(tables.selects).toEqual([["mentor_profiles", MENTOR_PROFILE_COLUMNS]]);
  });
});

describe("fetchMentorPrivateColumns", () => {
  it("asks for every mentor with null, and says when the database update isn't run yet", async () => {
    rpc.mockResolvedValue({ data: [{ id: "m1", kyc_status: "verified" }], error: null });
    expect(await fetchMentorPrivateColumns({}, null)).toEqual({ details: { m1: { kyc_status: "verified" } }, available: true });
    expect(rpc).toHaveBeenCalledWith("admin_get_mentor_private_columns", { p_ids: null });

    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "not found" } });
    expect(await fetchMentorPrivateColumns({}, ["m1"])).toEqual({ details: {}, available: false });
  });
});

describe("listCreatorEmailTracking", () => {
  it("takes the email fields from the admin function, not from mentor_profiles", async () => {
    tables.rows = {
      mentor_profiles: [{ id: "m1", profile_completeness: 80 }, { id: "m2", profile_completeness: 10 }],
      profiles: [{ id: "m1", name: "Asha" }, { id: "m2", name: "Ben" }],
    };
    rpc.mockResolvedValue({
      data: [{ id: "m1", greeting_mail_sent: true, greeting_mail_sent_at: "2026-12-01T00:00:00Z", open_slots_mail_count: 3 }],
      error: null,
    });
    const rows = await listCreatorEmailTracking({});
    const mentorSelect = tables.selects.find(([t]) => t === "mentor_profiles")[1];
    expect(columnsOf(mentorSelect).filter((c) => LOCKED.includes(c))).toEqual([]);
    expect(rows.map((r) => [r.name, r.greeting_mail_sent, r.open_slots_mail_count])).toEqual([
      ["Asha", true, 3],
      ["Ben", false, 0],
    ]);
  });

  it("says which migration to run when the admin function is missing", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "42883", message: "missing" } });
    await expect(listCreatorEmailTracking({})).rejects.toThrow(/admin_mentor_private_columns migration/);
  });
});
