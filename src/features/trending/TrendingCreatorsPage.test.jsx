// @vitest-environment jsdom
import { cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const environment = vi.hoisted(() => ({ config: {}, environment: "production" }));
const api = vi.hoisted(() => ({ getTrendingBoard: vi.fn(), setTrendingPins: vi.fn(), setTrendingHidden: vi.fn() }));

vi.mock("../../services/adminApi.js", () => api);
vi.mock("../../app/providers/EnvironmentProvider.jsx", () => ({ useEnvironment: () => environment }));
vi.mock("../../app/providers/AuditProvider.jsx", () => ({ useAudit: () => ({ addLog: vi.fn() }) }));
vi.mock("../../app/providers/ToastProvider.jsx", () => ({ useToast: () => ({ addToast: vi.fn() }) }));

import { TrendingCreatorsPage } from "./TrendingCreatorsPage.jsx";

const render = () => rtlRender(<BrowserRouter><TrendingCreatorsPage /></BrowserRouter>);

// 60 creators: the first two pinned, the last one hidden.
const rows = Array.from({ length: 60 }, (_, i) => ({
  id: `c${i + 1}`,
  name: `Creator ${i + 1}`,
  email: `c${i + 1}@x.co`,
  pinned_rank: i < 2 ? i + 1 : null,
  hidden: i === 59,
}));

const rowOf = (name) => screen.getByText(name).closest("tr");
const bodyRows = () => document.querySelectorAll("tbody tr");

beforeEach(() => {
  api.getTrendingBoard.mockResolvedValue(rows);
  api.setTrendingPins.mockResolvedValue();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("TrendingCreatorsPage pagination", () => {
  it("shows 25 at a time and keeps the real position on later pages", async () => {
    render();
    await screen.findByText("Creator 1");
    expect(bodyRows()).toHaveLength(25);
    expect(screen.getByRole("navigation").textContent).toMatch(/1–25 of 60/);

    fireEvent.click(screen.getByRole("button", { name: "Page 2" }));
    await screen.findByText("Creator 26");
    expect(screen.queryByText("Creator 1")).toBeNull();
    expect(rowOf("Creator 26").firstChild.textContent).toBe("26");
    expect(window.location.search).toBe("?page=2");
  });

  it("keeps the pins from page 1 when pinning someone on page 2", async () => {
    window.history.replaceState(null, "", "/?page=2");
    render();
    await screen.findByText("Creator 30");
    fireEvent.click(within(rowOf("Creator 30")).getByRole("button", { name: "Pin" }));
    await waitFor(() => expect(api.setTrendingPins).toHaveBeenCalledWith({}, ["c1", "c2", "c30"]));
  });

  it("searches every page and goes back to page 1", async () => {
    window.history.replaceState(null, "", "/?page=3");
    render();
    await screen.findByText("Creator 60");
    fireEvent.change(screen.getByPlaceholderText(/Search creator/), { target: { value: "c30@" } });
    expect(await screen.findByText("Creator 30")).toBeTruthy();
    expect(bodyRows()).toHaveLength(1);
    await waitFor(() => expect(window.location.search).not.toContain("page="));
  });

  it("shows the last page when the address asks for one that doesn't exist", async () => {
    window.history.replaceState(null, "", "/?page=99");
    render();
    expect(await screen.findByText("Creator 60")).toBeTruthy();
    expect(bodyRows()).toHaveLength(10);
  });
});
