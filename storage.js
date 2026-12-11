import { fromLegacy, equal } from "./model.js";
const ready = new Promise((resolve, reject) => {
  const r = indexedDB.open("catch-mobile", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("kv");
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
export async function get(key) {
  const db = await ready;
  return new Promise((resolve, reject) => {
    const r = db.transaction("kv").objectStore("kv").get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
export async function transaction(edit) {
  const db = await ready;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("kv", "readwrite");
    let failure;
    const store = tx.objectStore("kv");
    function load(key, callback) {
      const r = store.get(key);
      r.onsuccess = () => {
        try {
          callback(r.result);
        } catch (e) {
          failure = e;
          tx.abort();
        }
      };
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(failure || tx.error || Error("保存失败"));
    edit(store, load);
  });
}
export const set = (k, v) => transaction((store) => store.put(v, k));
export async function frame(owner) {
  const existing = await get("v2:" + owner);
  if (existing) return existing;
  await transaction((store, load) =>
    load("v2:" + owner, (current) => {
      if (current) return;
      load(owner, (rows) => {
        store.put(
          { doc: fromLegacy(rows), mark: null, legacy: rows || {} },
          "v2:" + owner,
        );
        store.put(rows || {}, "backup:v1:" + owner);
      });
    }),
  );
  return get("v2:" + owner);
}
export async function edit(owner, fn) {
  await transaction((store, load) =>
    load("v2:" + owner, (state) => {
      // IndexedDB preserves shared object references. Keep the merge ancestor
      // immutable even when a previously stored frame shared nested objects.
      state.doc = structuredClone(state.doc);
      fn(state.doc);
      store.put(state, "v2:" + owner);
    }),
  );
}
export async function apply(owner, expected, doc, mark, backup) {
  await transaction((store, load) =>
    load("v2:" + owner, (state) => {
      if (!equal(state, expected)) throw Error("本地已有更新，将自动重试");
      if (backup)
        store.put(
          state,
          "backup:" +
            owner +
            ":" +
            new Date().toISOString() +
            ":" +
            crypto.randomUUID(),
        );
      store.put({ doc: structuredClone(doc), mark }, "v2:" + owner);
    }),
  );
}
export async function backups(owner) {
  const db = await ready;
  return new Promise((resolve, reject) => {
    const result = [],
      r = db.transaction("kv").objectStore("kv").openCursor();
    r.onsuccess = () => {
      const c = r.result;
      if (!c) return resolve(result);
      if (
        c.key === "backup:v1:" + owner ||
        String(c.key).startsWith("backup:" + owner + ":")
      )
        result.push({ key: c.key, value: c.value });
      c.continue();
    };
    r.onerror = () => reject(r.error);
  });
}
