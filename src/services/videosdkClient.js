import axios from "axios";

const TOKEN_TTL_MS = 10 * 60 * 1000;
const TOKEN_TIMEOUT_MS = 20000;
const VIDEOSDK_TIMEOUT_MS = 60000;

let cachedToken = null;
let cachedTokenAt = 0;
let cachedTokenKey = "";

function axiosErrorMessage(error, fallback) {
  if (error?.code === "ECONNABORTED" || /timeout/i.test(error?.message || "")) {
    return `${fallback}: request timed out — VideoSDK is slow or unreachable from this network`;
  }
  const status = error?.response?.status;
  const data = error?.response?.data;
  const apiMsg =
    (typeof data === "string" && data) ||
    data?.error ||
    data?.message ||
    data?.msg ||
    null;
  if (status && apiMsg) return `${fallback} (HTTP ${status}: ${apiMsg})`;
  if (status) return `${fallback} (HTTP ${status})`;
  if (error?.code === "ERR_NETWORK") {
    return `${fallback}: network error — check auth/token server is reachable from the browser`;
  }
  return error?.message || fallback;
}

/**
 * Prefer Supabase edge function (same as the mobile app).
 * Fall back to legacy VITE_AUTH_SERVER_URL /get-token if configured.
 */
async function getVideoToken(config) {
  const cacheKey = `${config?.supabaseUrl || ""}|${config?.authServerUrl || ""}`;
  if (
    cachedToken &&
    cachedTokenKey === cacheKey &&
    Date.now() - cachedTokenAt < TOKEN_TTL_MS
  ) {
    return cachedToken;
  }

  const errors = [];

  if (config?.supabaseUrl && config?.supabaseAnonKey) {
    try {
      const response = await axios.get(
        `${config.supabaseUrl}/functions/v1/get-videosdk-token`,
        {
          headers: {
            apikey: config.supabaseAnonKey,
            Authorization: `Bearer ${config.supabaseAnonKey}`,
          },
          timeout: TOKEN_TIMEOUT_MS,
        }
      );
      const token = response?.data?.token;
      if (token) {
        cachedToken = token;
        cachedTokenAt = Date.now();
        cachedTokenKey = cacheKey;
        return token;
      }
      errors.push("Supabase get-videosdk-token returned no token");
    } catch (error) {
      errors.push(axiosErrorMessage(error, "Supabase token endpoint failed"));
    }
  } else {
    errors.push("Supabase URL / anon key missing for selected environment");
  }

  if (config?.authServerUrl) {
    try {
      const tokenResponse = await axios.get(`${config.authServerUrl}/get-token`, {
        timeout: TOKEN_TIMEOUT_MS,
      });
      const token = tokenResponse?.data?.token;
      if (token) {
        cachedToken = token;
        cachedTokenAt = Date.now();
        cachedTokenKey = cacheKey;
        return token;
      }
      errors.push("Auth server did not return VideoSDK token");
    } catch (error) {
      errors.push(axiosErrorMessage(error, "Auth server /get-token failed"));
    }
  } else {
    errors.push("Auth server URL is not configured");
  }

  throw new Error(errors.join(" | "));
}

function authHeaders(token) {
  return { Authorization: token };
}

/** List shape only — strip file URLs; fetch full recording on Play. */
function normalizeSdkRecordingListItem(row) {
  if (!row || typeof row !== "object") return row;
  const status =
    row.status ||
    row.recordingStatus ||
    row.state ||
    row.file?.status ||
    (row.file?.fileUrl || row.fileUrl ? "completed" : row.file || row.end ? "processing" : "unknown");

  return {
    id: row.id,
    source: "sdk",
    status: String(status).toLowerCase(),
    roomId: row.roomId || row.room_id || row.meetingId || null,
    sessionId: row.sessionId || row.session_id || null,
    // Keep duration for the table; drop heavy file / URL payloads
    duration: row?.file?.meta?.duration ?? row?.duration ?? null,
  };
}

function normalizeSdkRecording(row) {
  if (!row || typeof row !== "object") return row;
  const status =
    row.status ||
    row.recordingStatus ||
    row.state ||
    row.file?.status ||
    (row.file?.fileUrl || row.fileUrl ? "completed" : row.file || row.end ? "processing" : "unknown");

  return {
    ...row,
    source: "sdk",
    status: String(status).toLowerCase(),
    roomId: row.roomId || row.room_id || row.meetingId || null,
  };
}

function extractRecordingList(payload) {
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.recordings)) return payload.recordings;
  if (Array.isArray(payload)) return payload;
  return [];
}

const LIST_PAGE_SIZE = 50;

const toCount = (value) => (Number.isFinite(value) ? value : null);

/** One page of a VideoSDK list, with the totals VideoSDK reports in `pageInfo`. */
async function fetchListPage(config, resource, { page, perPage, signal }) {
  try {
    const token = await getVideoToken(config);
    const response = await axios.get(`${config.videoSdkBaseUrl}/${resource}`, {
      headers: authHeaders(token),
      params: { page, perPage },
      timeout: VIDEOSDK_TIMEOUT_MS,
      signal,
    });
    const info = response?.data?.pageInfo;
    return {
      items: extractRecordingList(response?.data),
      total: toCount(info?.total),
      lastPage: toCount(info?.lastPage),
    };
  } catch (error) {
    if (error?.message?.includes(" | ")) throw error;
    throw new Error(axiosErrorMessage(error, `Failed to list VideoSDK ${resource}`));
  }
}

/**
 * Every record in a VideoSDK list, one page (one request) at a time because the list is slow.
 * `onProgress({ rows, total })` runs after each page but the last, so rows can be shown early.
 * If a later page fails, what was loaded is kept: { rows, total, complete: false, error }.
 * Only a failure on the first page throws.
 */
async function listAllPages(config, resource, normalize, { signal, onProgress } = {}) {
  const byId = new Map();
  let total = null;
  for (let page = 1; ; page += 1) {
    let result;
    try {
      result = await fetchListPage(config, resource, { page, perPage: LIST_PAGE_SIZE, signal });
    } catch (error) {
      if (page === 1) throw error;
      return { rows: [...byId.values()], total, complete: false, error: error.message };
    }

    const before = byId.size;
    // A record added meanwhile shifts the pages, so the same one can come back twice.
    result.items.forEach((item, index) => byId.set(item?.id ?? `${page}-${index}`, normalize(item)));
    total = result.total ?? total;
    const rows = [...byId.values()];
    if (signal?.aborted) return { rows, total, complete: false, error: null };

    const isLast =
      !result.items.length ||
      (result.lastPage !== null ? page >= result.lastPage : result.items.length < LIST_PAGE_SIZE);
    if (isLast) {
      // An empty page before the end means VideoSDK held some back.
      const complete = result.lastPage === null || page >= result.lastPage;
      return {
        rows,
        total: complete ? rows.length : total,
        complete,
        error: complete ? null : "VideoSDK sent an empty page",
      };
    }
    if (byId.size === before) {
      return { rows, total, complete: false, error: "VideoSDK sent the same records again" };
    }
    onProgress?.({ rows, total });
  }
}

export function listVideoSdkRecordings(config, options) {
  return listAllPages(config, "recordings", normalizeSdkRecordingListItem, options);
}

export function listVideoSdkSessions(config, options) {
  return listAllPages(config, "sessions", (row) => row, options);
}

/** How many records VideoSDK has, without downloading them. Null when it doesn't say. */
export async function countVideoSdk(config, resource) {
  const { total } = await fetchListPage(config, resource, { page: 1, perPage: 1 });
  return total;
}

export async function getVideoSdkRecording(config, recordingId) {
  try {
    const token = await getVideoToken(config);
    const response = await axios.get(
      `${config.videoSdkBaseUrl}/recordings/${recordingId}`,
      {
        headers: authHeaders(token),
        timeout: VIDEOSDK_TIMEOUT_MS,
      }
    );
    const raw = response?.data?.data ?? response?.data ?? null;
    return raw ? normalizeSdkRecording(raw) : null;
  } catch (error) {
    if (error?.message?.includes(" | ")) throw error;
    throw new Error(axiosErrorMessage(error, "Failed to load VideoSDK recording"));
  }
}

export async function deleteVideoSdkRecording(config, recordingId) {
  try {
    const token = await getVideoToken(config);
    await axios.delete(`${config.videoSdkBaseUrl}/recordings/${recordingId}`, {
      headers: authHeaders(token),
      timeout: VIDEOSDK_TIMEOUT_MS,
    });
  } catch (error) {
    if (error?.message?.includes(" | ")) throw error;
    throw new Error(axiosErrorMessage(error, "Failed to delete VideoSDK recording"));
  }
}
