import type { ExtensionSettings, SiteGroup } from "./types.js";

export const STORAGE_KEYS = {
  SESSIONS_META: "v2_sessions_meta",
  PAYLOAD_PREFIX: "v2_payload_",
  ACTIVE_SESSIONS: "v2_active_sessions",
  PREVIOUS_ACTIVE_SESSIONS: "v2_prev_active_sessions",
  PROTECTED_COOKIES: "v2_protected_cookies",
  TRASH: "v2_trash",
  SETTINGS: "v2_settings",
  SITE_GROUPS: "v2_site_groups",
  SITE_SCOPES: "v2_site_scopes",
  VIEW_MODE: "v2_view_mode",
  UPDATE_STATE: "v2_update_state",
  MIGRATED_FROM_V1: "v2_migrated_v1",
  // Legacy v1 keys
  LEGACY_SESSIONS: "sessions",
  LEGACY_ACTIVE_SESSIONS: "activeSessions",
  LEGACY_VIEW_MODE: "viewMode",
  // Ephemeral restore gate keys
  PENDING_JOBS: "__ss_pending_jobs",
  PENDING_PAYLOAD_PREFIX: "__ss_pending_payload_"
} as const;

export const RESTORE_GATE_SCRIPT_ID = "ss_restore_gate";
export const RESTORE_GATE_WATCHDOG_ALARM = "ss_restore_gate_watchdog";
export const UPDATE_CHECK_ALARM = "ss_update_check_alarm";
export const DEFAULT_UPDATE_REPO = "kaylaradf/session-switcher-pro";

export const DEFAULT_SETTINGS: ExtensionSettings = {
  openMode: "sidepanel",
  autoSaveBeforeSwitch: true,
  captureIndexedDB: true,
  maxIdbDbSizeMB: 15,
  maxIdbTotalSizeMB: 30,
  parkAllMatchingTabs: true,
  clearCachesAndSW: true,
  navigationMode: "origin_root",
  theme: "system",
  autoCheckUpdates: true,
  updateRepo: DEFAULT_UPDATE_REPO
};

export const DEFAULT_SITE_GROUPS: SiteGroup[] = [
  {
    id: "meta-ecosystem",
    name: "Meta & Muse",
    domains: [
      "muse.ai",
      "meta.ai",
      "meta.com",
      "facebook.com",
      "instagram.com",
      "messenger.com",
      "threads.net",
      "oculus.com"
    ],
    enabled: true,
    builtIn: true
  },
  {
    id: "google-ecosystem",
    name: "Google Ecosystem",
    domains: [
      "google.com",
      "youtube.com",
      "googleusercontent.com",
      "googleapis.com"
    ],
    enabled: false,
    builtIn: true
  },
  {
    id: "microsoft-ecosystem",
    name: "Microsoft / Live",
    domains: [
      "microsoft.com",
      "live.com",
      "microsoftonline.com",
      "office.com",
      "outlook.com"
    ],
    enabled: false,
    builtIn: true
  },
  {
    id: "x-ecosystem",
    name: "X / Twitter",
    domains: ["x.com", "twitter.com"],
    enabled: false,
    builtIn: true
  }
];

// Refined Apple macOS Tahoe accent colors
export const SESSION_COLORS: string[] = [
  "#007AFF", // System Blue
  "#34C759", // System Green
  "#FF9500", // System Orange
  "#FF2D55", // System Pink / Rose
  "#30B0C7", // System Teal
  "#5856D6", // System Indigo
  "#FF3B30", // System Red
  "#64748B"  // Cool Graphite Slate
];

export const MESSAGE_ACTIONS = {
  INSPECT_SITE: "INSPECT_SITE",
  SAVE_CURRENT_SESSION: "SAVE_CURRENT_SESSION",
  SWITCH_SESSION: "SWITCH_SESSION",
  QUICK_SWAP_PREVIOUS: "QUICK_SWAP_PREVIOUS",
  SYNC_ACTIVE_SESSION: "SYNC_ACTIVE_SESSION",
  CREATE_CLEAN_SESSION: "CREATE_CLEAN_SESSION",
  UPDATE_SESSION_META: "UPDATE_SESSION_META",
  DUPLICATE_SESSION: "DUPLICATE_SESSION",
  TOGGLE_PIN_SESSION: "TOGGLE_PIN_SESSION",
  DELETE_SESSION: "DELETE_SESSION",
  CLEAR_SESSIONS: "CLEAR_SESSIONS",
  GET_SESSION_DETAILS: "GET_SESSION_DETAILS",
  GET_ALL_SITES_VAULT: "GET_ALL_SITES_VAULT",
  JUMP_AND_SWITCH_SESSION: "JUMP_AND_SWITCH_SESSION",
  OPEN_IN_PRIVATE_WINDOW: "OPEN_IN_PRIVATE_WINDOW",
  GET_LIVE_TOOLS: "GET_LIVE_TOOLS",
  TOGGLE_PROTECTED_COOKIE: "TOGGLE_PROTECTED_COOKIE",
  IMPORT_RAW_COOKIES: "IMPORT_RAW_COOKIES",
  EXPORT_COOKIES_FORMAT: "EXPORT_COOKIES_FORMAT",
  GET_TRASH: "GET_TRASH",
  RESTORE_FROM_TRASH: "RESTORE_FROM_TRASH",
  EMPTY_TRASH: "EMPTY_TRASH",
  SET_SITE_SCOPE: "SET_SITE_SCOPE",
  SAVE_SITE_GROUP: "SAVE_SITE_GROUP",
  DELETE_SITE_GROUP: "DELETE_SITE_GROUP",
  UPDATE_SETTINGS: "UPDATE_SETTINGS",
  SET_VIEW_MODE: "SET_VIEW_MODE",
  EXPORT_SESSIONS: "EXPORT_SESSIONS",
  IMPORT_SESSIONS: "IMPORT_SESSIONS",
  // OTA Update Checker
  CHECK_FOR_UPDATES: "CHECK_FOR_UPDATES",
  GET_UPDATE_STATE: "GET_UPDATE_STATE",
  DISMISS_UPDATE: "DISMISS_UPDATE",
  // Restore Gate <-> Background
  CLAIM_RESTORE_PAYLOAD: "CLAIM_RESTORE_PAYLOAD",
  RESTORE_GATE_DONE: "RESTORE_GATE_DONE",
  // Event broadcast
  WORKSPACE_UPDATED: "WORKSPACE_UPDATED"
} as const;

export const MAX_BLOB_BYTES = 2 * 1024 * 1024; // 2 MB per individual Blob/File in IDB
