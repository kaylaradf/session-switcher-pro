import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SITE_GROUPS } from "../../src/shared/constants.js";
import {
  buildMatchPatternsForDomains,
  extractRootDomain,
  isDomainMatch,
  resolveSiteContext
} from "../../src/shared/domain.js";

test("extractRootDomain handles eTLD+1, public suffixes, localhost, and IPs", () => {
  assert.equal(extractRootDomain("muse.ai"), "muse.ai");
  assert.equal(extractRootDomain("app.muse.ai"), "muse.ai");
  assert.equal(extractRootDomain("business.facebook.com"), "facebook.com");
  assert.equal(extractRootDomain("auth.meta.com"), "meta.com");
  assert.equal(extractRootDomain("sub.example.co.uk"), "example.co.uk");
  assert.equal(extractRootDomain("portal.kampus.ac.id"), "kampus.ac.id");
  assert.equal(extractRootDomain("my-app.vercel.app"), "my-app.vercel.app");
  assert.equal(extractRootDomain("localhost:3000"), "localhost:3000");
  assert.equal(extractRootDomain("127.0.0.1:8080"), "127.0.0.1:8080");
});

test("isDomainMatch enforces strict dot boundaries", () => {
  assert.equal(isDomainMatch("meta.com", "meta.com", false), true);
  assert.equal(isDomainMatch("auth.meta.com", "meta.com", false), true);
  assert.equal(isDomainMatch(".meta.com", "meta.com", false), true);
  assert.equal(isDomainMatch("notmeta.com", "meta.com", false), false);
  assert.equal(isDomainMatch("evil-muse.ai", "muse.ai", false), false);

  // Exact mode rejects subdomains
  assert.equal(isDomainMatch("app.muse.ai", "muse.ai", true), false);
  assert.equal(isDomainMatch("app.muse.ai", "app.muse.ai", true), true);

  // Cookie domain without port matches localhost:port target
  assert.equal(isDomainMatch("localhost", "localhost:3000", false), true);
  assert.equal(isDomainMatch("127.0.0.1", "127.0.0.1:8080", true), true);
});

test("resolveSiteContext resolves Meta & Muse group and scope overrides", () => {
  const ctxMuse = resolveSiteContext("https://muse.ai/chat/123", DEFAULT_SITE_GROUPS, {});
  assert.equal(ctxMuse.supported, true);
  assert.equal(ctxMuse.scopeMode, "group");
  assert.equal(ctxMuse.siteKey, "group:meta-ecosystem");
  assert.ok(ctxMuse.matchedDomains.includes("meta.com"));
  assert.ok(ctxMuse.matchedDomains.includes("facebook.com"));

  const ctxAuthMeta = resolveSiteContext("https://auth.meta.com/login", DEFAULT_SITE_GROUPS, {});
  assert.equal(ctxAuthMeta.siteKey, "group:meta-ecosystem");

  // Override to root
  const ctxRoot = resolveSiteContext("https://app.muse.ai/", DEFAULT_SITE_GROUPS, {
    "muse.ai": "root"
  });
  assert.equal(ctxRoot.scopeMode, "root");
  assert.equal(ctxRoot.siteKey, "muse.ai");
  assert.deepEqual(ctxRoot.matchedDomains, ["muse.ai"]);

  // Override to exact
  const ctxExact = resolveSiteContext("https://app.muse.ai/", DEFAULT_SITE_GROUPS, {
    "app.muse.ai": "exact"
  });
  assert.equal(ctxExact.scopeMode, "exact");
  assert.equal(ctxExact.siteKey, "exact:app.muse.ai");
  assert.deepEqual(ctxExact.matchedDomains, ["app.muse.ai"]);

  // Unsupported URL
  const ctxChrome = resolveSiteContext("chrome://extensions", DEFAULT_SITE_GROUPS, {});
  assert.equal(ctxChrome.supported, false);
});

test("buildMatchPatternsForDomains strips ports and skips wildcard for localhost/IP", () => {
  const patternsLocal = buildMatchPatternsForDomains(["127.0.0.1:4567", "localhost:3000"], false);
  assert.deepEqual(patternsLocal, ["*://127.0.0.1/*", "*://localhost/*"]);

  const patternsMeta = buildMatchPatternsForDomains(["muse.ai"], false);
  assert.deepEqual(patternsMeta, ["*://muse.ai/*", "*://*.muse.ai/*"]);

  const patternsExact = buildMatchPatternsForDomains(["app.muse.ai"], true);
  assert.deepEqual(patternsExact, ["*://app.muse.ai/*"]);
});
