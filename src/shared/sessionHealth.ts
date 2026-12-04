import { extractJwtsFromSession } from "./jwtUtils.js";
import type {
  CookieRecord,
  OriginStorageSnapshot,
  SessionHealthStatus,
  SessionHealthSummary
} from "./types.js";

const ANALYTICS_COOKIE_PREFIXES = [
  "_ga",
  "_gid",
  "_gat",
  "_gcl",
  "_fbp",
  "_fbc",
  "_clck",
  "_clsk",
  "__cf_bm",
  "amplitude_",
  "mp_",
  "ajs_"
];

const AUTH_COOKIE_HINT_RE =
  /(^__Host-|^__Secure-|sess|sid|auth|token|jwt|login|user|c_user|^xs$|^fr$|^sb$|^datr$|account|refresh)/i;

function isEphemeralAnalyticsCookie(name: string): boolean {
  const lower = name.toLowerCase();
  return ANALYTICS_COOKIE_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function computeCookieFingerprint(cookies: CookieRecord[]): string {
  const relevant = (cookies || [])
    .filter((c) => c && c.name && !isEphemeralAnalyticsCookie(c.name))
    .map((c) => {
      const top = c.partitionKey?.topLevelSite || "";
      return `${c.domain}|${c.path || "/"}|${top}|${c.name}=${c.value}`;
    })
    .sort();

  // Deterministic 32-bit FNV-1a hash
  let hash = 0x811c9dc5;
  for (const item of relevant) {
    for (let i = 0; i < item.length; i++) {
      hash ^= item.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    hash ^= 0x0a;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function formatDurationShort(secondsRemaining: number): string {
  if (secondsRemaining <= 0) return "expired";
  const mins = Math.floor(secondsRemaining / 60);
  if (mins < 60) return `${Math.max(1, mins)}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 60) return `${days}d`;
  const months = Math.floor(days / 30);
  return `${months}mo`;
}

export function computeSessionHealth(
  cookies: CookieRecord[],
  originsStorage: Record<string, OriginStorageSnapshot>,
  nowEpochSeconds = Date.now() / 1000
): SessionHealthSummary {
  const jwts = extractJwtsFromSession(cookies, originsStorage, nowEpochSeconds);

  let expiredCount = 0;
  let earliestAuthExpiry: number | undefined;
  let hasSessionCookieOnly = false;

  const authCookies = (cookies || []).filter(
    (c) =>
      c &&
      c.name &&
      !isEphemeralAnalyticsCookie(c.name) &&
      (c.httpOnly || AUTH_COOKIE_HINT_RE.test(c.name))
  );
  const candidates = authCookies.length > 0 ? authCookies : (cookies || []).filter((c) => !isEphemeralAnalyticsCookie(c.name));

  for (const c of candidates) {
    if (c.session || typeof c.expirationDate !== "number") {
      hasSessionCookieOnly = true;
      continue;
    }
    if (c.expirationDate <= nowEpochSeconds) {
      expiredCount++;
    } else if (earliestAuthExpiry === undefined || c.expirationDate < earliestAuthExpiry) {
      earliestAuthExpiry = c.expirationDate;
    }
  }

  for (const jwt of jwts) {
    if (typeof jwt.exp === "number") {
      if (jwt.exp <= nowEpochSeconds) {
        expiredCount++;
      } else if (earliestAuthExpiry === undefined || jwt.exp < earliestAuthExpiry) {
        earliestAuthExpiry = jwt.exp;
      }
    }
  }

  let status: SessionHealthStatus = "unknown";
  let summary = "No expiry metadata";

  if (expiredCount > 0 && earliestAuthExpiry === undefined) {
    status = "expired";
    summary = `${expiredCount} auth token${expiredCount > 1 ? "s" : ""} expired`;
  } else if (earliestAuthExpiry !== undefined) {
    const remaining = earliestAuthExpiry - nowEpochSeconds;
    if (remaining <= 24 * 3600) {
      status = "expiring";
      summary = `Expires in ${formatDurationShort(remaining)}`;
    } else {
      status = "healthy";
      summary = `Valid ${formatDurationShort(remaining)}`;
    }
    if (expiredCount > 0) {
      status = "expiring";
      summary = `${expiredCount} expired · next ${formatDurationShort(remaining)}`;
    }
  } else if (hasSessionCookieOnly || candidates.length > 0) {
    status = "healthy";
    summary = "Active session cookies";
  }

  return {
    status,
    earliestAuthExpiry,
    expiredCount,
    jwtCount: jwts.length,
    summary
  };
}
