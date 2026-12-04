import { MAX_BLOB_BYTES } from "./constants.js";

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function hasUnserializableSentinel(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if ((value as Record<string, unknown>).__ssType === "Unserializable") return true;
  if (Array.isArray(value)) {
    return value.some(hasUnserializableSentinel);
  }
  const obj = value as Record<string, unknown>;
  if (obj.__ssType === "Map" && Array.isArray(obj.entries)) {
    return (obj.entries as Array<[unknown, unknown]>).some(
      ([k, v]) => hasUnserializableSentinel(k) || hasUnserializableSentinel(v)
    );
  }
  if (obj.__ssType === "Set" && Array.isArray(obj.values)) {
    return (obj.values as unknown[]).some(hasUnserializableSentinel);
  }
  if (!obj.__ssType) {
    return Object.values(obj).some(hasUnserializableSentinel);
  }
  return false;
}

export async function serializeValue(
  val: unknown,
  seen: WeakSet<object> = new WeakSet()
): Promise<unknown> {
  if (val === null) return null;

  const t = typeof val;
  if (t === "undefined") return { __ssType: "Undefined" };
  if (t === "boolean" || t === "string") return val;
  if (t === "number") {
    const n = val as number;
    if (Number.isNaN(n)) return { __ssType: "Number", value: "NaN" };
    if (n === Infinity) return { __ssType: "Number", value: "Infinity" };
    if (n === -Infinity) return { __ssType: "Number", value: "-Infinity" };
    if (Object.is(n, -0)) return { __ssType: "Number", value: "-0" };
    return n;
  }
  if (t === "bigint") {
    return { __ssType: "BigInt", value: (val as bigint).toString() };
  }
  if (t === "function" || t === "symbol") {
    return { __ssType: "Unserializable", kind: t };
  }

  const obj = val as object;
  if (seen.has(obj)) {
    return { __ssType: "Cycle" };
  }

  if (obj instanceof Date) {
    return {
      __ssType: "Date",
      value: Number.isNaN(obj.getTime()) ? null : obj.toISOString()
    };
  }

  if (obj instanceof RegExp) {
    return {
      __ssType: "RegExp",
      source: obj.source,
      flags: obj.flags
    };
  }

  if (obj instanceof ArrayBuffer) {
    return {
      __ssType: "ArrayBuffer",
      base64: uint8ToBase64(new Uint8Array(obj))
    };
  }

  if (obj instanceof DataView) {
    return {
      __ssType: "DataView",
      base64: uint8ToBase64(new Uint8Array(obj.buffer, obj.byteOffset, obj.byteLength))
    };
  }

  if (ArrayBuffer.isView(obj)) {
    return {
      __ssType: "TypedArray",
      name: obj.constructor.name,
      base64: uint8ToBase64(new Uint8Array(obj.buffer, obj.byteOffset, obj.byteLength))
    };
  }

  if (typeof File !== "undefined" && obj instanceof File) {
    if (obj.size > MAX_BLOB_BYTES) {
      return { __ssType: "Unserializable", kind: "FileTooLarge" };
    }
    const buf = await obj.arrayBuffer();
    return {
      __ssType: "File",
      name: obj.name,
      type: obj.type,
      lastModified: obj.lastModified,
      base64: uint8ToBase64(new Uint8Array(buf))
    };
  }

  if (typeof Blob !== "undefined" && obj instanceof Blob) {
    if (obj.size > MAX_BLOB_BYTES) {
      return { __ssType: "Unserializable", kind: "BlobTooLarge" };
    }
    const buf = await obj.arrayBuffer();
    return {
      __ssType: "Blob",
      type: obj.type,
      base64: uint8ToBase64(new Uint8Array(buf))
    };
  }

  if (typeof CryptoKey !== "undefined" && obj instanceof CryptoKey) {
    if (obj.extractable && typeof crypto !== "undefined" && crypto.subtle) {
      try {
        const jwk = await crypto.subtle.exportKey("jwk", obj);
        return {
          __ssType: "CryptoKey",
          jwk,
          algorithm: obj.algorithm,
          extractable: obj.extractable,
          usages: obj.usages
        };
      } catch {
        return { __ssType: "Unserializable", kind: "CryptoKeyExportFailed" };
      }
    }
    return { __ssType: "Unserializable", kind: "CryptoKey" };
  }

  if (obj instanceof Error) {
    return {
      __ssType: "Error",
      name: obj.name,
      message: obj.message
    };
  }

  seen.add(obj);

  try {
    if (obj instanceof Map) {
      const entries: Array<[unknown, unknown]> = [];
      for (const [k, v] of obj.entries()) {
        entries.push([await serializeValue(k, seen), await serializeValue(v, seen)]);
      }
      return { __ssType: "Map", entries };
    }

    if (obj instanceof Set) {
      const values: unknown[] = [];
      for (const item of obj.values()) {
        values.push(await serializeValue(item, seen));
      }
      return { __ssType: "Set", values };
    }

    if (Array.isArray(obj)) {
      const arr: unknown[] = [];
      for (let i = 0; i < obj.length; i++) {
        arr.push(await serializeValue(obj[i], seen));
      }
      return arr;
    }

    const record = obj as Record<string, unknown>;
    if ("__ssType" in record) {
      const entries: Array<[string, unknown]> = [];
      for (const [k, v] of Object.entries(record)) {
        entries.push([k, await serializeValue(v, seen)]);
      }
      return { __ssType: "EscapedObject", entries };
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      out[k] = await serializeValue(v, seen);
    }
    return out;
  } finally {
    seen.delete(obj);
  }
}

type TypedArrayConstructor = {
  new (buffer: ArrayBuffer): ArrayBufferView;
};

const TYPED_ARRAY_MAP: Record<string, TypedArrayConstructor> = {
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array
};

export function deserializeValue(encoded: unknown): unknown {
  if (encoded === null || typeof encoded !== "object") {
    return encoded;
  }

  if (Array.isArray(encoded)) {
    return encoded.map((item) => deserializeValue(item));
  }

  const obj = encoded as Record<string, unknown>;
  const ssType = obj.__ssType;

  if (typeof ssType === "string") {
    switch (ssType) {
      case "Undefined":
        return undefined;
      case "Number":
        if (obj.value === "NaN") return NaN;
        if (obj.value === "Infinity") return Infinity;
        if (obj.value === "-Infinity") return -Infinity;
        if (obj.value === "-0") return -0;
        return Number(obj.value);
      case "BigInt":
        return BigInt(String(obj.value));
      case "Date":
        return obj.value === null ? new Date(NaN) : new Date(String(obj.value));
      case "RegExp":
        return new RegExp(String(obj.source || ""), String(obj.flags || ""));
      case "ArrayBuffer": {
        const bytes = base64ToUint8(String(obj.base64 || ""));
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      }
      case "DataView": {
        const bytes = base64ToUint8(String(obj.base64 || ""));
        return new DataView(
          bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
        );
      }
      case "TypedArray": {
        const Ctor = TYPED_ARRAY_MAP[String(obj.name || "")];
        const bytes = base64ToUint8(String(obj.base64 || ""));
        const ab = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        ) as ArrayBuffer;
        return Ctor ? new Ctor(ab) : bytes;
      }
      case "Blob": {
        const bytes = base64ToUint8(String(obj.base64 || ""));
        const ab = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        ) as ArrayBuffer;
        return new Blob([ab], { type: String(obj.type || "") });
      }
      case "File": {
        const bytes = base64ToUint8(String(obj.base64 || ""));
        const ab = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        ) as ArrayBuffer;
        if (typeof File !== "undefined") {
          return new File([ab], String(obj.name || "file"), {
            type: String(obj.type || ""),
            lastModified: typeof obj.lastModified === "number" ? obj.lastModified : Date.now()
          });
        }
        return new Blob([ab], { type: String(obj.type || "") });
      }
      case "Map": {
        const entries = Array.isArray(obj.entries) ? obj.entries : [];
        const map = new Map<unknown, unknown>();
        for (const pair of entries) {
          if (Array.isArray(pair) && pair.length >= 2) {
            map.set(deserializeValue(pair[0]), deserializeValue(pair[1]));
          }
        }
        return map;
      }
      case "Set": {
        const values = Array.isArray(obj.values) ? obj.values : [];
        const set = new Set<unknown>();
        for (const item of values) {
          set.add(deserializeValue(item));
        }
        return set;
      }
      case "Error": {
        const err = new Error(String(obj.message || ""));
        err.name = String(obj.name || "Error");
        return err;
      }
      case "EscapedObject": {
        const entries = Array.isArray(obj.entries) ? obj.entries : [];
        const out: Record<string, unknown> = {};
        for (const pair of entries) {
          if (Array.isArray(pair) && pair.length >= 2) {
            out[String(pair[0])] = deserializeValue(pair[1]);
          }
        }
        return out;
      }
      case "Cycle":
        return null;
      case "Unserializable":
      case "CryptoKey":
      default:
        return obj;
    }
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = deserializeValue(v);
  }
  return out;
}

export async function deserializeValueAsync(encoded: unknown): Promise<unknown> {
  if (encoded === null || typeof encoded !== "object") {
    return encoded;
  }
  if (Array.isArray(encoded)) {
    const arr: unknown[] = [];
    for (const item of encoded) {
      arr.push(await deserializeValueAsync(item));
    }
    return arr;
  }

  const obj = encoded as Record<string, unknown>;
  if (obj.__ssType === "CryptoKey" && typeof crypto !== "undefined" && crypto.subtle) {
    try {
      return await crypto.subtle.importKey(
        "jwk",
        obj.jwk as JsonWebKey,
        obj.algorithm as AlgorithmIdentifier,
        Boolean(obj.extractable),
        (obj.usages as KeyUsage[]) || []
      );
    } catch {
      return { __ssType: "Unserializable", kind: "CryptoKeyImportFailed" };
    }
  }

  if (obj.__ssType === "Map" && Array.isArray(obj.entries)) {
    const map = new Map<unknown, unknown>();
    for (const pair of obj.entries) {
      if (Array.isArray(pair) && pair.length >= 2) {
        map.set(await deserializeValueAsync(pair[0]), await deserializeValueAsync(pair[1]));
      }
    }
    return map;
  }

  if (obj.__ssType === "Set" && Array.isArray(obj.values)) {
    const set = new Set<unknown>();
    for (const item of obj.values) {
      set.add(await deserializeValueAsync(item));
    }
    return set;
  }

  if (typeof obj.__ssType === "string") {
    return deserializeValue(obj);
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = await deserializeValueAsync(v);
  }
  return out;
}
