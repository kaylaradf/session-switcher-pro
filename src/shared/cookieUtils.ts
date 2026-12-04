import { isDomainMatch, stripPort } from "./domain.js";
import type { CookieRecord, PartitionCapabilities } from "./types.js";

export function getCookieIdentityKey(cookie: CookieRecord): string {
  const storeId = cookie.storeId || "0";
  const topLevelSite = cookie.partitionKey?.topLevelSite || "";
  const crossSite =
    typeof cookie.partitionKey?.hasCrossSiteAncestor === "boolean"
      ? String(cookie.partitionKey.hasCrossSiteAncestor)
      : "";
  return `${storeId}|${topLevelSite}|${crossSite}|${cookie.domain}|${cookie.path || "/"}|${cookie.name}`;
}

export function deduplicateCookies(cookies: CookieRecord[]): CookieRecord[] {
  const map = new Map<string, CookieRecord>();
  for (const cookie of cookies) {
    if (!cookie || !cookie.name) continue;
    map.set(getCookieIdentityKey(cookie), cookie);
  }
  return Array.from(map.values());
}

export function cookieMatchesScope(
  cookie: CookieRecord,
  matchedDomains: string[],
  exactOnly = false
): boolean {
  if (!cookie || !cookie.domain) return false;

  for (const target of matchedDomains) {
    if (isDomainMatch(cookie.domain, target, exactOnly)) {
      return true;
    }
    if (cookie.partitionKey?.topLevelSite) {
      try {
        const topHost = new URL(cookie.partitionKey.topLevelSite).hostname;
        if (isDomainMatch(topHost, target, exactOnly)) {
          return true;
        }
      } catch {
        // Ignore malformed partitionKey topLevelSite
      }
    }
  }
  return false;
}

export function buildCookieUrl(cookie: CookieRecord, fallbackDomain?: string): string {
  const requiresHttps =
    Boolean(cookie.secure) ||
    cookie.name.startsWith("__Host-") ||
    cookie.name.startsWith("__Secure-") ||
    cookie.sameSite === "no_restriction";

  const protocol = requiresHttps ? "https" : "http";
  let host = (cookie.domain || fallbackDomain || "").trim().replace(/^\.+/, "");
  host = stripPort(host);
  if (!host) {
    throw new Error(`Invalid domain for cookie ${cookie.name}`);
  }
  const path = cookie.name.startsWith("__Host-") ? "/" : cookie.path || "/";
  return `${protocol}://${host}${path.startsWith("/") ? path : `/${path}`}`;
}

export interface PreparedCookieResult {
  details: chrome.cookies.SetDetails | null;
  skippedExpired?: boolean;
  reason?: string;
}

export function prepareCookieForSet(
  cookie: CookieRecord,
  targetStoreId: string,
  capabilities: PartitionCapabilities,
  fallbackDomain?: string,
  nowEpochSeconds = Date.now() / 1000
): PreparedCookieResult {
  if (!cookie || !cookie.name) {
    return { details: null, reason: "Invalid cookie record" };
  }

  if (
    !cookie.session &&
    typeof cookie.expirationDate === "number" &&
    cookie.expirationDate <= nowEpochSeconds
  ) {
    return { details: null, skippedExpired: true, reason: "Expired persistent cookie" };
  }

  const isHostPrefix = cookie.name.startsWith("__Host-");
  const isSecurePrefix = cookie.name.startsWith("__Secure-");
  const isSameSiteNone = cookie.sameSite === "no_restriction";

  const url = buildCookieUrl(cookie, fallbackDomain);
  const secure = Boolean(cookie.secure || isHostPrefix || isSecurePrefix || isSameSiteNone);
  const path = isHostPrefix ? "/" : cookie.path || "/";

  const details: chrome.cookies.SetDetails = {
    url,
    name: cookie.name,
    value: cookie.value ?? "",
    path,
    secure,
    httpOnly: Boolean(cookie.httpOnly),
    storeId: targetStoreId
  };

  // __Host- cookies MUST omit domain (always host-only)
  const isHostOnly =
    typeof cookie.hostOnly === "boolean"
      ? cookie.hostOnly
      : !cookie.domain.startsWith(".");

  if (!isHostPrefix && !isHostOnly && cookie.domain) {
    details.domain = cookie.domain.startsWith(".") ? cookie.domain : `.${cookie.domain}`;
  }

  if (!cookie.session && typeof cookie.expirationDate === "number") {
    details.expirationDate = cookie.expirationDate;
  }

  if (cookie.sameSite && cookie.sameSite !== "unspecified") {
    details.sameSite = cookie.sameSite as chrome.cookies.SameSiteStatus;
  }

  if (capabilities.supportsPartitionKey && cookie.partitionKey?.topLevelSite) {
    const pk: chrome.cookies.CookiePartitionKey = {
      topLevelSite: cookie.partitionKey.topLevelSite
    };
    if (
      capabilities.supportsHasCrossSiteAncestor &&
      typeof cookie.partitionKey.hasCrossSiteAncestor === "boolean"
    ) {
      pk.hasCrossSiteAncestor = cookie.partitionKey.hasCrossSiteAncestor;
    }
    details.partitionKey = pk;
  }

  return { details };
}

export function prepareCookieForRemove(
  cookie: CookieRecord,
  targetStoreId: string,
  capabilities: PartitionCapabilities,
  fallbackDomain?: string
): chrome.cookies.CookieDetails {
  const details: chrome.cookies.CookieDetails = {
    url: buildCookieUrl(cookie, fallbackDomain),
    name: cookie.name,
    storeId: targetStoreId
  };

  if (capabilities.supportsPartitionKey && cookie.partitionKey?.topLevelSite) {
    const pk: chrome.cookies.CookiePartitionKey = {
      topLevelSite: cookie.partitionKey.topLevelSite
    };
    if (
      capabilities.supportsHasCrossSiteAncestor &&
      typeof cookie.partitionKey.hasCrossSiteAncestor === "boolean"
    ) {
      pk.hasCrossSiteAncestor = cookie.partitionKey.hasCrossSiteAncestor;
    }
    details.partitionKey = pk;
  }

  return details;
}
