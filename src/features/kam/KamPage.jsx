import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "../../app/providers/AuthProvider.jsx";
import { useEnvironment } from "../../app/providers/EnvironmentProvider.jsx";
import { useToast } from "../../app/providers/ToastProvider.jsx";
import { useAudit } from "../../app/providers/AuditProvider.jsx";
import { useModalAnimation } from "../../hooks/useModalAnimation.js";
import { ConfirmModal } from "../../components/common/ConfirmModal.jsx";
import { SearchBar } from "../../components/common/SearchBar.jsx";
import {
  assignCompanyToKam,
  inviteKamUser,
  listCompanyAssignments,
  listKamUsers,
  setKamUserActive,
  unassignCompany,
} from "../../services/kamApi.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const formatDate = (value) =>
  value ? new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—";

const initials = (text) =>
  String(text || "?")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("") || "?";

const pendingFor = (companies, kamId) =>
  companies.filter((c) => c.kamId === kamId).reduce((sum, c) => sum + c.pendingReviewCount, 0);

function Icon({ name, className = "" }) {
  return <span className={`material-icons ${className}`.trim()} aria-hidden="true">{name}</span>;
}

function Avatar({ text, square = false }) {
  return (
    <span className={`kam-avatar ${square ? "kam-avatar--square" : ""}`.trim()} aria-hidden="true">
      {initials(text)}
    </span>
  );
}

function StatCard({ label, value, icon, tone = "accent", note }) {
  return (
    <div className="col-6 col-xl-3">
      <div className={`admin-card admin-kpi-panel dashboard-kpi-card h-100 payments-kpi payments-kpi--${tone}`}>
        <div className="dashboard-kpi-head">
          <div className="admin-kpi-label">{label}</div>
          <span className="dashboard-kpi-chip"><Icon name={icon} /></span>
        </div>
        <div className="dashboard-kpi-value">{value}</div>
        <small className="text-muted d-block kam-stat-note">{note}</small>
      </div>
    </div>
  );
}

function StatusPill({ tone, children, title }) {
  return (
    <span className={`kam-pill kam-pill--${tone}`} title={title}>
      <span className="kam-pill__dot" aria-hidden="true" />
      {children}
    </span>
  );
}

function PendingCount({ value }) {
  return value > 0 ? <span className="kam-count">{value}</span> : <span className="text-muted">0</span>;
}

function SectionHeader({ icon, title, subtitle, children }) {
  return (
    <div className="d-flex flex-wrap align-items-start justify-content-between gap-3 mb-3 kam-section-head">
      <div className="d-flex align-items-start gap-3">
        <span className="dashboard-kpi-chip"><Icon name={icon} /></span>
        <div>
          <h5 className="mb-1">{title}</h5>
          <div className="text-muted small">{subtitle}</div>
        </div>
      </div>
      {children ? <div className="d-flex flex-wrap align-items-center gap-2 kam-section-actions">{children}</div> : null}
    </div>
  );
}

function EmptyRow({ colSpan, icon, children }) {
  return (
    <tr>
      <td colSpan={colSpan}>
        <div className="table-empty">
          <Icon name={icon} />
          <div>{children}</div>
        </div>
      </td>
    </tr>
  );
}

function LoadingRow({ colSpan, label }) {
  return (
    <tr>
      <td colSpan={colSpan}>
        <div className="d-flex align-items-center justify-content-center gap-2 text-muted py-4">
          <div className="spinner-border spinner-border-sm" role="status" />
          <span>{label}</span>
        </div>
      </td>
    </tr>
  );
}

function InviteKamModal({ open, onClose, onInvited }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { isRendered, backdropRef, dialogRef } = useModalAnimation(open, saving ? null : onClose);

  useEffect(() => {
    if (open) {
      setEmail("");
      setName("");
      setError("");
    }
  }, [open]);

  if (!isRendered) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!name.trim()) return setError("Name is required.");
    if (!EMAIL_PATTERN.test(email.trim())) return setError("Enter a valid email address.");
    setError("");
    setSaving(true);
    try {
      await onInvited({ email, name });
    } catch (err) {
      setError(err.message || "Failed to send invite");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal modal-futuristic d-block" tabIndex="-1" role="dialog" aria-modal="true" ref={backdropRef}>
      <div className="modal-dialog modal-dialog-centered" role="document" ref={dialogRef}>
        <form className="modal-content" onSubmit={handleSubmit} noValidate>
          <div className="modal-header">
            <h5 className="modal-title">Invite a KAM</h5>
            <button type="button" className="btn-close" onClick={onClose} disabled={saving} aria-label="Close" />
          </div>
          <fieldset className="modal-body d-grid gap-3" disabled={saving}>
            {error ? <div className="alert alert-danger py-2 mb-0">{error}</div> : null}
            <div>
              <label className="form-label fw-semibold small" htmlFor="kam-invite-name">Full name</label>
              <input
                id="kam-invite-name"
                type="text"
                className="form-control"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Priya Sharma"
                autoFocus
              />
            </div>
            <div>
              <label className="form-label fw-semibold small" htmlFor="kam-invite-email">Email</label>
              <input
                id="kam-invite-email"
                type="email"
                className="form-control"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="kam@example.com"
              />
            </div>
            <ul className="kam-invite-notes list-unstyled mb-0">
              <li>
                <Icon name="mail_outline" />
                <span><strong>New email:</strong> they get an invite to set a password, then sign in at kam.connectiqo.com.</span>
              </li>
              <li>
                <Icon name="person_outline" />
                <span><strong>Existing account:</strong> it becomes a KAM straight away and signs in with its current password. No email is sent.</span>
              </li>
            </ul>
          </fieldset>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? <><span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />Sending…</> : "Send Invite"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function KamTeamSection({ kams, companies, loading, onInvite, onToggle, togglingId }) {
  const companyCount = useMemo(() => {
    const counts = {};
    companies.forEach((c) => {
      if (c.kamId) counts[c.kamId] = (counts[c.kamId] || 0) + 1;
    });
    return counts;
  }, [companies]);

  return (
    <div className="admin-card p-3 p-md-4 mb-4">
      <SectionHeader
        icon="support_agent"
        title="KAM team"
        subtitle="Key Account Managers review creator applications before their companies see them."
      >
        <button className="btn btn-primary btn-sm d-inline-flex align-items-center gap-1" onClick={onInvite}>
          <Icon name="person_add" className="fs-6" />
          Invite KAM
        </button>
      </SectionHeader>

      <div className="table-wrap">
        <table className="table table-hover align-middle kam-table kam-table--stack mb-0">
          <thead>
            <tr>
              <th>KAM</th>
              <th className="text-end">Companies</th>
              <th className="text-end">Pending reviews</th>
              <th>Status</th>
              <th>Added</th>
              <th className="text-end">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading && !kams.length ? (
              <LoadingRow colSpan={6} label="Loading KAM team…" />
            ) : kams.length ? (
              kams.map((kam) => (
                <tr key={kam.id}>
                  <td className="kam-cell--title">
                    <div className="d-flex align-items-center gap-2">
                      <Avatar text={kam.name || kam.email} />
                      <div className="kam-person">
                        <div className="kam-person__name">{kam.name}</div>
                        <div className="kam-person__sub">{kam.email}</div>
                      </div>
                    </div>
                  </td>
                  <td className="text-end tabular" data-label="Companies">{companyCount[kam.id] || 0}</td>
                  <td className="text-end tabular" data-label="Pending reviews"><PendingCount value={pendingFor(companies, kam.id)} /></td>
                  <td data-label="Status">
                    {kam.active ? <StatusPill tone="success">Active</StatusPill> : <StatusPill tone="muted">Inactive</StatusPill>}
                  </td>
                  <td className="text-muted small text-nowrap" data-label="Added">{formatDate(kam.created_at)}</td>
                  <td className="text-end kam-cell--action">
                    <button
                      className={`btn btn-sm ${kam.active ? "btn-outline-danger" : "btn-outline-success"}`}
                      onClick={() => onToggle(kam)}
                      disabled={togglingId === kam.id}
                    >
                      {kam.active ? "Deactivate" : "Activate"}
                    </button>
                  </td>
                </tr>
              ))
            ) : (
              <EmptyRow colSpan={6} icon="group_add">No KAMs yet. Invite one to start reviewing applications.</EmptyRow>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const FILTERS = [
  ["all", "All"],
  ["assigned", "With KAM"],
  ["unassigned", "No KAM"],
];

function ReviewFlow({ company }) {
  if (!company.kamId) {
    return <StatusPill tone="info" title="Applications go straight to the company">Direct</StatusPill>;
  }
  if (!company.kamActive) {
    return <StatusPill tone="warning" title="The KAM is inactive, so applications go straight to the company">KAM inactive</StatusPill>;
  }
  return <StatusPill tone="success" title="Applications wait for the KAM's review">KAM review</StatusPill>;
}

function CompaniesSection({ kams, companies, loading, onAssign, savingId }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const activeKams = useMemo(() => kams.filter((k) => k.active), [kams]);

  const counts = useMemo(
    () => ({
      all: companies.length,
      assigned: companies.filter((c) => c.kamId).length,
      unassigned: companies.filter((c) => !c.kamId).length,
    }),
    [companies]
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return companies.filter((c) => {
      if (filter === "assigned" && !c.kamId) return false;
      if (filter === "unassigned" && c.kamId) return false;
      if (!q) return true;
      return [c.companyName, c.kamName].some((v) => String(v || "").toLowerCase().includes(q));
    });
  }, [companies, query, filter]);

  return (
    <div className="admin-card p-3 p-md-4">
      <SectionHeader
        icon="business"
        title="Company assignments"
        subtitle="Each company has at most one KAM. Companies without an active KAM get applications straight away."
      />

      <div className="d-flex flex-wrap align-items-center gap-2 mb-3">
        <SearchBar
          className="flex-grow-1 kam-search"
          size="sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search companies or KAMs…"
          aria-label="Search companies"
        />
        <div className="kam-segmented" role="group" aria-label="Filter companies">
          {FILTERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`kam-segmented__item ${filter === key ? "is-active" : ""}`.trim()}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
              <span className="kam-segmented__count">{counts[key]}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="table-wrap">
        <table className="table table-hover align-middle kam-table kam-table--stack mb-0">
          <thead>
            <tr>
              <th>Company</th>
              <th>Review flow</th>
              <th className="text-end">Pending reviews</th>
              <th>Assigned</th>
              <th style={{ width: 240 }}>KAM</th>
            </tr>
          </thead>
          <tbody>
            {loading && !companies.length ? (
              <LoadingRow colSpan={5} label="Loading companies…" />
            ) : visible.length ? (
              visible.map((row) => (
                <tr key={row.companyId}>
                  <td className="kam-cell--title">
                    <div className="d-flex align-items-center gap-2">
                      <Avatar text={row.companyName} square />
                      <span className="kam-person__name">{row.companyName || "Unnamed company"}</span>
                    </div>
                  </td>
                  <td data-label="Review flow"><ReviewFlow company={row} /></td>
                  <td className="text-end tabular" data-label="Pending reviews"><PendingCount value={row.pendingReviewCount} /></td>
                  <td className="text-muted small text-nowrap" data-label="Assigned">{row.kamId ? formatDate(row.assignedAt) : "—"}</td>
                  <td className="kam-cell--action" data-label="KAM">
                    <select
                      className="form-select form-select-sm"
                      value={row.kamId || ""}
                      disabled={savingId === row.companyId}
                      onChange={(e) => onAssign(row.companyId, e.target.value || null)}
                      aria-label={`KAM for ${row.companyName}`}
                    >
                      <option value="">No KAM (direct)</option>
                      {row.kamId && !row.kamActive ? (
                        <option value={row.kamId} disabled>{row.kamName || "Unknown KAM"} (inactive)</option>
                      ) : null}
                      {activeKams.map((kam) => (
                        <option key={kam.id} value={kam.id}>{kam.name}</option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))
            ) : (
              <EmptyRow colSpan={5} icon="search_off">
                {companies.length ? "No companies match this search or filter." : "No companies yet."}
              </EmptyRow>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function KamPage() {
  const { config, environment } = useEnvironment();
  const { session } = useAuth();
  const { addToast } = useToast();
  const { addLog } = useAudit();

  const [kams, setKams] = useState([]);
  const [companies, setCompanies] = useState([]);
  const [loading, setLoading] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [confirmKam, setConfirmKam] = useState(null);
  const [togglingId, setTogglingId] = useState(null);
  const [savingId, setSavingId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const kamList = await listKamUsers(config);
      const companyList = await listCompanyAssignments(config, kamList);
      setKams(kamList);
      setCompanies(companyList);
    } catch (err) {
      addToast(err.message || "Failed to load KAM data", "error");
    } finally {
      setLoading(false);
    }
  }, [config, addToast]);

  useEffect(() => { load(); }, [load]);

  const stats = useMemo(() => {
    const reviewed = companies.filter((c) => c.kamId && c.kamActive).length;
    return {
      activeKams: kams.filter((k) => k.active).length,
      reviewed,
      direct: companies.length - reviewed,
      pending: companies.reduce((sum, c) => sum + c.pendingReviewCount, 0),
    };
  }, [kams, companies]);

  const handleInvite = async ({ email, name }) => {
    const created = await inviteKamUser(config, { email, name });
    addLog({ action: "CREATE", entity: "kam_users", environment, payload: created });
    addToast(
      created?.existing_account
        ? "Existing account added as KAM. They sign in at kam.connectiqo.com with their current password."
        : `Invite sent to ${email}`
    );
    setInviteOpen(false);
    await load();
  };

  const setActive = async (kam, active) => {
    setTogglingId(kam.id);
    try {
      const updated = await setKamUserActive(config, kam.id, active);
      addLog({ action: "UPDATE", entity: "kam_users", environment, payload: updated });
      addToast(
        active
          ? `${kam.name} activated`
          : `${kam.name} deactivated. Applications waiting for their review went to the companies.`
      );
      await load();
    } catch (err) {
      addToast(err.message || "Failed to update KAM", "error");
    } finally {
      setTogglingId(null);
    }
  };

  const handleToggle = (kam) => {
    if (togglingId) return;
    if (kam.active) setConfirmKam(kam);
    else setActive(kam, true);
  };

  const handleAssign = async (companyId, kamId) => {
    setSavingId(companyId);
    try {
      if (!kamId) {
        await unassignCompany(config, companyId);
        addLog({ action: "DELETE", entity: "kam_company_assignments", environment, payload: { companyId } });
        addToast("KAM removed. Applications now go straight to the company.");
      } else {
        const updated = await assignCompanyToKam(config, { companyId, kamId, assignedBy: session?.user?.id || null });
        addLog({ action: "UPDATE", entity: "kam_company_assignments", environment, payload: updated });
        addToast("Company assigned");
      }
      await load();
    } catch (err) {
      addToast(err.message || "Failed to update assignment", "error");
    } finally {
      setSavingId(null);
    }
  };

  const confirmPending = confirmKam ? pendingFor(companies, confirmKam.id) : 0;

  return (
    <div>
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3 kam-intro">
        <p className="text-muted small mb-0">Who reviews creator applications for each company, and what is waiting for review.</p>
        <button className="btn btn-outline-primary btn-sm d-inline-flex align-items-center gap-1" onClick={load} disabled={loading}>
          <Icon name="refresh" className={`fs-6 ${loading ? "kam-spin" : ""}`} />
          Refresh
        </button>
      </div>

      <div className="row g-3 mb-4">
        <StatCard label="Active KAMs" value={stats.activeKams} icon="support_agent" note={`${kams.length} in total`} />
        <StatCard label="Companies with review" value={stats.reviewed} icon="verified_user" tone="success" note={`of ${companies.length} companies`} />
        <StatCard label="Pending reviews" value={stats.pending} icon="pending_actions" tone="warning" note="Waiting for a KAM" />
        <StatCard label="Direct to company" value={stats.direct} icon="bolt" tone="info" note="No active KAM, so no review" />
      </div>

      <KamTeamSection
        kams={kams}
        companies={companies}
        loading={loading}
        onInvite={() => setInviteOpen(true)}
        onToggle={handleToggle}
        togglingId={togglingId}
      />
      <CompaniesSection kams={kams} companies={companies} loading={loading} onAssign={handleAssign} savingId={savingId} />

      <InviteKamModal open={inviteOpen} onClose={() => setInviteOpen(false)} onInvited={handleInvite} />
      <ConfirmModal
        open={Boolean(confirmKam)}
        title={`Deactivate ${confirmKam?.name || "KAM"}?`}
        body={
          confirmPending > 0
            ? `${confirmPending} application${confirmPending === 1 ? "" : "s"} waiting for their review will go straight to the companies, and they can no longer sign in to the KAM site.`
            : "Applications for their companies will go straight to the companies, and they can no longer sign in to the KAM site."
        }
        confirmText="Deactivate"
        onCancel={() => setConfirmKam(null)}
        onConfirm={async () => {
          const kam = confirmKam;
          setConfirmKam(null);
          await setActive(kam, false);
        }}
      />
    </div>
  );
}
