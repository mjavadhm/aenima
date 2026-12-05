const CHANNEL_NAME = "aenima-workspace-sync";
const STORAGE_KEY = "aenima:last-workspace-sync";

let lastSeenTs = 0;

/**
 * Notify other open Ænima tabs that notes, edges, dimensions, or concepts changed.
 */
export function notifyWorkspaceChanged(reason = "mutation"): void {
  const ts = Date.now();
  lastSeenTs = ts;

  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(CHANNEL_NAME);
      channel.postMessage({ type: "workspace-updated", ts, reason });
      channel.close();
    } catch {
      // Ignore environments that restrict BroadcastChannel.
    }
  }

  try {
    window.localStorage.setItem(STORAGE_KEY, String(ts));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

/**
 * Subscribe to cross-tab workspace mutations (via BroadcastChannel, storage, and tab resume).
 */
export function subscribeWorkspaceSync(onSync: () => void): () => void {
  let channel: BroadcastChannel | null = null;
  let timer: number | null = null;

  const triggerSync = (ts?: number) => {
    if (typeof ts === "number") {
      if (ts <= lastSeenTs) return;
      lastSeenTs = ts;
    }
    if (timer !== null) {
      window.clearTimeout(timer);
    }
    timer = window.setTimeout(() => {
      timer = null;
      onSync();
    }, 80);
  };

  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.onmessage = (event: MessageEvent<{ type?: string; ts?: number }>) => {
        if (event.data?.type === "workspace-updated") {
          triggerSync(event.data.ts ?? Date.now());
        }
      };
    } catch {
      channel = null;
    }
  }

  const handleStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return;
    const parsed = Number(event.newValue);
    if (!Number.isNaN(parsed)) {
      triggerSync(parsed);
    }
  };

  const handleVisibility = () => {
    if (document.visibilityState !== "visible") return;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? Number(raw) : 0;
      if (!Number.isNaN(parsed) && parsed > lastSeenTs) {
        triggerSync(parsed);
      }
    } catch {
      // Ignore storage access errors.
    }
  };

  try {
    const initial = window.localStorage.getItem(STORAGE_KEY);
    if (initial) {
      const parsed = Number(initial);
      if (!Number.isNaN(parsed)) {
        lastSeenTs = Math.max(lastSeenTs, parsed);
      }
    }
  } catch {
    // Ignore initial read failure.
  }

  window.addEventListener("storage", handleStorage);
  document.addEventListener("visibilitychange", handleVisibility);

  return () => {
    if (timer !== null) {
      window.clearTimeout(timer);
    }
    window.removeEventListener("storage", handleStorage);
    document.removeEventListener("visibilitychange", handleVisibility);
    if (channel) {
      channel.close();
    }
  };
}
