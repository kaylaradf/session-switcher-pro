import { SESSION_COLORS } from "./constants.js";
import { extractRootDomain, findMatchingSiteGroup, stripPort } from "./domain.js";
import { computeCookieFingerprint, computeSessionHealth } from "./sessionHealth.js";
import type {
  CookieRecord,
  LegacySessionV1,
  OriginStorageSnapshot,
  ScopeMode,
  SessionMeta,
  SessionPayload,
  SessionStats,
  SiteGroup
} from "./types.js";

export function computeSessionStats(
  payload: SessionPayload,
  fallbackDomains: string[] = []
): SessionStats {
  const domainsSet = new Set<string>(fallbackDomains);
  let partitionedCookies = 0;
  let httpOnlyCookies = 0;
  let hostPrefixedCookies = 0;

  for (const cookie of payload.cookies) {
    if (cookie.domain) {
      domainsSet.add(stripPort(cookie.domain.replace(/^\.+/, "").toLowerCase()));
    }
    if (cookie.partitionKey?.topLevelSite) partitionedCookies++;
    if (cookie.httpOnly) httpOnlyCookies++;
    if (cookie.name.startsWith("__Host-") || cookie.name.startsWith("__Secure-")) {
      hostPrefixedCookies++;
    }
  }

  let localStorageKeys = 0;
  let sessionStorageKeys = 0;
  let idbDatabases = 0;
  let idbRecords = 0;
  const origins = Object.keys(payload.originsStorage);

  for (const origin of origins) {
    const snap = payload.originsStorage[origin];
    if (!snap) continue;
    localStorageKeys += Object.keys(snap.localStorage || {}).length;
    sessionStorageKeys += Object.keys(snap.sessionStorage || {}).length;
    const dbs = snap.indexedDB || [];
    idbDatabases += dbs.length;
    for (const db of dbs) {
      for (const store of db.stores || []) {
        idbRecords += (store.records || []).length;
      }
    }
  }

  return {
    cookies: payload.cookies.length,
    partitionedCookies,
    httpOnlyCookies,
    hostPrefixedCookies,
    localStorageKeys,
    sessionStorageKeys,
    idbDatabases,
    idbRecords,
    origins,
    domains: Array.from(domainsSet)
  };
}

export function migrateLegacySessionEntry(
  legacy: LegacySessionV1,
  index: number,
  siteGroups: SiteGroup[],
  siteScopes: Record<string, ScopeMode>
): { meta: SessionMeta; payload: SessionPayload } {
  const domain = (legacy.domain || "unknown").toLowerCase().trim();
  const rootDomain = extractRootDomain(domain);
  const matchingGroup = findMatchingSiteGroup(domain, siteGroups);
  const override = siteScopes[domain] || siteScopes[rootDomain];

  let scopeMode: ScopeMode = "root";
  let siteKey = rootDomain || domain;
  let domains = [rootDomain || domain];

  if (override === "exact") {
    scopeMode = "exact";
    siteKey = `exact:${domain}`;
    domains = [domain];
  } else if (override !== "root" && matchingGroup) {
    scopeMode = "group";
    siteKey = `group:${matchingGroup.id}`;
    domains = [...matchingGroup.domains];
  }

  const normalizedCookies: CookieRecord[] = (legacy.cookies || []).map((c) => ({
    ...c,
    hostOnly: typeof c.hostOnly === "boolean" ? c.hostOnly : !c.domain?.startsWith(".")
  }));

  const isLocal = domain.startsWith("localhost") || domain.startsWith("127.");
  const origin = `${isLocal ? "http" : "https"}://${domain}`;
  const originsStorage: Record<string, OriginStorageSnapshot> = {};
  const ls = legacy.localStorage || {};
  const ss = legacy.sessionStorage || {};

  if (Object.keys(ls).length > 0 || Object.keys(ss).length > 0) {
    originsStorage[origin] = {
      origin,
      localStorage: { ...ls },
      sessionStorage: { ...ss },
      indexedDB: [],
      skippedIdbDatabases: [],
      warnings: []
    };
  }

  const now = Date.now();
  const payload: SessionPayload = {
    cookies: normalizedCookies,
    originsStorage,
    capturedAt: legacy.lastUsed || legacy.createdAt || now
  };

  const meta: SessionMeta = {
    id: legacy.id || crypto.randomUUID(),
    siteKey,
    scopeMode,
    domains,
    name: (legacy.name || "Unnamed Session").trim() || "Unnamed Session",
    color: SESSION_COLORS[index % SESSION_COLORS.length],
    order: typeof legacy.order === "number" ? legacy.order : index + 1,
    createdAt: legacy.createdAt || now,
    lastUsed: legacy.lastUsed || legacy.createdAt || now,
    lastSyncedAt: legacy.lastUsed || legacy.createdAt || now,
    landingUrl: origin + "/",
    stats: computeSessionStats(payload, domains),
    health: computeSessionHealth(payload.cookies, payload.originsStorage),
    cookieFingerprint: computeCookieFingerprint(payload.cookies),
    schemaVersion: 2
  };

  return { meta, payload };
}

export function migrateLegacySessions(
  legacySessions: LegacySessionV1[],
  legacyActiveSessions: Record<string, string>,
  siteGroups: SiteGroup[],
  siteScopes: Record<string, ScopeMode>
): {
  metas: SessionMeta[];
  payloads: Record<string, SessionPayload>;
  activeSessions: Record<string, string>;
} {
  const metas: SessionMeta[] = [];
  const payloads: Record<string, SessionPayload> = {};
  const activeSessions: Record<string, string> = {};
  const oldIdToNewSiteKey = new Map<string, string>();

  legacySessions.forEach((legacy, idx) => {
    if (!legacy || !legacy.domain) return;
    const { meta, payload } = migrateLegacySessionEntry(
      legacy,
      idx,
      siteGroups,
      siteScopes
    );
    metas.push(meta);
    payloads[meta.id] = payload;
    oldIdToNewSiteKey.set(meta.id, meta.siteKey);
  });

  for (const [, sessionId] of Object.entries(legacyActiveSessions || {})) {
    const siteKey = oldIdToNewSiteKey.get(sessionId);
    if (siteKey) {
      activeSessions[siteKey] = sessionId;
    }
  }

  return { metas, payloads, activeSessions };
}
