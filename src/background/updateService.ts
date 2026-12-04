import {
  DEFAULT_UPDATE_REPO,
  STORAGE_KEYS,
  UPDATE_CHECK_ALARM
} from "../shared/constants.js";
import type { UpdateCheckState } from "../shared/types.js";
import {
  type GitHubReleaseApiResponse,
  isValidGitHubRepoSlug,
  normalizeVersion,
  parseGitHubRelease
} from "../shared/updateChecker.js";
import type { SessionStore } from "./sessionStore.js";

const CHECK_PERIOD_MINUTES = 12 * 60; // 12 hours

export class UpdateService {
  constructor(private store: SessionStore) {}

  getCurrentVersion(): string {
    try {
      return normalizeVersion(chrome.runtime.getManifest().version || "2.2.0");
    } catch {
      return "2.2.0";
    }
  }

  async getUpdateState(): Promise<UpdateCheckState | null> {
    const res = await chrome.storage.local.get(STORAGE_KEYS.UPDATE_STATE);
    const saved = (res[STORAGE_KEYS.UPDATE_STATE] as UpdateCheckState | undefined) || null;
    if (!saved) return null;

    const currentVersion = this.getCurrentVersion();
    // If user upgraded the installed extension, clear stale hasUpdate flag automatically
    if (saved.currentVersion !== currentVersion && saved.latestVersion === currentVersion) {
      const updated: UpdateCheckState = {
        ...saved,
        currentVersion,
        hasUpdate: false
      };
      await chrome.storage.local.set({ [STORAGE_KEYS.UPDATE_STATE]: updated });
      return updated;
    }
    return saved;
  }

  async scheduleAlarm(): Promise<void> {
    try {
      const settings = await this.store.getSettings();
      if (!settings.autoCheckUpdates) {
        await chrome.alarms.clear(UPDATE_CHECK_ALARM);
        return;
      }
      await chrome.alarms.create(UPDATE_CHECK_ALARM, {
        delayInMinutes: 1,
        periodInMinutes: CHECK_PERIOD_MINUTES
      });
    } catch {
      // ignore alarm scheduling errors
    }
  }

  async checkForUpdates(repoOverride?: string): Promise<UpdateCheckState> {
    const settings = await this.store.getSettings();
    const repo = (repoOverride || settings.updateRepo || DEFAULT_UPDATE_REPO).trim();
    const currentVersion = this.getCurrentVersion();
    const prev = await this.getUpdateState();

    if (!isValidGitHubRepoSlug(repo)) {
      const errState: UpdateCheckState = {
        repo,
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        checkedAt: Date.now(),
        dismissedVersion: prev?.dismissedVersion,
        error: 'Invalid GitHub repo format. Expected "owner/repo".'
      };
      await chrome.storage.local.set({ [STORAGE_KEYS.UPDATE_STATE]: errState });
      return errState;
    }

    const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    try {
      const resp = await fetch(apiUrl, {
        method: "GET",
        headers: {
          Accept: "application/vnd.github+json"
        },
        cache: "no-store",
        signal: controller.signal
      });

      if (resp.status === 404) {
        const noReleaseState: UpdateCheckState = {
          repo,
          currentVersion,
          latestVersion: currentVersion,
          hasUpdate: false,
          releaseUrl: `https://github.com/${repo}/releases`,
          checkedAt: Date.now(),
          dismissedVersion: prev?.dismissedVersion,
          error: "No published GitHub releases found yet."
        };
        await chrome.storage.local.set({ [STORAGE_KEYS.UPDATE_STATE]: noReleaseState });
        return noReleaseState;
      }

      if (!resp.ok) {
        throw new Error(`GitHub API returned HTTP ${resp.status}`);
      }

      const json = (await resp.json()) as GitHubReleaseApiResponse;
      const state = parseGitHubRelease(
        json,
        currentVersion,
        repo,
        Date.now(),
        prev?.dismissedVersion
      );
      await chrome.storage.local.set({ [STORAGE_KEYS.UPDATE_STATE]: state });
      return state;
    } catch (err) {
      const message =
        err instanceof Error && err.name === "AbortError"
          ? "Update check timed out."
          : err instanceof Error
            ? err.message
            : String(err);

      const errState: UpdateCheckState = {
        repo,
        currentVersion,
        latestVersion: prev?.latestVersion || currentVersion,
        hasUpdate: prev?.hasUpdate || false,
        releaseName: prev?.releaseName,
        releaseNotes: prev?.releaseNotes,
        releaseUrl: prev?.releaseUrl || `https://github.com/${repo}/releases`,
        zipDownloadUrl: prev?.zipDownloadUrl,
        publishedAt: prev?.publishedAt,
        checkedAt: Date.now(),
        dismissedVersion: prev?.dismissedVersion,
        error: message
      };
      await chrome.storage.local.set({ [STORAGE_KEYS.UPDATE_STATE]: errState });
      return errState;
    } finally {
      clearTimeout(timer);
    }
  }

  async dismissUpdateVersion(version: string): Promise<UpdateCheckState | null> {
    const state = await this.getUpdateState();
    if (!state) return null;
    const updated: UpdateCheckState = {
      ...state,
      dismissedVersion: normalizeVersion(version)
    };
    await chrome.storage.local.set({ [STORAGE_KEYS.UPDATE_STATE]: updated });
    return updated;
  }
}
