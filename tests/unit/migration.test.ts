import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SITE_GROUPS } from "../../src/shared/constants.js";
import { migrateLegacySessions } from "../../src/shared/migration.js";
import type { LegacySessionV1 } from "../../src/shared/types.js";

test("migrateLegacySessions converts v1.2.0 sessions into v2 metas, payloads, and siteKey active map", () => {
  const legacySessions: LegacySessionV1[] = [
    {
      id: "legacy-1",
      domain: "muse.ai",
      name: "Work Muse",
      order: 1,
      createdAt: 1700000000000,
      lastUsed: 1700000100000,
      cookies: [
        {
          name: "c_user",
          value: "10001",
          domain: ".muse.ai",
          path: "/",
          secure: true,
          httpOnly: true,
          sameSite: "lax",
          session: false,
          expirationDate: 1900000000
        }
      ],
      localStorage: { theme: "dark", userId: "10001" },
      sessionStorage: { tabToken: "t1" }
    }
  ];

  const migrated = migrateLegacySessions(
    legacySessions,
    { "muse.ai": "legacy-1" },
    DEFAULT_SITE_GROUPS,
    {}
  );

  assert.equal(migrated.metas.length, 1);
  const meta = migrated.metas[0];
  assert.equal(meta.id, "legacy-1");
  assert.equal(meta.siteKey, "group:meta-ecosystem");
  assert.equal(meta.scopeMode, "group");
  assert.equal(meta.stats.cookies, 1);
  assert.equal(meta.stats.localStorageKeys, 2);
  assert.equal(meta.stats.sessionStorageKeys, 1);
  assert.equal(migrated.activeSessions["group:meta-ecosystem"], "legacy-1");

  const payload = migrated.payloads["legacy-1"];
  assert.equal(payload.cookies[0].hostOnly, false);
  assert.deepEqual(payload.originsStorage["https://muse.ai"].localStorage, {
    theme: "dark",
    userId: "10001"
  });
});
