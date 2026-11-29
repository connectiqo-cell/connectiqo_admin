import { useCallback, useEffect, useRef, useState } from "react";

/**
 * A full VideoSDK list, filled in page by page. `list` is listVideoSdkRecordings or
 * listVideoSdkSessions. Nothing loads until `enabled`; after that only `reload` loads again.
 * Starting a new load, or leaving the page, cancels the one in progress.
 */
export function useVideoSdkList(list, config, { enabled = true } = {}) {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(""); // nothing could be loaded
  const [warning, setWarning] = useState(""); // only part could be loaded
  const controllerRef = useRef(null);

  const reload = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const cancelled = () => controller.signal.aborted;

    setLoading(true);
    setError("");
    setWarning("");
    try {
      const result = await list(config, {
        signal: controller.signal,
        onProgress: (part) => {
          if (cancelled()) return;
          // While refreshing, don't let a long list shrink to its first page and grow back.
          setRows((previous) => (part.rows.length >= previous.length ? part.rows : previous));
          setTotal(part.total);
        },
      });
      if (cancelled()) return;
      setRows((previous) => (result.complete || result.rows.length >= previous.length ? result.rows : previous));
      setTotal(result.total);
      if (!result.complete) setWarning(result.error || "some records are missing");
    } catch (err) {
      if (cancelled()) return;
      setRows([]);
      setTotal(null);
      setError(err.message || "Failed to load VideoSDK data");
    } finally {
      if (!cancelled()) setLoading(false);
    }
  }, [list, config]);

  useEffect(() => {
    if (enabled) reload();
  }, [enabled, reload]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const removeRow = useCallback((id) => {
    setRows((previous) => previous.filter((row) => row.id !== id));
    setTotal((previous) => (previous === null ? null : Math.max(0, previous - 1)));
  }, []);

  return { rows, total, loading, error, warning, reload, removeRow };
}
