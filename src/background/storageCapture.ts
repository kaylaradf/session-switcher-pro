import { isDomainMatch } from "../shared/domain.js";
import type { LiveStats, OriginStorageSnapshot, SerializedIDBDatabase } from "../shared/types.js";

export interface CaptureOptions {
  captureIndexedDB: boolean;
  maxIdbDbSizeMB: number;
  maxIdbTotalSizeMB: number;
  maxBlobBytes: number;
}

// Self-contained function executed via chrome.scripting.executeScript({ func }).
// IMPORTANT: Must NOT reference any module-level imports because Chrome serializes func.toString().
async function extractOriginStorageScript(
  opts: CaptureOptions
): Promise<OriginStorageSnapshot> {
  const origin = window.location.origin;
  const warnings: string[] = [];
  const skippedIdbDatabases: string[] = [];
  const localStorageData: Record<string, string> = {};
  const sessionStorageData: Record<string, string> = {};
  const indexedDBData: SerializedIDBDatabase[] = [];

  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key !== null) {
        const val = window.localStorage.getItem(key);
        if (val !== null) localStorageData[key] = val;
      }
    }
  } catch (err) {
    warnings.push(`localStorage unavailable: ${String(err)}`);
  }

  try {
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const key = window.sessionStorage.key(i);
      if (key !== null) {
        const val = window.sessionStorage.getItem(key);
        if (val !== null) sessionStorageData[key] = val;
      }
    }
  } catch (err) {
    warnings.push(`sessionStorage unavailable: ${String(err)}`);
  }

  function bytesToBase64(bytes: Uint8Array): string {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
      binary += String.fromCharCode(...chunk);
    }
    return btoa(binary);
  }

  async function serializeVal(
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
    if (t === "bigint") return { __ssType: "BigInt", value: (val as bigint).toString() };
    if (t === "function" || t === "symbol") return { __ssType: "Unserializable", kind: t };

    const obj = val as object;
    if (seen.has(obj)) return { __ssType: "Cycle" };

    if (obj instanceof Date) {
      return {
        __ssType: "Date",
        value: Number.isNaN(obj.getTime()) ? null : obj.toISOString()
      };
    }
    if (obj instanceof RegExp) {
      return { __ssType: "RegExp", source: obj.source, flags: obj.flags };
    }
    if (obj instanceof ArrayBuffer) {
      return { __ssType: "ArrayBuffer", base64: bytesToBase64(new Uint8Array(obj)) };
    }
    if (obj instanceof DataView) {
      return {
        __ssType: "DataView",
        base64: bytesToBase64(new Uint8Array(obj.buffer, obj.byteOffset, obj.byteLength))
      };
    }
    if (ArrayBuffer.isView(obj)) {
      return {
        __ssType: "TypedArray",
        name: obj.constructor.name,
        base64: bytesToBase64(new Uint8Array(obj.buffer, obj.byteOffset, obj.byteLength))
      };
    }
    if (typeof File !== "undefined" && obj instanceof File) {
      if (obj.size > opts.maxBlobBytes) {
        return { __ssType: "Unserializable", kind: "FileTooLarge" };
      }
      const buf = await obj.arrayBuffer();
      return {
        __ssType: "File",
        name: obj.name,
        type: obj.type,
        lastModified: obj.lastModified,
        base64: bytesToBase64(new Uint8Array(buf))
      };
    }
    if (typeof Blob !== "undefined" && obj instanceof Blob) {
      if (obj.size > opts.maxBlobBytes) {
        return { __ssType: "Unserializable", kind: "BlobTooLarge" };
      }
      const buf = await obj.arrayBuffer();
      return {
        __ssType: "Blob",
        type: obj.type,
        base64: bytesToBase64(new Uint8Array(buf))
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
      return { __ssType: "Error", name: obj.name, message: obj.message };
    }

    seen.add(obj);
    try {
      if (obj instanceof Map) {
        const entries: Array<[unknown, unknown]> = [];
        for (const [k, v] of obj.entries()) {
          entries.push([await serializeVal(k, seen), await serializeVal(v, seen)]);
        }
        return { __ssType: "Map", entries };
      }
      if (obj instanceof Set) {
        const values: unknown[] = [];
        for (const item of obj.values()) {
          values.push(await serializeVal(item, seen));
        }
        return { __ssType: "Set", values };
      }
      if (Array.isArray(obj)) {
        const arr: unknown[] = [];
        for (let i = 0; i < obj.length; i++) {
          arr.push(await serializeVal(obj[i], seen));
        }
        return arr;
      }
      const record = obj as Record<string, unknown>;
      if ("__ssType" in record) {
        const entries: Array<[string, unknown]> = [];
        for (const [k, v] of Object.entries(record)) {
          entries.push([k, await serializeVal(v, seen)]);
        }
        return { __ssType: "EscapedObject", entries };
      }
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(record)) {
        out[k] = await serializeVal(v, seen);
      }
      return out;
    } finally {
      seen.delete(obj);
    }
  }

  function openDbSafe(name: string, version?: number): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Timeout opening IndexedDB "${name}"`));
        }
      }, 4000);

      const req = version !== undefined ? indexedDB.open(name, version) : indexedDB.open(name);
      req.onsuccess = () => {
        if (settled) {
          req.result.close();
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(req.result);
      };
      req.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(req.error || new Error(`Error opening IndexedDB "${name}"`));
        }
      };
      req.onblocked = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Blocked opening IndexedDB "${name}"`));
        }
      };
    });
  }

  function dumpObjectStoreRaw(
    db: IDBDatabase,
    storeName: string
  ): Promise<{
    keyPath: string | string[] | null;
    autoIncrement: boolean;
    indexes: Array<{ name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }>;
    rawEntries: Array<{ key: unknown; value: unknown }>;
  }> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      const indexes = Array.from(store.indexNames).map((idxName) => {
        const idx = store.index(idxName);
        return {
          name: idx.name,
          keyPath: idx.keyPath as string | string[],
          unique: idx.unique,
          multiEntry: idx.multiEntry
        };
      });

      const rawEntries: Array<{ key: unknown; value: unknown }> = [];
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          rawEntries.push({ key: cursor.key, value: cursor.value });
          cursor.continue();
        }
      };
      cursorReq.onerror = () => reject(cursorReq.error || new Error(`Cursor failed on ${storeName}`));
      tx.oncomplete = () => {
        resolve({
          keyPath: store.keyPath as string | string[] | null,
          autoIncrement: store.autoIncrement,
          indexes,
          rawEntries
        });
      };
      tx.onerror = () => reject(tx.error || new Error(`Transaction failed on ${storeName}`));
      tx.onabort = () => reject(tx.error || new Error(`Transaction aborted on ${storeName}`));
    });
  }

  if (opts.captureIndexedDB && typeof indexedDB !== "undefined" && typeof indexedDB.databases === "function") {
    try {
      const dbInfos = await indexedDB.databases();
      const maxDbBytes = opts.maxIdbDbSizeMB * 1024 * 1024;
      const maxTotalBytes = opts.maxIdbTotalSizeMB * 1024 * 1024;
      let totalCapturedBytes = 0;

      for (const info of dbInfos) {
        if (!info.name) continue;
        let db: IDBDatabase | null = null;
        try {
          db = await openDbSafe(info.name, info.version);
          const storeNames = Array.from(db.objectStoreNames);
          const serializedStores: SerializedIDBDatabase["stores"] = [];
          let dbBytes = 0;
          let exceededBudget = false;

          for (const storeName of storeNames) {
            const rawDump = await dumpObjectStoreRaw(db, storeName);
            const records: Array<{ key?: unknown; value: unknown }> = [];

            for (const entry of rawDump.rawEntries) {
              const serializedValue = await serializeVal(entry.value);
              const serializedKey = rawDump.keyPath === null ? await serializeVal(entry.key) : undefined;
              const valLen = JSON.stringify(serializedValue)?.length ?? 0;
              const keyLen =
                serializedKey !== undefined ? (JSON.stringify(serializedKey)?.length ?? 0) : 0;
              const entryJsonLen = valLen + keyLen;
              dbBytes += entryJsonLen;

              if (dbBytes > maxDbBytes || totalCapturedBytes + dbBytes > maxTotalBytes) {
                exceededBudget = true;
                break;
              }
              if (rawDump.keyPath === null) {
                records.push({ key: serializedKey, value: serializedValue });
              } else {
                records.push({ value: serializedValue });
              }
            }

            if (exceededBudget) break;

            serializedStores.push({
              name: storeName,
              keyPath: rawDump.keyPath,
              autoIncrement: rawDump.autoIncrement,
              indexes: rawDump.indexes,
              records
            });
          }

          if (exceededBudget) {
            skippedIdbDatabases.push(info.name);
            warnings.push(`IndexedDB "${info.name}" exceeded size limit and was skipped`);
          } else {
            totalCapturedBytes += dbBytes;
            indexedDBData.push({
              name: info.name,
              version: db.version,
              stores: serializedStores,
              estimatedBytes: dbBytes
            });
          }
        } catch (err) {
          skippedIdbDatabases.push(info.name);
          warnings.push(`IndexedDB "${info.name}" failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          if (db) {
            try {
              db.close();
            } catch {
              // ignore
            }
          }
        }
      }
    } catch (err) {
      warnings.push(`indexedDB.databases() failed: ${String(err)}`);
    }
  }

  return {
    origin,
    localStorage: localStorageData,
    sessionStorage: sessionStorageData,
    indexedDB: indexedDBData,
    skippedIdbDatabases,
    warnings
  };
}

// Lightweight telemetry inspection (does NOT dump IDB record payloads)
async function inspectTabStorageCountsScript(): Promise<{
  localStorageKeys: number;
  sessionStorageKeys: number;
  idbDatabases: number;
}> {
  let localStorageKeys = 0;
  let sessionStorageKeys = 0;
  let idbDatabases = 0;

  try {
    localStorageKeys = window.localStorage.length;
  } catch {
    // ignore
  }
  try {
    sessionStorageKeys = window.sessionStorage.length;
  } catch {
    // ignore
  }
  try {
    if (typeof indexedDB !== "undefined" && typeof indexedDB.databases === "function") {
      const dbs = await indexedDB.databases();
      idbDatabases = dbs.filter((d) => Boolean(d.name)).length;
    }
  } catch {
    // ignore
  }

  return { localStorageKeys, sessionStorageKeys, idbDatabases };
}

function extractTabWebStorageQuickScript(): {
  origin: string;
  localStorage: Record<string, string>;
  sessionStorage: Record<string, string>;
} {
  const localStorageData: Record<string, string> = {};
  const sessionStorageData: Record<string, string> = {};
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k !== null) {
        const v = window.localStorage.getItem(k);
        if (v !== null && v.length <= 16384) localStorageData[k] = v;
      }
    }
  } catch {
    // ignore
  }
  try {
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (k !== null) {
        const v = window.sessionStorage.getItem(k);
        if (v !== null && v.length <= 16384) sessionStorageData[k] = v;
      }
    }
  } catch {
    // ignore
  }
  return {
    origin: window.location.origin,
    localStorage: localStorageData,
    sessionStorage: sessionStorageData
  };
}

export class StorageCapture {
  async readLiveWebStorage(tabId: number): Promise<{
    origin: string;
    localStorage: Record<string, string>;
    sessionStorage: Record<string, string>;
  }> {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId, allFrames: false },
        func: extractTabWebStorageQuickScript
      });
      return (
        results?.[0]?.result || {
          origin: "",
          localStorage: {},
          sessionStorage: {}
        }
      );
    } catch {
      return { origin: "", localStorage: {}, sessionStorage: {} };
    }
  }

  async inspectLiveTabStorage(tabId: number): Promise<Pick<LiveStats, "localStorageKeys" | "sessionStorageKeys" | "idbDatabases" | "storageReadError">> {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId, allFrames: false },
        func: inspectTabStorageCountsScript
      });
      const res = results?.[0]?.result;
      if (!res) {
        return {
          localStorageKeys: 0,
          sessionStorageKeys: 0,
          idbDatabases: 0,
          storageReadError: "No script result"
        };
      }
      return res;
    } catch (err) {
      return {
        localStorageKeys: 0,
        sessionStorageKeys: 0,
        idbDatabases: 0,
        storageReadError: err instanceof Error ? err.message : String(err)
      };
    }
  }

  async captureOriginsStorage(
    tabs: chrome.tabs.Tab[],
    matchedDomains: string[],
    exactOnly: boolean,
    options: CaptureOptions
  ): Promise<Record<string, OriginStorageSnapshot>> {
    const originsStorage: Record<string, OriginStorageSnapshot> = {};

    for (const tab of tabs) {
      if (!tab.id || !tab.url) continue;
      if (!tab.url.startsWith("http://") && !tab.url.startsWith("https://")) continue;

      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          func: extractOriginStorageScript,
          args: [options]
        });

        for (const frameResult of results || []) {
          const snap = frameResult?.result;
          if (!snap || !snap.origin) continue;
          try {
            const originHost = new URL(snap.origin).hostname;
            const inScope = matchedDomains.some((d) =>
              isDomainMatch(originHost, d, exactOnly)
            );
            if (!inScope) continue;
          } catch {
            continue;
          }

          // Merge if multiple tabs/frames share the same origin (keep non-empty / primary first)
          const existing = originsStorage[snap.origin];
          if (!existing) {
            originsStorage[snap.origin] = snap;
          } else {
            originsStorage[snap.origin] = {
              origin: snap.origin,
              localStorage: { ...snap.localStorage, ...existing.localStorage },
              sessionStorage: { ...snap.sessionStorage, ...existing.sessionStorage },
              indexedDB: existing.indexedDB.length > 0 ? existing.indexedDB : snap.indexedDB,
              skippedIdbDatabases: Array.from(
                new Set([...existing.skippedIdbDatabases, ...snap.skippedIdbDatabases])
              ),
              warnings: Array.from(new Set([...existing.warnings, ...snap.warnings]))
            };
          }
        }
      } catch {
        // Ignore individual tabs that cannot be scripted (e.g. discarded or restricted frame)
      }
    }

    return originsStorage;
  }
}
