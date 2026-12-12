import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "../../app/providers/AuthProvider.jsx";
import { useEnvironment } from "../../app/providers/EnvironmentProvider.jsx";
import { useToast } from "../../app/providers/ToastProvider.jsx";
import { useAudit } from "../../app/providers/AuditProvider.jsx";
import { useModalAnimation } from "../../hooks/useModalAnimation.js";
import {
  assignCompanyToKam,
  inviteKamUser,
  listCompanyAssignments,
  listKamUsers,
  setKamUserActive,
  unassignCompany,
} from "../../services/kamApi.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
            <h5 className="modal-title">Invite KAM</h5>
            <button type="button" className="btn-close" onClick={onClose} disabled={saving} aria-label="Close" />
          </div>
          <fieldset className="modal-body d-grid gap-3" disabled={saving}>
            {error ? <div className="alert alert-danger py-2 mb-0">{error}</div> : null}
            <div>
              <label className="form-label fw-semibold small" style={{ color: "var(--admin-muted)" }}>Name</label>
              <input
                type="text"
                className="form-control"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Priya Sharma"
                autoFocus
              />
            </div>
            <div>
              <label className="form-label fw-semibold small" style={{ color: "var(--admin-muted)" }}>Email</label>
              <input
                type="email"
                className="form-control"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="kam@example.com"
              />
              <div className="form-text">
                New email: they get an email with a link to set a password and sign in at kam.connectiqo.com.
                Email that already has an account (a creator or company): that account becomes a KAM, and they
                sign in at kam.connectiqo.com with their current password. No email is sent.
              </div>
            </div>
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

function KamUsersSection() {
  const { config, environment } = useEnvironment();
  const { addToast } = useToast();
  const { addLog } = useAudit();

  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [togglingId, setTogglingId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(await listKamUsers(config));
    } catch (err) {
      addToast(err.message || "Failed to load KAM users", "error");
    } finally {
      setLoading(false);
    }
  }, [config, addToast]);

  useEffect(() => { load(); }, [load]);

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

  const toggleActive = async (row) => {
    if (togglingId) return;
    setTogglingId(row.id);
    try {
      const updated = await setKamUserActive(config, row.id, !row.active);
      addLog({ action: "UPDATE", entity: "kam_users", environment, payload: updated });
      addToast(
        row.active
          ? `${row.name} deactivated. Applications waiting for their review went to the companies.`
          : `${row.name} activated`
      );
      await load();
    } catch (err) {
      addToast(err.message || "Failed to update KAM user", "error");
    } finally {
      setTogglingId(null);
    }
  };

  return (
    <div className="admin-card p-3 p-md-4 mb-4">
      <div className="d-flex flex-wrap align-items-start justify-content-between gap-3 mb-3">
        <div>
          <h5 className="mb-1">KAM Users</h5>
          <div className="text-muted small">Key Account Managers who review creator applications before brands see them.</div>
        </div>
        <div className="d-flex gap-2">
          <button className="btn btn-outline-primary btn-sm" onClick={load} disabled={loading}>Refresh</button>
          <button className="btn btn-primary btn-sm" onClick={() => setInviteOpen(true)}>+ Invite KAM</button>
        </div>
      </div>

      {loading ? (
        <div className="d-flex align-items-center gap-2 text-muted py-3">
          <div className="spinner-border spinner-border-sm" role="status" />
          <span>Loading KAM users...</span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table table-sm table-hover align-middle">
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Status</th>
                <th>Invited</th>
                <th style={{ width: 140 }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="fw-semibold">{row.name}</td>
                  <td>{row.email}</td>
                  <td>
                    <span className={`badge ${row.active ? "bg-success" : "bg-secondary"}`}>
                      {row.active ? "Active" : "Inactive"}
                    </span>
                  </td>
                  <td className="text-muted small">{new Date(row.created_at).toLocaleDateString()}</td>
                  <td>
                    <button
                      className={`btn btn-sm btn-outline-${row.active ? "warning" : "success"}`}
                      onClick={() => toggleActive(row)}
                      disabled={togglingId === row.id}
                    >
                      {row.active ? "Deactivate" : "Activate"}
                    </button>
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr><td colSpan={5} className="text-muted text-center py-3">No KAM users yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <InviteKamModal open={inviteOpen} onClose={() => setInviteOpen(false)} onInvited={handleInvite} />
    </div>
  );
}

function CompanyAssignmentsSection() {
  const { config, environment } = useEnvironment();
  const { session } = useAuth();
  const { addToast } = useToast();
  const { addLog } = useAudit();

  const [rows, setRows] = useState([]);
  const [kamUsers, setKamUsers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [savingId, setSavingId] = useState(null);

  const activeKamUsers = useMemo(() => kamUsers.filter((k) => k.active), [kamUsers]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const kams = await listKamUsers(config);
      setRows(await listCompanyAssignments(config, kams));
      setKamUsers(kams);
    } catch (err) {
      addToast(err.message || "Failed to load company assignments", "error");
    } finally {
      setLoading(false);
    }
  }, [config, addToast]);

  useEffect(() => { load(); }, [load]);

  const handleAssign = async (companyId, kamId) => {
    setSavingId(companyId);
    try {
      if (!kamId) {
        await unassignCompany(config, companyId);
        addLog({ action: "DELETE", entity: "kam_company_assignments", environment, payload: { companyId } });
        addToast("Company unassigned");
      } else {
        const updated = await assignCompanyToKam(config, {
          companyId,
          kamId,
          assignedBy: session?.user?.id || null,
        });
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

  return (
    <div className="admin-card p-3 p-md-4">
      <div className="d-flex flex-wrap align-items-start justify-content-between gap-3 mb-3">
        <div>
          <h5 className="mb-1">Company Assignments</h5>
          <div className="text-muted small">
            Assign each company/brand to a KAM. A company has at most one KAM at a time. Companies without an
            active KAM get applications straight away, with no review.
          </div>
        </div>
        <button className="btn btn-outline-primary btn-sm" onClick={load} disabled={loading}>Refresh</button>
      </div>

      {loading ? (
        <div className="d-flex align-items-center gap-2 text-muted py-3">
          <div className="spinner-border spinner-border-sm" role="status" />
          <span>Loading companies...</span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table table-sm table-hover align-middle">
            <thead>
              <tr>
                <th>Company</th>
                <th>Assigned KAM</th>
                <th>Pending reviews</th>
                <th style={{ width: 240 }}>Reassign</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.companyId}>
                  <td className="fw-semibold">{row.companyName}</td>
                  <td>
                    {row.kamName || <span className="text-muted">Unassigned</span>}
                    {row.kamName && !row.kamActive ? (
                      <span className="badge bg-secondary ms-2" title="Applications go straight to the company">Inactive</span>
                    ) : null}
                  </td>
                  <td>
                    {row.pendingReviewCount > 0 ? (
                      <span className="badge bg-warning text-dark">{row.pendingReviewCount} pending</span>
                    ) : (
                      <span className="text-muted small">0</span>
                    )}
                  </td>
                  <td>
                    <select
                      className="form-select form-select-sm"
                      value={row.kamId || ""}
                      disabled={savingId === row.companyId}
                      onChange={(e) => handleAssign(row.companyId, e.target.value || null)}
                    >
                      <option value="">— Unassigned —</option>
                      {row.kamId && !row.kamActive ? (
                        <option value={row.kamId} disabled>{row.kamName || "Unknown KAM"} (inactive)</option>
                      ) : null}
                      {activeKamUsers.map((kam) => (
                        <option key={kam.id} value={kam.id}>{kam.name}</option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr><td colSpan={4} className="text-muted text-center py-3">No companies found.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function KamPage() {
  return (
    <div>
      <KamUsersSection />
      <CompanyAssignmentsSection />
    </div>
  );
}
