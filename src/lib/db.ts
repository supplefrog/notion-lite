import type { CachedPageRecord, OfflineMutation, TreeResponse } from "../../shared/types";

const keyPaths = { tree: "key", pages: "id", queue: "queueId", meta: "key" } as const;
interface Stores {
  tree: { key: "current"; data: TreeResponse; cachedAt: string };
  pages: CachedPageRecord;
  queue: OfflineMutation;
  meta: { key: string; value: unknown };
}
type StoreName = keyof Stores;
type StoreChange<S extends StoreName> =
  | { store: S; value: Stores[S] }
  | { store: S; remove: string };
export type OfflineChange = { [S in StoreName]: StoreChange<S> }[StoreName];

const storeNames = Object.keys(keyPaths) as StoreName[];
function createOfflineStorage(databaseName: string) {
  const memory = new Map(storeNames.map((name) => [name, new Map<string, Stores[StoreName]>()]));
  let connection: Promise<IDBDatabase | null> | undefined;
  let writes: Promise<unknown> = Promise.resolve();

  function openDatabase() {
    if (connection) return connection;
    connection = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const request = indexedDB.open(databaseName, 1);
        let blocked = false;
        request.onupgradeneeded = () => {
          for (const name of storeNames) {
            if (!request.result.objectStoreNames.contains(name)) {
              request.result.createObjectStore(name, { keyPath: keyPaths[name] });
            }
          }
        };
        request.onsuccess = () => {
          const database = request.result;
          if (blocked) {
            database.close();
            return;
          }
          database.onversionchange = () => {
            database.close();
            connection = undefined;
          };
          resolve(database);
        };
        request.onerror = () => resolve(null);
        request.onblocked = () => {
          blocked = true;
          resolve(null);
        };
      } catch {
        resolve(null);
      }
    });
    return connection;
  }

  function resultOf<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function commit(transaction: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
  }

  function serialize<T>(action: () => Promise<T>): Promise<T> {
    const task = writes.then(action);
    writes = task.catch(() => undefined);
    return task;
  }

  function memoryKey(change: OfflineChange) {
    if ("remove" in change) return change.remove;
    if (change.store === "pages") return change.value.id;
    if (change.store === "queue") return change.value.queueId;
    return change.value.key;
  }

  async function getOffline<S extends StoreName>(store: S, key: string): Promise<Stores[S] | undefined> {
    await writes;
    const database = await openDatabase();
    if (!database) return memory.get(store)?.get(key) as Stores[S] | undefined;
    try {
      return await resultOf(database.transaction(store).objectStore(store).get(key)) as Stores[S] | undefined;
    } catch {
      return memory.get(store)?.get(key) as Stores[S] | undefined;
    }
  }

  async function getAllOffline<S extends StoreName>(store: S): Promise<Stores[S][]> {
    await writes;
    const database = await openDatabase();
    if (!database) return [...memory.get(store)!.values()] as Stores[S][];
    try {
      return await resultOf(database.transaction(store).objectStore(store).getAll()) as Stores[S][];
    } catch {
      return [...memory.get(store)!.values()] as Stores[S][];
    }
  }

  async function getOfflinePageIds(): Promise<string[]> {
    await writes;
    const database = await openDatabase();
    if (database) {
      try {
        return (await resultOf(database.transaction("pages").objectStore("pages").getAllKeys())) as string[];
      } catch {
        // IndexedDB can be unavailable in restricted contexts.
      }
    }
    return [...memory.get("pages")!.keys()];
  }

  function writeOffline(changes: OfflineChange[]): Promise<boolean> {
    if (!changes.length) return Promise.resolve(true);
    return serialize(async () => {
      for (const change of changes) {
        const records = memory.get(change.store)!;
        if ("remove" in change) records.delete(change.remove);
        else records.set(memoryKey(change), change.value);
      }
      const database = await openDatabase();
      if (!database) return false;
      try {
        const transaction = database.transaction([...new Set(changes.map(({ store }) => store))], "readwrite");
        for (const change of changes) {
          const store = transaction.objectStore(change.store);
          if ("remove" in change) store.delete(change.remove);
          else store.put(change.value);
        }
        await commit(transaction);
        return true;
      } catch {
        return false;
      }
    });
  }

  async function waitForOfflineWrites() {
    await writes;
  }

  function clearOfflineStorage(): Promise<void> {
    return serialize(async () => {
      for (const records of memory.values()) records.clear();
      const database = await openDatabase();
      let storesCleared = false;
      if (database) {
        try {
          const transaction = database.transaction(storeNames, "readwrite");
          for (const name of storeNames) transaction.objectStore(name).clear();
          await commit(transaction);
          storesCleared = true;
        } catch {
          // Deleting the database can still clear it if the transaction failed.
        } finally {
          database.close();
        }
      }
      connection = undefined;
      if (typeof indexedDB === "undefined") return;
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.deleteDatabase(databaseName);
      } catch (error) {
        if (database && !storesCleared) throw error;
        return;
      }
      await new Promise<void>((resolve, reject) => {
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
        // An open connection can delay deletion even after the stores were cleared.
        request.onblocked = () => {
          if (storesCleared) resolve();
          else reject(new Error("Offline storage is open in another tab."));
        };
      });
    });
  }

  return { getOffline, getAllOffline, getOfflinePageIds, writeOffline, waitForOfflineWrites, clearOfflineStorage };
}

export const privateOfflineStorage = createOfflineStorage("notion-lite");
export const demoOfflineStorage = createOfflineStorage("notion-lite-demo");
export const { getOffline, getAllOffline, writeOffline, waitForOfflineWrites, clearOfflineStorage } = privateOfflineStorage;
