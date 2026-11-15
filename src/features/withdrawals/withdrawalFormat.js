/** Wording and checks for the payout flow, kept apart from the page so they can be tested. */

export const STATUS = {
  pending: { label: "Waiting", tone: "warning" },
  processing: { label: "Being paid", tone: "info" },
  completed: { label: "Paid", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
};

export const PAYOUT_METHODS = [
  { key: "upi", label: "UPI" },
  { key: "imps", label: "IMPS" },
  { key: "neft", label: "NEFT" },
];

export function formatInr(value) {
  return `₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(Number(value) || 0)}`;
}

/** What the bank calls the payment reference: spaces removed, letters upper-case. */
export function normalizeUtr(value) {
  return String(value ?? "").replace(/\s+/g, "").toUpperCase();
}

/**
 * A warning when the reference doesn't look like the method's usual UTR, or null.
 * UPI and IMPS references are 12 digits; NEFT ones are usually 16 to 22 letters and digits.
 * Banks vary, so this only warns.
 */
export function utrWarning(method, value) {
  const utr = normalizeUtr(value);
  if (!utr) return null;
  if (method === "upi" || method === "imps") {
    return /^\d{12}$/.test(utr) ? null : `${method.toUpperCase()} references are usually 12 digits. Check it against your bank app.`;
  }
  return /^[A-Z0-9]{16,22}$/.test(utr) ? null : "NEFT references are usually 16 to 22 letters and digits. Check it against your bank app.";
}

/** Another paid request that already uses this reference, or null. Paying twice with one UTR is a mistake. */
export function findDuplicateUtr(rows, value, exceptId) {
  const utr = normalizeUtr(value);
  if (!utr) return null;
  return rows.find((row) => row.id !== exceptId && row.status === "completed" && normalizeUtr(row.payout_reference) === utr) || null;
}
