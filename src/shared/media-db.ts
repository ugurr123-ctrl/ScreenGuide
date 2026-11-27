const DB_NAME = 'tavriqelo-screenguide-media';
const DB_VERSION = 1;
const STORE_NAME = 'screenshots';

function openMediaDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Failed to open media database.'));
  });
}

export async function saveScreenshotBlob(id: string, blob: Blob): Promise<void> {
  const db = await openMediaDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(blob, id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to save screenshot blob.'));
    };
  });
}

export async function getScreenshotBlob(id: string): Promise<Blob | null> {
  const db = await openMediaDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => {
      const result = req.result;
      db.close();
      const isBlob =
        result instanceof Blob ||
        (typeof result === 'object' &&
          result !== null &&
          typeof (result as Blob).size === 'number' &&
          typeof (result as Blob).slice === 'function');
      resolve(isBlob ? (result as Blob) : null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error || new Error('Failed to read screenshot blob.'));
    };
  });
}

export async function deleteScreenshotBlob(id: string): Promise<void> {
  const db = await openMediaDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to delete screenshot blob.'));
    };
  });
}

export async function deleteScreenshotBlobs(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await openMediaDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const id of ids) {
      store.delete(id);
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to delete screenshot blobs.'));
    };
  });
}

export async function listScreenshotIds(): Promise<string[]> {
  const db = await openMediaDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAllKeys();
    req.onsuccess = () => {
      const keys = (req.result || []).map((k) => String(k));
      db.close();
      resolve(keys);
    };
    req.onerror = () => {
      db.close();
      reject(req.error || new Error('Failed to list screenshot keys.'));
    };
  });
}

export async function pruneOrphanScreenshots(referencedIds: Set<string>): Promise<number> {
  const allKeys = await listScreenshotIds();
  const orphans = allKeys.filter((k) => !referencedIds.has(k));
  if (orphans.length > 0) {
    await deleteScreenshotBlobs(orphans);
  }
  return orphans.length;
}
