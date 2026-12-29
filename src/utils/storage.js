// ============================================================================

const DB_NAME = 'AetherForm3D_V3_DB';
const STORE_NAME = 'projects';

function openDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function dbSave(proj) {
  const payload = { ...proj, schemaVersion: 3, updatedAt: Date.now() };
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(payload);
      tx.oncomplete = () => { db.close(); resolve(payload); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  } catch {
    localStorage.setItem(`af3_proj_${proj.id}`, JSON.stringify(payload));
    return payload;
  }
}

export async function dbLoad(id) {
  try {
    const db = await openDB();
    const stored = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => { db.close(); resolve(req.result || null); };
      req.onerror = () => { db.close(); reject(req.error); };
    });
    if (stored) return stored;
  } catch (error) {
    const fallback = localStorage.getItem(`af3_proj_${id}`);
    if (fallback) return JSON.parse(fallback);
    if (window.indexedDB) throw error;
  }

  const fallback = localStorage.getItem(`af3_proj_${id}`);
  return fallback ? JSON.parse(fallback) : null;
}
