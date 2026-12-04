import { MESSAGE_ACTIONS } from "../shared/constants.js";
import {
  deserializeValueAsync,
  hasUnserializableSentinel
} from "../shared/idbSerializer.js";
import type {
  RestoreClaimResponse,
  SerializedIDBDatabase
} from "../shared/types.js";

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    promise
      .then((res) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(res);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

function sendBgMessage<T = unknown>(msg: Record<string, unknown>): Promise<{ success: boolean; data?: T; error?: string }> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (response) => {
        if (chrome.runtime.lastError || !response) {
          resolve({
            success: false,
            error: chrome.runtime.lastError?.message || "No response"
          });
          return;
        }
        resolve(response as { success: boolean; data?: T; error?: string });
      });
    } catch (err) {
      resolve({ success: false, error: String(err) });
    }
  });
}

function mountOverlay(): HTMLElement | null {
  try {
    const root = document.documentElement;
    if (!root) return null;
    const overlay = document.createElement("div");
    overlay.id = "__ss_restore_overlay";
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;" +
      "align-items:center;justify-content:center;background:#12151c;color:#f5f5f7;" +
      "font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text',sans-serif;font-size:13px;gap:12px;";
    const spinner = document.createElement("div");
    spinner.style.cssText =
      "width:26px;height:26px;border:3px solid rgba(10,132,255,0.25);" +
      "border-top-color:#0A84FF;border-radius:50%;";
    spinner.animate(
      [{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }],
      { duration: 750, iterations: Infinity }
    );
    const label = document.createElement("div");
    label.textContent = "Applying isolated session...";
    overlay.append(spinner, label);
    root.appendChild(overlay);
    return overlay;
  } catch {
    return null;
  }
}

async function clearCachesAndServiceWorkers(): Promise<void> {
  try {
    if (typeof caches !== "undefined" && typeof caches.keys === "function") {
      const keys = await withTimeout(caches.keys(), 1500, [] as string[]);
      await Promise.all(
        keys.map((k) => withTimeout(caches.delete(k), 1000, false))
      );
    }
  } catch {
    // ignore
  }

  try {
    if (
      typeof navigator !== "undefined" &&
      navigator.serviceWorker &&
      typeof navigator.serviceWorker.getRegistrations === "function"
    ) {
      const regs = await withTimeout(
        navigator.serviceWorker.getRegistrations(),
        1500,
        [] as readonly ServiceWorkerRegistration[]
      );
      await Promise.all(
        regs.map((r) => withTimeout(r.unregister(), 1000, false))
      );
    }
  } catch {
    // ignore
  }
}

function deleteDatabaseSafe(name: string): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve();
      }
    };
    const timer = setTimeout(finish, 2000);
    try {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = finish;
      req.onerror = finish;
      req.onblocked = finish;
    } catch {
      finish();
    }
  });
}

async function clearAllIndexedDBs(): Promise<void> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") {
    return;
  }
  try {
    const dbs = await withTimeout(indexedDB.databases(), 1500, []);
    await Promise.all(
      dbs
        .map((d) => d.name)
        .filter((name): name is string => Boolean(name))
        .map((name) => deleteDatabaseSafe(name))
    );
  } catch {
    // ignore
  }
}

async function restoreSingleDatabase(dbMeta: SerializedIDBDatabase): Promise<void> {
  // Pre-deserialize ALL records BEFORE starting IDB transaction so async operations
  // (such as CryptoKey importKey) never cause TransactionInactiveError.
  const preparedStores: Array<{
    name: string;
    keyPath: string | string[] | null;
    autoIncrement: boolean;
    indexes: SerializedIDBDatabase["stores"][number]["indexes"];
    entries: Array<{ key?: unknown; value: unknown }>;
  }> = [];

  for (const storeMeta of dbMeta.stores || []) {
    const entries: Array<{ key?: unknown; value: unknown }> = [];
    for (const rec of storeMeta.records || []) {
      if (hasUnserializableSentinel(rec.value)) continue;
      if (storeMeta.keyPath === null && hasUnserializableSentinel(rec.key)) continue;

      const val = await deserializeValueAsync(rec.value);
      if (storeMeta.keyPath === null) {
        const key = await deserializeValueAsync(rec.key);
        entries.push({ key, value: val });
      } else {
        entries.push({ value: val });
      }
    }
    preparedStores.push({
      name: storeMeta.name,
      keyPath: storeMeta.keyPath,
      autoIncrement: storeMeta.autoIncrement,
      indexes: storeMeta.indexes || [],
      entries
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    let dbRef: IDBDatabase | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (dbRef) {
        try {
          dbRef.close();
        } catch {
          // ignore
        }
      }
      resolve();
    };
    const timer = setTimeout(finish, 4000);

    try {
      const targetVersion = Math.max(1, dbMeta.version || 1);
      const openReq = indexedDB.open(dbMeta.name, targetVersion);

      openReq.onupgradeneeded = () => {
        const db = openReq.result;
        const tx = openReq.transaction;
        for (const storeMeta of preparedStores) {
          let store: IDBObjectStore;
          if (!db.objectStoreNames.contains(storeMeta.name)) {
            const opts: IDBObjectStoreParameters = {
              autoIncrement: Boolean(storeMeta.autoIncrement)
            };
            if (storeMeta.keyPath !== null && storeMeta.keyPath !== undefined) {
              opts.keyPath = storeMeta.keyPath;
            }
            store = db.createObjectStore(storeMeta.name, opts);
          } else if (tx) {
            store = tx.objectStore(storeMeta.name);
          } else {
            continue;
          }

          for (const idx of storeMeta.indexes) {
            if (!store.indexNames.contains(idx.name)) {
              store.createIndex(idx.name, idx.keyPath, {
                unique: Boolean(idx.unique),
                multiEntry: Boolean(idx.multiEntry)
              });
            }
          }
        }
      };

      openReq.onsuccess = () => {
        const db = openReq.result;
        dbRef = db;
        const writableStoreNames = preparedStores
          .filter((s) => s.entries.length > 0 && db.objectStoreNames.contains(s.name))
          .map((s) => s.name);

        if (writableStoreNames.length === 0) {
          finish();
          return;
        }

        try {
          const tx = db.transaction(writableStoreNames, "readwrite");
          for (const storeMeta of preparedStores) {
            if (storeMeta.entries.length === 0 || !db.objectStoreNames.contains(storeMeta.name)) {
              continue;
            }
            const store = tx.objectStore(storeMeta.name);
            for (const entry of storeMeta.entries) {
              try {
                if (store.keyPath !== null) {
                  store.put(entry.value);
                } else {
                  store.put(entry.value, entry.key as IDBValidKey);
                }
              } catch {
                // Skip invalid record rather than aborting entire DB restore
              }
            }
          }
          tx.oncomplete = finish;
          tx.onerror = finish;
          tx.onabort = finish;
        } catch {
          finish();
        }
      };

      openReq.onerror = finish;
      openReq.onblocked = finish;
    } catch {
      finish();
    }
  });
}

(function runRestoreGate() {
  if (window !== window.top) return;
  const globalRecord = window as unknown as Record<string, boolean>;
  if (globalRecord.__ssRestoreGateRunning) return;
  globalRecord.__ssRestoreGateRunning = true;

  // Halt page parser/scripts immediately before any host JS can read/mutate storage
  try {
    window.stop();
  } catch {
    // ignore
  }

  const overlay = mountOverlay();

  (async () => {
    let claimedJobId: string | undefined;
    let targetUrl = window.location.href;

    try {
      const claimResp = await sendBgMessage<RestoreClaimResponse>({
        action: MESSAGE_ACTIONS.CLAIM_RESTORE_PAYLOAD,
        origin: window.location.origin
      });

      const payload = claimResp.data;
      if (!claimResp.success || !payload || !payload.shouldRestore) {
        await withTimeout(sendBgMessage({ action: "WAIT_FOR_GATE_CLEAR" }), 1500, {
          success: true
        });
        if (overlay && overlay.parentNode) {
          overlay.parentNode.removeChild(overlay);
        }
        window.location.replace(window.location.href);
        return;
      }

      claimedJobId = payload.jobId;
      if (payload.finalUrl) {
        try {
          const parsedFinal = new URL(payload.finalUrl);
          if (parsedFinal.origin === window.location.origin) {
            targetUrl = payload.finalUrl;
          }
        } catch {
          // keep current href
        }
      }

      // 1. Wipe Web Storage
      try {
        window.localStorage.clear();
      } catch {
        // ignore
      }
      try {
        window.sessionStorage.clear();
      } catch {
        // ignore
      }

      // 2. Wipe CacheStorage, Service Workers, and IndexedDB cleanly
      await Promise.all([
        payload.clearCachesAndSW ? clearCachesAndServiceWorkers() : Promise.resolve(),
        clearAllIndexedDBs()
      ]);

      // 3. Inject Target Session Storage BEFORE host JS boots
      const snapshot = payload.snapshot;
      if (snapshot) {
        try {
          for (const [k, v] of Object.entries(snapshot.localStorage || {})) {
            window.localStorage.setItem(k, v);
          }
        } catch {
          // ignore quota/access errors
        }

        try {
          for (const [k, v] of Object.entries(snapshot.sessionStorage || {})) {
            window.sessionStorage.setItem(k, v);
          }
        } catch {
          // ignore quota/access errors
        }

        for (const dbMeta of snapshot.indexedDB || []) {
          await restoreSingleDatabase(dbMeta);
        }
      }
    } finally {
      if (claimedJobId) {
        // MUST await background unregistering ss_restore_gate before reloading
        await withTimeout(
          sendBgMessage({
            action: MESSAGE_ACTIONS.RESTORE_GATE_DONE,
            jobId: claimedJobId
          }),
          4000,
          { success: true }
        );
      }
      window.location.replace(targetUrl);
    }
  })();
})();
