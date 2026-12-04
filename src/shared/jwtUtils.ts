import type { CookieRecord, DecodedJwtInfo, OriginStorageSnapshot } from "./types.js";

function decodeBase64UrlToUtf8(segment: string): string | null {
  try {
    let base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
    const pad = base64.length % 4;
    if (pad === 2) base64 += "==";
    else if (pad === 3) base64 += "=";
    else if (pad === 1) return null;

    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

export function isJwtLike(value: string): boolean {
  if (!value || typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed.startsWith("eyJ")) return false;
  const parts = trimmed.split(".");
  if (parts.length !== 3) return false;
  const b64UrlRe = /^[A-Za-z0-9_-]+$/;
  return b64UrlRe.test(parts[0]) && b64UrlRe.test(parts[1]) && parts[2].length > 0;
}

export function decodeJwt(
  token: string,
  source: string,
  key: string,
  nowEpochSeconds = Date.now() / 1000
): DecodedJwtInfo | null {
  const trimmed = token.trim();
  if (!isJwtLike(trimmed)) return null;
  const parts = trimmed.split(".");
  const headerJson = decodeBase64UrlToUtf8(parts[0]);
  const payloadJson = decodeBase64UrlToUtf8(parts[1]);
  if (!headerJson || !payloadJson) return null;

  try {
    const header = JSON.parse(headerJson) as Record<string, unknown>;
    const payload = JSON.parse(payloadJson) as Record<string, unknown>;
    if (!header || typeof header !== "object" || !payload || typeof payload !== "object") {
      return null;
    }

    const exp = typeof payload.exp === "number" ? payload.exp : undefined;
    const iat = typeof payload.iat === "number" ? payload.iat : undefined;
    const sub = typeof payload.sub === "string" ? payload.sub : undefined;
    const email = typeof payload.email === "string" ? payload.email : undefined;
    const nameCandidate =
      payload.name || payload.preferred_username || payload.given_name || payload.username;
    const name = typeof nameCandidate === "string" ? nameCandidate : undefined;

    return {
      source,
      key,
      header,
      payload,
      exp,
      iat,
      sub,
      email,
      name,
      isExpired: typeof exp === "number" ? exp <= nowEpochSeconds : false
    };
  } catch {
    return null;
  }
}

function tryExtractNestedTokens(
  rawValue: string,
  source: string,
  key: string,
  nowEpochSeconds: number
): DecodedJwtInfo[] {
  const direct = decodeJwt(rawValue, source, key, nowEpochSeconds);
  if (direct) return [direct];

  const trimmed = rawValue.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return [];
  }

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const out: DecodedJwtInfo[] = [];
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [subKey, val] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof val === "string") {
          const decoded = decodeJwt(val, source, `${key}.${subKey}`, nowEpochSeconds);
          if (decoded) out.push(decoded);
        } else if (val && typeof val === "object" && !Array.isArray(val)) {
          for (const [k2, v2] of Object.entries(val as Record<string, unknown>)) {
            if (typeof v2 === "string") {
              const decoded = decodeJwt(
                v2,
                source,
                `${key}.${subKey}.${k2}`,
                nowEpochSeconds
              );
              if (decoded) out.push(decoded);
            }
          }
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function extractJwtsFromSession(
  cookies: CookieRecord[],
  originsStorage: Record<string, OriginStorageSnapshot>,
  nowEpochSeconds = Date.now() / 1000
): DecodedJwtInfo[] {
  const results: DecodedJwtInfo[] = [];
  const seen = new Set<string>();

  const pushUnique = (info: DecodedJwtInfo) => {
    const sig = `${info.source}|${info.key}|${info.sub || ""}|${info.email || ""}|${info.exp || ""}`;
    if (!seen.has(sig)) {
      seen.add(sig);
      results.push(info);
    }
  };

  for (const cookie of cookies || []) {
    if (!cookie.value) continue;
    let decodedVal = cookie.value;
    try {
      decodedVal = decodeURIComponent(cookie.value);
    } catch {
      // keep raw
    }
    const info = decodeJwt(decodedVal, `cookie (${cookie.domain})`, cookie.name, nowEpochSeconds);
    if (info) pushUnique(info);
  }

  for (const [origin, snap] of Object.entries(originsStorage || {})) {
    for (const [k, v] of Object.entries(snap.localStorage || {})) {
      for (const info of tryExtractNestedTokens(v, `localStorage (${origin})`, k, nowEpochSeconds)) {
        pushUnique(info);
      }
    }
    for (const [k, v] of Object.entries(snap.sessionStorage || {})) {
      for (const info of tryExtractNestedTokens(v, `sessionStorage (${origin})`, k, nowEpochSeconds)) {
        pushUnique(info);
      }
    }
  }

  return results;
}

export function extractJwtsFromKeyValues(
  cookies: CookieRecord[],
  localStorageMap: Record<string, string>,
  originLabel = "active tab",
  nowEpochSeconds = Date.now() / 1000
): DecodedJwtInfo[] {
  return extractJwtsFromSession(
    cookies,
    {
      [originLabel]: {
        origin: originLabel,
        localStorage: localStorageMap,
        sessionStorage: {},
        indexedDB: [],
        skippedIdbDatabases: [],
        warnings: []
      }
    },
    nowEpochSeconds
  );
}

export function suggestAccountLabel(
  jwts: DecodedJwtInfo[],
  pageTitle?: string,
  rootDomain?: string
): string {
  for (const jwt of jwts) {
    if (jwt.email) return jwt.email;
  }
  for (const jwt of jwts) {
    if (jwt.name) return jwt.name;
  }

  if (pageTitle) {
    const clean = pageTitle
      .replace(/\s*[-|•—]\s*(Muse|Meta|Facebook|Instagram|Dashboard|Home|App|Login).*$/i, "")
      .trim();
    const rootBase = rootDomain ? rootDomain.split(".")[0].toLowerCase() : "";
    const lowerClean = clean.toLowerCase();
    if (
      clean &&
      clean.length >= 2 &&
      clean.length <= 36 &&
      !/\b(home|login|log in|sign in|welcome|loading|untitled)\b/i.test(clean) &&
      (!rootDomain || !lowerClean.includes(rootDomain.toLowerCase())) &&
      (!rootBase || lowerClean !== rootBase)
    ) {
      return clean;
    }
  }

  return "";
}
