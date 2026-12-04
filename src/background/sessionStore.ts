import {
  DEFAULT_SETTINGS,
  DEFAULT_SITE_GROUPS,
  STORAGE_KEYS
} from "../shared/constants.js";
import { normalizeDomainInput } from "../shared/domain.js";
import { migrateLegacySessions } from "../shared/migration.js";
import type {
  DeletedSessionEntry,
  ExtensionSettings,
  LegacySessionV1,
  ProtectedCookieRule,
  ScopeMode,
  SessionMeta,
  SessionPayload,
  SiteGroup,
  ViewMode
} from "../shared/types.js";

export class SessionStore {
  private initPromise: Promise<void> | null = null;

  async ensureInitialized(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.runInitialization();
    }
    return this.initPromise;
  }

  private async runInitialization(): Promise<void> {
    const existing = await chrome.storage.local.get([
      STORAGE_KEYS.MIGRATED_FROM_V1,
      STORAGE_KEYS.SESSIONS_META,
      STORAGE_KEYS.SITE_GROUPS,
      STORAGE_KEYS.SETTINGS,
      STORAGE_KEYS.LEGACY_SESSIONS,
      STORAGE_KEYS.LEGACY_ACTIVE_SESSIONS,
      STORAGE_KEYS.LEGACY_VIEW_MODE
    ]);

    if (!existing[STORAGE_KEYS.SETTINGS]) {
      await chrome.storage.local.set({
        [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS }
      });
    }

    if (!existing[STORAGE_KEYS.SITE_GROUPS]) {
      await chrome.storage.local.set({
        [STORAGE_KEYS.SITE_GROUPS]: DEFAULT_SITE_GROUPS.map((g) => ({
          ...g,
          domains: [...g.domains]
        }))
      });
    } else {
      // Ensure any new built-in groups exist if missing
      const currentGroups = existing[STORAGE_KEYS.SITE_GROUPS] as SiteGroup[];
      const ids = new Set(currentGroups.map((g) => g.id));
      let added = false;
      for (const def of DEFAULT_SITE_GROUPS) {
        if (!ids.has(def.id)) {
          currentGroups.push({ ...def, domains: [...def.domains] });
          added = true;
        }
      }
      if (added) {
        await chrome.storage.local.set({ [STORAGE_KEYS.SITE_GROUPS]: currentGroups });
      }
    }

    if (!existing[STORAGE_KEYS.MIGRATED_FROM_V1]) {
      const legacySessions =
        (existing[STORAGE_KEYS.LEGACY_SESSIONS] as LegacySessionV1[]) || [];
      const legacyActive =
        (existing[STORAGE_KEYS.LEGACY_ACTIVE_SESSIONS] as Record<string, string>) || {};
      const legacyViewMode = existing[STORAGE_KEYS.LEGACY_VIEW_MODE] as ViewMode | undefined;

      if (legacySessions.length > 0 && !existing[STORAGE_KEYS.SESSIONS_META]) {
        const siteGroups = await this.getSiteGroups();
        const siteScopes = await this.getSiteScopes();
        const migrated = migrateLegacySessions(
          legacySessions,
          legacyActive,
          siteGroups,
          siteScopes
        );
        const writes: Record<string, unknown> = {
          [STORAGE_KEYS.SESSIONS_META]: migrated.metas,
          [STORAGE_KEYS.ACTIVE_SESSIONS]: migrated.activeSessions,
          [STORAGE_KEYS.MIGRATED_FROM_V1]: true
        };
        if (legacyViewMode === "list" || legacyViewMode === "grid") {
          writes[STORAGE_KEYS.VIEW_MODE] = legacyViewMode;
        }
        for (const [id, payload] of Object.entries(migrated.payloads)) {
          writes[`${STORAGE_KEYS.PAYLOAD_PREFIX}${id}`] = payload;
        }
        await chrome.storage.local.set(writes);
      } else {
        const writes: Record<string, unknown> = {
          [STORAGE_KEYS.MIGRATED_FROM_V1]: true
        };
        if (!existing[STORAGE_KEYS.SESSIONS_META]) {
          writes[STORAGE_KEYS.SESSIONS_META] = [];
        }
        if (legacyViewMode === "list" || legacyViewMode === "grid") {
          writes[STORAGE_KEYS.VIEW_MODE] = legacyViewMode;
        }
        await chrome.storage.local.set(writes);
      }
    }
  }

  async getSettings(): Promise<ExtensionSettings> {
    await this.ensureInitialized();
    const res = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
    return { ...DEFAULT_SETTINGS, ...(res[STORAGE_KEYS.SETTINGS] || {}) };
  }

  async updateSettings(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
    const current = await this.getSettings();
    const updated: ExtensionSettings = { ...current, ...patch };
    await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: updated });
    return updated;
  }

  async getSiteGroups(): Promise<SiteGroup[]> {
    const res = await chrome.storage.local.get(STORAGE_KEYS.SITE_GROUPS);
    const groups = res[STORAGE_KEYS.SITE_GROUPS] as SiteGroup[] | undefined;
    if (!groups || !Array.isArray(groups)) {
      return DEFAULT_SITE_GROUPS.map((g) => ({ ...g, domains: [...g.domains] }));
    }
    return groups;
  }

  async saveSiteGroup(group: SiteGroup): Promise<SiteGroup[]> {
    await this.ensureInitialized();
    const groups = await this.getSiteGroups();
    const cleanedDomains = Array.from(
      new Set(group.domains.map(normalizeDomainInput).filter(Boolean))
    );
    const nextGroup: SiteGroup = {
      ...group,
      id: group.id || `custom-${crypto.randomUUID().slice(0, 8)}`,
      name: group.name.trim() || "Custom Group",
      domains: cleanedDomains
    };

    const idx = groups.findIndex((g) => g.id === nextGroup.id);
    if (idx >= 0) {
      groups[idx] = nextGroup;
    } else {
      groups.push(nextGroup);
    }

    await chrome.storage.local.set({ [STORAGE_KEYS.SITE_GROUPS]: groups });
    return groups;
  }

  async deleteSiteGroup(groupId: string): Promise<SiteGroup[]> {
    await this.ensureInitialized();
    const groups = await this.getSiteGroups();
    const target = groups.find((g) => g.id === groupId);
    if (!target || target.builtIn) {
      throw new Error("Built-in site groups cannot be deleted; disable them instead.");
    }
    const filtered = groups.filter((g) => g.id !== groupId);
    await chrome.storage.local.set({ [STORAGE_KEYS.SITE_GROUPS]: filtered });
    return filtered;
  }

  async getSiteScopes(): Promise<Record<string, ScopeMode>> {
    const res = await chrome.storage.local.get(STORAGE_KEYS.SITE_SCOPES);
    return (res[STORAGE_KEYS.SITE_SCOPES] as Record<string, ScopeMode>) || {};
  }

  async setSiteScope(domainKey: string, scope: ScopeMode): Promise<Record<string, ScopeMode>> {
    await this.ensureInitialized();
    const scopes = await this.getSiteScopes();
    scopes[domainKey.toLowerCase()] = scope;
    await chrome.storage.local.set({ [STORAGE_KEYS.SITE_SCOPES]: scopes });
    return scopes;
  }

  async getViewMode(): Promise<ViewMode> {
    await this.ensureInitialized();
    const res = await chrome.storage.local.get(STORAGE_KEYS.VIEW_MODE);
    return res[STORAGE_KEYS.VIEW_MODE] === "grid" ? "grid" : "list";
  }

  async setViewMode(mode: ViewMode): Promise<void> {
    await this.ensureInitialized();
    await chrome.storage.local.set({ [STORAGE_KEYS.VIEW_MODE]: mode });
  }

  async getAllSessionMetas(): Promise<SessionMeta[]> {
    await this.ensureInitialized();
    const res = await chrome.storage.local.get(STORAGE_KEYS.SESSIONS_META);
    return (res[STORAGE_KEYS.SESSIONS_META] as SessionMeta[]) || [];
  }

  async saveAllSessionMetas(metas: SessionMeta[]): Promise<void> {
    await chrome.storage.local.set({ [STORAGE_KEYS.SESSIONS_META]: metas });
  }

  async getSessionPayload(sessionId: string): Promise<SessionPayload | null> {
    await this.ensureInitialized();
    const key = `${STORAGE_KEYS.PAYLOAD_PREFIX}${sessionId}`;
    const res = await chrome.storage.local.get(key);
    return (res[key] as SessionPayload) || null;
  }

  async saveSession(meta: SessionMeta, payload: SessionPayload): Promise<void> {
    await this.ensureInitialized();
    const metas = await this.getAllSessionMetas();
    const idx = metas.findIndex((m) => m.id === meta.id);
    if (idx >= 0) {
      metas[idx] = meta;
    } else {
      metas.push(meta);
    }
    await chrome.storage.local.set({
      [STORAGE_KEYS.SESSIONS_META]: metas,
      [`${STORAGE_KEYS.PAYLOAD_PREFIX}${meta.id}`]: payload
    });
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.ensureInitialized();
    const metas = await this.getAllSessionMetas();
    const target = metas.find((m) => m.id === sessionId);
    if (!target) return;

    const payload = await this.getSessionPayload(sessionId);
    if (payload) {
      await this.pushToTrash(target, payload);
    }

    const remaining = metas.filter((m) => m.id !== sessionId);
    for (const m of remaining) {
      if (m.siteKey === target.siteKey && m.order > target.order) {
        m.order--;
      }
    }

    const [active, prev] = await Promise.all([
      this.getActiveSessionsMap(),
      this.getPreviousActiveMap()
    ]);
    if (active[target.siteKey] === sessionId) {
      delete active[target.siteKey];
    }
    if (prev[target.siteKey] === sessionId) {
      delete prev[target.siteKey];
    }

    await chrome.storage.local.set({
      [STORAGE_KEYS.SESSIONS_META]: remaining,
      [STORAGE_KEYS.ACTIVE_SESSIONS]: active,
      [STORAGE_KEYS.PREVIOUS_ACTIVE_SESSIONS]: prev
    });
    await chrome.storage.local.remove(`${STORAGE_KEYS.PAYLOAD_PREFIX}${sessionId}`);
  }

  async deleteSessionsForSiteKey(siteKey: string): Promise<void> {
    await this.ensureInitialized();
    const metas = await this.getAllSessionMetas();
    const toRemove = metas.filter((m) => m.siteKey === siteKey).map((m) => m.id);
    const remaining = metas.filter((m) => m.siteKey !== siteKey);
    const [active, prev] = await Promise.all([
      this.getActiveSessionsMap(),
      this.getPreviousActiveMap()
    ]);
    delete active[siteKey];
    delete prev[siteKey];

    await chrome.storage.local.set({
      [STORAGE_KEYS.SESSIONS_META]: remaining,
      [STORAGE_KEYS.ACTIVE_SESSIONS]: active,
      [STORAGE_KEYS.PREVIOUS_ACTIVE_SESSIONS]: prev
    });
    if (toRemove.length > 0) {
      await chrome.storage.local.remove(
        toRemove.map((id) => `${STORAGE_KEYS.PAYLOAD_PREFIX}${id}`)
      );
    }
  }

  async deleteAllSessions(): Promise<void> {
    await this.ensureInitialized();
    const metas = await this.getAllSessionMetas();
    const payloadKeys = metas.map((m) => `${STORAGE_KEYS.PAYLOAD_PREFIX}${m.id}`);
    await chrome.storage.local.set({
      [STORAGE_KEYS.SESSIONS_META]: [],
      [STORAGE_KEYS.ACTIVE_SESSIONS]: {},
      [STORAGE_KEYS.PREVIOUS_ACTIVE_SESSIONS]: {}
    });
    if (payloadKeys.length > 0) {
      await chrome.storage.local.remove(payloadKeys);
    }
  }

  async getActiveSessionsMap(): Promise<Record<string, string>> {
    await this.ensureInitialized();
    const res = await chrome.storage.local.get(STORAGE_KEYS.ACTIVE_SESSIONS);
    return (res[STORAGE_KEYS.ACTIVE_SESSIONS] as Record<string, string>) || {};
  }

  async setActiveSessionForSite(siteKey: string, sessionId: string | null): Promise<void> {
    const active = await this.getActiveSessionsMap();
    if (sessionId) {
      active[siteKey] = sessionId;
    } else {
      delete active[siteKey];
    }
    await chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_SESSIONS]: active });
  }

  async getPreviousActiveMap(): Promise<Record<string, string>> {
    await this.ensureInitialized();
    const res = await chrome.storage.local.get(STORAGE_KEYS.PREVIOUS_ACTIVE_SESSIONS);
    return (res[STORAGE_KEYS.PREVIOUS_ACTIVE_SESSIONS] as Record<string, string>) || {};
  }

  async setPreviousActiveForSite(siteKey: string, sessionId: string | null): Promise<void> {
    const prev = await this.getPreviousActiveMap();
    if (sessionId) {
      prev[siteKey] = sessionId;
    } else {
      delete prev[siteKey];
    }
    await chrome.storage.local.set({ [STORAGE_KEYS.PREVIOUS_ACTIVE_SESSIONS]: prev });
  }

  async getProtectedCookies(): Promise<ProtectedCookieRule[]> {
    await this.ensureInitialized();
    const res = await chrome.storage.local.get(STORAGE_KEYS.PROTECTED_COOKIES);
    return (res[STORAGE_KEYS.PROTECTED_COOKIES] as ProtectedCookieRule[]) || [];
  }

  async toggleProtectedCookie(
    domain: string,
    name: string
  ): Promise<{ rules: ProtectedCookieRule[]; protected: boolean }> {
    const rules = await this.getProtectedCookies();
    const cleanDomain = domain.trim().toLowerCase().replace(/^\.+/, "");
    const existingIdx = rules.findIndex(
      (r) => r.name === name && r.domain === cleanDomain
    );
    let isNowProtected = false;
    if (existingIdx >= 0) {
      rules.splice(existingIdx, 1);
      isNowProtected = false;
    } else {
      rules.push({
        id: crypto.randomUUID(),
        domain: cleanDomain,
        name
      });
      isNowProtected = true;
    }
    await chrome.storage.local.set({ [STORAGE_KEYS.PROTECTED_COOKIES]: rules });
    return { rules, protected: isNowProtected };
  }

  async getTrash(): Promise<DeletedSessionEntry[]> {
    await this.ensureInitialized();
    const res = await chrome.storage.local.get(STORAGE_KEYS.TRASH);
    const items = (res[STORAGE_KEYS.TRASH] as DeletedSessionEntry[]) || [];
    const cutoff = Date.now() - 24 * 3600 * 1000;
    const fresh = items.filter((i) => i.deletedAt >= cutoff).slice(0, 5);
    if (fresh.length !== items.length) {
      await chrome.storage.local.set({ [STORAGE_KEYS.TRASH]: fresh });
    }
    return fresh;
  }

  async pushToTrash(meta: SessionMeta, payload: SessionPayload): Promise<void> {
    const current = await this.getTrash();
    const filtered = current.filter((i) => i.meta.id !== meta.id);
    const next: DeletedSessionEntry[] = [
      { meta, payload, deletedAt: Date.now() },
      ...filtered
    ].slice(0, 5);
    await chrome.storage.local.set({ [STORAGE_KEYS.TRASH]: next });
  }

  async restoreFromTrash(sessionId: string): Promise<SessionMeta> {
    const trash = await this.getTrash();
    const idx = trash.findIndex((i) => i.meta.id === sessionId);
    if (idx < 0) {
      throw new Error("Deleted session expired or not found in trash.");
    }
    const [entry] = trash.splice(idx, 1);
    await chrome.storage.local.set({ [STORAGE_KEYS.TRASH]: trash });

    const metas = await this.getAllSessionMetas();
    const siteSessions = metas.filter((m) => m.siteKey === entry.meta.siteKey);
    const maxOrder =
      siteSessions.length > 0 ? Math.max(...siteSessions.map((s) => s.order || 0)) : 0;
    const restoredMeta: SessionMeta = {
      ...entry.meta,
      order: maxOrder + 1
    };
    await this.saveSession(restoredMeta, entry.payload);
    return restoredMeta;
  }

  async emptyTrash(): Promise<void> {
    await chrome.storage.local.set({ [STORAGE_KEYS.TRASH]: [] });
  }
}
