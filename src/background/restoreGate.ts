import {
  RESTORE_GATE_SCRIPT_ID,
  RESTORE_GATE_WATCHDOG_ALARM,
  STORAGE_KEYS
} from "../shared/constants.js";
import type {
  OriginStorageSnapshot,
  PendingRestoreJob,
  RestoreClaimResponse
} from "../shared/types.js";

interface GateWaiter {
  resolve: () => void;
  timer: ReturnType<typeof setTimeout>;
}

function findSnapshotForOrigin(
  originsStorage: Record<string, OriginStorageSnapshot>,
  actualOrigin: string
): OriginStorageSnapshot {
  if (originsStorage[actualOrigin]) {
    return originsStorage[actualOrigin];
  }

  try {
    const parsed = new URL(actualOrigin);
    const altHost = parsed.hostname.startsWith("www.")
      ? parsed.hostname.slice(4)
      : `www.${parsed.hostname}`;
    const altOrigin = `${parsed.protocol}//${altHost}${parsed.port ? `:${parsed.port}` : ""}`;
    if (originsStorage[altOrigin]) {
      return {
        ...originsStorage[altOrigin],
        origin: actualOrigin
      };
    }
  } catch {
    // ignore
  }

  return {
    origin: actualOrigin,
    localStorage: {},
    sessionStorage: {},
    indexedDB: [],
    skippedIdbDatabases: [],
    warnings: []
  };
}

export class RestoreGateManager {
  private doneWaiters: Map<string, GateWaiter[]> = new Map();
  private clearWaiters: GateWaiter[] = [];
  private batchCompletionResolvers: Array<() => void> = [];

  private async getPendingJobs(): Promise<Record<string, PendingRestoreJob>> {
    const res = await chrome.storage.session.get(STORAGE_KEYS.PENDING_JOBS);
    return (res[STORAGE_KEYS.PENDING_JOBS] as Record<string, PendingRestoreJob>) || {};
  }

  private async savePendingJobs(jobs: Record<string, PendingRestoreJob>): Promise<void> {
    await chrome.storage.session.set({ [STORAGE_KEYS.PENDING_JOBS]: jobs });
  }

  async armRestoreGate(
    jobsInput: Array<{
      tabId: number;
      targetOrigin: string;
      finalUrl: string;
      clearCachesAndSW: boolean;
      originsStorage: Record<string, OriginStorageSnapshot>;
    }>,
    matchPatterns: string[]
  ): Promise<void> {
    await this.disarmAndCleanupAll();

    if (jobsInput.length === 0 || matchPatterns.length === 0) {
      return;
    }

    const jobsMap: Record<string, PendingRestoreJob> = {};
    const payloadWrites: Record<string, Record<string, OriginStorageSnapshot>> = {};
    const now = Date.now();

    for (const item of jobsInput) {
      const jobId = crypto.randomUUID();
      const payloadStorageKey = `${STORAGE_KEYS.PENDING_PAYLOAD_PREFIX}${item.tabId}_${jobId}`;
      jobsMap[String(item.tabId)] = {
        jobId,
        tabId: item.tabId,
        targetOrigin: item.targetOrigin,
        finalUrl: item.finalUrl,
        clearCachesAndSW: item.clearCachesAndSW,
        payloadStorageKey,
        createdAt: now,
        completed: false
      };
      payloadWrites[payloadStorageKey] = item.originsStorage;
    }

    await chrome.storage.local.set(payloadWrites);
    await this.savePendingJobs(jobsMap);

    try {
      await chrome.scripting.unregisterContentScripts({ ids: [RESTORE_GATE_SCRIPT_ID] });
    } catch {
      // Not previously registered
    }

    await chrome.scripting.registerContentScripts([
      {
        id: RESTORE_GATE_SCRIPT_ID,
        js: ["content/restore-gate.js"],
        matches: matchPatterns,
        runAt: "document_start",
        persistAcrossSessions: false,
        allFrames: false
      }
    ]);

    try {
      await chrome.alarms.create(RESTORE_GATE_WATCHDOG_ALARM, { delayInMinutes: 0.5 });
    } catch {
      // ignore alarm error
    }
  }

  waitForAllGatesCompleted(timeoutMs = 10000): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(async () => {
        await this.disarmAndCleanupAll();
        done();
      }, timeoutMs);

      this.batchCompletionResolvers.push(done);
    });
  }

  async handleClaimRestorePayload(
    tabId: number,
    origin: string
  ): Promise<RestoreClaimResponse> {
    const jobs = await this.getPendingJobs();
    const job = jobs[String(tabId)];
    if (!job || job.completed) {
      return { shouldRestore: false };
    }

    const data = await chrome.storage.local.get(job.payloadStorageKey);
    const originsStorage =
      (data[job.payloadStorageKey] as Record<string, OriginStorageSnapshot>) || {};
    const snapshot = findSnapshotForOrigin(originsStorage, origin);

    return {
      shouldRestore: true,
      jobId: job.jobId,
      finalUrl: job.finalUrl,
      clearCachesAndSW: job.clearCachesAndSW,
      snapshot
    };
  }

  async handleRestoreGateDone(tabId: number, jobId: string): Promise<{ ok: boolean }> {
    const jobs = await this.getPendingJobs();
    const key = String(tabId);
    const job = jobs[key];

    if (job && job.jobId === jobId) {
      job.completed = true;
      jobs[key] = job;
      await this.savePendingJobs(jobs);
      await chrome.storage.local.remove(job.payloadStorageKey).catch(() => {});
    }

    const remaining = Object.values(jobs).filter((j) => !j.completed);
    if (remaining.length === 0) {
      await this.finalizeAllGates();
      return { ok: true };
    }

    // Wait briefly for any parked sibling tabs so restore_gate can be unregistered cleanly
    // before any tab calls location.replace(finalUrl)
    await new Promise<void>((resolve) => {
      const timer = setTimeout(async () => {
        await this.finalizeAllGates();
        resolve();
      }, 2500);
      const list = this.doneWaiters.get(jobId) || [];
      list.push({ resolve, timer });
      this.doneWaiters.set(jobId, list);
    });

    return { ok: true };
  }

  async waitForGateClear(): Promise<{ cleared: boolean }> {
    const jobs = await this.getPendingJobs();
    const remaining = Object.values(jobs).filter((j) => !j.completed);
    if (remaining.length === 0) {
      await this.disarmScriptOnly();
      return { cleared: true };
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(async () => {
        await this.disarmScriptOnly();
        resolve();
      }, 2500);
      this.clearWaiters.push({ resolve, timer });
    });
    return { cleared: true };
  }

  async handleTabRemoved(tabId: number): Promise<void> {
    const jobs = await this.getPendingJobs();
    const key = String(tabId);
    const job = jobs[key];
    if (!job) return;

    delete jobs[key];
    await this.savePendingJobs(jobs);
    await chrome.storage.local.remove(job.payloadStorageKey).catch(() => {});

    const remaining = Object.values(jobs).filter((j) => !j.completed);
    if (remaining.length === 0) {
      await this.finalizeAllGates();
    }
  }

  private async disarmScriptOnly(): Promise<void> {
    try {
      await chrome.scripting.unregisterContentScripts({ ids: [RESTORE_GATE_SCRIPT_ID] });
    } catch {
      // Already unregistered
    }
  }

  private async finalizeAllGates(): Promise<void> {
    await this.disarmScriptOnly();
    await this.cleanupTempStorage();

    for (const [, waiters] of this.doneWaiters.entries()) {
      for (const w of waiters) {
        clearTimeout(w.timer);
        w.resolve();
      }
    }
    this.doneWaiters.clear();

    for (const w of this.clearWaiters) {
      clearTimeout(w.timer);
      w.resolve();
    }
    this.clearWaiters = [];

    const batchResolvers = this.batchCompletionResolvers.splice(0);
    for (const resolve of batchResolvers) {
      resolve();
    }
  }

  async disarmAndCleanupAll(): Promise<void> {
    await this.disarmScriptOnly();
    await this.cleanupTempStorage();
    await chrome.alarms.clear(RESTORE_GATE_WATCHDOG_ALARM).catch(() => {});
  }

  async cleanupStaleGates(): Promise<void> {
    const jobs = await this.getPendingJobs();
    const now = Date.now();
    const entries = Object.entries(jobs);
    if (entries.length === 0) {
      await this.disarmScriptOnly();
      await this.cleanupOrphanPayloadKeys();
      return;
    }

    let changed = false;
    for (const [key, job] of entries) {
      if (job.completed || now - job.createdAt > 20000) {
        delete jobs[key];
        await chrome.storage.local.remove(job.payloadStorageKey).catch(() => {});
        changed = true;
      }
    }

    if (changed) {
      await this.savePendingJobs(jobs);
    }

    if (Object.keys(jobs).length === 0) {
      await this.finalizeAllGates();
    }
  }

  private async cleanupOrphanPayloadKeys(): Promise<void> {
    const allLocal = await chrome.storage.local.get(null);
    const staleKeys = Object.keys(allLocal).filter((k) =>
      k.startsWith(STORAGE_KEYS.PENDING_PAYLOAD_PREFIX)
    );
    if (staleKeys.length > 0) {
      await chrome.storage.local.remove(staleKeys);
    }
  }

  private async cleanupTempStorage(): Promise<void> {
    await chrome.storage.session.remove(STORAGE_KEYS.PENDING_JOBS).catch(() => {});
    await this.cleanupOrphanPayloadKeys();
  }
}
