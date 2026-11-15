// @vitest-environment jsdom
import { cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const environment = vi.hoisted(() => ({ config: {}, environment: "production" }));
const api = vi.hoisted(() => ({ listWithdrawalRequestRows: vi.fn(), callAdminRpc: vi.fn() }));
const addToast = vi.hoisted(() => vi.fn());
const addLog = vi.hoisted(() => vi.fn());
const invoke = vi.hoisted(() => vi.fn(() => Promise.resolve({})));

vi.mock("../../services/adminApi.js", () => api);
vi.mock("../../services/supabaseClientFactory.js", () => ({ getSupabaseClient: () => ({ functions: { invoke } }) }));
vi.mock("../../app/providers/EnvironmentProvider.jsx", () => ({ useEnvironment: () => environment }));
vi.mock("../../app/providers/AuditProvider.jsx", () => ({ useAudit: () => ({ addLog }) }));
vi.mock("../../app/providers/ToastProvider.jsx", () => ({ useToast: () => ({ addToast }) }));
vi.mock("../../app/providers/AuthProvider.jsx", () => ({ useAuth: () => ({ session: { user: { email: "admin@x.co" } } }) }));
vi.mock("./MinWithdrawalCard.jsx", () => ({ MinWithdrawalCard: () => null }));

import { WithdrawalsPage } from "./WithdrawalsPage.jsx";
import { findDuplicateUtr, normalizeUtr, utrWarning } from "./withdrawalFormat.js";

const render = (ui) => rtlRender(<BrowserRouter>{ui}</BrowserRouter>);

const base = { mentor_id: "m", created_at: "2026-11-15T05:50:00Z", updated_at: "2026-11-15T05:52:00Z", wallet_balance: 1001 };
const rows = [
  { ...base, id: "w1", mentor_name: "Asha Rao", mentor_email: "asha@x.co", amount: "1000.00", status: "pending", upi_id: "asha@okaxis", account_holder_name: "Asha Rao" },
  { ...base, id: "w2", mentor_name: "Ben Kumar", mentor_email: "ben@x.co", amount: "2500.00", status: "processing", bank_account: "50100012345678", ifsc: "HDFC0000123", processed_by: "admin@x.co" },
  { ...base, id: "w3", mentor_name: "Cara Paid", mentor_email: "cara@x.co", amount: "1500.00", status: "completed", upi_id: "cara@ybl", payout_method: "upi", payout_reference: "431812345678", paid_at: "2026-11-14T10:00:00Z" },
];

beforeEach(() => {
  api.listWithdrawalRequestRows.mockResolvedValue({ rows });
  api.callAdminRpc.mockResolvedValue({ id: "w2", status: "completed" });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

const rowOf = async (name) => (await screen.findAllByText(name))[0].closest(".border.rounded");

describe("WithdrawalsPage", () => {
  it("opens requests that need work, with where to pay and the next step", async () => {
    render(<WithdrawalsPage />);
    const asha = await rowOf("Asha Rao");
    expect(within(asha).getByText("Waiting")).toBeTruthy();
    expect(within(asha).getByText("asha@okaxis")).toBeTruthy();
    expect(within(asha).getByRole("button", { name: "Start payout" })).toBeTruthy();

    const ben = await rowOf("Ben Kumar");
    expect(within(ben).getByText("Being paid")).toBeTruthy();
    expect(within(ben).getByText("50100012345678")).toBeTruthy();
    expect(within(ben).getByText("HDFC0000123")).toBeTruthy();
    expect(within(ben).queryByRole("button", { name: "Start payout" })).toBeNull();
    expect(screen.queryByText("Cara Paid")).toBeNull();
  });

  it("finds a paid request by its UTR", async () => {
    render(<WithdrawalsPage />);
    await screen.findAllByText("Asha Rao");
    fireEvent.click(screen.getByRole("button", { name: /^All/ }));
    fireEvent.change(screen.getByPlaceholderText(/UTR/), { target: { value: "4318" } });
    expect(await screen.findByText("Cara Paid")).toBeTruthy();
    expect(screen.queryAllByText("Asha Rao")).toHaveLength(0);
  });

  it("records a payment with a clean UTR, and won't accept one used before", async () => {
    render(<WithdrawalsPage />);
    const ben = await rowOf("Ben Kumar");
    fireEvent.click(within(ben).getByRole("button", { name: /record UTR/ }));
    const dialog = await screen.findByRole("dialog");
    const utr = within(dialog).getByLabelText("UTR (payment reference)");
    const save = within(dialog).getByRole("button", { name: "Mark as paid" });

    fireEvent.change(within(dialog).getByLabelText(/Type the amount/), { target: { value: "2500" } });
    fireEvent.change(utr, { target: { value: "4318 1234 5678" } });
    expect(within(dialog).getByText(/already recorded for Cara Paid/)).toBeTruthy();
    expect(save.disabled).toBe(true);

    fireEvent.change(utr, { target: { value: " hdfcn52026111599999 " } });
    fireEvent.change(within(dialog).getByLabelText("How you paid"), { target: { value: "neft" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() =>
      expect(api.callAdminRpc).toHaveBeenCalledWith({}, "admin_complete_withdrawal", {
        p_id: "w2",
        p_method: "neft",
        p_reference: "HDFCN52026111599999",
        p_operator: "admin@x.co",
        p_note: null,
      })
    );
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("notify-withdrawal-status", { body: { withdrawalRequestId: "w2", status: "completed" } }));
  });

  it("says so when someone else already started a payout, and doesn't notify the creator", async () => {
    api.callAdminRpc.mockResolvedValue(undefined);
    render(<WithdrawalsPage />);
    const asha = await rowOf("Asha Rao");
    fireEvent.click(within(asha).getByRole("button", { name: "Start payout" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Start payout" }));
    await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.stringMatching(/already updated by someone else/), "error"));
    expect(invoke).not.toHaveBeenCalled();
    expect(addLog).not.toHaveBeenCalled();
  });
});

describe("UTR checks", () => {
  it("cleans up what's pasted", () => {
    expect(normalizeUtr(" 4318 1234 5678 ")).toBe("431812345678");
    expect(normalizeUtr("hdfcn520")).toBe("HDFCN520");
  });
  it("warns when it doesn't look like the method's usual format", () => {
    expect(utrWarning("upi", "431812345678")).toBeNull();
    expect(utrWarning("upi", "12345")).toMatch(/12 digits/);
    expect(utrWarning("imps", "4318 1234 5678")).toBeNull();
    expect(utrWarning("neft", "HDFCN52026111512345")).toBeNull();
    expect(utrWarning("neft", "123")).toMatch(/16 to 22/);
    expect(utrWarning("upi", "")).toBeNull();
  });
  it("only matches other paid requests", () => {
    expect(findDuplicateUtr(rows, "431812345678", "w2")?.id).toBe("w3");
    expect(findDuplicateUtr(rows, "431812345678", "w3")).toBeNull();
    expect(findDuplicateUtr(rows, "", "w2")).toBeNull();
  });
});
