import test from "node:test";
import assert from "node:assert/strict";
import {
  cookieMatchesScope,
  deduplicateCookies,
  prepareCookieForRemove,
  prepareCookieForSet
} from "../../src/shared/cookieUtils.js";
import type { CookieRecord, PartitionCapabilities } from "../../src/shared/types.js";

const CAPS_CHROME_130: PartitionCapabilities = {
  supportsPartitionKey: true,
  supportsHasCrossSiteAncestor: true
};

const CAPS_CHROME_119: PartitionCapabilities = {
  supportsPartitionKey: true,
  supportsHasCrossSiteAncestor: false
};

test("prepareCookieForSet enforces __Host-, __Secure-, SameSite=None, hostOnly, and skips expired", () => {
  const now = 1_800_000_000;

  // __Host- must omit domain, force secure: true, path: "/", https URL
  const hostCookie: CookieRecord = {
    name: "__Host-session",
    value: "abc",
    domain: "muse.ai",
    path: "/app",
    secure: false,
    httpOnly: true,
    sameSite: "lax",
    session: true,
    hostOnly: true,
    storeId: "99"
  };
  const prepHost = prepareCookieForSet(hostCookie, "0", CAPS_CHROME_130, undefined, now);
  if (!prepHost.details) throw new Error("Expected prepHost.details");
  assert.equal(prepHost.details.url, "https://muse.ai/");
  assert.equal(prepHost.details.domain, undefined);
  assert.equal(prepHost.details.path, "/");
  assert.equal(prepHost.details.secure, true);
  assert.equal(prepHost.details.storeId, "0");

  // SameSite=no_restriction forces secure & https
  const crossCookie: CookieRecord = {
    name: "xs",
    value: "xyz",
    domain: ".meta.com",
    path: "/",
    secure: false,
    httpOnly: true,
    sameSite: "no_restriction",
    session: false,
    expirationDate: now + 3600,
    hostOnly: false
  };
  const prepCross = prepareCookieForSet(crossCookie, "1", CAPS_CHROME_130, undefined, now);
  if (!prepCross.details) throw new Error("Expected prepCross.details");
  assert.equal(prepCross.details.secure, true);
  assert.equal(prepCross.details.url, "https://meta.com/");
  assert.equal(prepCross.details.domain, ".meta.com");
  assert.equal(prepCross.details.storeId, "1");

  // Expired persistent cookie is skipped
  const expiredCookie: CookieRecord = {
    ...crossCookie,
    expirationDate: now - 10
  };
  const prepExpired = prepareCookieForSet(expiredCookie, "0", CAPS_CHROME_130, undefined, now);
  assert.equal(prepExpired.details, null);
  assert.equal(prepExpired.skippedExpired, true);
});

test("partitionKey handling preserves topLevelSite and respects Chrome 119 vs 130+ capabilities", () => {
  const chipsCookie: CookieRecord = {
    name: "__Host-chips",
    value: "p1",
    domain: "auth.meta.com",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "no_restriction",
    session: true,
    hostOnly: true,
    partitionKey: {
      topLevelSite: "https://muse.ai",
      hasCrossSiteAncestor: true
    }
  };

  const res130 = prepareCookieForSet(chipsCookie, "0", CAPS_CHROME_130);
  assert.deepEqual(res130.details?.partitionKey, {
    topLevelSite: "https://muse.ai",
    hasCrossSiteAncestor: true
  });

  const res119 = prepareCookieForSet(chipsCookie, "0", CAPS_CHROME_119);
  assert.deepEqual(res119.details?.partitionKey, {
    topLevelSite: "https://muse.ai"
  });

  const rem = prepareCookieForRemove(chipsCookie, "0", CAPS_CHROME_130);
  assert.deepEqual(rem.partitionKey, {
    topLevelSite: "https://muse.ai",
    hasCrossSiteAncestor: true
  });
});

test("deduplicateCookies keeps separate partitions distinct while merging duplicates", () => {
  const c1: CookieRecord = {
    name: "sid",
    value: "a",
    domain: "auth.meta.com",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "no_restriction",
    session: true,
    storeId: "0",
    partitionKey: { topLevelSite: "https://muse.ai" }
  };
  const c2: CookieRecord = {
    ...c1,
    value: "b",
    partitionKey: { topLevelSite: "https://facebook.com" }
  };
  const c1Dup: CookieRecord = { ...c1 };

  const deduped = deduplicateCookies([c1, c2, c1Dup]);
  assert.equal(deduped.length, 2);
});

test("cookieMatchesScope matches both cookie domain and partitionKey.topLevelSite", () => {
  const thirdPartyEmbedded: CookieRecord = {
    name: "embed_tok",
    value: "1",
    domain: "cdn.thirdparty.net",
    path: "/",
    secure: true,
    httpOnly: false,
    sameSite: "no_restriction",
    session: true,
    partitionKey: { topLevelSite: "https://muse.ai" }
  };
  assert.equal(cookieMatchesScope(thirdPartyEmbedded, ["muse.ai"], false), true);
  assert.equal(cookieMatchesScope(thirdPartyEmbedded, ["example.org"], false), false);
});
