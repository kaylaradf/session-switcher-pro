import { stripPort } from "../shared/domain.js";
import type { CookieRecord } from "../shared/types.js";

export function collectTargetOrigins(
  openTabOrigins: string[],
  savedOrigins: string[],
  cookies: CookieRecord[],
  matchedDomains: string[]
): string[] {
  const origins = new Set<string>();

  const addOrigin = (candidate: string) => {
    try {
      const u = new URL(candidate);
      if (u.protocol === "http:" || u.protocol === "https:") {
        origins.add(u.origin);
      }
    } catch {
      // ignore invalid
    }
  };

  for (const o of openTabOrigins) addOrigin(o);
  for (const o of savedOrigins) addOrigin(o);

  for (const cookie of cookies) {
    if (cookie.domain) {
      const host = stripPort(cookie.domain.replace(/^\.+/, "").toLowerCase());
      if (host) {
        addOrigin(`https://${host}`);
        if (!host.startsWith("localhost") && !/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
          addOrigin(`http://${host}`);
        }
      }
    }
    if (cookie.partitionKey?.topLevelSite) {
      addOrigin(cookie.partitionKey.topLevelSite);
    }
  }

  for (const domain of matchedDomains) {
    const clean = domain.trim().toLowerCase().replace(/^\.+/, "");
    if (!clean) continue;
    const isLocal = clean.startsWith("localhost") || clean.startsWith("127.");
    if (isLocal) {
      addOrigin(`http://${clean}`);
      addOrigin(`https://${clean}`);
    } else {
      addOrigin(`https://${clean}`);
      addOrigin(`https://www.${clean}`);
    }
  }

  return Array.from(origins);
}

export class BrowsingDataCleaner {
  async clearOriginsBrowsingData(
    origins: string[],
    isIncognito: boolean,
    includeCachesAndSW: boolean
  ): Promise<{ clearedCount: number; warnings: string[] }> {
    // CRITICAL SAFETY RULE: chrome.browsingData operates ONLY on regular profile storage.
    // Never invoke it from an incognito switch (incognito cleanup is performed inside the tab by RestoreGate).
    if (isIncognito) {
      return { clearedCount: 0, warnings: [] };
    }

    const validOrigins = Array.from(
      new Set(
        origins.filter((o) => {
          try {
            const u = new URL(o);
            return u.protocol === "http:" || u.protocol === "https:";
          } catch {
            return false;
          }
        })
      )
    );

    if (validOrigins.length === 0) {
      return { clearedCount: 0, warnings: [] };
    }

    const warnings: string[] = [];
    // NOTE: Never pass `cookies: true` here — CookieManager clears cookies with exact domain & CHIPS control.
    const dataToRemove: chrome.browsingData.DataTypeSet = {
      localStorage: true,
      indexedDB: true,
      fileSystems: true
    };
    if (includeCachesAndSW) {
      dataToRemove.cacheStorage = true;
      dataToRemove.serviceWorkers = true;
    }

    try {
      await chrome.browsingData.remove({ origins: validOrigins }, dataToRemove);
    } catch (err) {
      warnings.push(
        `browsingData.remove failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (includeCachesAndSW) {
      try {
        await chrome.browsingData.remove({ origins: validOrigins }, { cache: true });
      } catch {
        // Some Chromium builds don't support origin-scoped HTTP cache removal; ignore gracefully
      }
    }

    return { clearedCount: validOrigins.length, warnings };
  }
}
