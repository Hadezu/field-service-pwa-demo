import { createState, validateState } from './model.js';

const KEY = 'field-kit-demo';

export function openFieldStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('work-field-kit-demo', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('storage'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve({
        load: () => transact(db),
        update: change => transact(db, change),
        close: () => db.close(),
      });
    };
  });
}

function transact(db, change) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('state', change ? 'readwrite' : 'readonly');
    const store = tx.objectStore('state');
    const request = store.openCursor(KEY);
    let result;
    let failure;
    request.onsuccess = () => {
      try {
        const current = request.result ? validateState(request.result.value) : createState();
        result = change ? validateState(change(current)) : current;
        if (change) store.put(result, KEY);
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('storage'));
  });
}
