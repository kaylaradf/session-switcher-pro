import test from "node:test";
import assert from "node:assert/strict";
import {
  isBlankNewTabUrl,
  resolvePrivateLaunchDomains,
  resolvePrivateLaunchUrl
} from "../../src/shared/privateWindow.js";
import type { SessionMeta, SiteGroup } from "../../src/shared/types.js";

const mockMeta: SessionMeta = {
  id: "s1",
  siteKey: "group:meta-ecosystem",
  domains: ["muse.ai"],
  scopeMode: "group",
  name: "Agency Muse",
  order: 1,
  color: "#007AFF",
  landingUrl: "https://muse.ai/dashboard",
  createdAt: 1000,
  lastUsed: 1000,
  lastSyncedAt: 1000,
  schemaVersion: 2,
  stats: {
    cookies: 4,
    partitionedCookies: 0,
    httpOnlyCookies: 2,
    hostPrefixedCookies: 0,
    origins: ["https://muse.ai"],
    domains: ["muse.ai"],
    localStorageKeys: 2,
    sessionStorageKeys: 0,
    idbDatabases: 0,
    idbRecords: 0
  }
};

const mockGroups: SiteGroup[] = [
  {
    id: "meta-ecosystem",
    name: "Meta & Muse",
    domains: ["muse.ai", "facebook.com", "meta.com"],
    enabled: true,
    builtIn: true
  }
];

test("resolvePrivateLaunchDomains merges session domains with enabled SiteGroup", () => {
  const domains = resolvePrivateLaunchDomains(mockMeta, mockGroups);
  assert.deepEqual(domains, ["muse.ai", "facebook.com", "meta.com"]);
});

test("resolvePrivateLaunchUrl respects sourceUrl and navigationMode when on same site", () => {
  const scopeDomains = ["muse.ai", "facebook.com"];

  assert.equal(
    resolvePrivateLaunchUrl({
      targetMeta: mockMeta,
      scopeDomains,
      sourceUrl: "https://app.muse.ai/videos/123",
      navigationMode: "keep_url"
    }),
    "https://app.muse.ai/videos/123"
  );

  assert.equal(
    resolvePrivateLaunchUrl({
      targetMeta: mockMeta,
      scopeDomains,
      sourceUrl: "https://app.muse.ai/videos/123",
      navigationMode: "origin_root"
    }),
    "https://app.muse.ai/"
  );

  assert.equal(
    resolvePrivateLaunchUrl({
      targetMeta: mockMeta,
      scopeDomains,
      sourceUrl: "https://app.muse.ai/videos/123",
      navigationMode: "saved_url"
    }),
    "https://muse.ai/dashboard"
  );
});

test("resolvePrivateLaunchUrl falls back to landingUrl when launched from unrelated site", () => {
  const url = resolvePrivateLaunchUrl({
    targetMeta: mockMeta,
    scopeDomains: ["muse.ai"],
    sourceUrl: "https://news.ycombinator.com/",
    navigationMode: "keep_url"
  });
  assert.equal(url, "https://muse.ai/dashboard");
});

test("isBlankNewTabUrl detects blank and browser NTP URLs", () => {
  assert.equal(isBlankNewTabUrl(undefined), true);
  assert.equal(isBlankNewTabUrl("about:blank"), true);
  assert.equal(isBlankNewTabUrl("chrome://newtab/"), true);
  assert.equal(isBlankNewTabUrl("https://muse.ai/"), false);
});
