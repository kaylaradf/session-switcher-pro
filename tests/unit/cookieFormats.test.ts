import test from "node:test";
import assert from "node:assert/strict";
import {
  exportCookiesAsHeaderString,
  exportCookiesAsJson,
  exportCookiesAsNetscape,
  exportCookiesAsPlaywright,
  parseImportedCookies
} from "../../src/shared/cookieFormats.js";
import type { CookieRecord } from "../../src/shared/types.js";

const SAMPLE_COOKIES: CookieRecord[] = [
  {
    name: "sid_http",
    value: "secret_1",
    domain: ".muse.ai",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "lax",
    session: false,
    expirationDate: 1900000000,
    hostOnly: false
  },
  {
    name: "pref",
    value: "dark",
    domain: "muse.ai",
    path: "/",
    secure: false,
    httpOnly: false,
    sameSite: "lax",
    session: true,
    hostOnly: true
  }
];

test("cookieFormats exports and parses JSON, Netscape cookies.txt, and Header strings", () => {
  const jsonOut = exportCookiesAsJson(SAMPLE_COOKIES);
  const parsedJson = parseImportedCookies(jsonOut, "muse.ai");
  assert.equal(parsedJson.length, 2);
  assert.equal(parsedJson[0].name, "sid_http");
  assert.equal(parsedJson[0].httpOnly, true);

  const netscapeOut = exportCookiesAsNetscape(SAMPLE_COOKIES);
  assert.ok(netscapeOut.includes("#HttpOnly_.muse.ai\tTRUE\t/\tTRUE\t1900000000\tsid_http\tsecret_1"));
  const parsedNetscape = parseImportedCookies(netscapeOut, "muse.ai");
  assert.equal(parsedNetscape.length, 2);
  assert.equal(parsedNetscape[0].httpOnly, true);
  assert.equal(parsedNetscape[0].domain, ".muse.ai");
  assert.equal(parsedNetscape[1].session, true);

  const headerOut = exportCookiesAsHeaderString(SAMPLE_COOKIES);
  assert.equal(headerOut, "sid_http=secret_1; pref=dark");
  const parsedHeader = parseImportedCookies(`Cookie: ${headerOut}`, "muse.ai");
  assert.equal(parsedHeader.length, 2);
  assert.equal(parsedHeader[1].value, "dark");

  const pwOut = exportCookiesAsPlaywright(SAMPLE_COOKIES);
  assert.ok(pwOut.includes("await context.addCookies("));
  assert.ok(pwOut.includes('"sameSite": "Lax"'));
});
