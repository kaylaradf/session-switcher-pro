import { MAX_BLOB_BYTES, SESSION_COLORS } from "../shared/constants.js";
import {
  exportCookiesAsHeaderString,
  exportCookiesAsJson,
  exportCookiesAsNetscape,
  exportCookiesAsPlaywright,
  parseImportedCookies
} from "../shared/cookieFormats.js";
import { decryptExportPayload, encryptExportPayload } from "../shared/cryptoExport.js";
import {
  buildMatchPatternsForDomains,
  isDomainMatch,
  normalizeDomainInput,
  resolveSiteContext
} from "../shared/domain.js";
import {
  extractJwtsFromKeyValues,
  extractJwtsFromSession,
  suggestAccountLabel
} from "../shared/jwtUtils.js";
import { computeSessionStats, migrateLegacySessionEntry } from "../shared/migration.js";
import {
  isBlankNewTabUrl,
  resolvePrivateLaunchDomains,
  resolvePrivateLaunchUrl
} from "../shared/privateWindow.js";
import {
  computeCookieFingerprint,
  computeSessionHealth
} from "../shared/sessionHealth.js";
import type {
  AllSitesVaultGroup,
  CookieExportFormat,
  CookieRecord,
  DeletedSessionEntry,
  EncryptedExportEnvelopeV2,
  ExportBundleV2,
  ExtensionSettings,
  LegacySessionV1,
  LiveToolsInspection,
  PrivateWindowReport,
  ProtectedCookieRule,
  ScopeMode,
  SessionDetailView,
  SessionHealthSummary,
  SessionMeta,
  SessionPayload,
  SiteContext,
  SiteGroup,
  SiteInspection,
  SwitchReport,
  ViewMode
} from "../shared/types.js";
import { BrowsingDataCleaner, collectTargetOrigins } from "./browsingDataCleaner.js";
import { CookieManager } from "./cookieManager.js";
import { RestoreGateManager } from "./restoreGate.js";
import { SessionStore } from "./sessionStore.js";
import { StorageCapture } from "./storageCapture.js";

function waitForTabNavigationDone(
  tabId: number,
  expectedPrefix: string,
  timeoutMs = 2500
): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    };

    const listener = (
      updatedTabId: number,
      changeInfo: chrome.tabs.TabChangeInfo,
      tab: chrome.tabs.Tab
    ) => {
      if (updatedTabId !== tabId) return;
      if (
        tab.url?.startsWith(expectedPrefix) &&
        (changeInfo.status === "complete" || tab.status === "complete")
      ) {
        finish();
      }
    };

    chrome.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(finish, timeoutMs);

    chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (tab.url?.startsWith(expectedPrefix) && tab.status === "complete") {
          finish();
        }
      })
      .catch(() => finish());
  });
}

function refreshDynamicHealth(
  health: SessionHealthSummary | undefined,
  nowEpoch = Date.now() / 1000
): SessionHealthSummary | undefined {
  if (!health) return undefined;
  if (typeof health.earliestAuthExpiry === "number") {
    const remaining = health.earliestAuthExpiry - nowEpoch;
    if (remaining <= 0) {
      return {
        ...health,
        status: "expired",
        expiredCount: Math.max(1, health.expiredCount),
        summary: "Auth token expired"
      };
    }
    if (remaining <= 24 * 3600) {
      const hrs = Math.floor(remaining / 3600);
      const mins = Math.max(1, Math.floor(remaining / 60));
      return {
        ...health,
        status: "expiring",
        summary: hrs >= 1 ? `Expires in ${hrs}h` : `Expires in ${mins}m`
      };
    }
  }
  return health;
}

export class SessionEngine {
  private siteLocks: Map<string, Promise<unknown>> = new Map();

  constructor(
    private store: SessionStore,
    private cookies: CookieManager,
    private storageCapture: StorageCapture,
    private cleaner: BrowsingDataCleaner,
    private restoreGate: RestoreGateManager
  ) {}

  private async withSiteLock<T>(siteKey: string, task: () => Promise<T>): Promise<T> {
    const prev = this.siteLocks.get(siteKey) || Promise.resolve();
    const run = prev.catch(() => {}).then(task);
    this.siteLocks.set(siteKey, run);
    try {
      return await run;
    } finally {
      if (this.siteLocks.get(siteKey) === run) {
        this.siteLocks.delete(siteKey);
      }
    }
  }

  private async getContextForTab(tabId?: number): Promise<{
    tab: chrome.tabs.Tab;
    context: SiteContext;
    storeId: string;
    settings: ExtensionSettings;
    siteGroups: SiteGroup[];
  }> {
    let tab: chrome.tabs.Tab | undefined;
    if (typeof tabId === "number" && tabId > 0) {
      tab = await chrome.tabs.get(tabId);
    } else {
      const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (active) {
        tab = active;
      } else {
        const [fallback] = await chrome.tabs.query({ active: true, currentWindow: true });
        tab = fallback;
      }
    }

    if (!tab || typeof tab.id !== "number") {
      throw new Error("No active tab found.");
    }

    const [settings, siteGroups, siteScopes] = await Promise.all([
      this.store.getSettings(),
      this.store.getSiteGroups(),
      this.store.getSiteScopes()
    ]);

    const url = tab.url || "";
    const context = resolveSiteContext(url, siteGroups, siteScopes);
    const storeId = await this.cookies.resolveCookieStoreId(tab.id, Boolean(tab.incognito));

    return { tab, context, storeId, settings, siteGroups };
  }

  private async findMatchingTabs(
    primaryTab: chrome.tabs.Tab,
    storeId: string,
    matchedDomains: string[],
    exactOnly: boolean
  ): Promise<chrome.tabs.Tab[]> {
    const allTabs = await chrome.tabs.query({});
    const matching: chrome.tabs.Tab[] = [primaryTab];

    for (const candidate of allTabs) {
      if (!candidate.id || candidate.id === primaryTab.id || !candidate.url) continue;
      if (Boolean(candidate.incognito) !== Boolean(primaryTab.incognito)) continue;
      if (!candidate.url.startsWith("http://") && !candidate.url.startsWith("https://")) {
        continue;
      }

      try {
        const host = new URL(candidate.url).hostname.toLowerCase();
        const inScope = matchedDomains.some((d) => isDomainMatch(host, d, exactOnly));
        if (!inScope) continue;

        const candidateStoreId = await this.cookies.resolveCookieStoreId(
          candidate.id,
          Boolean(candidate.incognito)
        );
        if (candidateStoreId === storeId) {
          matching.push(candidate);
        }
      } catch {
        // ignore invalid URLs
      }
    }

    return matching;
  }

  async inspectSite(tabId?: number): Promise<SiteInspection> {
    const { tab, context, storeId, settings, siteGroups } =
      await this.getContextForTab(tabId);
    const [
      allMetas,
      activeMap,
      prevMap,
      viewMode,
      trash,
      protectedRules,
      updateStateRes,
      incognitoAllowed
    ] = await Promise.all([
      this.store.getAllSessionMetas(),
      this.store.getActiveSessionsMap(),
      this.store.getPreviousActiveMap(),
      this.store.getViewMode(),
      this.store.getTrash(),
      this.store.getProtectedCookies(),
      chrome.storage.local.get("v2_update_state"),
      chrome.extension.isAllowedIncognitoAccess().catch(() => false)
    ]);
    const updateState = (updateStateRes.v2_update_state as SiteInspection["updateState"]) || null;

    if (!context.supported || typeof tab.id !== "number") {
      return {
        ...context,
        tabId: tab.id || -1,
        windowId: tab.windowId || -1,
        incognito: Boolean(tab.incognito),
        incognitoAllowed,
        cookieStoreId: storeId,
        liveStats: {
          cookies: 0,
          partitionedCookies: 0,
          httpOnlyCookies: 0,
          localStorageKeys: 0,
          sessionStorageKeys: 0,
          idbDatabases: 0,
          openMatchingTabs: 0
        },
        sessions: [],
        activeSessionId: null,
        previousSessionId: null,
        hasLiveDrift: false,
        suggestedName: "",
        trashCount: trash.length,
        protectedCount: protectedRules.length,
        updateState,
        settings,
        siteGroups,
        viewMode
      };
    }

    const exactOnly = context.scopeMode === "exact";
    const [scopedCookies, storageCounts, quickWebStorage, matchingTabs] = await Promise.all([
      this.cookies.getCookiesForScope(context.matchedDomains, exactOnly, storeId),
      this.storageCapture.inspectLiveTabStorage(tab.id),
      this.storageCapture.readLiveWebStorage(tab.id),
      this.findMatchingTabs(tab, storeId, context.matchedDomains, exactOnly)
    ]);

    const partitionedCookies = scopedCookies.filter((c) =>
      Boolean(c.partitionKey?.topLevelSite)
    ).length;
    const httpOnlyCookies = scopedCookies.filter((c) => Boolean(c.httpOnly)).length;

    const nowEpoch = Date.now() / 1000;
    const siteSessions = allMetas
      .filter((m) => m.siteKey === context.siteKey)
      .map((m) => ({
        ...m,
        health: refreshDynamicHealth(m.health, nowEpoch)
      }))
      .sort(
        (a, b) =>
          (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) ||
          a.order - b.order ||
          b.lastUsed - a.lastUsed
      );

    const activeSessionId = activeMap[context.siteKey] || null;
    const prevIdRaw = prevMap[context.siteKey] || null;
    const previousSessionId =
      prevIdRaw &&
      prevIdRaw !== activeSessionId &&
      siteSessions.some((s) => s.id === prevIdRaw)
        ? prevIdRaw
        : null;

    const activeMeta = activeSessionId
      ? siteSessions.find((s) => s.id === activeSessionId)
      : undefined;
    const liveFp = computeCookieFingerprint(scopedCookies);
    const hasLiveDrift = Boolean(
      activeMeta?.cookieFingerprint && liveFp !== activeMeta.cookieFingerprint
    );

    const liveJwts = extractJwtsFromKeyValues(
      scopedCookies,
      quickWebStorage.localStorage,
      context.origin,
      nowEpoch
    );
    const suggestedName = suggestAccountLabel(liveJwts, tab.title, context.rootDomain);

    await this.updateBadgeForContext(tab.id, context, siteSessions, activeSessionId);

    return {
      ...context,
      tabId: tab.id,
      windowId: tab.windowId || -1,
      incognito: Boolean(tab.incognito),
      incognitoAllowed,
      cookieStoreId: storeId,
      liveStats: {
        cookies: scopedCookies.length,
        partitionedCookies,
        httpOnlyCookies,
        localStorageKeys: storageCounts.localStorageKeys,
        sessionStorageKeys: storageCounts.sessionStorageKeys,
        idbDatabases: storageCounts.idbDatabases,
        openMatchingTabs: matchingTabs.length,
        storageReadError: storageCounts.storageReadError
      },
      sessions: siteSessions,
      activeSessionId,
      previousSessionId,
      hasLiveDrift,
      suggestedName,
      trashCount: trash.length,
      protectedCount: protectedRules.length,
      updateState,
      settings,
      siteGroups,
      viewMode
    };
  }

  private async captureCurrentPayload(
    primaryTab: chrome.tabs.Tab,
    context: SiteContext,
    storeId: string,
    settings: ExtensionSettings
  ): Promise<SessionPayload> {
    const exactOnly = context.scopeMode === "exact";
    const matchingTabs = await this.findMatchingTabs(
      primaryTab,
      storeId,
      context.matchedDomains,
      exactOnly
    );

    const [scopedCookies, originsStorage] = await Promise.all([
      this.cookies.getCookiesForScope(context.matchedDomains, exactOnly, storeId),
      this.storageCapture.captureOriginsStorage(
        matchingTabs,
        context.matchedDomains,
        exactOnly,
        {
          captureIndexedDB: settings.captureIndexedDB,
          maxIdbDbSizeMB: settings.maxIdbDbSizeMB,
          maxIdbTotalSizeMB: settings.maxIdbTotalSizeMB,
          maxBlobBytes: MAX_BLOB_BYTES
        }
      )
    ]);

    return {
      cookies: scopedCookies,
      originsStorage,
      capturedAt: Date.now()
    };
  }

  private hasNonEmptyAuthState(payload: SessionPayload): boolean {
    if (payload.cookies.length > 0) return true;
    for (const snap of Object.values(payload.originsStorage)) {
      if (Object.keys(snap.localStorage || {}).length > 0) return true;
      if (Object.keys(snap.sessionStorage || {}).length > 0) return true;
      if ((snap.indexedDB || []).length > 0) return true;
    }
    return false;
  }

  async saveCurrentSession(params: {
    tabId: number;
    name: string;
    note?: string;
    color?: string;
    order?: number;
    pinned?: boolean;
    tags?: string[];
  }): Promise<SessionMeta> {
    const { tab, context, storeId, settings } = await this.getContextForTab(params.tabId);
    if (!context.supported || typeof tab.id !== "number") {
      throw new Error("Cannot capture session on an unsupported browser page.");
    }

    return this.withSiteLock(context.siteKey, async () => {
      const payload = await this.captureCurrentPayload(tab, context, storeId, settings);
      const allMetas = await this.store.getAllSessionMetas();
      const siteSessions = allMetas.filter((m) => m.siteKey === context.siteKey);

      const nextOrder =
        typeof params.order === "number" && Number.isFinite(params.order) && params.order >= 1
          ? Math.floor(params.order)
          : siteSessions.length > 0
            ? Math.max(...siteSessions.map((s) => s.order || 0)) + 1
            : 1;

      for (const s of allMetas) {
        if (s.siteKey === context.siteKey && s.order >= nextOrder) {
          s.order++;
        }
      }
      await this.store.saveAllSessionMetas(allMetas);

      const now = Date.now();
      const chosenColor =
        params.color || SESSION_COLORS[siteSessions.length % SESSION_COLORS.length];
      const cleanedTags = (params.tags || [])
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 6);

      const meta: SessionMeta = {
        id: crypto.randomUUID(),
        siteKey: context.siteKey,
        scopeMode: context.scopeMode,
        domains: [...context.matchedDomains],
        name: params.name.trim() || "Unnamed Session",
        note: params.note?.trim() || undefined,
        color: chosenColor,
        order: nextOrder,
        createdAt: now,
        lastUsed: now,
        lastSyncedAt: now,
        landingUrl: context.url,
        stats: computeSessionStats(payload, context.matchedDomains),
        health: computeSessionHealth(payload.cookies, payload.originsStorage),
        cookieFingerprint: computeCookieFingerprint(payload.cookies),
        pinned: Boolean(params.pinned),
        tags: cleanedTags.length > 0 ? cleanedTags : undefined,
        schemaVersion: 2
      };

      const prevActiveMap = await this.store.getActiveSessionsMap();
      const prevActiveId = prevActiveMap[context.siteKey];
      if (prevActiveId && prevActiveId !== meta.id) {
        await this.store.setPreviousActiveForSite(context.siteKey, prevActiveId);
      }

      await this.store.saveSession(meta, payload);
      await this.store.setActiveSessionForSite(context.siteKey, meta.id);

      const updatedSiteSessions = [...siteSessions, meta];
      await this.updateBadgeForContext(tab.id!, context, updatedSiteSessions, meta.id);
      return meta;
    });
  }

  async syncActiveSession(params: {
    tabId: number;
    sessionId?: string;
  }): Promise<SessionMeta> {
    const { tab, context, storeId, settings } = await this.getContextForTab(params.tabId);
    if (!context.supported || typeof tab.id !== "number") {
      throw new Error("Cannot sync session on an unsupported browser page.");
    }

    return this.withSiteLock(context.siteKey, async () => {
      const activeMap = await this.store.getActiveSessionsMap();
      const targetId = params.sessionId || activeMap[context.siteKey];
      if (!targetId) {
        throw new Error("No active session selected to sync.");
      }

      const metas = await this.store.getAllSessionMetas();
      const meta = metas.find((m) => m.id === targetId);
      if (!meta) {
        throw new Error("Session not found.");
      }

      const payload = await this.captureCurrentPayload(tab, context, storeId, settings);
      const now = Date.now();
      meta.domains = Array.from(new Set([...meta.domains, ...context.matchedDomains]));
      meta.lastSyncedAt = now;
      meta.lastUsed = now;
      meta.landingUrl = context.url;
      meta.stats = computeSessionStats(payload, meta.domains);
      meta.health = computeSessionHealth(payload.cookies, payload.originsStorage);
      meta.cookieFingerprint = computeCookieFingerprint(payload.cookies);

      await this.store.saveSession(meta, payload);
      await this.store.setActiveSessionForSite(context.siteKey, meta.id);
      await this.updateBadgeForContext(
        tab.id!,
        context,
        metas.filter((m) => m.siteKey === context.siteKey),
        meta.id
      );
      return meta;
    });
  }

  private computeFinalUrl(
    originalUrl: string,
    savedLandingUrl: string | undefined,
    mode: ExtensionSettings["navigationMode"],
    isPrimary: boolean
  ): string {
    try {
      const orig = new URL(originalUrl);
      if (mode === "keep_url") {
        return originalUrl;
      }
      if (mode === "saved_url" && isPrimary && savedLandingUrl) {
        const saved = new URL(savedLandingUrl);
        if (saved.protocol === "http:" || saved.protocol === "https:") {
          return savedLandingUrl;
        }
      }
      return `${orig.origin}/`;
    } catch {
      return originalUrl;
    }
  }

  async switchToSession(params: {
    sessionId: string;
    tabId: number;
  }): Promise<SwitchReport> {
    const startedAt = Date.now();
    const { tab, context, storeId, settings } = await this.getContextForTab(params.tabId);
    if (!context.supported || typeof tab.id !== "number") {
      throw new Error("Cannot switch session on an unsupported browser page.");
    }

    const metas = await this.store.getAllSessionMetas();
    const targetMeta = metas.find((m) => m.id === params.sessionId);
    if (!targetMeta) {
      throw new Error("Target session not found.");
    }

    const lockKey = targetMeta.siteKey || context.siteKey;
    return this.withSiteLock(lockKey, async () => {
      const targetPayload = await this.store.getSessionPayload(targetMeta.id);
      if (!targetPayload) {
        throw new Error("Session payload is missing or corrupted.");
      }

      const warnings: string[] = [];
      let autoSavedPrevious = false;
      let autoSavedSessionName: string | undefined;

      // 1. Auto-save currently active session before switching away (preserves rotated tokens)
      const activeMap = await this.store.getActiveSessionsMap();
      const prevActiveId = activeMap[context.siteKey];
      if (settings.autoSaveBeforeSwitch && prevActiveId && prevActiveId !== targetMeta.id) {
        const prevMeta = metas.find((m) => m.id === prevActiveId);
        if (prevMeta) {
          try {
            const livePayload = await this.captureCurrentPayload(
              tab,
              context,
              storeId,
              settings
            );
            const prevHadData =
              prevMeta.stats.cookies > 0 ||
              prevMeta.stats.localStorageKeys > 0 ||
              prevMeta.stats.idbDatabases > 0;
            if (this.hasNonEmptyAuthState(livePayload) || !prevHadData) {
              const now = Date.now();
              prevMeta.lastSyncedAt = now;
              prevMeta.stats = computeSessionStats(livePayload, prevMeta.domains);
              prevMeta.health = computeSessionHealth(
                livePayload.cookies,
                livePayload.originsStorage
              );
              prevMeta.cookieFingerprint = computeCookieFingerprint(livePayload.cookies);
              await this.store.saveSession(prevMeta, livePayload);
              autoSavedPrevious = true;
              autoSavedSessionName = prevMeta.name;
            }
          } catch (err) {
            warnings.push(
              `Auto-save previous session skipped: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          }
        }
      }

      // 2. Discover all matching tabs in the same cookieStoreId
      const exactOnly = context.scopeMode === "exact";
      const allScopeDomains = Array.from(
        new Set([...context.matchedDomains, ...(targetMeta.domains || [])])
      );
      const matchingTabs = await this.findMatchingTabs(
        tab,
        storeId,
        allScopeDomains,
        exactOnly
      );
      const tabsToPark = settings.parkAllMatchingTabs ? matchingTabs : [tab];
      const originalTabUrls = new Map<number, string>();
      for (const t of tabsToPark) {
        if (typeof t.id === "number" && t.url) {
          originalTabUrls.set(t.id, t.url);
        }
      }

      // 3. Park matching tabs on switching.html so old JS, WebSockets & beforeunload die harmlessly
      const switchingBaseUrl = chrome.runtime.getURL("pages/switching.html");
      const parkingUrl =
        `${switchingBaseUrl}?name=${encodeURIComponent(targetMeta.name)}` +
        `&theme=${encodeURIComponent(settings.theme)}`;

      await Promise.all(
        tabsToPark.map(async (t) => {
          if (typeof t.id !== "number") return;
          const waitP = waitForTabNavigationDone(t.id, switchingBaseUrl, 2500);
          await chrome.tabs.update(t.id, { url: parkingUrl }).catch(() => {});
          await waitP;
        })
      );

      // 4. Deep Wipe cookies (respecting Protected Cookie Shield rules) + browsingData
      const protectedRules = await this.store.getProtectedCookies();
      const cookieClearRes = await this.cookies.clearCookiesForScope(
        allScopeDomains,
        exactOnly,
        storeId,
        protectedRules
      );
      warnings.push(...cookieClearRes.warnings);

      const targetOrigins = collectTargetOrigins(
        Array.from(originalTabUrls.values()),
        Object.keys(targetPayload.originsStorage || {}),
        [...(cookieClearRes.clearedCookies || []), ...(targetPayload.cookies || [])],
        allScopeDomains
      );

      const cleanRes = await this.cleaner.clearOriginsBrowsingData(
        targetOrigins,
        Boolean(tab.incognito),
        settings.clearCachesAndSW
      );
      warnings.push(...cleanRes.warnings);

      // 5. Restore cookies into the target storeId before navigating (don't clobber protected cookies)
      const cookiesToRestore = (targetPayload.cookies || []).filter(
        (c) => !this.cookies.isCookieProtected(c, protectedRules)
      );
      const restoreRes = await this.cookies.restoreCookies(
        cookiesToRestore,
        storeId,
        context.rootDomain
      );
      warnings.push(...restoreRes.warnings);

      // 6. Arm Pre-Boot Restore Gate for primary + parked sibling tabs
      const jobsInput = tabsToPark
        .filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === "number")
        .map((t) => {
          const origUrl = originalTabUrls.get(t.id) || context.url;
          const isPrimary = t.id === tab.id;
          const finalUrl = this.computeFinalUrl(
            origUrl,
            targetMeta.landingUrl,
            settings.navigationMode,
            isPrimary
          );
          let targetOrigin = context.origin;
          try {
            targetOrigin = new URL(finalUrl).origin;
          } catch {
            // keep fallback
          }
          return {
            tabId: t.id,
            targetOrigin,
            finalUrl,
            clearCachesAndSW: settings.clearCachesAndSW,
            originsStorage: targetPayload.originsStorage || {}
          };
        });

      const matchPatterns = buildMatchPatternsForDomains(allScopeDomains, exactOnly);
      const gatesDonePromise = this.restoreGate.waitForAllGatesCompleted(10000);
      await this.restoreGate.armRestoreGate(jobsInput, matchPatterns);

      // 7. Navigate all parked tabs to their final URLs (document_start gate intercepts & restores)
      await Promise.all(
        jobsInput.map((job) =>
          chrome.tabs.update(job.tabId, { url: job.finalUrl }).catch(() => {})
        )
      );

      await gatesDonePromise;

      // 8. Update active & previous session state + badge
      if (prevActiveId && prevActiveId !== targetMeta.id) {
        await this.store.setPreviousActiveForSite(context.siteKey, prevActiveId);
      }
      const updatedMetas = await this.store.getAllSessionMetas();
      const targetToSave = updatedMetas.find((m) => m.id === targetMeta.id);
      if (targetToSave) {
        targetToSave.lastUsed = Date.now();
        await this.store.saveAllSessionMetas(updatedMetas);
      }
      await this.store.setActiveSessionForSite(context.siteKey, targetMeta.id);

      const siteSessions = updatedMetas.filter((m) => m.siteKey === context.siteKey);
      await this.updateBadgeForContext(tab.id!, context, siteSessions, targetMeta.id);

      const restoredIdbDatabases = Object.values(targetPayload.originsStorage || {}).reduce(
        (sum, snap) => sum + (snap.indexedDB?.length || 0),
        0
      );

      return {
        sessionId: targetMeta.id,
        sessionName: targetMeta.name,
        restoredCookies: restoreRes.restored,
        skippedExpiredCookies: restoreRes.skippedExpired,
        failedCookies: restoreRes.failed,
        restoredOrigins: Object.keys(targetPayload.originsStorage || {}).length,
        restoredIdbDatabases,
        autoSavedPrevious,
        autoSavedSessionName,
        parkedTabCount: jobsInput.length,
        protectedSkippedCount: cookieClearRes.protectedSkippedCount,
        warnings,
        durationMs: Date.now() - startedAt
      };
    });
  }

  async quickSwapPrevious(tabId?: number): Promise<SwitchReport> {
    const { tab, context } = await this.getContextForTab(tabId);
    if (!context.supported || typeof tab.id !== "number") {
      throw new Error("Open a supported website to quick-swap accounts.");
    }
    const [activeMap, prevMap, metas] = await Promise.all([
      this.store.getActiveSessionsMap(),
      this.store.getPreviousActiveMap(),
      this.store.getAllSessionMetas()
    ]);

    const activeId = activeMap[context.siteKey];
    let targetId = prevMap[context.siteKey];
    if (!targetId || targetId === activeId || !metas.some((m) => m.id === targetId)) {
      const fallback = metas
        .filter((m) => m.siteKey === context.siteKey && m.id !== activeId)
        .sort((a, b) => b.lastUsed - a.lastUsed)[0];
      if (!fallback) {
        throw new Error("Need at least two saved sessions on this site to swap.");
      }
      targetId = fallback.id;
    }

    return this.switchToSession({ sessionId: targetId, tabId: tab.id });
  }

  async createCleanSession(params: {
    tabId: number;
    autoSaveFirst?: boolean;
  }): Promise<{
    autoSavedPrevious: boolean;
    parkedTabCount: number;
    protectedSkippedCount: number;
    warnings: string[];
  }> {
    const { tab, context, storeId, settings } = await this.getContextForTab(params.tabId);
    if (!context.supported || typeof tab.id !== "number") {
      throw new Error("Cannot clear session on an unsupported browser page.");
    }

    return this.withSiteLock(context.siteKey, async () => {
      const warnings: string[] = [];
      let autoSavedPrevious = false;
      const shouldAutoSave = params.autoSaveFirst ?? settings.autoSaveBeforeSwitch;

      const activeMap = await this.store.getActiveSessionsMap();
      const prevActiveId = activeMap[context.siteKey];

      if (shouldAutoSave && prevActiveId) {
        const metas = await this.store.getAllSessionMetas();
        const prevMeta = metas.find((m) => m.id === prevActiveId);
        if (prevMeta) {
          try {
            const livePayload = await this.captureCurrentPayload(
              tab,
              context,
              storeId,
              settings
            );
            const prevHadData =
              prevMeta.stats.cookies > 0 ||
              prevMeta.stats.localStorageKeys > 0 ||
              prevMeta.stats.idbDatabases > 0;
            if (this.hasNonEmptyAuthState(livePayload) || !prevHadData) {
              prevMeta.lastSyncedAt = Date.now();
              prevMeta.stats = computeSessionStats(livePayload, prevMeta.domains);
              prevMeta.health = computeSessionHealth(
                livePayload.cookies,
                livePayload.originsStorage
              );
              prevMeta.cookieFingerprint = computeCookieFingerprint(livePayload.cookies);
              await this.store.saveSession(prevMeta, livePayload);
              autoSavedPrevious = true;
            }
          } catch (err) {
            warnings.push(
              `Auto-save skipped: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }
      }

      const exactOnly = context.scopeMode === "exact";
      const matchingTabs = await this.findMatchingTabs(
        tab,
        storeId,
        context.matchedDomains,
        exactOnly
      );
      const tabsToPark = settings.parkAllMatchingTabs ? matchingTabs : [tab];
      const originalTabUrls = new Map<number, string>();
      for (const t of tabsToPark) {
        if (typeof t.id === "number" && t.url) {
          originalTabUrls.set(t.id, t.url);
        }
      }

      const switchingBaseUrl = chrome.runtime.getURL("pages/switching.html");
      const parkingUrl =
        `${switchingBaseUrl}?name=${encodeURIComponent("Clean Session")}` +
        `&theme=${encodeURIComponent(settings.theme)}`;

      await Promise.all(
        tabsToPark.map(async (t) => {
          if (typeof t.id !== "number") return;
          const waitP = waitForTabNavigationDone(t.id, switchingBaseUrl, 2500);
          await chrome.tabs.update(t.id, { url: parkingUrl }).catch(() => {});
          await waitP;
        })
      );

      const protectedRules = await this.store.getProtectedCookies();
      const cookieClearRes = await this.cookies.clearCookiesForScope(
        context.matchedDomains,
        exactOnly,
        storeId,
        protectedRules
      );
      warnings.push(...cookieClearRes.warnings);

      const targetOrigins = collectTargetOrigins(
        Array.from(originalTabUrls.values()),
        [],
        cookieClearRes.clearedCookies || [],
        context.matchedDomains
      );

      const cleanRes = await this.cleaner.clearOriginsBrowsingData(
        targetOrigins,
        Boolean(tab.incognito),
        settings.clearCachesAndSW
      );
      warnings.push(...cleanRes.warnings);

      const jobsInput = tabsToPark
        .filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === "number")
        .map((t) => {
          const origUrl = originalTabUrls.get(t.id) || context.url;
          let targetOrigin = context.origin;
          let finalUrl = origUrl;
          try {
            const u = new URL(origUrl);
            targetOrigin = u.origin;
            finalUrl = `${u.origin}/`;
          } catch {
            // keep fallback
          }
          return {
            tabId: t.id,
            targetOrigin,
            finalUrl,
            clearCachesAndSW: settings.clearCachesAndSW,
            originsStorage: {}
          };
        });

      const matchPatterns = buildMatchPatternsForDomains(context.matchedDomains, exactOnly);
      const gatesDonePromise = this.restoreGate.waitForAllGatesCompleted(10000);
      await this.restoreGate.armRestoreGate(jobsInput, matchPatterns);

      await Promise.all(
        jobsInput.map((job) =>
          chrome.tabs.update(job.tabId, { url: job.finalUrl }).catch(() => {})
        )
      );

      await gatesDonePromise;

      if (prevActiveId) {
        await this.store.setPreviousActiveForSite(context.siteKey, prevActiveId);
      }
      await this.store.setActiveSessionForSite(context.siteKey, null);
      await this.updateBadgeForContext(tab.id!, context, [], null);

      return {
        autoSavedPrevious,
        parkedTabCount: jobsInput.length,
        protectedSkippedCount: cookieClearRes.protectedSkippedCount,
        warnings
      };
    });
  }

  async updateSessionMeta(params: {
    sessionId: string;
    name: string;
    order: number;
    note?: string;
    color?: string;
    pinned?: boolean;
    tags?: string[];
  }): Promise<SessionMeta> {
    const metas = await this.store.getAllSessionMetas();
    const target = metas.find((m) => m.id === params.sessionId);
    if (!target) {
      throw new Error("Session not found.");
    }

    const oldOrder = target.order;
    const newOrder = Math.max(1, Math.floor(params.order));
    target.name = params.name.trim() || "Unnamed Session";
    target.note = params.note?.trim() || undefined;
    if (params.color) target.color = params.color;
    if (typeof params.pinned === "boolean") target.pinned = params.pinned;
    if (Array.isArray(params.tags)) {
      const cleaned = params.tags.map((t) => t.trim()).filter(Boolean).slice(0, 6);
      target.tags = cleaned.length > 0 ? cleaned : undefined;
    }

    if (newOrder !== oldOrder) {
      for (const m of metas) {
        if (m.id === target.id || m.siteKey !== target.siteKey) continue;
        if (newOrder < oldOrder && m.order >= newOrder && m.order < oldOrder) {
          m.order++;
        } else if (newOrder > oldOrder && m.order <= newOrder && m.order > oldOrder) {
          m.order--;
        }
      }
      target.order = newOrder;
    }

    await this.store.saveAllSessionMetas(metas);
    return target;
  }

  async duplicateSession(sessionId: string): Promise<SessionMeta> {
    const metas = await this.store.getAllSessionMetas();
    const source = metas.find((m) => m.id === sessionId);
    if (!source) {
      throw new Error("Session not found.");
    }
    const payload = await this.store.getSessionPayload(sessionId);
    if (!payload) {
      throw new Error("Session payload missing.");
    }

    const siteSessions = metas.filter((m) => m.siteKey === source.siteKey);
    const maxOrder =
      siteSessions.length > 0 ? Math.max(...siteSessions.map((s) => s.order || 0)) : 0;
    const now = Date.now();
    const cloneMeta: SessionMeta = {
      ...source,
      id: crypto.randomUUID(),
      name: `${source.name} (Copy)`,
      order: maxOrder + 1,
      pinned: false,
      createdAt: now,
      lastUsed: now,
      lastSyncedAt: now
    };
    const clonePayload: SessionPayload = JSON.parse(JSON.stringify(payload));
    await this.store.saveSession(cloneMeta, clonePayload);
    return cloneMeta;
  }

  async togglePinSession(sessionId: string): Promise<SessionMeta> {
    const metas = await this.store.getAllSessionMetas();
    const target = metas.find((m) => m.id === sessionId);
    if (!target) {
      throw new Error("Session not found.");
    }
    target.pinned = !target.pinned;
    await this.store.saveAllSessionMetas(metas);
    return target;
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.store.deleteSession(sessionId);
  }

  async getTrash(): Promise<DeletedSessionEntry[]> {
    return this.store.getTrash();
  }

  async restoreFromTrash(sessionId: string): Promise<SessionMeta> {
    return this.store.restoreFromTrash(sessionId);
  }

  async emptyTrash(): Promise<void> {
    await this.store.emptyTrash();
  }

  async clearSessions(params: {
    option: "current" | "all";
    tabId: number;
  }): Promise<void> {
    const { context } = await this.getContextForTab(params.tabId);
    if (params.option === "current") {
      if (context.supported && context.siteKey) {
        await this.store.deleteSessionsForSiteKey(context.siteKey);
      }
      if (context.supported) {
        await this.createCleanSession({ tabId: params.tabId, autoSaveFirst: false });
      }
    } else {
      await this.store.deleteAllSessions();
      if (context.supported) {
        await this.createCleanSession({ tabId: params.tabId, autoSaveFirst: false });
      }
    }
  }

  async getSessionDetails(sessionId: string): Promise<SessionDetailView> {
    const metas = await this.store.getAllSessionMetas();
    const meta = metas.find((m) => m.id === sessionId);
    if (!meta) {
      throw new Error("Session not found.");
    }
    const payload = await this.store.getSessionPayload(sessionId);
    const cookieDomains: Record<string, number> = {};
    for (const c of payload?.cookies || []) {
      const dom = c.domain || "unknown";
      cookieDomains[dom] = (cookieDomains[dom] || 0) + 1;
    }

    const originBreakdown = Object.values(payload?.originsStorage || {}).map((snap) => ({
      origin: snap.origin,
      localStorageKeys: Object.keys(snap.localStorage || {}).length,
      sessionStorageKeys: Object.keys(snap.sessionStorage || {}).length,
      idbDatabases: (snap.indexedDB || []).map((db) => ({
        name: db.name,
        version: db.version,
        records: (db.stores || []).reduce((acc, s) => acc + (s.records?.length || 0), 0)
      })),
      skippedIdbDatabases: snap.skippedIdbDatabases || []
    }));

    const jwts = extractJwtsFromSession(
      payload?.cookies || [],
      payload?.originsStorage || {}
    );

    return {
      meta: {
        ...meta,
        health: refreshDynamicHealth(meta.health)
      },
      payloadSummary: {
        cookieDomains,
        originBreakdown,
        jwts
      }
    };
  }

  async getAllSitesVault(): Promise<AllSitesVaultGroup[]> {
    const [metas, activeMap, siteGroups] = await Promise.all([
      this.store.getAllSessionMetas(),
      this.store.getActiveSessionsMap(),
      this.store.getSiteGroups()
    ]);

    const nowEpoch = Date.now() / 1000;
    const bySite = new Map<string, SessionMeta[]>();
    for (const m of metas) {
      const arr = bySite.get(m.siteKey) || [];
      arr.push({ ...m, health: refreshDynamicHealth(m.health, nowEpoch) });
      bySite.set(m.siteKey, arr);
    }

    const vault: AllSitesVaultGroup[] = [];
    for (const [siteKey, sessions] of bySite.entries()) {
      sessions.sort(
        (a, b) =>
          (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) ||
          a.order - b.order ||
          b.lastUsed - a.lastUsed
      );

      let displayTitle = siteKey;
      if (siteKey.startsWith("group:")) {
        const gid = siteKey.slice("group:".length);
        const grp = siteGroups.find((g) => g.id === gid);
        displayTitle = grp ? grp.name : gid;
      } else if (siteKey.startsWith("exact:")) {
        displayTitle = `${siteKey.slice("exact:".length)} (Exact)`;
      }

      const domains = Array.from(new Set(sessions.flatMap((s) => s.domains || [])));
      vault.push({
        siteKey,
        displayTitle,
        domains,
        activeSessionId: activeMap[siteKey] || null,
        sessions
      });
    }

    vault.sort((a, b) => {
      const aLast = Math.max(...a.sessions.map((s) => s.lastUsed || 0));
      const bLast = Math.max(...b.sessions.map((s) => s.lastUsed || 0));
      return bLast - aLast;
    });
    return vault;
  }

  async jumpAndSwitchSession(params: {
    sessionId: string;
    windowId?: number;
  }): Promise<SwitchReport> {
    const metas = await this.store.getAllSessionMetas();
    const target = metas.find((m) => m.id === params.sessionId);
    if (!target) {
      throw new Error("Target session not found.");
    }

    const exactOnly = target.scopeMode === "exact";
    const allTabs = await chrome.tabs.query({});
    const candidates = allTabs.filter((t) => {
      if (!t.id || !t.url) return false;
      if (!t.url.startsWith("http://") && !t.url.startsWith("https://")) return false;
      try {
        const host = new URL(t.url).hostname.toLowerCase();
        return (target.domains || []).some((d) => isDomainMatch(host, d, exactOnly));
      } catch {
        return false;
      }
    });

    let targetTab =
      candidates.find((t) => t.windowId === params.windowId && t.active) ||
      candidates.find((t) => t.windowId === params.windowId) ||
      candidates.find((t) => !t.incognito) ||
      candidates[0];

    if (targetTab && typeof targetTab.id === "number") {
      await chrome.tabs.update(targetTab.id, { active: true }).catch(() => {});
      if (typeof targetTab.windowId === "number") {
        await chrome.windows.update(targetTab.windowId, { focused: true }).catch(() => {});
      }
      return this.switchToSession({ sessionId: params.sessionId, tabId: targetTab.id });
    }

    const fallbackDomain = target.domains?.[0] || "example.com";
    const isLocal =
      fallbackDomain.startsWith("localhost") || fallbackDomain.startsWith("127.");
    const launchUrl =
      target.landingUrl || `${isLocal ? "http" : "https"}://${fallbackDomain}/`;

    const createdTab = await chrome.tabs.create({
      url: launchUrl,
      windowId:
        typeof params.windowId === "number" && params.windowId > 0
          ? params.windowId
          : undefined,
      active: true
    });

    if (!createdTab.id) {
      throw new Error("Could not open tab for target site.");
    }

    // Wait briefly until tab.url is populated by Chrome so resolveSiteContext succeeds
    const createdId = createdTab.id;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpd);
        resolve();
      };
      const onUpd = (id: number, _info: chrome.tabs.TabChangeInfo, t: chrome.tabs.Tab) => {
        if (id === createdId && t.url && (t.url.startsWith("http://") || t.url.startsWith("https://"))) {
          finish();
        }
      };
      chrome.tabs.onUpdated.addListener(onUpd);
      const timer = setTimeout(finish, 2000);
      chrome.tabs
        .get(createdId)
        .then((t) => {
          if (t.url && (t.url.startsWith("http://") || t.url.startsWith("https://"))) {
            finish();
          }
        })
        .catch(() => finish());
    });

    return this.switchToSession({ sessionId: params.sessionId, tabId: createdId });
  }

  async openSessionInPrivateWindow(params: {
    sessionId: string;
    sourceTabId?: number;
  }): Promise<PrivateWindowReport> {
    const startTime = Date.now();
    const [allMetas, settings, siteGroups, incognitoAllowed] = await Promise.all([
      this.store.getAllSessionMetas(),
      this.store.getSettings(),
      this.store.getSiteGroups(),
      chrome.extension.isAllowedIncognitoAccess().catch(() => false)
    ]);

    const targetMeta = allMetas.find((m) => m.id === params.sessionId);
    if (!targetMeta) {
      throw new Error("Target session not found.");
    }

    if (!incognitoAllowed) {
      return {
        sessionId: targetMeta.id,
        sessionName: targetMeta.name,
        needsIncognitoPermission: true,
        extensionSettingsUrl: `chrome://extensions/?id=${chrome.runtime.id}`,
        restoredCookies: 0,
        skippedExpiredCookies: 0,
        failedCookies: 0,
        restoredOrigins: 0,
        restoredIdbDatabases: 0,
        parkedTabCount: 0,
        reusedIncognitoWindow: false,
        warnings: [],
        durationMs: Date.now() - startTime
      };
    }

    const targetPayload = await this.store.getSessionPayload(params.sessionId);
    if (!targetPayload) {
      throw new Error("Saved session payload is missing or corrupted.");
    }

    return this.withSiteLock(`incognito:${targetMeta.siteKey}`, async () => {
      const warnings: string[] = [];
      const exactOnly = targetMeta.scopeMode === "exact";
      const allScopeDomains = resolvePrivateLaunchDomains(targetMeta, siteGroups);

      let sourceUrl: string | undefined;
      if (typeof params.sourceTabId === "number" && params.sourceTabId > 0) {
        try {
          const srcTab = await chrome.tabs.get(params.sourceTabId);
          sourceUrl = srcTab.url;
        } catch {
          // ignore closed source tab
        }
      }

      const finalUrl = resolvePrivateLaunchUrl({
        targetMeta,
        scopeDomains: allScopeDomains,
        sourceUrl,
        navigationMode: settings.navigationMode
      });

      let targetOrigin = "";
      let rootDomain = allScopeDomains[0] || targetMeta.domains[0] || "localhost";
      try {
        const parsed = new URL(finalUrl);
        targetOrigin = parsed.origin;
        rootDomain = parsed.hostname;
      } catch {
        targetOrigin = `https://${rootDomain}`;
      }

      const switchingBaseUrl = chrome.runtime.getURL("pages/switching.html");
      const parkingUrl =
        `${switchingBaseUrl}?name=${encodeURIComponent(`${targetMeta.name} (Private)`)}` +
        `&theme=${encodeURIComponent(settings.theme)}`;

      // 1. Find existing Incognito window or create a new one
      const allWindows = await chrome.windows.getAll({ populate: true });
      const existingIncognitoWin = allWindows.find((w) => w.incognito && typeof w.id === "number");
      let reusedIncognitoWindow = false;
      let primaryTab: chrome.tabs.Tab | undefined;
      let targetWindowId: number | undefined;
      const siblingTabsToPark: Array<{ tab: chrome.tabs.Tab; origUrl: string }> = [];

      if (existingIncognitoWin && typeof existingIncognitoWin.id === "number") {
        reusedIncognitoWindow = true;
        targetWindowId = existingIncognitoWin.id;
        const incTabs = existingIncognitoWin.tabs || [];

        // Park any existing incognito tabs matching the target scope so they cannot race cookies
        for (const t of incTabs) {
          if (typeof t.id !== "number" || !t.url) continue;
          if (!t.url.startsWith("http://") && !t.url.startsWith("https://")) continue;
          try {
            const host = new URL(t.url).hostname.toLowerCase();
            if (allScopeDomains.some((d) => isDomainMatch(host, d, exactOnly))) {
              siblingTabsToPark.push({ tab: t, origUrl: t.url });
            }
          } catch {
            // ignore
          }
        }

        const blankTab = incTabs.length === 1 && isBlankNewTabUrl(incTabs[0].url) ? incTabs[0] : undefined;
        if (blankTab && typeof blankTab.id === "number") {
          const waitP = waitForTabNavigationDone(blankTab.id, switchingBaseUrl, 3000);
          primaryTab = await chrome.tabs.update(blankTab.id, { url: parkingUrl, active: true });
          await waitP;
        } else {
          primaryTab = await chrome.tabs.create({
            windowId: existingIncognitoWin.id,
            url: parkingUrl,
            active: true
          });
          if (typeof primaryTab.id === "number") {
            await waitForTabNavigationDone(primaryTab.id, switchingBaseUrl, 3000);
          }
        }

        await chrome.windows.update(existingIncognitoWin.id, { focused: true }).catch(() => {});
      } else {
        const createdWin = await chrome.windows.create({
          incognito: true,
          url: parkingUrl,
          focused: true
        });
        targetWindowId = createdWin?.id;
        primaryTab = createdWin?.tabs?.[0];
        if (!primaryTab || typeof primaryTab.id !== "number") {
          throw new Error("Could not create Private (Incognito) window.");
        }
        await waitForTabNavigationDone(primaryTab.id, switchingBaseUrl, 3500);
      }

      if (!primaryTab || typeof primaryTab.id !== "number") {
        throw new Error("Could not initialize Private window tab.");
      }

      // Park any matching sibling incognito tabs on switching.html
      if (siblingTabsToPark.length > 0 && settings.parkAllMatchingTabs) {
        await Promise.all(
          siblingTabsToPark.map(async ({ tab: sib }) => {
            if (typeof sib.id !== "number" || sib.id === primaryTab!.id) return;
            const waitP = waitForTabNavigationDone(sib.id, switchingBaseUrl, 2500);
            await chrome.tabs.update(sib.id, { url: parkingUrl }).catch(() => {});
            await waitP;
          })
        );
      }

      // 2. Resolve Incognito cookieStoreId & wipe ONLY Incognito cookies for this scope
      const incognitoStoreId = await this.cookies.resolveCookieStoreId(primaryTab.id, true);
      const cookieClearRes = await this.cookies.clearCookiesForScope(
        allScopeDomains,
        exactOnly,
        incognitoStoreId
      );
      warnings.push(...cookieClearRes.warnings);

      // 3. Inject saved session cookies into Incognito cookieStoreId (Normal window untouched)
      const restoreRes = await this.cookies.restoreCookies(
        targetPayload.cookies || [],
        incognitoStoreId,
        rootDomain
      );
      warnings.push(...restoreRes.warnings);

      // 4. Arm Pre-Boot Atomic Restore Gate for Incognito tab(s) (restores LS, SS, IDB)
      const jobsInput: Array<{
        tabId: number;
        targetOrigin: string;
        finalUrl: string;
        clearCachesAndSW: boolean;
        originsStorage: SessionPayload["originsStorage"];
      }> = [
        {
          tabId: primaryTab.id,
          targetOrigin,
          finalUrl,
          clearCachesAndSW: settings.clearCachesAndSW,
          originsStorage: targetPayload.originsStorage || {}
        }
      ];

      if (settings.parkAllMatchingTabs) {
        for (const { tab: sib, origUrl } of siblingTabsToPark) {
          if (typeof sib.id !== "number" || sib.id === primaryTab.id) continue;
          let sibOrigin = targetOrigin;
          try {
            sibOrigin = new URL(origUrl).origin;
          } catch {
            // fallback
          }
          jobsInput.push({
            tabId: sib.id,
            targetOrigin: sibOrigin,
            finalUrl: origUrl,
            clearCachesAndSW: settings.clearCachesAndSW,
            originsStorage: targetPayload.originsStorage || {}
          });
        }
      }

      const matchPatterns = buildMatchPatternsForDomains(allScopeDomains, exactOnly);
      const gatesDonePromise = this.restoreGate.waitForAllGatesCompleted(10000);
      await this.restoreGate.armRestoreGate(jobsInput, matchPatterns);

      // 5. Navigate Incognito tab(s) to target URL -> Restore Gate injects storage at document_start
      await Promise.all(
        jobsInput.map((job) =>
          chrome.tabs.update(job.tabId, { url: job.finalUrl }).catch(() => {})
        )
      );

      await gatesDonePromise;

      // 6. Update lastUsed without altering normal window's activeSessionId
      const updatedMetas = await this.store.getAllSessionMetas();
      const metaToTouch = updatedMetas.find((m) => m.id === targetMeta.id);
      if (metaToTouch) {
        metaToTouch.lastUsed = Date.now();
        await this.store.saveAllSessionMetas(updatedMetas);
      }

      // Set subtle badge on the Incognito tab so user knows which profile is running there
      try {
        await chrome.action.setBadgeText({
          tabId: primaryTab.id,
          text: String(targetMeta.order)
        });
        await chrome.action.setBadgeBackgroundColor({
          tabId: primaryTab.id,
          color: targetMeta.color || "#7C3AED"
        });
      } catch {
        // ignore badge error
      }

      const restoredIdbDatabases = Object.values(targetPayload.originsStorage || {}).reduce(
        (sum, snap) => sum + (snap.indexedDB?.length || 0),
        0
      );

      return {
        sessionId: targetMeta.id,
        sessionName: targetMeta.name,
        windowId: targetWindowId,
        tabId: primaryTab.id,
        finalUrl,
        restoredCookies: restoreRes.restored,
        skippedExpiredCookies: restoreRes.skippedExpired,
        failedCookies: restoreRes.failed,
        restoredOrigins: Object.keys(targetPayload.originsStorage || {}).length,
        restoredIdbDatabases,
        parkedTabCount: jobsInput.length,
        reusedIncognitoWindow,
        warnings,
        durationMs: Date.now() - startTime
      };
    });
  }

  async getLiveTools(tabId?: number): Promise<LiveToolsInspection> {
    const { tab, context, storeId } = await this.getContextForTab(tabId);
    const protectedRules = await this.store.getProtectedCookies();

    if (!context.supported || typeof tab.id !== "number") {
      return {
        supported: false,
        hostname: "",
        rootDomain: "",
        cookies: [],
        jwts: [],
        protectedRules
      };
    }

    const exactOnly = context.scopeMode === "exact";
    const [scopedCookies, quickStorage] = await Promise.all([
      this.cookies.getCookiesForScope(context.matchedDomains, exactOnly, storeId),
      this.storageCapture.readLiveWebStorage(tab.id)
    ]);

    const cookiesWithFlags = scopedCookies
      .map((c) => ({
        ...c,
        isProtected: this.cookies.isCookieProtected(c, protectedRules)
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const jwts = extractJwtsFromKeyValues(
      scopedCookies,
      quickStorage.localStorage,
      context.origin
    );

    return {
      supported: true,
      hostname: context.hostname,
      rootDomain: context.rootDomain,
      cookies: cookiesWithFlags,
      jwts,
      protectedRules
    };
  }

  async toggleProtectedCookie(
    domain: string,
    name: string
  ): Promise<{ rules: ProtectedCookieRule[]; protected: boolean }> {
    return this.store.toggleProtectedCookie(domain, name);
  }

  async exportCookiesFormat(params: {
    tabId: number;
    format: CookieExportFormat;
    sessionId?: string;
  }): Promise<{ content: string; filename: string; count: number }> {
    const { context, storeId } = await this.getContextForTab(params.tabId);
    let cookies: CookieRecord[] = [];
    let label = context.rootDomain || "cookies";

    if (params.sessionId) {
      const metas = await this.store.getAllSessionMetas();
      const meta = metas.find((m) => m.id === params.sessionId);
      const payload = await this.store.getSessionPayload(params.sessionId);
      if (!meta || !payload) {
        throw new Error("Session not found.");
      }
      cookies = payload.cookies || [];
      label = meta.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
    } else {
      if (!context.supported) {
        throw new Error("Open a website to export live cookies.");
      }
      cookies = await this.cookies.getCookiesForScope(
        context.matchedDomains,
        context.scopeMode === "exact",
        storeId
      );
    }

    let content = "";
    let ext = "json";
    if (params.format === "netscape") {
      content = exportCookiesAsNetscape(cookies);
      ext = "cookies.txt";
    } else if (params.format === "header") {
      content = exportCookiesAsHeaderString(cookies);
      ext = "header.txt";
    } else if (params.format === "playwright") {
      content = exportCookiesAsPlaywright(cookies);
      ext = "playwright.js";
    } else {
      content = exportCookiesAsJson(cookies);
      ext = "cookies.json";
    }

    return {
      content,
      filename: `${label}-${ext}`,
      count: cookies.length
    };
  }

  async importRawCookies(params: {
    tabId: number;
    rawText: string;
    saveAsName?: string;
  }): Promise<{ restored: number; failed: number; savedSession?: SessionMeta }> {
    const { tab, context, storeId } = await this.getContextForTab(params.tabId);
    if (!context.supported || typeof tab.id !== "number") {
      throw new Error("Open a supported website before importing cookies.");
    }

    const parsed = parseImportedCookies(
      params.rawText,
      context.hostname || context.rootDomain,
      context.origin.startsWith("https://")
    );

    const restoreRes = await this.cookies.restoreCookies(
      parsed,
      storeId,
      context.rootDomain
    );

    await chrome.tabs.reload(tab.id).catch(() => {});

    let savedSession: SessionMeta | undefined;
    if (params.saveAsName && params.saveAsName.trim()) {
      savedSession = await this.saveCurrentSession({
        tabId: tab.id,
        name: params.saveAsName.trim()
      });
    }

    return {
      restored: restoreRes.restored,
      failed: restoreRes.failed,
      savedSession
    };
  }

  async setSiteScope(params: {
    domainKey: string;
    scopeMode: ScopeMode;
  }): Promise<void> {
    await this.store.setSiteScope(params.domainKey, params.scopeMode);
  }

  async saveSiteGroup(group: SiteGroup): Promise<SiteGroup[]> {
    return this.store.saveSiteGroup({
      ...group,
      domains: group.domains.map(normalizeDomainInput).filter(Boolean)
    });
  }

  async deleteSiteGroup(groupId: string): Promise<SiteGroup[]> {
    return this.store.deleteSiteGroup(groupId);
  }

  async updateSettings(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
    return this.store.updateSettings(patch);
  }

  async getSettings(): Promise<ExtensionSettings> {
    return this.store.getSettings();
  }

  async setViewMode(mode: ViewMode): Promise<void> {
    await this.store.setViewMode(mode);
  }

  async exportSessions(params: {
    option: "current" | "all";
    siteKey?: string;
    passphrase?: string;
  }): Promise<{ filename: string; content: string; encrypted: boolean }> {
    const metas = await this.store.getAllSessionMetas();
    const siteGroups = await this.store.getSiteGroups();

    const filteredMetas =
      params.option === "current" && params.siteKey
        ? metas.filter((m) => m.siteKey === params.siteKey)
        : metas;

    const entries: ExportBundleV2["sessions"] = [];
    for (const meta of filteredMetas) {
      const payload = await this.store.getSessionPayload(meta.id);
      if (payload) {
        entries.push({ meta, payload });
      }
    }

    const bundle: ExportBundleV2 = {
      format: "session-switcher-pro",
      schemaVersion: 2,
      encrypted: false,
      exportedAt: new Date().toISOString(),
      siteGroups,
      sessions: entries
    };

    const rawJson = JSON.stringify(bundle, null, 2);
    const dateStamp = new Date().toISOString().slice(0, 10);

    if (params.passphrase && params.passphrase.trim().length > 0) {
      const envelope = await encryptExportPayload(rawJson, params.passphrase.trim());
      return {
        filename: `session-switcher-pro-${dateStamp}.encrypted.json`,
        content: JSON.stringify(envelope, null, 2),
        encrypted: true
      };
    }

    return {
      filename: `session-switcher-pro-${dateStamp}.json`,
      content: rawJson,
      encrypted: false
    };
  }

  async importSessions(params: {
    jsonText: string;
    passphrase?: string;
  }): Promise<{ importedCount: number; needsPassphrase?: boolean }> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(params.jsonText);
    } catch {
      throw new Error("Invalid JSON file.");
    }

    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as EncryptedExportEnvelopeV2).encrypted === true
    ) {
      if (!params.passphrase) {
        return { importedCount: 0, needsPassphrase: true };
      }
      const decryptedText = await decryptExportPayload(
        parsed as EncryptedExportEnvelopeV2,
        params.passphrase
      );
      parsed = JSON.parse(decryptedText);
    }

    if (!parsed || typeof parsed !== "object") {
      throw new Error("Unsupported backup format.");
    }

    const obj = parsed as Record<string, unknown>;
    const existingMetas = await this.store.getAllSessionMetas();
    const existingIds = new Set(existingMetas.map((m) => m.id));
    let importedCount = 0;

    if (obj.schemaVersion === 2 && Array.isArray(obj.sessions)) {
      const bundle = obj as unknown as ExportBundleV2;
      if (Array.isArray(bundle.siteGroups)) {
        const currentGroups = await this.store.getSiteGroups();
        const currentIds = new Set(currentGroups.map((g) => g.id));
        for (const g of bundle.siteGroups) {
          if (g && g.id && !currentIds.has(g.id)) {
            await this.store.saveSiteGroup(g);
          }
        }
      }

      for (const item of bundle.sessions) {
        if (!item?.meta || !item?.payload) continue;
        const newId = existingIds.has(item.meta.id) ? crypto.randomUUID() : item.meta.id;
        existingIds.add(newId);
        const meta: SessionMeta = {
          ...item.meta,
          id: newId,
          health:
            item.meta.health ||
            computeSessionHealth(item.payload.cookies || [], item.payload.originsStorage || {}),
          cookieFingerprint:
            item.meta.cookieFingerprint ||
            computeCookieFingerprint(item.payload.cookies || []),
          schemaVersion: 2
        };
        await this.store.saveSession(meta, item.payload);
        importedCount++;
      }
      return { importedCount };
    }

    if (Array.isArray(obj.sessions)) {
      const [siteGroups, siteScopes] = await Promise.all([
        this.store.getSiteGroups(),
        this.store.getSiteScopes()
      ]);
      const legacyArr = obj.sessions as LegacySessionV1[];
      for (let i = 0; i < legacyArr.length; i++) {
        const legacy = legacyArr[i];
        if (!legacy || !legacy.domain || !legacy.name) continue;
        const { meta, payload } = migrateLegacySessionEntry(
          legacy,
          i,
          siteGroups,
          siteScopes
        );
        if (existingIds.has(meta.id)) {
          meta.id = crypto.randomUUID();
        }
        existingIds.add(meta.id);
        await this.store.saveSession(meta, payload);
        importedCount++;
      }
      return { importedCount };
    }

    throw new Error("Invalid session backup format.");
  }

  async refreshBadgeForTab(tabId: number): Promise<void> {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab.url) {
        await chrome.action.setBadgeText({ text: "", tabId });
        return;
      }
      const [siteGroups, siteScopes, metas, activeMap] = await Promise.all([
        this.store.getSiteGroups(),
        this.store.getSiteScopes(),
        this.store.getAllSessionMetas(),
        this.store.getActiveSessionsMap()
      ]);
      const context = resolveSiteContext(tab.url, siteGroups, siteScopes);
      if (!context.supported) {
        await chrome.action.setBadgeText({ text: "", tabId });
        return;
      }
      const siteSessions = metas.filter((m) => m.siteKey === context.siteKey);
      const activeId = activeMap[context.siteKey] || null;
      await this.updateBadgeForContext(tabId, context, siteSessions, activeId);
    } catch {
      // Tab may have closed
    }
  }

  private async updateBadgeForContext(
    tabId: number,
    context: SiteContext,
    siteSessions: SessionMeta[],
    activeSessionId: string | null
  ): Promise<void> {
    try {
      if (!context.supported || !activeSessionId) {
        await chrome.action.setBadgeText({ text: "", tabId });
        return;
      }
      const active = siteSessions.find((s) => s.id === activeSessionId);
      if (!active) {
        await chrome.action.setBadgeText({ text: "", tabId });
        return;
      }
      await chrome.action.setBadgeText({ text: String(active.order), tabId });
      await chrome.action.setBadgeBackgroundColor({
        color: active.color || "#007AFF",
        tabId
      });
    } catch {
      // Ignore closed tab errors
    }
  }
}
