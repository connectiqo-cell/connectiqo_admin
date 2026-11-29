// @vitest-environment jsdom
import { cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const environment = vi.hoisted(() => ({
  config: { supabaseUrl: "https://s", supabaseAnonKey: "k", videoSdkBaseUrl: "https://v" },
  environment: "production",
}));
const axios = vi.hoisted(() => ({ get: vi.fn(), delete: vi.fn() }));
vi.mock("axios", () => ({ default: axios }));
vi.mock("../../services/supabaseClientFactory.js", () => ({
  getSupabaseClient: () => {
    const query = { select: () => query, not: () => query, order: () => query, limit: async () => ({ data: [], error: null }) };
    return { from: () => query };
  },
}));
vi.mock("../../app/providers/EnvironmentProvider.jsx", () => ({ useEnvironment: () => environment }));
vi.mock("../../app/providers/AuditProvider.jsx", () => ({ useAudit: () => ({ addLog: vi.fn() }) }));

import { countVideoSdkOverview } from "../../services/adminApi.js";
import { listVideoSdkRecordings } from "../../services/videosdkClient.js";
import { SessionsPage } from "../sessions/SessionsPage.jsx";
import { RecordingsPage } from "./RecordingsPage.jsx";

const render = (ui) => rtlRender(<BrowserRouter>{ui}</BrowserRouter>);
const item = (i) => ({ id: `rec-${i}`, roomId: `room-${i}`, start: "2026-11-01T10:00:00Z", status: "ended" });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let all;
let failPage;
let hold; // { page, promise }
let withPageInfo;
const pagesAsked = (resource) =>
  axios.get.mock.calls.filter(([url]) => url.endsWith(`/${resource}`)).map(([, options]) => options.params.page);

function holdPage(page) {
  let release;
  hold = { page, promise: new Promise((resolve) => { release = resolve; }) };
  return () => release();
}

beforeEach(() => {
  all = Array.from({ length: 120 }, (_, i) => item(i + 1));
  failPage = null;
  hold = null;
  withPageInfo = true;
  axios.delete.mockResolvedValue({});
  axios.get.mockImplementation(async (url, options) => {
    if (url.includes("token")) return { data: { token: "t" } };
    const { page, perPage } = options.params;
    if (hold?.page === page) await hold.promise;
    if (failPage === page) throw new Error("boom");
    const data = all.slice((page - 1) * perPage, page * perPage);
    const pageInfo = { currentPage: page, perPage, lastPage: Math.max(1, Math.ceil(all.length / perPage)), total: all.length };
    return { data: withPageInfo ? { pageInfo, data } : { data } };
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("loading every VideoSDK page", () => {
  it("returns all records", async () => {
    const result = await listVideoSdkRecordings(environment.config);
    expect(result).toMatchObject({ total: 120, complete: true });
    expect(result.rows).toHaveLength(120);
    expect(pagesAsked("recordings")).toEqual([1, 2, 3]);
  });

  it.each([[0, [1]], [50, [1, 2]], [120, [1, 2, 3]]])("works without page totals (%i records)", async (count, pages) => {
    withPageInfo = false;
    all = all.slice(0, count);
    const result = await listVideoSdkRecordings(environment.config);
    expect(result.rows).toHaveLength(count);
    expect(result.complete).toBe(true);
    expect(pagesAsked("recordings")).toEqual(pages);
  });

  it("stops instead of looping when the same page keeps coming back", async () => {
    axios.get.mockImplementation(async (url) =>
      url.includes("token") ? { data: { token: "t" } } : { data: { pageInfo: { lastPage: 9, total: 450 }, data: all.slice(0, 50) } }
    );
    const result = await listVideoSdkRecordings(environment.config);
    expect(result.complete).toBe(false);
    expect(pagesAsked("recordings")).toEqual([1, 2]);
  });

  it("keeps what loaded when a later page fails, and throws when the first does", async () => {
    failPage = 2;
    expect(await listVideoSdkRecordings(environment.config)).toMatchObject({ total: 120, complete: false, error: "boom" });
    failPage = 1;
    await expect(listVideoSdkRecordings(environment.config)).rejects.toThrow("boom");
  });

  it("counts for Overview without downloading the lists", async () => {
    expect(await countVideoSdkOverview(environment.config)).toEqual({ recordings: 120, sessions: 120 });
    const params = axios.get.mock.calls.filter(([url]) => url.startsWith("https://v")).map(([, options]) => options.params);
    expect(params).toEqual([{ page: 1, perPage: 1 }, { page: 1, perPage: 1 }]);
  });
});

describe("RecordingsPage", () => {
  it("shows the first page while the rest loads, then searches all of them", async () => {
    const release = holdPage(2);
    render(<RecordingsPage />);
    expect(await screen.findByText(/50 of 120 loaded so far/)).toBeTruthy();
    expect(screen.getByText("room-1")).toBeTruthy();
    release();
    await waitFor(() => expect(screen.getByRole("navigation").textContent).toMatch(/of 120/));
    fireEvent.change(screen.getByPlaceholderText(/Search by id/), { target: { value: "room-119" } });
    expect(await screen.findByText("room-119")).toBeTruthy();
  });

  it("says how many are missing when a later page fails", async () => {
    failPage = 3;
    render(<RecordingsPage />);
    expect(await screen.findByText(/Showing 100 of 120/)).toBeTruthy();
  });

  it("removes a deleted recording", async () => {
    render(<RecordingsPage />);
    await waitFor(() => expect(screen.getByRole("navigation").textContent).toMatch(/of 120/));
    axios.delete.mockImplementation(async () => {
      all = all.slice(1);
      return {};
    });
    fireEvent.click(within(screen.getByText("room-1").closest("tr")).getByRole("button", { name: "Delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete recording" }));
    await waitFor(() => expect(screen.getByRole("navigation").textContent).toMatch(/of 119/));
    expect(screen.queryByText("room-1")).toBeNull();
  });

  it("stops asking for more pages after leaving", async () => {
    const release = holdPage(2);
    const { unmount } = render(<RecordingsPage />);
    await screen.findByText(/50 of 120/);
    unmount();
    release();
    await pause(30);
    expect(pagesAsked("recordings")).toEqual([1, 2]);
  });
});

describe("SessionsPage", () => {
  it("loads VideoSDK only when its tab opens, and Refresh asks for each page once", async () => {
    render(<SessionsPage />);
    await screen.findByText(/No app meetings/);
    expect(pagesAsked("sessions")).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: /VideoSDK/ }));
    await waitFor(() => expect(screen.getByRole("navigation").textContent).toMatch(/of 120/));
    expect(pagesAsked("sessions")).toEqual([1, 2, 3]);

    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" }).disabled).toBe(false));
    axios.get.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await pause(150);
    expect(screen.getByRole("button", { name: "Refresh" }).disabled).toBe(false);
    expect(pagesAsked("sessions")).toEqual([1, 2, 3]);
  });
});
