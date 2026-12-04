import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeVersion,
  compareSemver,
  isValidGitHubRepoSlug,
  parseGitHubRelease
} from "../../src/shared/updateChecker.js";

test("normalizeVersion strips leading v and whitespace", () => {
  assert.equal(normalizeVersion("v2.2.0"), "2.2.0");
  assert.equal(normalizeVersion("  V2.3.1-beta.1  "), "2.3.1-beta.1");
  assert.equal(normalizeVersion("2.2.0"), "2.2.0");
});

test("compareSemver compares major, minor, patch, and prerelease accurately", () => {
  assert.equal(compareSemver("2.2.0", "2.2.0"), 0);
  assert.equal(compareSemver("v2.2.0", "2.2.0"), 0);
  assert.equal(compareSemver("2.3.0", "2.2.9"), 1);
  assert.equal(compareSemver("3.0.0", "2.9.9"), 1);
  assert.equal(compareSemver("2.2.1", "2.2.0"), 1);
  assert.equal(compareSemver("2.1.9", "2.2.0"), -1);
  assert.equal(compareSemver("2.2.0", "2.2.0-rc.1"), 1);
  assert.equal(compareSemver("2.2.0-beta.2", "2.2.0-beta.1"), 1);
  assert.equal(compareSemver("2.2.0-alpha.1", "2.2.0"), -1);
});

test("isValidGitHubRepoSlug validates owner/repo format", () => {
  assert.equal(isValidGitHubRepoSlug("kaylaradf/session-switcher-pro"), true);
  assert.equal(isValidGitHubRepoSlug("user.name/repo_1-test"), true);
  assert.equal(isValidGitHubRepoSlug("invalid-slug"), false);
  assert.equal(isValidGitHubRepoSlug("https://github.com/a/b"), false);
  assert.equal(isValidGitHubRepoSlug("a/b/c"), false);
  assert.equal(isValidGitHubRepoSlug(""), false);
});

test("parseGitHubRelease detects available update and prefers Chrome zip asset", () => {
  const state = parseGitHubRelease(
    {
      tag_name: "v2.3.0",
      name: "Session Switcher Pro v2.3.0",
      body: "- Added something awesome\n- Fixed bug",
      html_url: "https://github.com/kaylaradf/session-switcher-pro/releases/tag/v2.3.0",
      published_at: "2026-12-05T00:00:00Z",
      assets: [
        {
          name: "source-bundle.zip",
          browser_download_url: "https://github.com/kaylaradf/session-switcher-pro/releases/download/v2.3.0/source-bundle.zip"
        },
        {
          name: "session-switcher-v2.3.0-chrome.zip",
          browser_download_url: "https://github.com/kaylaradf/session-switcher-pro/releases/download/v2.3.0/session-switcher-v2.3.0-chrome.zip"
        }
      ]
    },
    "2.2.0",
    "kaylaradf/session-switcher-pro",
    1700000000000,
    "2.2.5"
  );

  assert.equal(state.hasUpdate, true);
  assert.equal(state.currentVersion, "2.2.0");
  assert.equal(state.latestVersion, "2.3.0");
  assert.equal(
    state.zipDownloadUrl,
    "https://github.com/kaylaradf/session-switcher-pro/releases/download/v2.3.0/session-switcher-v2.3.0-chrome.zip"
  );
  assert.equal(state.dismissedVersion, "2.2.5");
  assert.equal(state.checkedAt, 1700000000000);
});

test("parseGitHubRelease reports up-to-date when current >= latest", () => {
  const state = parseGitHubRelease(
    {
      tag_name: "v2.2.0",
      name: "v2.2.0",
      body: "",
      assets: []
    },
    "2.2.0",
    "kaylaradf/session-switcher-pro"
  );

  assert.equal(state.hasUpdate, false);
  assert.equal(state.latestVersion, "2.2.0");
  assert.equal(state.zipDownloadUrl, undefined);
});
