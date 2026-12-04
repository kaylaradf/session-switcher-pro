import {
  MESSAGE_ACTIONS,
  RESTORE_GATE_WATCHDOG_ALARM,
  UPDATE_CHECK_ALARM
} from "../shared/constants.js";
import type { OpenMode } from "../shared/types.js";
import { BrowsingDataCleaner } from "./browsingDataCleaner.js";
import { CookieManager } from "./cookieManager.js";
import { MessageRouter, type ExtensionMessage } from "./messageRouter.js";
import { RestoreGateManager } from "./restoreGate.js";
import { SessionEngine } from "./sessionEngine.js";
import { SessionStore } from "./sessionStore.js";
import { StorageCapture } from "./storageCapture.js";
import { UpdateService } from "./updateService.js";

const store = new SessionStore();
const cookieManager = new CookieManager();
const storageCapture = new StorageCapture();
const cleaner = new BrowsingDataCleaner();
const restoreGate = new RestoreGateManager();
const updateService = new UpdateService(store);
const engine = new SessionEngine(
  store,
  cookieManager,
  storageCapture,
  cleaner,
  restoreGate
);

async function applyOpenModeBehavior(mode: OpenMode): Promise<void> {
  try {
    if (mode === "popup") {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
      await chrome.action.setPopup({ popup: "popup/index.html" });
    } else {
      await chrome.action.setPopup({ popup: "" });
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    }
  } catch (err) {
    console.warn("Failed to apply openMode behavior:", err);
  }
}

async function syncOpenModeFromSettings(): Promise<void> {
  try {
    const settings = await store.getSettings();
    await applyOpenModeBehavior(settings.openMode || "sidepanel");
  } catch {
    await applyOpenModeBehavior("sidepanel");
  }
}

function broadcastWorkspaceUpdate(): void {
  try {
    chrome.runtime
      .sendMessage({ type: MESSAGE_ACTIONS.WORKSPACE_UPDATED })
      .catch(() => {});
  } catch {
    // Ignore when no UI surface is open
  }
}

function registerContextMenus(): void {
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({
        id: "open-session-switcher-sidebar",
        title: "Open Session Switcher Sidebar",
        contexts: ["all"]
      });
    });
  } catch {
    // ignore
  }
}

const router = new MessageRouter(
  engine,
  restoreGate,
  updateService,
  applyOpenModeBehavior,
  broadcastWorkspaceUpdate
);

// Apply immediately when SW wakes up
void syncOpenModeFromSettings();

chrome.runtime.onInstalled.addListener(() => {
  store
    .ensureInitialized()
    .then(() => Promise.all([syncOpenModeFromSettings(), updateService.scheduleAlarm()]))
    .catch((err) => console.error("Init error:", err));
  registerContextMenus();
  restoreGate.cleanupStaleGates().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  store
    .ensureInitialized()
    .then(() => Promise.all([syncOpenModeFromSettings(), updateService.scheduleAlarm()]))
    .catch((err) => console.error("Startup init error:", err));
  registerContextMenus();
  restoreGate.cleanupStaleGates().catch(() => {});
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "open-session-switcher-sidebar" && tab?.windowId) {
    // Synchronous call inside user-gesture handler (no await before open!)
    chrome.sidePanel.open({ windowId: tab.windowId }).catch((err) => {
      console.warn("sidePanel.open failed:", err);
    });
  }
});

chrome.commands.onCommand.addListener((command) => {
  if (command === "quick-swap-previous") {
    engine
      .quickSwapPrevious()
      .then(() => broadcastWorkspaceUpdate())
      .catch((err) => console.warn("Quick swap failed:", err));
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  return router.handleMessage(message as ExtensionMessage, sender, sendResponse);
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  engine.refreshBadgeForTab(tabId).catch(() => {});
  broadcastWorkspaceUpdate();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === "complete") {
    engine.refreshBadgeForTab(tabId).catch(() => {});
    if (tab.active) {
      broadcastWorkspaceUpdate();
    }
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  restoreGate.handleTabRemoved(tabId).catch(() => {});
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RESTORE_GATE_WATCHDOG_ALARM) {
    restoreGate.cleanupStaleGates().catch(() => {});
  } else if (alarm.name === UPDATE_CHECK_ALARM) {
    updateService
      .checkForUpdates()
      .then(() => broadcastWorkspaceUpdate())
      .catch(() => {});
  }
});
