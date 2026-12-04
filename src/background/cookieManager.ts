import {
  cookieMatchesScope,
  deduplicateCookies,
  prepareCookieForRemove,
  prepareCookieForSet
} from "../shared/cookieUtils.js";
import { isDomainMatch } from "../shared/domain.js";
import type {
  CookieRecord,
  PartitionCapabilities,
  ProtectedCookieRule
} from "../shared/types.js";

function toCookieRecord(raw: chrome.cookies.Cookie): CookieRecord {
  const rec: CookieRecord = {
    name: raw.name,
    value: raw.value,
    domain: raw.domain,
    path: raw.path,
    secure: raw.secure,
    httpOnly: raw.httpOnly,
    sameSite: raw.sameSite,
    session: raw.session,
    hostOnly: raw.hostOnly,
    storeId: raw.storeId
  };
  if (typeof raw.expirationDate === "number") {
    rec.expirationDate = raw.expirationDate;
  }
  if (raw.partitionKey && raw.partitionKey.topLevelSite) {
    rec.partitionKey = {
      topLevelSite: raw.partitionKey.topLevelSite
    };
    if (typeof raw.partitionKey.hasCrossSiteAncestor === "boolean") {
      rec.partitionKey.hasCrossSiteAncestor = raw.partitionKey.hasCrossSiteAncestor;
    }
  }
  return rec;
}

export class CookieManager {
  private cachedCapabilities: PartitionCapabilities | null = null;

  async probePartitionCapabilities(): Promise<PartitionCapabilities> {
    if (this.cachedCapabilities) {
      return this.cachedCapabilities;
    }

    let supportsPartitionKey = false;
    let supportsHasCrossSiteAncestor = false;

    try {
      await chrome.cookies.getAll({
        name: "__ss_probe_partition__",
        partitionKey: {}
      });
      supportsPartitionKey = true;
    } catch {
      supportsPartitionKey = false;
    }

    if (supportsPartitionKey) {
      try {
        await chrome.cookies.getAll({
          name: "__ss_probe_cross_site__",
          partitionKey: { hasCrossSiteAncestor: false } as chrome.cookies.CookiePartitionKey
        });
        supportsHasCrossSiteAncestor = true;
      } catch {
        supportsHasCrossSiteAncestor = false;
      }
    }

    this.cachedCapabilities = {
      supportsPartitionKey,
      supportsHasCrossSiteAncestor
    };
    return this.cachedCapabilities;
  }

  async resolveCookieStoreId(tabId: number, incognito = false): Promise<string> {
    try {
      const stores = await chrome.cookies.getAllCookieStores();
      for (const store of stores) {
        if (store.tabIds && store.tabIds.includes(tabId)) {
          return store.id;
        }
      }
    } catch {
      // Fallback below
    }
    return incognito ? "1" : "0";
  }

  async getAllCookiesInStore(storeId: string): Promise<CookieRecord[]> {
    const caps = await this.probePartitionCapabilities();
    const unpartitioned = await chrome.cookies.getAll({ storeId });
    let combined: CookieRecord[] = unpartitioned.map(toCookieRecord);

    if (caps.supportsPartitionKey) {
      try {
        const partitioned = await chrome.cookies.getAll({
          storeId,
          partitionKey: {}
        });
        combined = combined.concat(partitioned.map(toCookieRecord));
      } catch {
        // Fallback silently if partitioned query fails on older Chrome
      }
    }

    return deduplicateCookies(combined);
  }

  async getCookiesForScope(
    matchedDomains: string[],
    exactOnly: boolean,
    storeId: string
  ): Promise<CookieRecord[]> {
    const allCookies = await this.getAllCookiesInStore(storeId);
    return allCookies.filter((cookie) =>
      cookieMatchesScope(cookie, matchedDomains, exactOnly)
    );
  }

  isCookieProtected(cookie: CookieRecord, protectedRules: ProtectedCookieRule[]): boolean {
    if (!protectedRules || protectedRules.length === 0) return false;
    return protectedRules.some(
      (rule) =>
        rule.name === cookie.name &&
        (isDomainMatch(cookie.domain, rule.domain, false) ||
          isDomainMatch(rule.domain, cookie.domain, false))
    );
  }

  async clearCookiesForScope(
    matchedDomains: string[],
    exactOnly: boolean,
    storeId: string,
    protectedRules: ProtectedCookieRule[] = []
  ): Promise<{
    removed: number;
    protectedSkippedCount: number;
    clearedCookies: CookieRecord[];
    warnings: string[];
  }> {
    const caps = await this.probePartitionCapabilities();
    const warnings: string[] = [];
    const clearedMap = new Map<string, CookieRecord>();
    const protectedSkippedKeys = new Set<string>();
    let removed = 0;

    // Two-pass clear to ensure any partition or sibling cookie recreated mid-flight is wiped
    for (let pass = 0; pass < 2; pass++) {
      const scoped = await this.getCookiesForScope(matchedDomains, exactOnly, storeId);
      const toRemove: CookieRecord[] = [];
      for (const c of scoped) {
        const key = `${c.storeId || storeId}|${c.partitionKey?.topLevelSite || ""}|${c.domain}|${c.path}|${c.name}`;
        if (this.isCookieProtected(c, protectedRules)) {
          protectedSkippedKeys.add(key);
        } else {
          toRemove.push(c);
        }
      }
      if (toRemove.length === 0) break;

      await Promise.all(
        toRemove.map(async (cookie) => {
          clearedMap.set(
            `${cookie.storeId || storeId}|${cookie.partitionKey?.topLevelSite || ""}|${cookie.domain}|${cookie.path}|${cookie.name}`,
            cookie
          );
          try {
            const details = prepareCookieForRemove(cookie, storeId, caps);
            await chrome.cookies.remove(details);
            removed++;
          } catch (err) {
            if (pass === 1) {
              warnings.push(
                `Failed to remove cookie ${cookie.name} (${cookie.domain}): ${
                  err instanceof Error ? err.message : String(err)
                }`
              );
            }
          }
        })
      );
    }

    return {
      removed,
      protectedSkippedCount: protectedSkippedKeys.size,
      clearedCookies: Array.from(clearedMap.values()),
      warnings
    };
  }

  async restoreCookies(
    cookies: CookieRecord[],
    targetStoreId: string,
    fallbackDomain?: string
  ): Promise<{
    restored: number;
    skippedExpired: number;
    failed: number;
    warnings: string[];
  }> {
    if (!Array.isArray(cookies) || cookies.length === 0) {
      return { restored: 0, skippedExpired: 0, failed: 0, warnings: [] };
    }

    const caps = await this.probePartitionCapabilities();
    const uniqueCookies = deduplicateCookies(cookies);
    const nowEpoch = Date.now() / 1000;

    let restored = 0;
    let skippedExpired = 0;
    let failed = 0;
    const warnings: string[] = [];

    const batchSize = 25;
    for (let i = 0; i < uniqueCookies.length; i += batchSize) {
      const batch = uniqueCookies.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (cookie) => {
          const prepared = prepareCookieForSet(
            cookie,
            targetStoreId,
            caps,
            fallbackDomain,
            nowEpoch
          );
          if (!prepared.details) {
            if (prepared.skippedExpired) {
              skippedExpired++;
            } else {
              failed++;
              if (prepared.reason) {
                warnings.push(`${cookie.name}: ${prepared.reason}`);
              }
            }
            return;
          }

          try {
            await chrome.cookies.set(prepared.details);
            restored++;
          } catch (err) {
            failed++;
            warnings.push(
              `Cookie ${cookie.name} (${cookie.domain}): ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          }
        })
      );
    }

    return { restored, skippedExpired, failed, warnings };
  }
}
