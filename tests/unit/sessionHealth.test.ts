import test from "node:test";
import assert from "node:assert/strict";
import {
  computeCookieFingerprint,
  computeSessionHealth
} from "../../src/shared/sessionHealth.js";
import type { CookieRecord } from "../../src/shared/types.js";

test("computeCookieFingerprint ignores volatile analytics cookies and detects auth drift", () => {
  const base: CookieRecord[] = [
    {
      name: "c_user",
      value: "1001",
      domain: ".meta.com",
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      session: false,
      expirationDate: 1900000000
    },
    {
      name: "_ga",
      value: "GA1.1.111",
      domain: ".meta.com",
      path: "/",
      secure: false,
      httpOnly: false,
      sameSite: "lax",
      session: false,
      expirationDate: 1900000000
    }
  ];

  const withChangedGa: CookieRecord[] = [
    base[0],
    { ...base[1], value: "GA1.1.999" }
  ];
  const withChangedAuth: CookieRecord[] = [
    { ...base[0], value: "1002" },
    base[1]
  ];

  assert.equal(computeCookieFingerprint(base), computeCookieFingerprint(withChangedGa));
  assert.notEqual(computeCookieFingerprint(base), computeCookieFingerprint(withChangedAuth));
});

test("computeSessionHealth classifies healthy, expiring (<24h), and expired sessions", () => {
  const now = 1_800_000_000;
  const makeAuth = (exp: number): CookieRecord[] => [
    {
      name: "xs",
      value: "tok",
      domain: ".meta.com",
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      session: false,
      expirationDate: exp
    }
  ];

  assert.equal(computeSessionHealth(makeAuth(now + 10 * 86400), {}, now).status, "healthy");
  assert.equal(computeSessionHealth(makeAuth(now + 3600), {}, now).status, "expiring");
  assert.equal(computeSessionHealth(makeAuth(now - 60), {}, now).status, "expired");
});
