import { MESSAGE_ACTIONS } from "../shared/constants.js";
import type {
  AllSitesVaultGroup,
  CookieExportFormat,
  DeletedSessionEntry,
  ExtensionSettings,
  LiveToolsInspection,
  PrivateWindowReport,
  ProtectedCookieRule,
  ScopeMode,
  SessionDetailView,
  SessionMeta,
  SiteGroup,
  SiteInspection,
  SwitchReport,
  UpdateCheckState,
  ViewMode
} from "../shared/types.js";

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
}

export async function resolveTargetTabId(): Promise<number> {
  const params = new URLSearchParams(window.location.search);
  const explicitTabId = params.get("tabId");
  if (explicitTabId) {
    const parsed = Number(explicitTabId);
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }

  let tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tabs[0]?.id) {
    tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  }
  const activeTab = tabs[0];
  if (!activeTab || typeof activeTab.id !== "number") {
    throw new Error("No active browser tab found.");
  }
  return activeTab.id;
}

export async function sendCommand<T>(
  action: string,
  payload: Record<string, unknown> = {}
): Promise<T> {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage({ action, ...payload }, (response: ApiResponse<T>) => {
        if (chrome.runtime.lastError) {
          reject(
            new Error(
              chrome.runtime.lastError.message || "Could not reach extension service worker."
            )
          );
          return;
        }
        if (!response) {
          reject(new Error("Empty response from background service worker."));
          return;
        }
        if (!response.success) {
          reject(new Error(response.error || `Command ${action} failed.`));
          return;
        }
        resolve(response.data as T);
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export const uiApi = {
  inspectSite(tabId: number): Promise<SiteInspection> {
    return sendCommand<SiteInspection>(MESSAGE_ACTIONS.INSPECT_SITE, { tabId });
  },
  saveCurrentSession(params: {
    tabId: number;
    name: string;
    note?: string;
    color?: string;
    order?: number;
    pinned?: boolean;
    tags?: string[];
  }): Promise<SessionMeta> {
    return sendCommand<SessionMeta>(MESSAGE_ACTIONS.SAVE_CURRENT_SESSION, params);
  },
  switchSession(sessionId: string, tabId: number): Promise<SwitchReport> {
    return sendCommand<SwitchReport>(MESSAGE_ACTIONS.SWITCH_SESSION, { sessionId, tabId });
  },
  quickSwapPrevious(tabId: number): Promise<SwitchReport> {
    return sendCommand<SwitchReport>(MESSAGE_ACTIONS.QUICK_SWAP_PREVIOUS, { tabId });
  },
  syncActiveSession(tabId: number, sessionId?: string): Promise<SessionMeta> {
    return sendCommand<SessionMeta>(MESSAGE_ACTIONS.SYNC_ACTIVE_SESSION, {
      tabId,
      sessionId
    });
  },
  createCleanSession(tabId: number, autoSaveFirst?: boolean): Promise<{
    autoSavedPrevious: boolean;
    parkedTabCount: number;
    protectedSkippedCount: number;
    warnings: string[];
  }> {
    return sendCommand(MESSAGE_ACTIONS.CREATE_CLEAN_SESSION, { tabId, autoSaveFirst });
  },
  updateSessionMeta(params: {
    sessionId: string;
    name: string;
    order: number;
    note?: string;
    color?: string;
    pinned?: boolean;
    tags?: string[];
  }): Promise<SessionMeta> {
    return sendCommand<SessionMeta>(MESSAGE_ACTIONS.UPDATE_SESSION_META, params);
  },
  duplicateSession(sessionId: string): Promise<SessionMeta> {
    return sendCommand<SessionMeta>(MESSAGE_ACTIONS.DUPLICATE_SESSION, { sessionId });
  },
  togglePinSession(sessionId: string): Promise<SessionMeta> {
    return sendCommand<SessionMeta>(MESSAGE_ACTIONS.TOGGLE_PIN_SESSION, { sessionId });
  },
  deleteSession(sessionId: string): Promise<{ deleted: boolean }> {
    return sendCommand(MESSAGE_ACTIONS.DELETE_SESSION, { sessionId });
  },
  getTrash(): Promise<DeletedSessionEntry[]> {
    return sendCommand<DeletedSessionEntry[]>(MESSAGE_ACTIONS.GET_TRASH);
  },
  restoreFromTrash(sessionId: string): Promise<SessionMeta> {
    return sendCommand<SessionMeta>(MESSAGE_ACTIONS.RESTORE_FROM_TRASH, { sessionId });
  },
  emptyTrash(): Promise<{ emptied: boolean }> {
    return sendCommand(MESSAGE_ACTIONS.EMPTY_TRASH);
  },
  clearSessions(option: "current" | "all", tabId: number): Promise<{ cleared: boolean }> {
    return sendCommand(MESSAGE_ACTIONS.CLEAR_SESSIONS, { option, tabId });
  },
  getSessionDetails(sessionId: string): Promise<SessionDetailView> {
    return sendCommand<SessionDetailView>(MESSAGE_ACTIONS.GET_SESSION_DETAILS, {
      sessionId
    });
  },
  getAllSitesVault(): Promise<AllSitesVaultGroup[]> {
    return sendCommand<AllSitesVaultGroup[]>(MESSAGE_ACTIONS.GET_ALL_SITES_VAULT);
  },
  jumpAndSwitchSession(sessionId: string, windowId?: number): Promise<SwitchReport> {
    return sendCommand<SwitchReport>(MESSAGE_ACTIONS.JUMP_AND_SWITCH_SESSION, {
      sessionId,
      windowId
    });
  },
  openInPrivateWindow(sessionId: string, sourceTabId?: number): Promise<PrivateWindowReport> {
    return sendCommand<PrivateWindowReport>(MESSAGE_ACTIONS.OPEN_IN_PRIVATE_WINDOW, {
      sessionId,
      sourceTabId
    });
  },
  getLiveTools(tabId: number): Promise<LiveToolsInspection> {
    return sendCommand<LiveToolsInspection>(MESSAGE_ACTIONS.GET_LIVE_TOOLS, { tabId });
  },
  toggleProtectedCookie(
    domain: string,
    name: string
  ): Promise<{ rules: ProtectedCookieRule[]; protected: boolean }> {
    return sendCommand(MESSAGE_ACTIONS.TOGGLE_PROTECTED_COOKIE, { domain, name });
  },
  exportCookiesFormat(
    tabId: number,
    format: CookieExportFormat,
    sessionId?: string
  ): Promise<{ content: string; filename: string; count: number }> {
    return sendCommand(MESSAGE_ACTIONS.EXPORT_COOKIES_FORMAT, {
      tabId,
      format,
      sessionId
    });
  },
  importRawCookies(
    tabId: number,
    rawText: string,
    saveAsName?: string
  ): Promise<{ restored: number; failed: number; savedSession?: SessionMeta }> {
    return sendCommand(MESSAGE_ACTIONS.IMPORT_RAW_COOKIES, {
      tabId,
      rawText,
      saveAsName
    });
  },
  setSiteScope(domainKey: string, scopeMode: ScopeMode): Promise<{ updated: boolean }> {
    return sendCommand(MESSAGE_ACTIONS.SET_SITE_SCOPE, { domainKey, scopeMode });
  },
  saveSiteGroup(group: SiteGroup): Promise<SiteGroup[]> {
    return sendCommand<SiteGroup[]>(MESSAGE_ACTIONS.SAVE_SITE_GROUP, { group });
  },
  deleteSiteGroup(groupId: string): Promise<SiteGroup[]> {
    return sendCommand<SiteGroup[]>(MESSAGE_ACTIONS.DELETE_SITE_GROUP, { groupId });
  },
  updateSettings(settings: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
    return sendCommand<ExtensionSettings>(MESSAGE_ACTIONS.UPDATE_SETTINGS, { settings });
  },
  setViewMode(viewMode: ViewMode): Promise<{ updated: boolean }> {
    return sendCommand(MESSAGE_ACTIONS.SET_VIEW_MODE, { viewMode });
  },
  exportSessions(params: {
    option: "current" | "all";
    siteKey?: string;
    passphrase?: string;
  }): Promise<{ filename: string; content: string; encrypted: boolean }> {
    return sendCommand(MESSAGE_ACTIONS.EXPORT_SESSIONS, params);
  },
  importSessions(params: {
    jsonText: string;
    passphrase?: string;
  }): Promise<{ importedCount: number; needsPassphrase?: boolean }> {
    return sendCommand(MESSAGE_ACTIONS.IMPORT_SESSIONS, params);
  },
  checkForUpdates(repo?: string): Promise<UpdateCheckState> {
    return sendCommand<UpdateCheckState>(MESSAGE_ACTIONS.CHECK_FOR_UPDATES, { repo });
  },
  getUpdateState(): Promise<UpdateCheckState | null> {
    return sendCommand<UpdateCheckState | null>(MESSAGE_ACTIONS.GET_UPDATE_STATE);
  },
  dismissUpdate(version: string): Promise<UpdateCheckState | null> {
    return sendCommand<UpdateCheckState | null>(MESSAGE_ACTIONS.DISMISS_UPDATE, { version });
  }
};
