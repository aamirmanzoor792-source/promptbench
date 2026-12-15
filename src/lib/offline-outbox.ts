/**
 * IndexedDB Offline Outbox Queue for resilient exam execution under Wi-Fi drops.
 * Buffers unsynced code saves, proctoring events, and submission requests locally
 * and flushes them with exponential backoff once connectivity returns.
 */

export interface OutboxItem {
  id: string;
  url: string;
  method: "POST" | "PATCH" | "PUT";
  headers: Record<string, string>;
  body: string;
  attempts: number;
  createdAt: number;
}

const DB_NAME = "promptbench_offline_outbox";
const STORE_NAME = "queue";
const DB_VERSION = 1;

function openOutboxDB(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !("indexedDB" in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function enqueueOfflineOutbox(
  item: Omit<OutboxItem, "id" | "attempts" | "createdAt">
): Promise<boolean> {
  const db = await openOutboxDB();
  if (!db) return false;

  const entry: OutboxItem = {
    ...item,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    attempts: 0,
    createdAt: Date.now(),
  };

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(entry);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function getOutboxCount(): Promise<number> {
  const db = await openOutboxDB();
  if (!db) return 0;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).count();
      req.onsuccess = () => {
        db.close();
        resolve(req.result || 0);
      };
      req.onerror = () => {
        db.close();
        resolve(0);
      };
    } catch {
      db.close();
      resolve(0);
    }
  });
}

export async function flushOfflineOutbox(): Promise<{
  flushed: number;
  remaining: number;
}> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { flushed: 0, remaining: await getOutboxCount() };
  }

  const db = await openOutboxDB();
  if (!db) return { flushed: 0, remaining: 0 };

  const items = await new Promise<OutboxItem[]>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as OutboxItem[]) || []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
  db.close();

  if (items.length === 0) return { flushed: 0, remaining: 0 };

  items.sort((a, b) => a.createdAt - b.createdAt);
  let flushed = 0;

  for (const item of items) {
    try {
      const res = await fetch(item.url, {
        method: item.method,
        headers: item.headers,
        body: item.body,
      });
      if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429)) {
        // Remove succeeded or non-retryable 4xx items
        const delDb = await openOutboxDB();
        if (delDb) {
          await new Promise<void>((resDel) => {
            const tx = delDb.transaction(STORE_NAME, "readwrite");
            tx.objectStore(STORE_NAME).delete(item.id);
            tx.oncomplete = () => {
              delDb.close();
              resDel();
            };
            tx.onerror = () => {
              delDb.close();
              resDel();
            };
          });
        }
        if (res.ok) flushed++;
      } else {
        break; // Server unavailable, retry next online tick
      }
    } catch {
      break;
    }
  }

  const remaining = await getOutboxCount();
  return { flushed, remaining };
}
