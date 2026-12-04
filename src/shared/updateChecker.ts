import type { UpdateCheckState } from "./types.js";

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, "");
}

/**
 * Returns:
 *   1 if version `a` > version `b`
 *  -1 if version `a` < version `b`
 *   0 if equal
 */
export function compareSemver(a: string, b: string): number {
  const cleanA = normalizeVersion(a);
  const cleanB = normalizeVersion(b);

  const [coreA, preA] = cleanA.split("-", 2);
  const [coreB, preB] = cleanB.split("-", 2);

  const partsA = coreA.split(".").map((n) => parseInt(n, 10) || 0);
  const partsB = coreB.split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(partsA.length, partsB.length, 3);

  for (let i = 0; i < len; i++) {
    const numA = partsA[i] ?? 0;
    const numB = partsB[i] ?? 0;
    if (numA > numB) return 1;
    if (numA < numB) return -1;
  }

  // Stable release > prerelease
  if (!preA && preB) return 1;
  if (preA && !preB) return -1;
  if (preA && preB) {
    if (preA > preB) return 1;
    if (preA < preB) return -1;
  }
  return 0;
}

export interface GitHubReleaseAsset {
  name?: string;
  browser_download_url?: string;
}

export interface GitHubReleaseApiResponse {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  assets?: GitHubReleaseAsset[];
}

export function isValidGitHubRepoSlug(slug: string): boolean {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug.trim());
}

export function parseGitHubRelease(
  release: GitHubReleaseApiResponse,
  currentVersion: string,
  repo: string,
  checkedAt = Date.now(),
  previousDismissedVersion?: string
): UpdateCheckState {
  const tag = release.tag_name || release.name || currentVersion;
  const latestVersion = normalizeVersion(tag);
  const normCurrent = normalizeVersion(currentVersion);
  const hasUpdate = compareSemver(latestVersion, normCurrent) > 0;

  const assets = Array.isArray(release.assets) ? release.assets : [];
  const zipAsset =
    assets.find(
      (a) =>
        typeof a.name === "string" &&
        a.name.toLowerCase().endsWith(".zip") &&
        a.name.toLowerCase().includes("chrome")
    ) ||
    assets.find(
      (a) => typeof a.name === "string" && a.name.toLowerCase().endsWith(".zip")
    );

  return {
    repo,
    currentVersion: normCurrent,
    latestVersion,
    hasUpdate,
    releaseName: release.name || `v${latestVersion}`,
    releaseNotes: (release.body || "").trim(),
    releaseUrl:
      release.html_url || `https://github.com/${repo}/releases/tag/v${latestVersion}`,
    zipDownloadUrl: zipAsset?.browser_download_url,
    publishedAt: release.published_at,
    checkedAt,
    dismissedVersion: previousDismissedVersion
  };
}
