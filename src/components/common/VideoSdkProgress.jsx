const ofTotal = (loaded, total) =>
  total !== null && total > loaded ? `${loaded.toLocaleString()} of ${total.toLocaleString()}` : loaded.toLocaleString();

/** Says that a VideoSDK list is still filling in, or that part of it could not be loaded. */
export function VideoSdkProgress({ loading, warning, loaded, total }) {
  if (loading && loaded) {
    return (
      <div className="d-flex align-items-center gap-2 text-muted small mb-2" role="status">
        <span className="spinner-border spinner-border-sm" aria-hidden="true" />
        <span>Loading… {ofTotal(loaded, total)} loaded so far.</span>
      </div>
    );
  }
  if (!loading && warning) {
    return (
      <div className="alert alert-warning py-2 small">
        Showing {ofTotal(loaded, total)}. Could not load everything: {warning}. Press Refresh to try again.
      </div>
    );
  }
  return null;
}
