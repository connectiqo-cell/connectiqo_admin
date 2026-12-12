// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const environment = vi.hoisted(() => ({ config: {}, environment: "production" }));
const api = vi.hoisted(() => ({
  listKamUsers: vi.fn(),
  listCompanyAssignments: vi.fn(),
  inviteKamUser: vi.fn(),
  setKamUserActive: vi.fn(),
  assignCompanyToKam: vi.fn(),
  unassignCompany: vi.fn(),
}));
const addToast = vi.hoisted(() => vi.fn());

vi.mock("../../services/kamApi.js", () => api);
vi.mock("../../app/providers/EnvironmentProvider.jsx", () => ({ useEnvironment: () => environment }));
vi.mock("../../app/providers/AuditProvider.jsx", () => ({ useAudit: () => ({ addLog: vi.fn() }) }));
vi.mock("../../app/providers/ToastProvider.jsx", () => ({ useToast: () => ({ addToast }) }));
vi.mock("../../app/providers/AuthProvider.jsx", () => ({ useAuth: () => ({ session: { user: { id: "admin-1" } } }) }));

import { KamPage } from "./KamPage.jsx";

const kams = [
  { id: "k1", name: "Priya", email: "p@x.co", active: true, created_at: "2026-12-01T00:00:00Z" },
  { id: "k2", name: "Ravi", email: "r@x.co", active: false, created_at: "2026-12-01T00:00:00Z" },
];
const companies = [
  { companyId: "c1", companyName: "Acme", kamId: "k1", kamName: "Priya", kamActive: true, pendingReviewCount: 2 },
  { companyId: "c2", companyName: "Bolt", kamId: "k2", kamName: "Ravi", kamActive: false, pendingReviewCount: 0 },
  { companyId: "c3", companyName: "Cleo", kamId: null, kamName: null, kamActive: false, pendingReviewCount: 0 },
];

beforeEach(() => {
  api.listKamUsers.mockResolvedValue(kams);
  api.listCompanyAssignments.mockResolvedValue(companies);
  api.setKamUserActive.mockResolvedValue({ ...kams[0], active: false });
  api.assignCompanyToKam.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const rowOf = async (name) => (await screen.findByText(name, { selector: "td" })).closest("tr");

describe("KamPage", () => {
  it("passes the loaded KAM list on instead of loading it again for the assignments", async () => {
    render(<KamPage />);
    await rowOf("Acme");
    // Once for the KAM users card, once for the assignments card; the assignments reuse it.
    expect(api.listKamUsers).toHaveBeenCalledTimes(2);
    expect(api.listCompanyAssignments).toHaveBeenCalledWith({}, kams);
  });

  it("shows a deactivated KAM as inactive instead of as unassigned", async () => {
    render(<KamPage />);
    const bolt = await rowOf("Bolt");
    expect(within(bolt).getByText("Inactive")).toBeTruthy();
    const select = within(bolt).getByRole("combobox");
    expect(select.value).toBe("k2");
    expect(within(select).getByRole("option", { name: "Ravi (inactive)" }).disabled).toBe(true);
    // Only active KAMs can be picked.
    expect(within(select).queryByRole("option", { name: "Ravi" })).toBeNull();
    expect(within(select).getByRole("option", { name: "Priya" })).toBeTruthy();

    expect(within(await rowOf("Cleo")).getByRole("combobox").value).toBe("");
  });

  it.each([
    [{ id: "k9", existing_account: true }, /Existing account added as KAM.*current password/],
    [{ id: "k9", existing_account: false }, /Invite sent to ram@x\.co/],
  ])("says whether an invite went out or an existing account was added", async (result, message) => {
    api.inviteKamUser.mockResolvedValue(result);
    render(<KamPage />);
    await rowOf("Acme");
    fireEvent.click(screen.getByRole("button", { name: "+ Invite KAM" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByPlaceholderText(/Priya Sharma/), { target: { value: "Ram" } });
    fireEvent.change(within(dialog).getByPlaceholderText("kam@example.com"), { target: { value: "ram@x.co" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send Invite" }));
    await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.stringMatching(message)));
    expect(api.inviteKamUser).toHaveBeenCalledWith({}, { email: "ram@x.co", name: "Ram" });
  });

  it("shows why an invite failed, such as an account that is already a KAM", async () => {
    api.inviteKamUser.mockRejectedValue(new Error("This account is already a KAM."));
    render(<KamPage />);
    await rowOf("Acme");
    fireEvent.click(screen.getByRole("button", { name: "+ Invite KAM" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByPlaceholderText(/Priya Sharma/), { target: { value: "Ram" } });
    fireEvent.change(within(dialog).getByPlaceholderText("kam@example.com"), { target: { value: "ram@x.co" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send Invite" }));
    expect(await within(dialog).findByText("This account is already a KAM.")).toBeTruthy();
  });

  it("assigns a company, and says what deactivating does", async () => {
    render(<KamPage />);
    fireEvent.change(within(await rowOf("Cleo")).getByRole("combobox"), { target: { value: "k1" } });
    await waitFor(() =>
      expect(api.assignCompanyToKam).toHaveBeenCalledWith({}, { companyId: "c3", kamId: "k1", assignedBy: "admin-1" })
    );

    const priya = (await screen.findAllByText("Priya", { selector: "td" }))[0].closest("tr");
    fireEvent.click(within(priya).getByRole("button", { name: "Deactivate" }));
    await waitFor(() => expect(addToast).toHaveBeenCalledWith(expect.stringMatching(/went to the companies/)));
  });
});
