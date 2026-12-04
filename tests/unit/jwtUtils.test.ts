import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeJwt,
  extractJwtsFromKeyValues,
  isJwtLike,
  suggestAccountLabel
} from "../../src/shared/jwtUtils.js";

function makeMockJwt(payload: Record<string, unknown>): string {
  const b64url = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj), "utf-8")
      .toString("base64")
      .replace(/=/g, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
  return `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(payload)}.sig123`;
}

test("decodeJwt extracts claims and detects expiration", () => {
  const now = 1_800_000_000;
  const validTok = makeMockJwt({
    sub: "u_1",
    email: "alice@muse.ai",
    name: "Alice Work",
    exp: now + 7200
  });
  const expiredTok = makeMockJwt({
    sub: "u_2",
    exp: now - 60
  });

  assert.equal(isJwtLike(validTok), true);
  assert.equal(isJwtLike("not-a-jwt"), false);

  const decodedValid = decodeJwt(validTok, "cookie", "id_token", now);
  assert.ok(decodedValid);
  assert.equal(decodedValid.email, "alice@muse.ai");
  assert.equal(decodedValid.name, "Alice Work");
  assert.equal(decodedValid.isExpired, false);

  const decodedExpired = decodeJwt(expiredTok, "localStorage", "tok", now);
  assert.ok(decodedExpired);
  assert.equal(decodedExpired.isExpired, true);
});

test("extractJwtsFromKeyValues finds nested JSON tokens and suggestAccountLabel prefers email", () => {
  const now = 1_800_000_000;
  const tok = makeMockJwt({ email: "ads@meta-client.com", exp: now + 3600 });
  const jwts = extractJwtsFromKeyValues(
    [],
    {
      "oidc.session": JSON.stringify({ access_token: tok, scope: "openid" })
    },
    "https://muse.ai",
    now
  );

  assert.equal(jwts.length, 1);
  assert.equal(jwts[0].email, "ads@meta-client.com");
  assert.equal(suggestAccountLabel(jwts, "Home - Muse", "muse.ai"), "ads@meta-client.com");
  assert.equal(suggestAccountLabel([], "Creative Studio - Muse", "muse.ai"), "Creative Studio");
  assert.equal(suggestAccountLabel([], "Muse Login", "muse.ai"), "");
});
