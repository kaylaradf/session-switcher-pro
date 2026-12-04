import test from "node:test";
import assert from "node:assert/strict";
import { decryptExportPayload, encryptExportPayload } from "../../src/shared/cryptoExport.js";

test("encryptExportPayload & decryptExportPayload round-trip and reject wrong passphrase", async () => {
  const sample = JSON.stringify({ hello: "muse.ai", cookies: [{ name: "xs", value: "secret" }] });
  const envelope = await encryptExportPayload(sample, "super-secret-pass");

  assert.equal(envelope.encrypted, true);
  assert.equal(envelope.schemaVersion, 2);
  assert.equal(envelope.cipher.name, "AES-GCM");
  assert.ok(!envelope.ciphertext.includes("secret"));

  const decrypted = await decryptExportPayload(envelope, "super-secret-pass");
  assert.equal(decrypted, sample);

  await assert.rejects(
    () => decryptExportPayload(envelope, "wrong-password"),
    /Incorrect passphrase/
  );
});
