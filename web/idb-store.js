/* IndexedDB tabanlı yerel anahtar-değer deposu.
   Sözlük önbelleği ve senkronizasyon kayıtları büyüdüğü için localStorage
   kotasına (Android WebView'de ~5 MB) takılmamak adına burada tutulur.
   Arayüz senkron kalsın diye kayıtlar açılışta belleğe yüklenir; yazmalar
   belleğe hemen, IndexedDB'ye ise asenkron işlenir. Hata olsa bile
   çağıran akışı durdurmaz. */
(function () {
  'use strict';

  const DB_NAME = 'fatr-local';
  const DB_VERSION = 1;
  const STORE_NAME = 'kv';

  // localStorage'dan IndexedDB'ye taşınan anahtarlar.
  const IDB_KEYS = [
    'fatr.cloud.v1',
    'fatr.rev.v1',
    'fatr.words.syncAt.v1',
    'fatr.bootstrap.v1',
    'fatr.tombstones.v1',
  ];
  const KEY_SET = new Set(IDB_KEYS);

  const mem = new Map();
  const dirty = new Set();
  let dbPromise = null;
  let hydratePromise = null;
  let hydrated = false;
  let errorHandler = null;
  let lastErrorAt = 0;

  function isIdbKey(key) { return KEY_SET.has(String(key)); }
  function isReady() { return hydrated; }
  function get(key, fallback) { return mem.has(key) ? mem.get(key) : fallback; }

  // Hata dinleyicisini boğmadan bildir: yazma hatası akışı asla kesmez.
  function reportError(err) {
    try { console.warn('FatrStore: yerel önbellek hatası', err); } catch (e) {}
    const now = Date.now();
    if (errorHandler && now - lastErrorAt > 15000) {
      lastErrorAt = now;
      try { errorHandler(err); } catch (e) {}
    }
  }

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve) {
      let settled = false;
      const done = function (value) { if (!settled) { settled = true; resolve(value); } };
      try {
        if (typeof indexedDB === 'undefined' || !indexedDB) return done(null);
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = function () {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
        };
        req.onsuccess = function () { done(req.result); };
        req.onerror = function () { done(null); };
        req.onblocked = function () { done(null); };
      } catch (e) { done(null); }
    });
    return dbPromise;
  }

  function idbGet(db, key) {
    return new Promise(function (resolve, reject) {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error || new Error('IndexedDB okuma hatası')); };
      } catch (e) { reject(e); }
    });
  }

  function idbPut(db, key, value) {
    return new Promise(function (resolve, reject) {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(value, key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error || new Error('IndexedDB yazma hatası')); };
        tx.onabort = function () { reject(tx.error || new Error('IndexedDB yazma iptal edildi')); };
      } catch (e) { reject(e); }
    });
  }

  function idbDelete(db, key) {
    return new Promise(function (resolve, reject) {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error || new Error('IndexedDB silme hatası')); };
        tx.onabort = function () { reject(tx.error || new Error('IndexedDB silme iptal edildi')); };
      } catch (e) { reject(e); }
    });
  }

  // Eski sürümden kalan localStorage kayıtlarını IDB'ye taşı ve temizle.
  // Taşıma başarısız olursa eski kopya silinmez.
  function migrateLegacy(db) {
    IDB_KEYS.forEach(function (key) {
      let raw = null;
      try { raw = localStorage.getItem(key); } catch (e) { return; }
      if (raw === null) return;
      if (dirty.has(key) || mem.has(key)) {
        // Bellekte daha yeni bir değer var: eski kopyayı temizle.
        try { localStorage.removeItem(key); } catch (e) {}
        return;
      }
      let parsed;
      try { parsed = JSON.parse(raw); } catch (e) { return; } // bozuk kaydı silme
      mem.set(key, parsed);
      dirty.add(key);
      idbPut(db, key, parsed).then(function () {
        dirty.delete(key);
        try { localStorage.removeItem(key); } catch (e) {}
      }, function (err) {
        reportError(err);
      });
    });
  }

  function hydrate() {
    if (hydratePromise) return hydratePromise;
    hydratePromise = openDb().then(function (db) {
      if (!db) {
        // IndexedDB yok: eski localStorage davranışı korunur.
        IDB_KEYS.forEach(function (key) {
          if (mem.has(key)) return;
          try {
            const raw = localStorage.getItem(key);
            if (raw !== null) mem.set(key, JSON.parse(raw));
          } catch (e) {}
        });
        return;
      }
      return Promise.all(IDB_KEYS.map(function (key) {
        return idbGet(db, key).then(function (value) {
          if (value !== undefined && !dirty.has(key) && !mem.has(key)) mem.set(key, value);
        }, function () {});
      })).then(function () { migrateLegacy(db); });
    }).catch(function (err) {
      reportError(err);
    }).then(function () { hydrated = true; });
    return hydratePromise;
  }

  // Yazma hatası çağırana yansımaz; dönen söz her zaman çözülür.
  function set(key, value) {
    mem.set(key, value);
    dirty.add(key);
    return openDb().then(function (db) {
      if (!db) {
        try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { reportError(e); }
        dirty.delete(key);
        return false;
      }
      return idbPut(db, key, value).then(function () {
        dirty.delete(key);
        return true;
      }, function (err) {
        reportError(err);
        return false;
      });
    });
  }

  function remove(key) {
    mem.delete(key);
    dirty.add(key);
    try { localStorage.removeItem(key); } catch (e) {}
    return openDb().then(function (db) {
      if (!db) { dirty.delete(key); return; }
      return idbDelete(db, key).then(function () { dirty.delete(key); }, function (err) {
        reportError(err);
        dirty.delete(key);
      });
    });
  }

  function onError(fn) { errorHandler = typeof fn === 'function' ? fn : null; }

  window.FatrStore = {
    IDB_KEYS: IDB_KEYS,
    isIdbKey: isIdbKey,
    isReady: isReady,
    get: get,
    set: set,
    remove: remove,
    ready: hydrate,
    onError: onError,
  };

  // Açılışta hemen yükle; uygulama senkron okumaya devam edebilsin.
  hydrate();
})();
