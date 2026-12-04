import { base64ToUint8, uint8ToBase64 } from "./idbSerializer.js";
import type { EncryptedExportEnvelopeV2 } from "./types.js";

const PBKDF2_ITERATIONS = 250_000;

async function deriveAesKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  usage: KeyUsage[]
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(passphrase),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );
  const saltBuf = salt.buffer.slice(salt.byteOffset, salt.byteOffset + salt.byteLength) as ArrayBuffer;
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBuf,
      iterations,
      hash: "SHA-256"
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    usage
  );
}

export async function encryptExportPayload(
  plaintextJson: string,
  passphrase: string
): Promise<EncryptedExportEnvelopeV2> {
  if (!passphrase || passphrase.length < 4) {
    throw new Error("Passphrase must be at least 4 characters.");
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt, PBKDF2_ITERATIONS, ["encrypt"]);

  const encoded = new TextEncoder().encode(plaintextJson);
  const cipherBuffer = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoded
  );

  return {
    format: "session-switcher-pro",
    schemaVersion: 2,
    encrypted: true,
    exportedAt: new Date().toISOString(),
    kdf: {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations: PBKDF2_ITERATIONS,
      salt: uint8ToBase64(salt)
    },
    cipher: {
      name: "AES-GCM",
      iv: uint8ToBase64(iv)
    },
    ciphertext: uint8ToBase64(new Uint8Array(cipherBuffer))
  };
}

export async function decryptExportPayload(
  envelope: EncryptedExportEnvelopeV2,
  passphrase: string
): Promise<string> {
  if (!passphrase) {
    throw new Error("Passphrase is required to decrypt this backup.");
  }
  if (
    !envelope ||
    !envelope.encrypted ||
    !envelope.kdf?.salt ||
    !envelope.cipher?.iv ||
    !envelope.ciphertext
  ) {
    throw new Error("Invalid encrypted backup envelope.");
  }

  const salt = base64ToUint8(envelope.kdf.salt);
  const iv = base64ToUint8(envelope.cipher.iv);
  const ivBuf = iv.buffer.slice(iv.byteOffset, iv.byteOffset + iv.byteLength) as ArrayBuffer;
  const ciphertext = base64ToUint8(envelope.ciphertext);
  const cipherBuf = ciphertext.buffer.slice(
    ciphertext.byteOffset,
    ciphertext.byteOffset + ciphertext.byteLength
  ) as ArrayBuffer;
  const iterations = envelope.kdf.iterations || PBKDF2_ITERATIONS;

  const key = await deriveAesKey(passphrase, salt, iterations, ["decrypt"]);
  try {
    const plainBuffer = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ivBuf },
      key,
      cipherBuf
    );
    return new TextDecoder().decode(plainBuffer);
  } catch {
    throw new Error("Incorrect passphrase or corrupted backup file.");
  }
}
