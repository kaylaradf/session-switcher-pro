export type ScopeMode = "group" | "root" | "exact";

export type NavigationMode = "origin_root" | "keep_url" | "saved_url";
export type ThemeMode = "dark" | "light" | "system";
export type ViewMode = "list" | "grid";
export type OpenMode = "sidepanel" | "popup";
export type CookieExportFormat = "json" | "netscape" | "header" | "playwright";
export type SessionHealthStatus = "healthy" | "expiring" | "expired" | "unknown";

export interface SiteGroup {
  id: string;
  name: string;
  domains: string[];
  enabled: boolean;
  builtIn?: boolean;
}

export interface CookiePartitionKeyRecord {
  topLevelSite?: string;
  hasCrossSiteAncestor?: boolean;
}

export interface CookieRecord {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: chrome.cookies.SameSiteStatus | string;
  session: boolean;
  expirationDate?: number;
  hostOnly?: boolean;
  storeId?: string;
  partitionKey?: CookiePartitionKeyRecord;
}

export interface PartitionCapabilities {
  supportsPartitionKey: boolean;
  supportsHasCrossSiteAncestor: boolean;
}

export interface SerializedIDBIndex {
  name: string;
  keyPath: string | string[];
  unique: boolean;
  multiEntry: boolean;
}

export interface SerializedIDBRecord {
  key?: unknown;
  value: unknown;
}

export interface SerializedIDBStore {
  name: string;
  keyPath: string | string[] | null;
  autoIncrement: boolean;
  indexes: SerializedIDBIndex[];
  records: SerializedIDBRecord[];
}

export interface SerializedIDBDatabase {
  name: string;
  version: number;
  stores: SerializedIDBStore[];
  estimatedBytes?: number;
}

export interface OriginStorageSnapshot {
  origin: string;
  localStorage: Record<string, string>;
  sessionStorage: Record<string, string>;
  indexedDB: SerializedIDBDatabase[];
  skippedIdbDatabases: string[];
  warnings: string[];
}

export interface SessionStats {
  cookies: number;
  partitionedCookies: number;
  httpOnlyCookies: number;
  hostPrefixedCookies: number;
  localStorageKeys: number;
  sessionStorageKeys: number;
  idbDatabases: number;
  idbRecords: number;
  origins: string[];
  domains: string[];
}

export interface SessionHealthSummary {
  status: SessionHealthStatus;
  earliestAuthExpiry?: number;
  expiredCount: number;
  jwtCount: number;
  summary: string;
}

export interface SessionMeta {
  id: string;
  siteKey: string;
  scopeMode: ScopeMode;
  domains: string[];
  name: string;
  note?: string;
  color: string;
  order: number;
  createdAt: number;
  lastUsed: number;
  lastSyncedAt: number;
  landingUrl?: string;
  stats: SessionStats;
  schemaVersion: 2;
  pinned?: boolean;
  tags?: string[];
  health?: SessionHealthSummary;
  cookieFingerprint?: string;
}

export interface SessionPayload {
  cookies: CookieRecord[];
  originsStorage: Record<string, OriginStorageSnapshot>;
  capturedAt: number;
}

export interface ExtensionSettings {
  openMode: OpenMode;
  autoSaveBeforeSwitch: boolean;
  captureIndexedDB: boolean;
  maxIdbDbSizeMB: number;
  maxIdbTotalSizeMB: number;
  parkAllMatchingTabs: boolean;
  clearCachesAndSW: boolean;
  navigationMode: NavigationMode;
  theme: ThemeMode;
  autoCheckUpdates: boolean;
  updateRepo: string;
}

export interface UpdateCheckState {
  repo: string;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseName?: string;
  releaseNotes?: string;
  releaseUrl?: string;
  zipDownloadUrl?: string;
  publishedAt?: string;
  checkedAt: number;
  dismissedVersion?: string;
  error?: string;
}

export interface SwitchReport {
  sessionId: string;
  sessionName: string;
  restoredCookies: number;
  skippedExpiredCookies: number;
  failedCookies: number;
  restoredOrigins: number;
  restoredIdbDatabases: number;
  autoSavedPrevious: boolean;
  autoSavedSessionName?: string;
  parkedTabCount: number;
  protectedSkippedCount?: number;
  warnings: string[];
  durationMs: number;
}

export interface PrivateWindowReport {
  sessionId: string;
  sessionName: string;
  needsIncognitoPermission?: boolean;
  extensionSettingsUrl?: string;
  windowId?: number;
  tabId?: number;
  finalUrl?: string;
  restoredCookies: number;
  skippedExpiredCookies: number;
  failedCookies: number;
  restoredOrigins: number;
  restoredIdbDatabases: number;
  parkedTabCount: number;
  reusedIncognitoWindow: boolean;
  warnings: string[];
  durationMs: number;
}

export interface SiteContext {
  supported: boolean;
  url: string;
  origin: string;
  hostname: string;
  rootDomain: string;
  siteKey: string;
  scopeMode: ScopeMode;
  activeGroup: SiteGroup | null;
  matchedDomains: string[];
}

export interface LiveStats {
  cookies: number;
  partitionedCookies: number;
  httpOnlyCookies: number;
  localStorageKeys: number;
  sessionStorageKeys: number;
  idbDatabases: number;
  openMatchingTabs: number;
  storageReadError?: string;
}

export interface SiteInspection extends SiteContext {
  tabId: number;
  windowId: number;
  incognito: boolean;
  incognitoAllowed?: boolean;
  cookieStoreId: string;
  liveStats: LiveStats;
  sessions: SessionMeta[];
  activeSessionId: string | null;
  previousSessionId: string | null;
  hasLiveDrift: boolean;
  suggestedName: string;
  trashCount: number;
  protectedCount: number;
  updateState: UpdateCheckState | null;
  settings: ExtensionSettings;
  siteGroups: SiteGroup[];
  viewMode: ViewMode;
}

export interface SessionDetailView {
  meta: SessionMeta;
  payloadSummary: {
    cookieDomains: Record<string, number>;
    originBreakdown: Array<{
      origin: string;
      localStorageKeys: number;
      sessionStorageKeys: number;
      idbDatabases: Array<{ name: string; version: number; records: number }>;
      skippedIdbDatabases: string[];
    }>;
    jwts: DecodedJwtInfo[];
  };
}

export interface ProtectedCookieRule {
  id: string;
  domain: string;
  name: string;
}

export interface DeletedSessionEntry {
  meta: SessionMeta;
  payload: SessionPayload;
  deletedAt: number;
}

export interface DecodedJwtInfo {
  source: string;
  key: string;
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  exp?: number;
  iat?: number;
  sub?: string;
  email?: string;
  name?: string;
  isExpired: boolean;
}

export interface LiveCookieWithProtection extends CookieRecord {
  isProtected: boolean;
}

export interface LiveToolsInspection {
  supported: boolean;
  hostname: string;
  rootDomain: string;
  cookies: LiveCookieWithProtection[];
  jwts: DecodedJwtInfo[];
  protectedRules: ProtectedCookieRule[];
}

export interface AllSitesVaultGroup {
  siteKey: string;
  displayTitle: string;
  domains: string[];
  activeSessionId: string | null;
  sessions: SessionMeta[];
}

export interface PendingRestoreJob {
  jobId: string;
  tabId: number;
  targetOrigin: string;
  finalUrl: string;
  clearCachesAndSW: boolean;
  payloadStorageKey: string;
  createdAt: number;
  completed?: boolean;
}

export interface RestoreClaimResponse {
  shouldRestore: boolean;
  jobId?: string;
  finalUrl?: string;
  clearCachesAndSW?: boolean;
  snapshot?: OriginStorageSnapshot;
}

export interface LegacySessionV1 {
  id: string;
  domain: string;
  name: string;
  order?: number;
  createdAt?: number;
  lastUsed?: number;
  cookies?: CookieRecord[];
  localStorage?: Record<string, string>;
  sessionStorage?: Record<string, string>;
}

export interface ExportBundleV2 {
  format: "session-switcher-pro";
  schemaVersion: 2;
  encrypted: false;
  exportedAt: string;
  siteGroups?: SiteGroup[];
  sessions: Array<{
    meta: SessionMeta;
    payload: SessionPayload;
  }>;
}

export interface EncryptedExportEnvelopeV2 {
  format: "session-switcher-pro";
  schemaVersion: 2;
  encrypted: true;
  exportedAt: string;
  kdf: {
    name: "PBKDF2";
    hash: "SHA-256";
    iterations: number;
    salt: string;
  };
  cipher: {
    name: "AES-GCM";
    iv: string;
  };
  ciphertext: string;
}
