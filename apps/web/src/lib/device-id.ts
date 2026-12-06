const DB_NAME = 'attendance_pwa';
const STORE_NAME = 'device';
const KEY_NAME = 'device_id';
const LS_KEY = 'att_device_id';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(): Promise<string | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(KEY_NAME);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function idbSet(value: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, KEY_NAME);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore IDB failures in restricted contexts
  }
}

function lsGet(): string | null {
  try {
    return window.localStorage.getItem(LS_KEY);
  } catch {
    return null;
  }
}

function lsSet(value: string): void {
  try {
    window.localStorage.setItem(LS_KEY, value);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

/**
 * Ensures device ID exists in both IndexedDB and localStorage, restoring a missing copy
 * from the other, and generating a UUID v4 on first initialization.
 */
export async function ensureDeviceId(): Promise<string> {
  if (typeof window === 'undefined') return '';
  const fromIdb = await idbGet();
  const fromLs = lsGet();

  if (fromIdb && !fromLs) {
    lsSet(fromIdb);
    return fromIdb;
  }
  if (fromLs && !fromIdb) {
    await idbSet(fromLs);
    return fromLs;
  }
  if (fromIdb && fromLs) {
    return fromIdb;
  }

  const generated = crypto.randomUUID();
  lsSet(generated);
  await idbSet(generated);
  return generated;
}

export async function requestPersistentStorage(): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    try {
      await navigator.storage.persist();
    } catch {
      // Best-effort only
    }
  }
}

export interface DeviceFingerprint {
  ua: string;
  platform: string;
  screen: string;
  dpr: number;
  tz: string;
  language: string;
}

export function getDeviceFingerprint(): DeviceFingerprint {
  if (typeof window === 'undefined') {
    return {
      ua: '',
      platform: '',
      screen: '',
      dpr: 1,
      tz: 'Asia/Kolkata',
      language: 'en',
    };
  }
  return {
    ua: navigator.userAgent || '',
    platform: navigator.platform || '',
    screen: `${window.screen.width}x${window.screen.height}`,
    dpr: window.devicePixelRatio || 1,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata',
    language: navigator.language || 'en',
  };
}
