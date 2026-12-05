import { afterEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const tableRows = vi.hoisted(() => ({ value: [] }));

vi.mock("./supabaseClientFactory.js", () => ({
  getSupabaseClient: () => {
    const query = {
      select: () => query,
      range: () => query,
      order: () => query,
      eq: () => query,
      then: (resolve) => resolve({ data: tableRows.value, error: null, count: tableRows.value.length }),
    };
    return { rpc, from: () => query };
  },
}));

import { fetchProfilePhones, listProfileRowsWithPhone } from "./adminApi.js";

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

afterEach(() => {
  vi.clearAllMocks();
  tableRows.value = [];
});

describe("fetchProfilePhones", () => {
  it("asks the admin function, without duplicates, and maps each id to its phone", async () => {
    rpc.mockResolvedValue({ data: [{ id: ID(1), phone: "9876543210" }, { id: ID(2), phone: null }], error: null });
    const result = await fetchProfilePhones({}, [ID(1), ID(2), ID(1), null]);
    expect(result).toEqual({ phones: { [ID(1)]: "9876543210", [ID(2)]: null }, available: true });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("admin_get_profile_phones", { p_ids: [ID(1), ID(2)] });
  });

  it("asks in groups of 500", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await fetchProfilePhones({}, Array.from({ length: 1001 }, (_, i) => ID(i + 1)));
    expect(rpc.mock.calls.map(([, args]) => args.p_ids.length)).toEqual([500, 500, 1]);
  });

  it("says phone isn't available until the database update is run", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "not found" } });
    expect(await fetchProfilePhones({}, [ID(1)])).toEqual({ phones: {}, available: false });
  });

  it("passes other errors on, and makes no call for an empty list", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "not authorized" } });
    await expect(fetchProfilePhones({}, [ID(1)])).rejects.toMatchObject({ message: "not authorized" });
    rpc.mockClear();
    expect(await fetchProfilePhones({}, [])).toEqual({ phones: {}, available: true });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("listProfileRowsWithPhone", () => {
  it("adds the phone to each profile row", async () => {
    tableRows.value = [{ id: ID(1), name: "Asha" }, { id: ID(2), name: "Ben" }];
    rpc.mockResolvedValue({ data: [{ id: ID(1), phone: "9876543210" }], error: null });
    const { rows, phoneAvailable } = await listProfileRowsWithPhone({}, { page: 1, pageSize: 25 });
    expect(phoneAvailable).toBe(true);
    expect(rows.map((row) => row.phone)).toEqual(["9876543210", null]);
  });

  it("still lists profiles when phone isn't set up yet", async () => {
    tableRows.value = [{ id: ID(1), name: "Asha" }];
    rpc.mockResolvedValue({ data: null, error: { code: "42883", message: "missing" } });
    const { rows, phoneAvailable } = await listProfileRowsWithPhone({}, { page: 1, pageSize: 25 });
    expect(phoneAvailable).toBe(false);
    expect(rows).toEqual([{ id: ID(1), name: "Asha", phone: undefined }]);
  });
});
