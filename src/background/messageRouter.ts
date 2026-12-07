import { MESSAGE_ACTIONS } from "../shared/constants.js";
import type {
  CookieExportFormat,
  ExtensionSettings,
  OpenMode,
  ScopeMode,
  SiteGroup,
  ViewMode
} from "../shared/types.js";
import type { RestoreGateManager } from "./restoreGate.js";
import type { SessionEngine } from "./sessionEngine.js";
import type { UpdateService } from "./updateService.js";

export interface ExtensionMessage {
  action: string;
  [key: string]: unknown;
}

const MUTATING_ACTIONS = new Set<string>([
  MESSAGE_ACTIONS.SAVE_CURRENT_SESSION,
  MESSAGE_ACTIONS.SWITCH_SESSION,
  MESSAGE_ACTIONS.QUICK_SWAP_PREVIOUS,
  MESSAGE_ACTIONS.SYNC_ACTIVE_SESSION,
  MESSAGE_ACTIONS.CREATE_CLEAN_SESSION,
  MESSAGE_ACTIONS.UPDATE_SESSION_META,
  MESSAGE_ACTIONS.DUPLICATE_SESSION,
  MESSAGE_ACTIONS.TOGGLE_PIN_SESSION,
  MESSAGE_ACTIONS.DELETE_SESSION,
  MESSAGE_ACTIONS.CLEAR_SESSIONS,
  MESSAGE_ACTIONS.JUMP_AND_SWITCH_SESSION,
  MESSAGE_ACTIONS.TOGGLE_PROTECTED_COOKIE,
  MESSAGE_ACTIONS.IMPORT_RAW_COOKIES,
  MESSAGE_ACTIONS.RESTORE_FROM_TRASH,
  MESSAGE_ACTIONS.EMPTY_TRASH,
  MESSAGE_ACTIONS.SET_SITE_SCOPE,
  MESSAGE_ACTIONS.SAVE_SITE_GROUP,
  MESSAGE_ACTIONS.DELETE_SITE_GROUP,
  MESSAGE_ACTIONS.UPDATE_SETTINGS,
  MESSAGE_ACTIONS.IMPORT_SESSIONS,
  MESSAGE_ACTIONS.CHECK_FOR_UPDATES,
  MESSAGE_ACTIONS.DISMISS_UPDATE
]);

export class MessageRouter {
  constructor(
    private engine: SessionEngine,
    private restoreGate: RestoreGateManager,
    private updateService: UpdateService,
    private onOpenModeChanged: (mode: OpenMode) => Promise<void>,
    private onBroadcastWorkspaceUpdate: () => void
  ) {}

  handleMessage(
    message: ExtensionMessage,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response: unknown) => void
  ): boolean {
    if (!message || typeof message !== "object" || !message.action) {
      sendResponse({ success: false, error: "Invalid message format." });
      return true;
    }

    this.dispatch(message, sender)
      .then((data) => {
        sendResponse({ success: true, data });
        if (MUTATING_ACTIONS.has(message.action)) {
          this.onBroadcastWorkspaceUpdate();
        }
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[MessageRouter] ${message.action} failed:`, err);
        sendResponse({ success: false, error: msg });
      });

    return true;
  }

  private async dispatch(
    message: ExtensionMessage,
    sender: chrome.runtime.MessageSender
  ): Promise<unknown> {
    switch (message.action) {
      case MESSAGE_ACTIONS.INSPECT_SITE:
        return this.engine.inspectSite(
          typeof message.tabId === "number" ? message.tabId : undefined
        );

      case MESSAGE_ACTIONS.SAVE_CURRENT_SESSION:
        return this.engine.saveCurrentSession({
          tabId: Number(message.tabId),
          name: String(message.name || ""),
          note: typeof message.note === "string" ? message.note : undefined,
          color: typeof message.color === "string" ? message.color : undefined,
          order: typeof message.order === "number" ? message.order : undefined,
          pinned: typeof message.pinned === "boolean" ? message.pinned : undefined,
          tags: Array.isArray(message.tags)
            ? (message.tags as string[])
            : undefined
        });

      case MESSAGE_ACTIONS.SWITCH_SESSION:
        return this.engine.switchToSession({
          sessionId: String(message.sessionId),
          tabId: Number(message.tabId)
        });

      case MESSAGE_ACTIONS.QUICK_SWAP_PREVIOUS:
        return this.engine.quickSwapPrevious(
          typeof message.tabId === "number" ? message.tabId : undefined
        );

      case MESSAGE_ACTIONS.SYNC_ACTIVE_SESSION:
        return this.engine.syncActiveSession({
          tabId: Number(message.tabId),
          sessionId:
            typeof message.sessionId === "string" ? message.sessionId : undefined
        });

      case MESSAGE_ACTIONS.CREATE_CLEAN_SESSION:
        return this.engine.createCleanSession({
          tabId: Number(message.tabId),
          autoSaveFirst:
            typeof message.autoSaveFirst === "boolean"
              ? message.autoSaveFirst
              : undefined
        });

      case MESSAGE_ACTIONS.UPDATE_SESSION_META:
        return this.engine.updateSessionMeta({
          sessionId: String(message.sessionId),
          name: String(message.name || ""),
          order: Number(message.order || 1),
          note: typeof message.note === "string" ? message.note : undefined,
          color: typeof message.color === "string" ? message.color : undefined,
          pinned: typeof message.pinned === "boolean" ? message.pinned : undefined,
          tags: Array.isArray(message.tags)
            ? (message.tags as string[])
            : undefined
        });

      case MESSAGE_ACTIONS.DUPLICATE_SESSION:
        return this.engine.duplicateSession(String(message.sessionId));

      case MESSAGE_ACTIONS.TOGGLE_PIN_SESSION:
        return this.engine.togglePinSession(String(message.sessionId));

      case MESSAGE_ACTIONS.DELETE_SESSION:
        await this.engine.deleteSession(String(message.sessionId));
        return { deleted: true };

      case MESSAGE_ACTIONS.CLEAR_SESSIONS:
        await this.engine.clearSessions({
          option: message.option === "all" ? "all" : "current",
          tabId: Number(message.tabId)
        });
        return { cleared: true };

      case MESSAGE_ACTIONS.GET_SESSION_DETAILS:
        return this.engine.getSessionDetails(String(message.sessionId));

      case MESSAGE_ACTIONS.GET_ALL_SITES_VAULT:
        return this.engine.getAllSitesVault();

      case MESSAGE_ACTIONS.JUMP_AND_SWITCH_SESSION:
        return this.engine.jumpAndSwitchSession({
          sessionId: String(message.sessionId),
          windowId:
            typeof message.windowId === "number" ? message.windowId : undefined
        });

      case MESSAGE_ACTIONS.OPEN_IN_PRIVATE_WINDOW:
        return this.engine.openSessionInPrivateWindow({
          sessionId: String(message.sessionId),
          sourceTabId:
            typeof message.sourceTabId === "number" ? message.sourceTabId : undefined
        });

      case MESSAGE_ACTIONS.GET_LIVE_TOOLS:
        return this.engine.getLiveTools(
          typeof message.tabId === "number" ? message.tabId : undefined
        );

      case MESSAGE_ACTIONS.TOGGLE_PROTECTED_COOKIE:
        return this.engine.toggleProtectedCookie(
          String(message.domain || ""),
          String(message.name || "")
        );

      case MESSAGE_ACTIONS.IMPORT_RAW_COOKIES:
        return this.engine.importRawCookies({
          tabId: Number(message.tabId),
          rawText: String(message.rawText || ""),
          saveAsName:
            typeof message.saveAsName === "string" ? message.saveAsName : undefined
        });

      case MESSAGE_ACTIONS.EXPORT_COOKIES_FORMAT:
        return this.engine.exportCookiesFormat({
          tabId: Number(message.tabId),
          format: (message.format as CookieExportFormat) || "json",
          sessionId:
            typeof message.sessionId === "string" ? message.sessionId : undefined
        });

      case MESSAGE_ACTIONS.GET_TRASH:
        return this.engine.getTrash();

      case MESSAGE_ACTIONS.RESTORE_FROM_TRASH:
        return this.engine.restoreFromTrash(String(message.sessionId));

      case MESSAGE_ACTIONS.EMPTY_TRASH:
        await this.engine.emptyTrash();
        return { emptied: true };

      case MESSAGE_ACTIONS.SET_SITE_SCOPE:
        await this.engine.setSiteScope({
          domainKey: String(message.domainKey),
          scopeMode: message.scopeMode as ScopeMode
        });
        return { updated: true };

      case MESSAGE_ACTIONS.SAVE_SITE_GROUP:
        return this.engine.saveSiteGroup(message.group as SiteGroup);

      case MESSAGE_ACTIONS.DELETE_SITE_GROUP:
        return this.engine.deleteSiteGroup(String(message.groupId));

      case MESSAGE_ACTIONS.UPDATE_SETTINGS: {
        const patch = (message.settings || {}) as Partial<ExtensionSettings>;
        const updated = await this.engine.updateSettings(patch);
        if (patch.openMode) {
          await this.onOpenModeChanged(updated.openMode);
        }
        if (typeof patch.autoCheckUpdates === "boolean") {
          await this.updateService.scheduleAlarm();
        }
        return updated;
      }

      case MESSAGE_ACTIONS.CHECK_FOR_UPDATES:
        return this.updateService.checkForUpdates(
          typeof message.repo === "string" ? message.repo : undefined
        );

      case MESSAGE_ACTIONS.GET_UPDATE_STATE:
        return this.updateService.getUpdateState();

      case MESSAGE_ACTIONS.DISMISS_UPDATE:
        return this.updateService.dismissUpdateVersion(String(message.version || ""));

      case MESSAGE_ACTIONS.SET_VIEW_MODE:
        await this.engine.setViewMode(
          message.viewMode === "grid" ? ("grid" as ViewMode) : ("list" as ViewMode)
        );
        return { updated: true };

      case MESSAGE_ACTIONS.EXPORT_SESSIONS:
        return this.engine.exportSessions({
          option: message.option === "current" ? "current" : "all",
          siteKey: typeof message.siteKey === "string" ? message.siteKey : undefined,
          passphrase:
            typeof message.passphrase === "string" ? message.passphrase : undefined
        });

      case MESSAGE_ACTIONS.IMPORT_SESSIONS:
        return this.engine.importSessions({
          jsonText: String(message.jsonText || ""),
          passphrase:
            typeof message.passphrase === "string" ? message.passphrase : undefined
        });

      case MESSAGE_ACTIONS.CLAIM_RESTORE_PAYLOAD: {
        const tabId = sender.tab?.id;
        if (typeof tabId !== "number") {
          return { shouldRestore: false };
        }
        return this.restoreGate.handleClaimRestorePayload(
          tabId,
          String(message.origin || "")
        );
      }

      case MESSAGE_ACTIONS.RESTORE_GATE_DONE: {
        const tabId = sender.tab?.id;
        if (typeof tabId !== "number") {
          return { ok: true };
        }
        return this.restoreGate.handleRestoreGateDone(tabId, String(message.jobId || ""));
      }

      case "WAIT_FOR_GATE_CLEAR":
        return this.restoreGate.waitForGateClear();

      default:
        throw new Error(`Unknown action: ${message.action}`);
    }
  }
}
