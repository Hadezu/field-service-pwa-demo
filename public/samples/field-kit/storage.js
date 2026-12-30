import { CHECKS, JOBS, MAX_NOTE, SEVERITIES, createState, validateState } from './model.js';

const KEY = 'field-kit-demo';
const DRAFT_KEY = 'work-field-kit-drafts-v1';
export const DRAFT_STAGES = ['checks', 'issues'];
export const stageHash = (stage, job) => '#' + stage + '/' + job;

const draftFields = {
  checks: {
    result: value => ['pass', 'fail'].includes(value),
    note: value => typeof value === 'string' && value.length <= MAX_NOTE,
  },
  issues: {
    severity: value => SEVERITIES.includes(value),
    status: value => ['open', 'resolved'].includes(value),
  },
};

export function openFieldDrafts() {
  const entries = {};
  let persisted = true;
  try {
    const saved = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? '{}');
    for (const {id} of JOBS) {
      for (const stage of DRAFT_STAGES) {
        const path = stageHash(stage, id);
        const entry = saved?.[path];
        if (!Number.isSafeInteger(entry?.revision) || entry.revision < 0) continue;
        const forms = {};
        for (const {id: item} of CHECKS) {
          const fields = Object.entries(draftFields[stage]).flatMap(([name, valid]) => {
            const value = entry.forms?.[item]?.[name];
            return valid(value) ? [[name, value]] : [];
          });
          if (fields.length) forms[item] = Object.fromEntries(fields);
        }
        if (Object.keys(forms).length) entries[path] = {revision: entry.revision, forms};
      }
    }
  } catch {
    persisted = false;
  }
  return {
    entries,
    get persisted() { return persisted; },
    persist() {
      try {
        if (Object.keys(entries).length) sessionStorage.setItem(DRAFT_KEY, JSON.stringify(entries));
        else sessionStorage.removeItem(DRAFT_KEY);
        persisted = true;
      } catch {
        persisted = false;
        // A previous snapshot would misrepresent which edits are still pending.
        try { sessionStorage.removeItem(DRAFT_KEY); } catch { /* Storage is unavailable. */ }
      }
    },
  };
}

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
