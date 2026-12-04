import type { ScopeMode, SiteContext, SiteGroup } from "./types.js";

const MULTI_PART_PUBLIC_SUFFIXES = new Set<string>([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "net.uk",
  "co.id", "or.id", "ac.id", "go.id", "web.id", "my.id", "biz.id", "sch.id",
  "com.au", "net.au", "org.au", "edu.au", "gov.au",
  "co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp",
  "com.sg", "edu.sg", "org.sg",
  "com.my", "net.my", "org.my",
  "com.br", "net.br", "org.br",
  "com.cn", "net.cn", "org.cn", "gov.cn",
  "com.tw", "org.tw", "net.tw",
  "com.hk", "org.hk", "net.hk",
  "co.kr", "or.kr", "ne.kr",
  "co.in", "net.in", "org.in", "firm.in",
  "co.nz", "net.nz", "org.nz",
  "co.za", "org.za", "net.za",
  "com.mx", "org.mx",
  "com.tr", "org.tr",
  "com.vn", "net.vn", "org.vn",
  "com.ph", "org.ph",
  "com.ar", "org.ar",
  "com.ua", "co.il", "org.il",
  "eu.org",
  "github.io", "gitlab.io", "pages.dev", "vercel.app", "netlify.app",
  "web.app", "firebaseapp.com", "herokuapp.com", "appspot.com",
  "workers.dev", "onrender.com", "fly.dev", "replit.app"
]);

export function stripPort(host: string): string {
  const trimmed = host.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const endBracket = trimmed.indexOf("]");
    if (endBracket !== -1) {
      return trimmed.slice(0, endBracket + 1);
    }
    return trimmed;
  }
  const colonIdx = trimmed.indexOf(":");
  return colonIdx === -1 ? trimmed : trimmed.slice(0, colonIdx);
}

export function isIpAddress(hostname: string): boolean {
  const bare = stripPort(hostname);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare)) {
    return bare.split(".").every((part) => {
      const n = Number(part);
      return n >= 0 && n <= 255;
    });
  }
  return bare.startsWith("[") && bare.endsWith("]") || bare.includes(":");
}

export function isLocalhost(hostname: string): boolean {
  const bare = stripPort(hostname);
  return (
    bare === "localhost" ||
    bare.endsWith(".localhost") ||
    bare.startsWith("127.") ||
    bare === "[::1]" ||
    bare === "::1"
  );
}

export function normalizeDomainInput(input: string): string {
  let cleaned = input.trim().toLowerCase();
  cleaned = cleaned.replace(/^https?:\/\//, "");
  cleaned = cleaned.split("/")[0] || "";
  cleaned = cleaned.replace(/^\*+\./, "");
  cleaned = cleaned.replace(/^\.+/, "");
  cleaned = cleaned.replace(/\.+$/, "");
  return cleaned;
}

export function extractRootDomain(hostnameOrHost: string): string {
  const lower = hostnameOrHost.trim().toLowerCase().replace(/^\.+/, "");
  const bare = stripPort(lower);

  if (!bare) return "";
  if (isIpAddress(bare) || bare === "localhost" || bare === "127.0.0.1") {
    return lower;
  }
  if (bare.endsWith(".localhost")) {
    return lower;
  }

  const parts = bare.split(".").filter(Boolean);
  if (parts.length <= 2) {
    return bare;
  }

  const lastTwo = parts.slice(-2).join(".");
  if (MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }

  return lastTwo;
}

export function isDomainMatch(
  candidateHost: string,
  targetDomain: string,
  exactOnly = false
): boolean {
  const rawCandidate = candidateHost.trim().replace(/^\.+/, "").toLowerCase();
  const rawTarget = targetDomain.trim().replace(/^\.+/, "").toLowerCase();
  if (!rawCandidate || !rawTarget) return false;

  const candidateHasPort = !rawCandidate.startsWith("[")
    ? rawCandidate.includes(":")
    : rawCandidate.includes("]:");
  const targetHasPort = !rawTarget.startsWith("[")
    ? rawTarget.includes(":")
    : rawTarget.includes("]:");

  const c = candidateHasPort && targetHasPort ? rawCandidate : stripPort(rawCandidate);
  const t = candidateHasPort && targetHasPort ? rawTarget : stripPort(rawTarget);

  if (exactOnly) {
    return c === t;
  }

  return c === t || c.endsWith(`.${t}`);
}

export function findMatchingSiteGroup(
  hostnameOrRoot: string,
  siteGroups: SiteGroup[]
): SiteGroup | null {
  const bare = stripPort(hostnameOrRoot);
  const root = extractRootDomain(bare);

  for (const group of siteGroups) {
    if (!group.enabled) continue;
    for (const domain of group.domains) {
      const normalized = normalizeDomainInput(domain);
      if (!normalized) continue;
      if (isDomainMatch(bare, normalized, false) || isDomainMatch(root, normalized, false)) {
        return group;
      }
    }
  }
  return null;
}

export function resolveSiteContext(
  url: string,
  siteGroups: SiteGroup[],
  siteScopes: Record<string, ScopeMode>
): SiteContext {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        supported: false,
        url,
        origin: "",
        hostname: "",
        rootDomain: "",
        siteKey: "",
        scopeMode: "root",
        activeGroup: null,
        matchedDomains: []
      };
    }

    const hostnameNoPort = parsed.hostname.toLowerCase();
    const hostWithPort = parsed.host.toLowerCase();
    const exactHostKey = isLocalhost(hostnameNoPort) || isIpAddress(hostnameNoPort)
      ? hostWithPort
      : hostnameNoPort;

    const rootDomain = extractRootDomain(
      isLocalhost(hostnameNoPort) || isIpAddress(hostnameNoPort)
        ? hostWithPort
        : hostnameNoPort
    );

    const activeGroup = findMatchingSiteGroup(hostnameNoPort, siteGroups);
    const override: ScopeMode | undefined =
      siteScopes[exactHostKey] ||
      siteScopes[hostnameNoPort] ||
      siteScopes[rootDomain];

    let scopeMode: ScopeMode;
    let siteKey: string;
    let matchedDomains: string[];

    if (override === "exact") {
      scopeMode = "exact";
      siteKey = `exact:${exactHostKey}`;
      matchedDomains = [exactHostKey];
    } else if (override === "root") {
      scopeMode = "root";
      siteKey = rootDomain;
      matchedDomains = [rootDomain];
    } else if (activeGroup) {
      scopeMode = "group";
      siteKey = `group:${activeGroup.id}`;
      matchedDomains = Array.from(
        new Set(activeGroup.domains.map(normalizeDomainInput).filter(Boolean))
      );
    } else {
      scopeMode = "root";
      siteKey = rootDomain;
      matchedDomains = [rootDomain];
    }

    return {
      supported: true,
      url,
      origin: parsed.origin,
      hostname: exactHostKey,
      rootDomain,
      siteKey,
      scopeMode,
      activeGroup,
      matchedDomains
    };
  } catch {
    return {
      supported: false,
      url,
      origin: "",
      hostname: "",
      rootDomain: "",
      siteKey: "",
      scopeMode: "root",
      activeGroup: null,
      matchedDomains: []
    };
  }
}

export function buildMatchPatternsForDomains(
  domains: string[],
  exactOnly = false
): string[] {
  const patterns = new Set<string>();
  for (const raw of domains) {
    const bare = stripPort(normalizeDomainInput(raw));
    if (!bare) continue;
    patterns.add(`*://${bare}/*`);
    if (!exactOnly && !isIpAddress(bare) && bare !== "localhost") {
      patterns.add(`*://*.${bare}/*`);
    }
  }
  return Array.from(patterns);
}
