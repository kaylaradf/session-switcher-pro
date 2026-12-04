import type {
  AllSitesVaultGroup,
  DeletedSessionEntry,
  LiveToolsInspection,
  SiteInspection
} from "../shared/types.js";

export type MainTab = "site" | "all" | "tools";

export interface UiState {
  activeTab: MainTab;
  tabId: number | null;
  windowId: number;
  inspection: SiteInspection | null;
  vault: AllSitesVaultGroup[];
  trash: DeletedSessionEntry[];
  liveTools: LiveToolsInspection | null;
  searchQuery: string;
  activeTagFilter: string;
  allSitesQuery: string;
  cookieQuery: string;
  editingSessionId: string | null;
  selectedColor: string;
  confirmAction: (() => Promise<void>) | null;
  undoAction: (() => Promise<void>) | null;
  pendingImportText: string | null;
}

export function createInitialUiState(): UiState {
  return {
    activeTab: "site",
    tabId: null,
    windowId: -1,
    inspection: null,
    vault: [],
    trash: [],
    liveTools: null,
    searchQuery: "",
    activeTagFilter: "",
    allSitesQuery: "",
    cookieQuery: "",
    editingSessionId: null,
    selectedColor: "#007AFF",
    confirmAction: null,
    undoAction: null,
    pendingImportText: null
  };
}

export function formatRelativeTime(timestamp: number): string {
  if (!timestamp) return "Never";
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return "Just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

export function formatEpochDate(epochSec?: number): string {
  if (!epochSec) return "Session";
  return new Date(epochSec * 1000).toLocaleString();
}

export function escapeHtml(str: string): string {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}
