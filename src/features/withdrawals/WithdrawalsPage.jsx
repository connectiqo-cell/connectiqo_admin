import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { callAdminRpc, listWithdrawalRequestRows } from "../../services/adminApi.js";
import { getSupabaseClient } from "../../services/supabaseClientFactory.js";
import { useAudit } from "../../app/providers/AuditProvider.jsx";
import { useAuth } from "../../app/providers/AuthProvider.jsx";
import { useEnvironment } from "../../app/providers/EnvironmentProvider.jsx";
import { useToast } from "../../app/providers/ToastProvider.jsx";
import { Badge } from "../../components/common/CellValue.jsx";
import { SearchBar } from "../../components/common/SearchBar.jsx";
import { ConfirmModal } from "../../components/common/ConfirmModal.jsx";
import { HScroll } from "../../components/common/HScroll.jsx";
import { useModalAnimation } from "../../hooks/useModalAnimation.js";
import { copyToClipboard } from "../../utils/clipboard.js";
import { MinWithdrawalCard } from "./MinWithdrawalCard.jsx";
import { useOnChange, useUrlNumber, useUrlState } from "../../hooks/useUrlState.js";
import { formatDateTime } from "../../utils/formatters.js";
import { findDuplicateUtr, formatInr as fmt, normalizeUtr, PAYOUT_METHODS, STATUS, utrWarning } from "./withdrawalFormat.js";

// Admin auth here is a hardcoded email/password check, not real Supabase auth
// (see AuthProvider.jsx) — the service-role key is what actually authorizes
// writes. These RPCs are defensive server-side (status-guarded, non-empty
// UTR/reason required) precisely because this boundary is only as strong as
// who holds the service-role key, not real per-operator auth.

const STATUS_TABS = [
  { key: "queue", label: "To do", statuses: ["pending", "processing"] },
  { key: "pending", label: "Waiting", statuses: ["pending"] },
  { key: "processing", label: "Being paid", statuses: ["processing"] },
  { key: "completed", label: "Paid", statuses: ["completed"] },
  { key: "rejected", label: "Rejected", statuses: ["rejected"] },
  { key: "all", label: "All", statuses: null },
];

const SORT_OPTIONS = [
  { key: "date_desc", label: "Newest first" },
  { key: "date_asc", label: "Oldest first" },
  { key: "amount_desc", label: "Amount: high to low" },
  { key: "amount_asc", label: "Amount: low to high" },
];

const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const PAGE_SIZE = 10;

function initials(name, email) {
  const source = (name || email || "?").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

function timeAgo(iso) {
  if (!iso) return "—";
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return formatDateTime(iso);
}

function notifyMentor(config, withdrawalRequestId, status) {
  const supabase = getSupabaseClient(config);
  supabase.functions
    .invoke("notify-withdrawal-status", { body: { withdrawalRequestId, status } })
    .catch(() => {});
}

function KpiCard({ label, value, hint, icon, accent }) {
  return (
    <div className="col-12 col-sm-6 col-xl-3">
      <div className="admin-card p-3 h-100 d-flex align-items-start gap-3">
        <span
          className={`material-icons rounded-circle d-flex align-items-center justify-content-center flex-shrink-0 ${accent}`}
          style={{ width: 40, height: 40, fontSize: 20 }}
          aria-hidden="true"
        >
          {icon}
        </span>
        <div>
          <div className="text-muted small">{label}</div>
          <div className="h5 mb-0">{value}</div>
          {hint ? <div className="text-muted" style={{ fontSize: "0.75rem" }}>{hint}</div> : null}
        </div>
      </div>
    </div>
  );
}

function RowSkeleton() {
  return (
    <div className="border rounded p-3 mb-2 d-flex align-items-center gap-3 dashboard-skeleton">
      <div className="dashboard-skeleton__line" style={{ width: 40, height: 40, borderRadius: "50%" }} />
      <div className="flex-grow-1">
        <div className="dashboard-skeleton__line dashboard-skeleton__line--sm" style={{ width: "40%" }} />
        <div className="dashboard-skeleton__line dashboard-skeleton__line--sm mt-2" style={{ width: "25%" }} />
      </div>
      <div className="dashboard-skeleton__line" style={{ width: 80, height: 24 }} />
    </div>
  );
}

/** The three steps every payout goes through, shown once at the top of the page. */
function HowItWorks() {
  const steps = [
    { icon: "lock", title: "1. Start the payout", text: "Locks the request so no one else pays it twice." },
    { icon: "send", title: "2. Pay from the bank app", text: "Send the exact amount to the creator's UPI ID or bank account." },
    { icon: "receipt_long", title: "3. Record the UTR", text: "Enter the payment reference from your bank app to mark it paid." },
  ];
  return (
    <div className="row g-2 mt-2">
      {steps.map((step) => (
        <div className="col-12 col-md-4" key={step.title}>
          <div className="d-flex gap-2 align-items-start small">
            <span className="material-icons text-primary" style={{ fontSize: 20 }} aria-hidden="true">{step.icon}</span>
            <div>
              <div className="fw-semibold">{step.title}</div>
              <div className="text-muted">{step.text}</div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function WithdrawalsPage() {
  const { config, environment } = useEnvironment();
  const { addLog } = useAudit();
  const { addToast } = useToast();
  const { session } = useAuth();
  const operator = session?.user?.email || "admin";

  const [rows, setRows] = useState([]);
  const [loadedAt, setLoadedAt] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [activeTab, setActiveTab] = useUrlState("tab", "queue", { allowed: STATUS_TABS.map((tab) => tab.key) });
  const [search, setSearch] = useUrlState("q", "");
  const [sortBy, setSortBy] = useUrlState("sort", "date_desc");
  const [page, setPage] = useUrlNumber("page", 1);

  const [processingConfirmRow, setProcessingConfirmRow] = useState(null);
  const [fulfilRow, setFulfilRow] = useState(null);
  const [rejectRow, setRejectRow] = useState(null);
  const [rejectReason, setRejectReason] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const { rows: data } = await listWithdrawalRequestRows(config, { limit: 500 });
      setRows(data || []);
      setLoadedAt(Date.now());
    } catch (err) {
      setError(err.message || "Failed to load withdrawal requests");
    } finally {
      setLoading(false);
    }
  }, [config]);

  useEffect(() => {
    load();
  }, [load]);

  useOnChange(() => setPage(1), [activeTab, search, sortBy]);

  const kpis = useMemo(() => {
    const now = loadedAt;
    const pending = rows.filter((r) => r.status === "pending");
    const pendingAmount = pending.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
    const completedThisWeek = rows.filter(
      (r) => r.status === "completed" && r.paid_at && now - new Date(r.paid_at).getTime() <= ONE_WEEK_MS
    );
    const completedThisWeekAmount = completedThisWeek.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
    const rejectedThisWeek = rows.filter(
      (r) => r.status === "rejected" && r.updated_at && now - new Date(r.updated_at).getTime() <= ONE_WEEK_MS
    );
    return {
      pendingCount: pending.length,
      pendingAmount,
      completedCount: completedThisWeek.length,
      completedAmount: completedThisWeekAmount,
      rejectedCount: rejectedThisWeek.length,
    };
  }, [rows, loadedAt]);

  const filteredRows = useMemo(() => {
    const tab = STATUS_TABS.find((t) => t.key === activeTab) || STATUS_TABS[0];
    let list = tab.statuses ? rows.filter((r) => tab.statuses.includes(r.status)) : rows;

    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((r) =>
        [r.mentor_name, r.mentor_email, r.upi_id, r.bank_account, r.account_holder_name, r.payout_reference]
          .filter(Boolean)
          .some((field) => String(field).toLowerCase().includes(q))
      );
    }

    return [...list].sort((a, b) => {
      if (sortBy === "amount_desc") return (Number(b.amount) || 0) - (Number(a.amount) || 0);
      if (sortBy === "amount_asc") return (Number(a.amount) || 0) - (Number(b.amount) || 0);
      const aDate = new Date(a.created_at).getTime();
      const bDate = new Date(b.created_at).getTime();
      return sortBy === "date_asc" ? aDate - bDate : bDate - aDate;
    });
  }, [rows, activeTab, search, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const pageRows = filteredRows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const tabCounts = useMemo(() => {
    const counts = {};
    STATUS_TABS.forEach((tab) => {
      counts[tab.key] = tab.statuses ? rows.filter((r) => tab.statuses.includes(r.status)).length : rows.length;
    });
    return counts;
  }, [rows]);

  const runRpc = async (row, fnName, args, successMessage, notifyStatus) => {
    setBusyId(row.id);
    setError("");
    try {
      const updated = await callAdminRpc(config, fnName, args);
      if (!updated) {
        // The database changed nothing: someone else already moved this request on.
        addToast("This request was already updated by someone else. The list has been refreshed.", "error");
      } else {
        addLog({ action: "RPC", entity: "withdrawal_requests", environment, payload: updated });
        addToast(successMessage);
        if (notifyStatus) notifyMentor(config, row.id, notifyStatus);
      }
      await load();
    } catch (err) {
      addToast(err.message || "Action failed", "error");
    } finally {
      setBusyId(null);
    }
  };

  const confirmMarkProcessing = async () => {
    if (!processingConfirmRow) return;
    await runRpc(
      processingConfirmRow,
      "admin_mark_processing",
      { p_id: processingConfirmRow.id, p_operator: operator },
      "Payout started. Now pay it from your bank app.",
      "processing"
    );
    setProcessingConfirmRow(null);
  };

  const confirmFulfil = async ({ method, reference, note }) => {
    if (!fulfilRow) return;
    await runRpc(
      fulfilRow,
      "admin_complete_withdrawal",
      { p_id: fulfilRow.id, p_method: method, p_reference: normalizeUtr(reference), p_operator: operator, p_note: note || null },
      "Marked as paid",
      "completed"
    );
    setFulfilRow(null);
  };

  const confirmReject = async () => {
    if (!rejectRow) return;
    if (!rejectReason.trim() || rejectReason.trim().length < 8) {
      addToast("Rejection reason must be at least 8 characters", "error");
      return;
    }
    await runRpc(
      rejectRow,
      "admin_reject_withdrawal",
      { p_id: rejectRow.id, p_reason: rejectReason.trim(), p_operator: operator },
      "Rejected. The amount is back in the creator's wallet.",
      "rejected"
    );
    setRejectRow(null);
    setRejectReason("");
  };

  const copy = async (text, label) => {
    const ok = await copyToClipboard(String(text));
    addToast(ok ? `${label} copied` : `Could not copy ${label.toLowerCase()}`, ok ? "success" : "error");
  };

  return (
    <div className="d-grid gap-3">
      <div className="admin-card p-3">
        <h4 className="mb-1">Withdrawals</h4>
        <p className="text-muted mb-0">
          Creators ask to withdraw their earnings. The amount is taken out of their wallet straight away, and you pay it
          by hand. Rejecting puts the amount back in their wallet.
        </p>
        <HowItWorks />
      </div>

      <div className="row g-3">
        <KpiCard
          label="Waiting to be paid"
          value={kpis.pendingCount}
          hint={fmt(kpis.pendingAmount) + " requested"}
          icon="hourglass_top"
          accent="bg-warning-subtle text-warning-emphasis"
        />
        <KpiCard
          label="Paid this week"
          value={kpis.completedCount}
          hint={fmt(kpis.completedAmount) + " paid out"}
          icon="task_alt"
          accent="bg-success-subtle text-success-emphasis"
        />
        <KpiCard
          label="Rejected this week"
          value={kpis.rejectedCount}
          hint="Amount returned to wallets"
          icon="block"
          accent="bg-danger-subtle text-danger-emphasis"
        />
        <KpiCard
          label="To do"
          value={tabCounts.queue}
          hint="Waiting + being paid"
          icon="inbox"
          accent="bg-info-subtle text-info-emphasis"
        />
      </div>

      <MinWithdrawalCard
        config={config}
        environment={environment}
        operator={operator}
        addLog={addLog}
        addToast={addToast}
      />

      <div className="admin-card p-3 p-md-4">
        <div className="d-flex flex-wrap align-items-center justify-content-between gap-3 mb-3">
          <HScroll className="flex-grow-1">
            {STATUS_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                className={`btn btn-sm ${activeTab === tab.key ? "btn-primary" : "btn-outline-secondary"}`}
                onClick={() => setActiveTab(tab.key)}
                aria-pressed={activeTab === tab.key}
              >
                {tab.label}
                <span className="badge rounded-pill bg-secondary-subtle text-secondary-emphasis ms-2">
                  {tabCounts[tab.key] ?? 0}
                </span>
              </button>
            ))}
          </HScroll>
          <button type="button" className="btn btn-sm btn-outline-primary" onClick={load} disabled={loading}>
            Refresh
          </button>
        </div>

        <div className="d-flex flex-wrap align-items-center gap-3 mb-3">
          <div style={{ minWidth: 240, flex: 1 }}>
            <SearchBar
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, email, UPI ID, account number or UTR…"
              size="sm"
              disabled={loading}
            />
          </div>
          <div className="d-flex align-items-center gap-2">
            <label className="small text-muted mb-0" htmlFor="withdrawal-sort">Sort</label>
            <select
              id="withdrawal-sort"
              className="form-select form-select-sm"
              style={{ width: 190 }}
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {error ? <div className="alert alert-danger py-2">{error}</div> : null}

        {loading ? (
          <>
            <RowSkeleton />
            <RowSkeleton />
            <RowSkeleton />
          </>
        ) : null}

        {!loading && filteredRows.length === 0 ? (
          <div className="text-center py-5">
            <span className="material-icons text-muted mb-2" style={{ fontSize: 36 }} aria-hidden="true">
              inbox
            </span>
            <div className="text-muted">
              {activeTab === "queue" && !search.trim() ? "Nothing to pay right now." : "No withdrawal requests match this view."}
            </div>
          </div>
        ) : null}

        {!loading
          ? pageRows.map((row) => (
              <WithdrawalRow
                key={row.id}
                row={row}
                busy={busyId === row.id}
                onCopy={copy}
                onMarkProcessing={() => setProcessingConfirmRow(row)}
                onFulfil={() => setFulfilRow(row)}
                onReject={() => setRejectRow(row)}
              />
            ))
          : null}

        {!loading && filteredRows.length > PAGE_SIZE ? (
          <div className="d-flex align-items-center justify-content-between flex-wrap gap-2 mt-2 pt-2" style={{ borderTop: "1px solid var(--admin-border)" }}>
            <div className="text-muted small">
              {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, filteredRows.length)} of {filteredRows.length}
            </div>
            <div className="d-flex align-items-center gap-2">
              <button className="btn btn-sm btn-outline-secondary" disabled={page <= 1} onClick={() => setPage(1)} aria-label="First page">«</button>
              <button className="btn btn-sm btn-outline-secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">‹</button>
              <span className="small px-1">Page {page} / {totalPages}</span>
              <button className="btn btn-sm btn-outline-secondary" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} aria-label="Next page">›</button>
              <button className="btn btn-sm btn-outline-secondary" disabled={page >= totalPages} onClick={() => setPage(totalPages)} aria-label="Last page">»</button>
            </div>
          </div>
        ) : null}
      </div>

      <ConfirmModal
        open={Boolean(processingConfirmRow)}
        title="Start this payout?"
        body={
          processingConfirmRow
            ? `This locks the ${fmt(processingConfirmRow.amount)} request from ${processingConfirmRow.mentor_name || "this creator"} under your name, so no one else pays it too. The creator is told it's on its way.`
            : ""
        }
        confirmText="Start payout"
        variant="primary"
        onCancel={() => setProcessingConfirmRow(null)}
        onConfirm={confirmMarkProcessing}
      />

      <ConfirmModal
        open={Boolean(rejectRow)}
        title="Reject withdrawal?"
        variant="danger"
        confirmText="Confirm reject"
        onCancel={() => {
          setRejectRow(null);
          setRejectReason("");
        }}
        onConfirm={confirmReject}
        body={
          rejectRow ? (
            <div>
              <p>
                {fmt(rejectRow.amount)} will be returned to {rejectRow.mentor_name || "the creator"}&apos;s wallet.
                This cannot be undone. Only reject if you haven&apos;t sent the money.
              </p>
              <label className="form-label small text-muted mb-1" htmlFor="reject-reason">Reason, shown to the creator (min 8 characters)</label>
              <textarea
                id="reject-reason"
                className="form-control form-control-sm"
                rows={2}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="e.g. UPI ID bounced, creator requested cancellation…"
                autoFocus
              />
            </div>
          ) : (
            ""
          )
        }
      />

      <FulfilModal
        row={fulfilRow}
        rows={rows}
        busy={busyId === fulfilRow?.id}
        onCancel={() => setFulfilRow(null)}
        onConfirm={confirmFulfil}
      />
    </div>
  );
}

function CopyLine({ label, value, copyLabel, onCopy }) {
  return (
    <div className="d-flex flex-wrap align-items-center gap-2">
      <span className="small text-muted" style={{ minWidth: 110 }}>{label}</span>
      <code className="fs-6">{value || "—"}</code>
      {value ? (
        <button type="button" className="btn btn-sm btn-outline-secondary py-0" onClick={() => onCopy(value, copyLabel)}>
          Copy
        </button>
      ) : null}
    </div>
  );
}

/** Where to send the money, with copy buttons. */
function PayTo({ row, onCopy }) {
  return (
    <div className="d-grid gap-2">
      <CopyLine label="Amount" value={String(Number(row.amount) || 0)} copyLabel="Amount" onCopy={onCopy} />
      {row.upi_id ? <CopyLine label="UPI ID" value={row.upi_id} copyLabel="UPI ID" onCopy={onCopy} /> : null}
      {row.bank_account ? (
        <>
          <CopyLine label="Account number" value={row.bank_account} copyLabel="Account number" onCopy={onCopy} />
          <CopyLine label="IFSC" value={row.ifsc} copyLabel="IFSC" onCopy={onCopy} />
        </>
      ) : null}
      <div className="d-flex flex-wrap align-items-center gap-2">
        <span className="small text-muted" style={{ minWidth: 110 }}>Account holder</span>
        <span>{row.account_holder_name || <span className="text-muted">Not given</span>}</span>
      </div>
      {!row.upi_id && !row.bank_account ? (
        <div className="text-danger small">No UPI ID or bank account on this request. Reject it and ask the creator to add one.</div>
      ) : null}
      <div className="text-muted small">Check that the name your bank app shows matches the creator before sending.</div>
    </div>
  );
}

function WithdrawalRow({ row, busy, onCopy, onMarkProcessing, onFulfil, onReject }) {
  const isActive = row.status === "pending" || row.status === "processing";
  // Requests that need work open by default; finished ones stay closed.
  const [expanded, setExpanded] = useState(isActive);
  const status = STATUS[row.status] || { label: row.status, tone: "neutral" };
  const panelId = useId();
  const methodBadge = row.upi_id ? "UPI" : row.bank_account ? "Bank" : null;

  return (
    <div className="border rounded mb-2 overflow-hidden">
      <button
        type="button"
        className="w-100 d-flex align-items-center gap-3 p-3 border-0 bg-transparent text-start"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        aria-controls={panelId}
        style={{ cursor: "pointer" }}
      >
        <span
          className="rounded-circle bg-secondary-subtle text-secondary-emphasis d-flex align-items-center justify-content-center flex-shrink-0 fw-semibold"
          style={{ width: 40, height: 40, fontSize: 13 }}
          aria-hidden="true"
        >
          {initials(row.mentor_name, row.mentor_email)}
        </span>
        <div className="flex-grow-1 min-w-0">
          <div className="d-flex align-items-center gap-2">
            <span className="fw-semibold text-truncate">{row.mentor_name || "Unknown creator"}</span>
            {methodBadge ? <span className="badge rounded-pill bg-secondary-subtle text-secondary-emphasis">{methodBadge}</span> : null}
          </div>
          <div className="text-muted small text-truncate">
            {row.mentor_email || row.mentor_id} · requested {timeAgo(row.created_at)}
          </div>
        </div>
        <div className="text-end flex-shrink-0">
          <div className="h6 mb-0">{fmt(row.amount)}</div>
          <Badge tone={status.tone}>{status.label}</Badge>
        </div>
        <span className="material-icons text-muted flex-shrink-0" aria-hidden="true">
          {expanded ? "expand_less" : "expand_more"}
        </span>
      </button>

      {expanded ? (
        <div className="px-3 pb-3" id={panelId}>
          {row.status === "completed" ? (
            <div className="border-top pt-2 d-grid gap-1 small">
              <div>
                Paid {fmt(row.amount)} by {row.payout_method?.toUpperCase() || "—"} on {formatDateTime(row.paid_at)}
                {row.processed_by ? ` by ${row.processed_by}` : ""}
              </div>
              <CopyLine label="UTR" value={row.payout_reference} copyLabel="UTR" onCopy={onCopy} />
              {row.admin_note ? <div className="text-muted">Note: {row.admin_note}</div> : null}
            </div>
          ) : null}

          {row.status === "rejected" ? (
            <div className="border-top pt-2 small">
              Rejected{row.processed_by ? ` by ${row.processed_by}` : ""} on {formatDateTime(row.updated_at)}. Reason:{" "}
              {row.rejected_reason || "—"}
            </div>
          ) : null}

          {isActive ? (
            <div className="border-top pt-3 d-grid gap-3">
              {row.status === "processing" ? (
                <div className="small text-info-emphasis">
                  Started{row.processed_by ? ` by ${row.processed_by}` : ""} {timeAgo(row.updated_at)}. Pay it, then record the UTR.
                </div>
              ) : null}

              <div>
                <div className="small fw-semibold mb-2">Send to</div>
                <PayTo row={row} onCopy={onCopy} />
              </div>

              <div className="d-flex flex-wrap gap-2">
                {row.status === "pending" ? (
                  <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={onMarkProcessing}>
                    Start payout
                  </button>
                ) : null}
                <button
                  type="button"
                  className={`btn btn-sm ${row.status === "processing" ? "btn-success" : "btn-outline-success"}`}
                  disabled={busy}
                  onClick={onFulfil}
                >
                  I&apos;ve paid: record UTR
                </button>
                <button type="button" className="btn btn-sm btn-outline-danger ms-auto" disabled={busy} onClick={onReject}>
                  Reject
                </button>
              </div>

              <div className="text-muted small">
                Wallet balance left after this request: {row.wallet_balance != null ? fmt(row.wallet_balance) : "—"}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function FulfilModal({ row, rows, busy, onCancel, onConfirm }) {
  const titleId = useId();
  const [method, setMethod] = useState("upi");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [amountConfirm, setAmountConfirm] = useState("");
  const { isRendered, backdropRef, dialogRef } = useModalAnimation(Boolean(row), busy ? null : onCancel);

  useEffect(() => {
    if (row) {
      setMethod(row.upi_id ? "upi" : "imps");
      setReference("");
      setNote("");
      setAmountConfirm("");
    }
  }, [row]);

  if (!row || !isRendered) return null;

  const amountMatches = amountConfirm !== "" && Number(amountConfirm) === Number(row.amount);
  const duplicate = findDuplicateUtr(rows, reference, row.id);
  const warning = duplicate ? null : utrWarning(method, reference);
  const canSubmit = normalizeUtr(reference).length > 0 && !duplicate && amountMatches && !busy;

  return (
    <div className="modal modal-futuristic d-block" tabIndex="-1" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={backdropRef}>
      <div className="modal-dialog modal-dialog-centered" role="document" ref={dialogRef}>
        <div className="modal-content">
          <div className="modal-header">
            <h5 className="modal-title" id={titleId}>Record the payment</h5>
            <button type="button" className="btn-close" onClick={onCancel} disabled={busy} aria-label="Close" />
          </div>
          <div className="modal-body d-flex flex-column gap-3">
            <div className="d-flex justify-content-between align-items-center">
              <span className="text-muted small">Creator</span>
              <span className="fw-semibold">{row.mentor_name || row.mentor_id}</span>
            </div>
            <div className="d-flex justify-content-between align-items-center">
              <span className="text-muted small">Amount</span>
              <span className="fw-semibold">{fmt(row.amount)}</span>
            </div>

            <div>
              <label className="form-label small text-muted mb-1" htmlFor={`${titleId}-method`}>How you paid</label>
              <select id={`${titleId}-method`} className="form-select form-select-sm" value={method} onChange={(e) => setMethod(e.target.value)} disabled={busy}>
                {PAYOUT_METHODS.map((m) => (
                  <option key={m.key} value={m.key}>{m.label}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="form-label small text-muted mb-1" htmlFor={`${titleId}-utr`}>UTR (payment reference)</label>
              <input
                id={`${titleId}-utr`}
                type="text"
                className={`form-control form-control-sm ${duplicate ? "is-invalid" : ""}`}
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder={method === "neft" ? "e.g. HDFCN52026111512345" : "e.g. 431812345678"}
                disabled={busy}
                autoComplete="off"
                autoFocus
              />
              {duplicate ? (
                <div className="invalid-feedback d-block">
                  This UTR is already recorded for {duplicate.mentor_name || "another creator"}&apos;s {fmt(duplicate.amount)} payout. Each payment has its own UTR.
                </div>
              ) : warning ? (
                <div className="text-warning-emphasis small mt-1">{warning}</div>
              ) : (
                <div className="text-muted small mt-1">
                  Find it in your bank app, in the details of this payment. It may be called UTR, UPI Ref No. or Transaction ID.
                </div>
              )}
            </div>

            <div>
              <label className="form-label small text-muted mb-1" htmlFor={`${titleId}-note`}>Note (optional)</label>
              <input
                id={`${titleId}-note`}
                type="text"
                className="form-control form-control-sm"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                disabled={busy}
              />
            </div>

            <div>
              <label className="form-label small text-muted mb-1" htmlFor={`${titleId}-amount`}>
                Type the amount you sent ({fmt(row.amount)}) to confirm
              </label>
              <input
                id={`${titleId}-amount`}
                type="number"
                className={`form-control form-control-sm ${amountConfirm && !amountMatches ? "is-invalid" : ""}`}
                value={amountConfirm}
                onChange={(e) => setAmountConfirm(e.target.value)}
                placeholder="0.00"
                disabled={busy}
              />
              {amountConfirm && !amountMatches ? (
                <div className="invalid-feedback d-block">Doesn&apos;t match the request amount</div>
              ) : null}
            </div>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-success"
              disabled={!canSubmit}
              onClick={() => onConfirm({ method, reference, note })}
            >
              {busy ? "Saving…" : "Mark as paid"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
