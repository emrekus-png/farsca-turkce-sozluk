/* Firebase Firestore katmanı — çevrimdışı önbellek + onay kuyruğu */
(function () {
  'use strict';

  const CFG = window.FIREBASE_CONFIG;
  const KEY_CLOUD = 'fatr.cloud.v1';
  const KEY_REV = 'fatr.rev.v1';
  const KEY_HIDDEN = 'fatr.hiddenSeeds.v1';
  const KEY_IGNORED_DUPS = 'fatr.ignoredDuplicates.v1';
  const KEY_RESOLVED = 'fatr.resolvedSuggestions.v1';
  const KEY_STORIES = 'fatr.stories.v1';
  const KEY_STORIES_REV = 'fatr.storiesRev.v1';
  const KEY_WORDS_SYNC = 'fatr.words.syncAt.v1';
  const KEY_STORIES_SYNC = 'fatr.stories.syncAt.v1';
  const KEY_BOOTSTRAP = 'fatr.bootstrap.v1';
  const KEY_TOMBSTONES = 'fatr.tombstones.v1';
  // Gömülü seed paketi bu tarihten önceki veriyi temsil eder.
  // İlk kurulumda seed yerel önbelleğe yüklenir; buluttan yalnızca bu tarihten
  // sonraki değişiklikler (delta) çekilir. Tarih data/seed-meta.json içindedir
  // ve embed-dictionary.js tarafından window.SEED_META olarak gömülür.
  // dictionary.js, db.js'ten sonra yüklendiği için değer çalışma anında okunur.
  const BUNDLED_SEED_AT_MS = Date.parse('2026-01-01T00:00:00Z');
  function embeddedSeedAtMs() {
    const raw = (typeof window !== 'undefined' && window.SEED_META && window.SEED_META.embeddedTimestamp) || '';
    const ms = raw ? Date.parse(raw) : NaN;
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  }
  const BATCH_SIZE = 500; // Firestore tek batch işlem sınırı
  const IMPORT_BATCH_SIZE = 200; // toplu eklemede daha küçük parçalar: hızlı geri bildirim

  let auth = null;
  let store = null;
  let ready = false;
  let user = null;
  let admin = false;

  // Büyük yerel önbellek ve senkron kayıtları IndexedDB'de tutulur;
  // küçük ayarlar localStorage'da kalır (FatrStore, idb-store.js).
  function usesIdb(key) { return !!(window.FatrStore && FatrStore.isIdbKey(key)); }

  function load(key, fallback) {
    if (usesIdb(key)) {
      const value = FatrStore.get(key, undefined);
      if (value !== undefined) return value;
      // Açılışta IndexedDB henüz yüklenmediyse eski localStorage kopyasına bak.
      if (!FatrStore.isReady()) {
        try {
          const raw = localStorage.getItem(key);
          return raw ? JSON.parse(raw) : fallback;
        } catch (e) { return fallback; }
      }
      return fallback;
    }
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function save(key, value) {
    if (usesIdb(key)) {
      // Asenkron IDB yazması; hata olsa bile akışı durdurmaz.
      FatrStore.set(key, value);
      return;
    }
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  function online() { return navigator.onLine !== false; }
  function clean(w) {
    return {
      fa: String((w && w.fa) || '').trim(),
      tr: String((w && w.tr) || '').trim(),
      pron: String((w && w.pron) || '').trim(),
      pos: String((w && w.pos) || '').trim(),
      cat: String((w && w.cat) || '').trim(),
      exFa: String((w && w.exFa) || '').trim(),
      exTr: String((w && w.exTr) || '').trim(),
    };
  }

  function wordId(w) {
    return clean(w).fa + '::' + clean(w).tr;
  }

  // Firestore belge kimliği: "/" yol ayırıcıdır, kimliği güvenli hale getir.
  // Görünen fa/tr alanları değişmez; sadece belge adresi sanitize edilir.
  function docId(w) {
    const raw = typeof w === 'string' ? w : wordId(w);
    let id = String(raw || '').replace(/\//g, '／').replace(/[\u0000-\u001f\u007f]/g, '');
    id = id.replace(/^\.+|\.+$/g, '').trim();
    if (!id || id === '::' || id === '／／') id = 'kelime_' + Date.now();
    if (id === '__proto__' || id === 'constructor' || id === 'prototype') id = '_' + id;
    return id.slice(0, 1500);
  }

  function chunk(items, size) {
    const out = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
  }

  function tsToMs(v) {
    if (!v) return 0;
    if (typeof v === 'number') return v;
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v.seconds === 'number') return (v.seconds * 1000) + Math.floor((v.nanoseconds || 0) / 1e6);
    var d = Date.parse(v);
    return isNaN(d) ? 0 : d;
  }

  function isDeletedDoc(raw) {
    return !!(raw && (raw.deleted === true || raw.deleted === 1 || raw.deleted === 'true'));
  }

  function fromDoc(doc) {
    const raw = doc.data() || {};
    const d = clean(raw);
    const wid = wordId(d);
    // kind/targetId/original/suggested gibi ek alanları koru; onay kuyruğu bunları kullanır.
    const extra = {};
    Object.keys(raw).forEach(function (k) { if (!(k in d)) extra[k] = raw[k]; });
    // Eski kayıtların doc.id'si fa::tr idi, yeniler sanitize docId.
    // İkisini de tutuyoruz ki tekrar kontrolü ve silme güvenilir olsun.
    return Object.assign({ id: doc.id, wordId: wid, docId: doc.id, legacyId: wid, deleted: !!raw.deleted, updatedAtMs: tsToMs(raw.updatedAt) }, extra, d);
  }

  function storyId(s) {
    const raw = String((s && s.id) || '').trim();
    let id = raw.replace(/\//g, '_').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+|\.+$/g, '').trim();
    if (!id) id = 'hikaye_' + Date.now();
    if (id === '__proto__' || id === 'constructor' || id === 'prototype') id = '_' + id;
    return id.slice(0, 200);
  }

  function cleanStoryWordOverride(v) {
    if (!v || typeof v !== 'object') return null;
    const out = {};
    if (v.customFa != null && String(v.customFa).trim()) out.customFa = String(v.customFa).trim();
    if (v.customTr != null && String(v.customTr).trim()) out.customTr = String(v.customTr).trim();
    if (v.linkedDictId != null && String(v.linkedDictId).trim()) out.linkedDictId = String(v.linkedDictId).trim();
    if (v.linkedFa != null && String(v.linkedFa).trim()) out.linkedFa = String(v.linkedFa).trim();
    if (Array.isArray(v.customNotes)) {
      const notes = v.customNotes.map(function (n) { return String(n || '').trim(); }).filter(Boolean);
      if (notes.length) out.customNotes = notes;
    }
    if (Array.isArray(v.customAlts)) {
      const alts = v.customAlts.map(function (a) {
        if (!a || typeof a !== 'object') return null;
        const fa = String(a.fa || '').trim();
        const tr = String(a.tr || '').trim();
        if (!fa && !tr) return null;
        return { fa: fa, tr: tr };
      }).filter(Boolean);
      if (alts.length) out.customAlts = alts;
    }
    if (v.hideAutoNotes) out.hideAutoNotes = true;
    if (v.hideAutoAlts) out.hideAutoAlts = true;
    // Keep override only if it actually changes something meaningful.
    if (!out.customFa && !out.customTr && !out.linkedDictId && !out.linkedFa && !out.customNotes && !out.customAlts && !out.hideAutoNotes && !out.hideAutoAlts) return null;
    return out;
  }

  function cleanStoryWordOverrides(map) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
    const out = {};
    Object.keys(map).forEach(function (k) {
      const key = String(k || '').trim();
      if (!/^token_\d+$/.test(key)) return;
      const clean = cleanStoryWordOverride(map[k]);
      if (clean) out[key] = clean;
    });
    return out;
  }

  function cleanStory(s) {
    const level = String((s && s.level) || 'kolay').trim().toLowerCase();
    const base = {
      id: storyId(s),
      level: (level === 'kolay' || level === 'orta' || level === 'zor') ? level : 'kolay',
      titleFa: String((s && s.titleFa) || '').trim(),
      titleTr: String((s && s.titleTr) || '').trim(),
      fa: String((s && s.fa) || '').trim(),
      tr: String((s && s.tr) || '').trim(),
      pron: String((s && s.pron) || '').trim(),
    };
    const overrides = cleanStoryWordOverrides(s && s.wordOverrides);
    if (Object.keys(overrides).length) base.wordOverrides = overrides;
    return base;
  }

  function fromStoryDoc(doc) {
    const raw = doc.data() || {};
    const out = Object.assign(cleanStory(Object.assign({}, raw, { id: doc.id })), { id: doc.id });
    const overrides = cleanStoryWordOverrides(raw.wordOverrides);
    if (Object.keys(overrides).length) out.wordOverrides = overrides;
    else delete out.wordOverrides;
    out.updatedAtMs = tsToMs(raw.updatedAt);
    out.deleted = !!raw.deleted;
    return out;
  }

  function ensure() {
    if (!ready) throw new Error('Firebase hazır değil');
    if (!online()) throw new Error('İnternet bağlantısı yok');
  }

  // Capacitor (Android) içinde miyiz? Tarayıcı önizlemesinde false.
  function isNativeApp() {
    try {
      const cap = window.Capacitor;
      if (!cap) return false;
      if (typeof cap.isNativePlatform === 'function') return !!cap.isNativePlatform();
      return !!(cap.PluginHeaders && cap.PluginHeaders.length);
    } catch (e) { return false; }
  }

  function init() {
    // Yerel önbellek IndexedDB'den yüklenmeden senkron başlamasın; aksi hâlde
    // ilk pull boş önbellekle çalışıp gereksiz tam okuma yapabilir.
    const storageReady = (window.FatrStore && FatrStore.ready) ? FatrStore.ready() : Promise.resolve();
    return storageReady.then(function () {
      if (!CFG || !window.firebase || !firebase.apps) return false;
      try {
        const app = firebase.apps.length ? firebase.app() : firebase.initializeApp(CFG);
        auth = app.auth();
        store = app.firestore();
        // Android WebView'de Firestore'un uzun ömürlü akışı, uygulama arka plana
        // geçip dönünce (ör. dosya seçici) veya ağ değişince sessizce ölebiliyor.
        // Bu durumda yazmalar sunucuya ulaşsa bile yazma onayı istemciye hiç
        // dönmüyor ve "Buluta yazılıyor…" ekranı takılı kalıyor. Uzun yoklama
        // her isteği ayrı HTTP çağrısıyla yaptığı için bu ortamda güvenilir.
        // Cihaz tespitine güvenmek yerine her yerde açıyoruz: bu sözlük için
        // hız farkı önemsiz, kazanç ise bağlantı kopmalarına dayanıklılık.
        try {
          store.settings({ experimentalForceLongPolling: true, merge: true });
        } catch (e) { /* eski SDK sürümü desteklemiyorsa yok say */ }
        // Kalıcı yerel önbellek: kota ve çevrimdışı kullanım için.
        try {
          var p = store.enablePersistence({ synchronizeTabs: false });
          if (p && typeof p.catch === 'function') p.catch(function () {});
        } catch (e) { /* desteklenmiyor/çoklu sekme: yok say */ }
        ready = true;
        auth.onAuthStateChanged(function (u) {
          user = u || null;
          if (!u) admin = false;
        });
        return true;
      } catch (e) {
        return false;
      }
    });
  }

  // Takılmış Firestore bağlantısını tazele (ağ katmanını kapat-aç).
  // Bekleyen yazmalar kuyrukta kalır ve ağ geri gelince yeniden gönderilir.
  // Aynı anda birden çok çağrı olursa (arka plandan dönüş + içe aktarma başlangıcı)
  // tek bir kapat-aç işlemi paylaşılır; üst üste disable/enable yarışı olmaz.
  let reconnectInFlight = null;
  function reconnect() {
    if (!ready) return Promise.resolve(false);
    if (reconnectInFlight) return reconnectInFlight;
    reconnectInFlight = new Promise(function (resolve) {
      let settled = false;
      const done = function (ok) {
        if (settled) return;
        settled = true;
        resolve(!!ok);
      };
      const timer = setTimeout(function () { done(false); }, 6000);
      let step;
      try {
        step = store.disableNetwork().catch(function () {}).then(function () {
          return store.enableNetwork();
        });
      } catch (e) { step = Promise.resolve(); }
      Promise.resolve(step).then(function () {
        clearTimeout(timer);
        done(true);
      }, function () {
        clearTimeout(timer);
        done(false);
      });
    }).then(function (ok) {
      reconnectInFlight = null;
      return ok;
    });
    return reconnectInFlight;
  }

  function isReady() { return ready; }
  function currentUser() { return user ? (user.email || user.uid) : ''; }
  function isAdmin() { return !!admin; }
  function cached() { return load(KEY_CLOUD, []); }

  function checkAdmin() {
    if (!ready || !user || !online()) return Promise.resolve(false);
    return store.collection('pending').limit(1).get()
      .then(function () { return true; })
      .catch(function () { return false; });
  }

  // Uygulama açılırken kayıtlı Firebase oturumunu geri yükle.
  // Oturum varsa ve hesap yöneticiyse yönetici modunu sessizce aç.
  function restore() {
    if (!ready || !online()) return Promise.resolve({ user: '', admin: false });
    return new Promise(function (resolve) {
      let done = false;
      let stop = null;
      const finish = function (ok) {
        if (done) return;
        done = true;
        try { if (stop) stop(); } catch (e) {}
        admin = !!ok;
        resolve({ user: ok ? currentUser() : '', admin: admin });
      };
      stop = auth.onAuthStateChanged(function (u) {
        if (done) return;
        user = u || null;
        if (!u) { finish(false); return; }
        checkAdmin().then(function (ok) { finish(ok); }).catch(function () { finish(false); });
      });
    });
  }

  function signIn(email, password) {
    ensure();
    if (!email || !password) return Promise.reject(new Error('E-posta ve şifre gerekli'));
    return auth.signInWithEmailAndPassword(String(email).trim(), String(password))
      .then(function (cred) {
        user = cred.user;
        return checkAdmin();
      })
      .then(function (ok) {
        admin = ok;
        return { user: currentUser(), admin: admin };
      });
  }

  function signOut() {
    admin = false;
    if (!ready) return Promise.resolve();
    return auth.signOut().then(function () { user = null; }).catch(function () { user = null; });
  }

  function cacheKey(w) {
    return String((w && (w.docId || w.id || w.wordId)) || wordId(w || {}));
  }

  function rememberTombstone(keys) {
    const list = (keys || []).filter(Boolean).map(String);
    if (!list.length) return;
    const set = new Set(load(KEY_TOMBSTONES, []));
    list.forEach(function (k) { set.add(k); });
    save(KEY_TOMBSTONES, Array.from(set).slice(-8000));
  }

  function forgetTombstone(keys) {
    const list = (keys || []).filter(Boolean).map(String);
    if (!list.length) return;
    const set = new Set(load(KEY_TOMBSTONES, []));
    let changed = false;
    list.forEach(function (k) { if (set.delete(k)) changed = true; });
    if (changed) save(KEY_TOMBSTONES, Array.from(set));
  }
  function mergeDelta(local, docs, options) {
    const opts = options || {};
    const byKey = new Map();
    (local || []).forEach(function (w) {
      if (!w) return;
      const k = cacheKey(w);
      if (!k) return;
      byKey.set(k, w);
    });
    (docs || []).forEach(function (raw) {
      const k = cacheKey(raw);
      if (!k) return;
      if (raw && raw.deleted) {
        byKey.delete(k);
        // Eski kimlik biçimiyle kalmış kopyayı da temizle.
        const legacy = String(raw.legacyId || raw.wordId || '');
        if (legacy && legacy !== k) byKey.delete(legacy);
        rememberTombstone([k, legacy]);
        return;
      }
      const cleanDoc = Object.assign({}, raw);
      delete cleanDoc.deleted;
      delete cleanDoc.updatedAtMs;
      forgetTombstone([k, cleanDoc.legacyId, cleanDoc.wordId]);
      byKey.set(k, cleanDoc);
    });
    let list = Array.from(byKey.values());
    // İlk bootstrap'ta gömülü seed ile bulut deltası üst üste binebilir;
    // aynı kelimeyi (fa+tr) tekilleştir.
    const seen = new Set();
    list = list.filter(function (w) {
      const k = wordId(w);
      if (!k || k === '::') return false;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (opts.sort !== false) {
      list.sort(function (a, b) { return String(a.tr || '').localeCompare(String(b.tr || ''), 'tr'); });
    }
    return list;
  }

  function ensureBootstrapWords() {
    const local = cached();
    if (local.length) return local;
    if (load(KEY_BOOTSTRAP, '') === 'seeded') return local;
    // Gömülü paket yalnızca ilk kurulumda yerel önbelleğe alınır.
    const seed = (typeof window !== 'undefined' && Array.isArray(window.SEED_DICTIONARY)) ? window.SEED_DICTIONARY : [];
    if (!seed.length) return local;
    const list = seed.map(function (x) {
      const c = clean(x || {});
      return Object.assign({ id: docId(c), wordId: wordId(c), docId: docId(c), legacyId: wordId(c) }, c);
    }).filter(function (w) { return wordId(w) !== '::'; });
    save(KEY_CLOUD, list);
    save(KEY_BOOTSTRAP, 'seeded');
    // Paket kendi tarih damgasını taşıyorsa (embeddedTimestamp) ya da tam sözlükse
    // yalnızca bu tarihten sonraki deltayı çek: ilk kurulumda paketteki kelimeler
    // için gereksiz tam bulut okuması yapılmaz. Küçük/eski pakette bir kez tam
    // senkron gerekir; sonrası delta ile devam eder.
    if (!Number(load(KEY_WORDS_SYNC, 0))) {
      const embeddedAt = embeddedSeedAtMs();
      if (embeddedAt || list.length >= 5000) save(KEY_WORDS_SYNC, embeddedAt || BUNDLED_SEED_AT_MS);
      else save(KEY_WORDS_SYNC, 0);
    }
    return list;
  }

  function pull(force) {
    ensure();
    const revRef = store.collection('meta').doc('words');
    const cachedRev = Number(load(KEY_REV, 0)) || 0;
    const local = ensureBootstrapWords();
    let lastSync = Number(load(KEY_WORDS_SYNC, 0)) || 0;
    return revRef.get().then(function (d) {
      const rev = Number((d.data() && d.data().rev) || 0) || 0;
      const revSame = cachedRev > 0 && rev > 0 && rev === cachedRev;
      const revReset = cachedRev > 0 && rev === 0; // wipe+restore: rev silinmiş
      // Rev aynı ve bu cihazın delta zaman damgası varsa: 0 word okuması.
      if (!force && revSame && lastSync > 0) return local;
      if (revReset) lastSync = 0; // bir kerelik tam okuma ile toparla
      if (revReset) save(KEY_WORDS_SYNC, 0);

      // Delta: yalnızca son senkronizasyon sonrası değişen belgeler.
      const runDelta = function () {
        if (!lastSync) {
          // Önbellek var ama timestamp yok (eski sürümden geçiş): tam okuma yerine
          // güvenli başlangıç için bir kez tam çekim yapıp timestamp yaz.
          return store.collection('words').get().then(function (snap) {
            const docs = snap.docs.map(fromDoc);
            const merged = mergeDelta([], docs); // sunucu gerçeği = tam liste
            save(KEY_CLOUD, merged);
            if (rev > 0) save(KEY_REV, rev);
            let maxMs = 0;
            docs.forEach(function (w) { if (w.updatedAtMs && w.updatedAtMs > maxMs) maxMs = w.updatedAtMs; });
            // Cihaz saati sunucudan ileride olabilir; max updatedAt yoksa 1 saat pay bırak.
            save(KEY_WORDS_SYNC, maxMs || (Date.now() - 3600000));
            return merged;
          });
        }
        const since = new Date(Math.max(0, lastSync - 5000));
        return store.collection('words').where('updatedAt', '>', since).orderBy('updatedAt').get().then(function (snap) {
          const docs = snap.docs.map(fromDoc);
          const base = load(KEY_CLOUD, []);
          const merged = docs.length ? mergeDelta(base, docs) : base;
          if (docs.length) save(KEY_CLOUD, merged);
          if (rev > 0) save(KEY_REV, rev);
          let maxMs = lastSync;
          docs.forEach(function (w) { if (w.updatedAtMs && w.updatedAtMs > maxMs) maxMs = w.updatedAtMs; });
          save(KEY_WORDS_SYNC, maxMs || Date.now());
          return merged;
        });
      };

      return runDelta().catch(function (err) {
        console.warn('AppCloud pull(words) delta fallback:', err);
        // Delta sorgusu (index/alan eksikliği) başarısız olursa: rev değiştiğinde
        // güvenli geri dönüş olarak tam çekim yap, sonra tekrar delta moduna dön.
        return store.collection('words').get().then(function (snap) {
          const docs = snap.docs.map(fromDoc);
          const merged = mergeDelta([], docs);
          save(KEY_CLOUD, merged);
          if (rev > 0) save(KEY_REV, rev);
          save(KEY_WORDS_SYNC, Date.now());
          return merged;
        });
      });
    }).catch(function (err) {
      console.warn('AppCloud pull(words) rev fallback:', err);
      // meta okunamadıysa ama yerel önbellek varsa onu kullan; boşsa tek seferlik tam çekim.
      const base = load(KEY_CLOUD, []);
      if (base.length) return base;
      return store.collection('words').get().then(function (snap) {
        const docs = snap.docs.map(fromDoc).filter(function (w) { return !w.deleted; });
        const merged = mergeDelta([], docs);
        save(KEY_CLOUD, merged);
        save(KEY_WORDS_SYNC, Date.now());
        return merged;
      }).catch(function () { return base; });
    });
  }

  // Ucuz kontrol: yalnızca meta/words rev'ine bak; değiştiyse tam senkron gerekir.
  // 15 sn'lik otomatik kontrolde 4 ayrı okuma yerine tek küçük okuma yapılır.
  function hasRemoteChanges() {
    if (!ready || !online()) return Promise.resolve(false);
    const cachedRev = Number(load(KEY_REV, 0)) || 0;
    return store.collection('meta').doc('words').get().then(function (d) {
      const rev = Number((d.data() && d.data().rev) || 0) || 0;
      if (rev === 0 && cachedRev === 0) return false;
      return rev !== cachedRev;
    }).catch(function () { return false; });
  }

  function cachedStories() { return load(KEY_STORIES, []); }

  function bumpStoriesRevision() {
    if (!ready || !admin || !online()) return Promise.resolve();
    const ref = store.collection('meta').doc('stories');
    return ref.set({ rev: firebase.firestore.FieldValue.increment(1) }, { merge: true })
      .then(function () { return ref.get(); })
      .then(function (d) { save(KEY_STORIES_REV, Number((d.data() && d.data().rev) || 1) || 1); })
      .catch(function () {});
  }

  function mergeStoryDelta(local, docs) {
    const byId = new Map();
    (local || []).forEach(function (s) { if (s && s.id) byId.set(String(s.id), s); });
    (docs || []).forEach(function (s) {
      if (!s || !s.id) return;
      const id = String(s.id);
      if (s.deleted) { byId.delete(id); return; }
      const cleanDoc = Object.assign({}, s);
      delete cleanDoc.deleted;
      delete cleanDoc.updatedAtMs;
      // Preserve cleaned wordOverrides map; if absent, don't fabricate.
      if (cleanDoc.wordOverrides) cleanDoc.wordOverrides = cleanStoryWordOverrides(cleanDoc.wordOverrides);
      if (cleanDoc.wordOverrides && !Object.keys(cleanDoc.wordOverrides).length) delete cleanDoc.wordOverrides;
      byId.set(id, cleanDoc);
    });
    return Array.from(byId.values());
  }

  function pullStories(force) {
    if (!ready || !online()) return Promise.resolve(cachedStories());
    const revRef = store.collection('meta').doc('stories');
    const cachedRev = Number(load(KEY_STORIES_REV, 0)) || 0;
    const local = cachedStories();
    const lastSync = Number(load(KEY_STORIES_SYNC, 0)) || 0;
    return revRef.get().then(function (d) {
      const rev = Number((d.data() && d.data().rev) || 0) || 0;
      const revSame = cachedRev > 0 && rev > 0 && rev === cachedRev;
      if (!force && revSame) return local;
      if (!lastSync) {
        return store.collection('stories').get().then(function (snap) {
          const docs = snap.docs.map(fromStoryDoc);
          const merged = mergeStoryDelta([], docs);
          save(KEY_STORIES, merged);
          if (rev > 0) save(KEY_STORIES_REV, rev);
          let maxMs = 0;
          docs.forEach(function (x) { if (x.updatedAtMs && x.updatedAtMs > maxMs) maxMs = x.updatedAtMs; });
          save(KEY_STORIES_SYNC, maxMs || (Date.now() - 3600000));
          return merged;
        });
      }
      const since = new Date(Math.max(0, lastSync - 5000));
      return store.collection('stories').where('updatedAt', '>', since).orderBy('updatedAt').get().then(function (snap) {
        const docs = snap.docs.map(fromStoryDoc);
        const merged = docs.length ? mergeStoryDelta(load(KEY_STORIES, []), docs) : load(KEY_STORIES, []);
        if (docs.length) save(KEY_STORIES, merged);
        if (rev > 0) save(KEY_STORIES_REV, rev);
        let maxMs = lastSync;
        docs.forEach(function (s) { if (s.updatedAtMs && s.updatedAtMs > maxMs) maxMs = s.updatedAtMs; });
        save(KEY_STORIES_SYNC, maxMs || Date.now());
        return merged;
      }).catch(function (err) {
        console.warn('AppCloud pull(stories) delta fallback:', err);
        return store.collection('stories').get().then(function (snap) {
          const docs = snap.docs.map(fromStoryDoc);
          const merged = mergeStoryDelta([], docs);
          save(KEY_STORIES, merged);
          if (rev > 0) save(KEY_STORIES_REV, rev);
          let maxMs = 0;
          docs.forEach(function (x) { if (x.updatedAtMs && x.updatedAtMs > maxMs) maxMs = x.updatedAtMs; });
          save(KEY_STORIES_SYNC, maxMs || (Date.now() - 3600000));
          return merged;
        }).catch(function () { return cachedStories(); });
      });
    }).catch(function (err) {
      console.warn('AppCloud pull(stories) rev fallback:', err);
      if (local.length) return local;
      return store.collection('stories').get().then(function (snap) {
        const docs = snap.docs.map(fromStoryDoc).filter(function (s) { return !s.deleted; });
        const merged = mergeStoryDelta([], docs);
        save(KEY_STORIES, merged);
        save(KEY_STORIES_SYNC, Date.now());
        return merged;
      }).catch(function () { return cachedStories(); });
    });
  }

  function saveStory(story) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const s = cleanStory(story);
    if (!s.titleFa && !s.titleTr && !s.fa && !s.tr && !s.pron) {
      return Promise.reject(new Error('Hikaye boş olamaz'));
    }
    return store.collection('stories').doc(s.id).set(Object.assign({}, s, {
      deleted: firebase.firestore.FieldValue.delete(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }), { merge: true }).then(bumpStoriesRevision).then(function () { return s.id; });
  }

  function deleteStory(id) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const sid = storyId({ id: id });
    // Tombstone: delta senkronla diğer cihazlara silme yayılır.
    return store.collection('stories').doc(sid).set({
      deleted: true,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true }).then(bumpStoriesRevision);
  }

  function saveStoryWordOverride(id, tokenIndex, override) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const sid = storyId({ id: id });
    const key = String(tokenIndex || '').trim();
    if (!/^token_\d+$/.test(key)) return Promise.reject(new Error('Geçersiz tokenIndex'));
    const clean = cleanStoryWordOverride(override);
    const fieldPath = 'wordOverrides.' + key;
    const payload = { updatedAt: firebase.firestore.FieldValue.serverTimestamp() };
    if (clean) payload[fieldPath] = clean;
    else payload[fieldPath] = firebase.firestore.FieldValue.delete();
    return store.collection('stories').doc(sid).set(payload, { merge: true }).then(bumpStoriesRevision).then(function () {
      return { id: sid, tokenIndex: key, override: clean };
    });
  }

  function bumpRevision() {
    if (!ready || !admin || !online()) return Promise.resolve();
    const ref = store.collection('meta').doc('words');
    // Eski kod set'ten sonra ayrıca get() yapıyordu; her yazmaya fazladan bir gidiş-dönüş
    // ekliyordu. Yerel rev'i iyimser biçimde bir artırıp get()'i kaldırıyoruz.
    const cachedRev = Number(load(KEY_REV, 0)) || 0;
    let acked = false;
    const write = ref.set({ rev: firebase.firestore.FieldValue.increment(1) }, { merge: true })
      .then(function () {
        acked = true;
        save(KEY_REV, cachedRev + 1);
      })
      .catch(function (err) { console.warn('AppCloud bumpRevision:', err); }); // meta yazilamazsa senkronu kirma
    // Onay kaybolursa rev yazısı kuyrukta kalabilir; kısa süre sonra bağlantıyı
    // tazele ki diğer cihazlar değişikliği görsün. İşlemi bekletmiyoruz.
    setTimeout(function () {
      if (acked) return;
      try { reconnect(); } catch (e) {}
    }, 1500);
    return write;
  }

  // Gömülü kelime override'larında eski anahtarı buluttan da gizle.
  function hideSeed(key) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    if (!key) return Promise.resolve();
    return store.collection('meta').doc('hiddenSeeds')
      .set({ keys: firebase.firestore.FieldValue.arrayUnion(String(key)) }, { merge: true })
      .then(bumpRevision).catch(function () {}); // meta yazımına izin yoksa yerel override yeterli
  }

  function pullHiddenSeeds() {
    if (!ready || !online()) return Promise.resolve(load(KEY_HIDDEN, []));
    return store.collection('meta').doc('hiddenSeeds').get().then(function (d) {
      const data = d.data() || {};
      const list = Array.isArray(data.keys) ? data.keys : [];
      save(KEY_HIDDEN, list);
      return list;
    }).catch(function () { return load(KEY_HIDDEN, []); });
  }

  // Görmezden gelinen eşsesli tekrarlar: meta/ignoredDuplicates.items
  function pullIgnoredDuplicates() {
    if (!ready || !online()) return Promise.resolve(load(KEY_IGNORED_DUPS, []));
    return store.collection('meta').doc('ignoredDuplicates').get().then(function (d) {
      if (!d.exists) return null;
      const data = d.data() || {};
      const list = Array.isArray(data.items) ? data.items : [];
      save(KEY_IGNORED_DUPS, list);
      return list;
    }).catch(function () { return load(KEY_IGNORED_DUPS, []); });
  }

  function saveIgnoredDuplicates(list) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const items = (Array.isArray(list) ? list : []).map(function (x) {
      return { fa: String((x && x.fa) || ''), count: Number((x && x.count) || 0) };
    }).filter(function (x) { return x.fa; });
    return store.collection('meta').doc('ignoredDuplicates').set({
      items: items,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true }).then(function () { return items; });
  }

  // Reddedilen/uygulanan önerileri meta/words içinde tutar; misafirler okuyabilir.
  function suggestionKey(doc) {
    return String((doc && doc.suggestionKey) || (doc && doc.targetId) || (doc && doc.id) || '');
  }

  function resolvedKeySet() {
    const list = load(KEY_RESOLVED, []);
    return new Set(Array.isArray(list) ? list : []);
  }

  // Çözülen öneriyi yerelde de işaretle: sunucu listesi bir sonraki senkronda
  // gelene kadar aynı öneri "bekliyor" gibi görünmesin.
  function rememberResolved(keys) {
    const list = (keys || []).filter(Boolean);
    if (!list.length) return;
    const set = resolvedKeySet();
    list.forEach(function (k) { set.add(String(k)); });
    save(KEY_RESOLVED, Array.from(set).slice(-8000));
  }

  function markSuggestionResolved(key) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const k = String(key || '');
    if (!k) return Promise.resolve();
    return store.collection('meta').doc('words').set({
      resolvedSuggestions: firebase.firestore.FieldValue.arrayUnion(k)
    }, { merge: true }).then(function () {
      rememberResolved([k]);
    }).catch(function () {});
  }

  function pullResolvedSuggestions() {
    if (!ready || !online()) return Promise.resolve(load(KEY_RESOLVED, []));
    return store.collection('meta').doc('words').get().then(function (d) {
      const data = d.data() || {};
      const list = Array.isArray(data.resolvedSuggestions) ? data.resolvedSuggestions : [];
      save(KEY_RESOLVED, list);
      return list;
    }).catch(function () { return load(KEY_RESOLVED, []); });
  }

  // Misafir tek eklemede kelimenin zaten onaylı olup olmadığını kontrol et.
  // Hem yeni sanitize ID hem eski fa::tr ID'ye bak (geriye uyumluluk).
  function existsApproved(id) {
    if (!ready || !online() || !id) return Promise.resolve(false);
    const ids = [docId(id)];
    const raw = String(id);
    if (ids.indexOf(raw) === -1) ids.push(raw);
    return Promise.all(ids.map(function (x) {
      return store.collection('words').doc(x).get().then(function (d) { return !!d.exists; }).catch(function () { return false; });
    })).then(function (res) { return res.some(Boolean); });
  }

  function submit(word) {
    ensure();
    const w = clean(word);
    if (!w.fa || !w.tr) return Promise.reject(new Error('Farsça ve Türkçe gerekli'));
    // Belge kimliği sabit: aynı kelime tekrar gönderilirse kopya oluşmaz.
    const id = docId(w);
    return commitAck(function (batch) {
      batch.set(store.collection('pending').doc(id), Object.assign({}, w, {
        wordId: wordId(w),
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      }));
    });
  }

  // Kullanıcı düzeltme önerisi: yeni kelime gibi görünmesin diye kind alanı taşır.
  function submitSuggestion(item) {
    ensure();
    const suggested = clean((item && item.suggested) || {});
    if (!suggested.fa || !suggested.tr) return Promise.reject(new Error('Farsça ve Türkçe gerekli'));
    const original = clean((item && item.original) || {});
    const key = String((item && item.suggestionKey) || (item && item.targetId) || '');
    const data = {
      kind: 'fix',
      suggestionKey: key,
      targetId: String((item && item.targetId) || docId(original)),
      targetSeed: !!(item && item.targetSeed),
      seedKey: String((item && item.seedKey) || ''),
      original: original,
      suggested: suggested,
      wordId: wordId(suggested),
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    };
    // Aynı öneri tekrar gönderilirse (onay kaybı / uygulama yeniden açılması)
    // aynı belgeye yazılır; böylece "sildim ama geri geldi" kopyaları oluşmaz.
    if (key) {
      const id = docId('fix::' + key);
      return commitAck(function (batch) {
        batch.set(store.collection('pending').doc(id), data);
      });
    }
    return store.collection('pending').add(data);
  }

  function pullPending() {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    // Çözülen (uygulanan/reddedilen) önerileri her zaman gizle. Sunucuda eski
    // kopya kalmış olsa bile "sildim, geri geldi" görünmesin.
    const fromSnap = function (snap) {
      const done = resolvedKeySet();
      return snap.docs.map(fromDoc).filter(function (w) {
        if (w.kind !== 'fix') return true;
        const key = suggestionKey(w);
        return !key || !done.has(key);
      });
    };
    // Önce sunucudan oku; yerel önbellek silinmiş kayıtları geri getirebiliyor.
    return store.collection('pending').get({ source: 'server' })
      .then(fromSnap)
      .catch(function () {
        return store.collection('pending').get().then(fromSnap);
      });
  }

  function approve(doc) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const w = clean(doc);
    const target = docId((doc && doc.wordId && doc.wordId !== '::') ? doc.wordId : w);
    return commitChecked(function (batch) {
      batch.set(store.collection('words').doc(target), Object.assign({}, w, {
        approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
      }));
      batch.delete(store.collection('pending').doc(doc.id));
    }, confirmDoc('pending', doc.id, false, 6000), 1).then(bumpRevision);
  }

  // Öneriyi uygula: hedef kaydı güncelle, öneri kaydını sil.
  // Tüm işlem tek batch'te: ya hepsi yazılır ya hiçbiri.
  function applySuggestion(doc) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const suggested = clean((doc && doc.suggested) || {});
    const original = clean((doc && doc.original) || {});
    if (!suggested.fa || !suggested.tr) return Promise.reject(new Error('Öneride Farsça ve Türkçe gerekli'));
    const resolvedKey = suggestionKey(doc);
    const metaRef = store.collection('meta').doc('words');

    return commitChecked(function (batch) {
      if (doc.targetSeed) {
        const oldKey = String(doc.seedKey || (original.fa + '|' + original.tr));
        const keyChanged = original.fa !== suggested.fa || original.tr !== suggested.tr;
        batch.set(store.collection('words').doc(docId(suggested)), Object.assign({}, suggested, {
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        }));
        if (keyChanged) {
          batch.set(store.collection('meta').doc('hiddenSeeds'), {
            keys: firebase.firestore.FieldValue.arrayUnion(oldKey),
          }, { merge: true });
        }
      } else {
        const oldId = docId(String(doc.targetId || docId(original)));
        const newId = docId(suggested);
        if (oldId !== newId) batch.delete(store.collection('words').doc(oldId));
        batch.set(store.collection('words').doc(newId), Object.assign({}, suggested, {
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        }));
      }
      batch.delete(store.collection('pending').doc(doc.id));
      if (resolvedKey) {
        batch.set(metaRef, {
          resolvedSuggestions: firebase.firestore.FieldValue.arrayUnion(resolvedKey),
        }, { merge: true });
      }
    }, confirmDoc('pending', doc.id, false, 6000), 1).then(function () {
      rememberResolved([resolvedKey]);
      return bumpRevision();
    });
  }

  function applySuggestionMany(items) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const list = (items || []).filter(function (x) { return x && x.id; });
    if (!list.length) return Promise.resolve(0);
    const resolved = [];
    const hidden = [];
    const wordOps = [];
    const pendingDeletes = [];
    list.forEach(function (doc) {
      const suggested = clean((doc && doc.suggested) || {});
      if (!suggested.fa || !suggested.tr) return;
      resolved.push(suggestionKey(doc));
      if (doc.targetSeed) {
        const original = clean((doc && doc.original) || {});
        const oldKey = String(doc.seedKey || (original.fa + '|' + original.tr));
        if (original.fa !== suggested.fa || original.tr !== suggested.tr) hidden.push(oldKey);
        wordOps.push({ set: docId(suggested), data: suggested });
      } else {
        const original = clean((doc && doc.original) || {});
        const oldId = docId(String(doc.targetId || docId(original)));
        const newId = docId(suggested);
        if (oldId !== newId) wordOps.push({ del: oldId });
        wordOps.push({ set: newId, data: suggested });
      }
      pendingDeletes.push(doc.id);
    });
    // Önceden her öneri tek tek yazılıyordu (çok yavaş). Şimdi toplu batch'ler.
    return chunk(wordOps, 400).reduce(function (chain, part) {
      return chain.then(function () {
        const probe = part.find(function (op) { return op.set; }) || part[0];
        return commitChecked(function (batch) {
          part.forEach(function (op) {
            if (op.del) batch.delete(store.collection('words').doc(op.del));
            if (op.set) batch.set(store.collection('words').doc(op.set), Object.assign({}, op.data, {
              updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            }));
          });
        }, confirmDoc('words', probe.set || probe.del, !!probe.set, 8000), 1);
      });
    }, Promise.resolve()).then(function () {
      return chunk(pendingDeletes, 400).reduce(function (chain, part) {
        return chain.then(function () {
          return commitChecked(function (batch) {
            part.forEach(function (id) { batch.delete(store.collection('pending').doc(id)); });
          }, confirmDoc('pending', part[0], false, 6000), 1);
        });
      }, Promise.resolve());
    }).then(function () {
      const rk = Array.from(new Set(resolved.filter(Boolean)));
      const hk = Array.from(new Set(hidden.filter(Boolean)));
      if (!rk.length && !hk.length) return null;
      return commitChecked(function (batch) {
        if (rk.length) batch.set(store.collection('meta').doc('words'), {
          resolvedSuggestions: firebase.firestore.FieldValue.arrayUnion.apply(null, rk)
        }, { merge: true });
        if (hk.length) batch.set(store.collection('meta').doc('hiddenSeeds'), {
          keys: firebase.firestore.FieldValue.arrayUnion.apply(null, hk)
        }, { merge: true });
      }, rk.length ? confirmKeysResolved(rk, 8000) : confirmDoc('meta', 'hiddenSeeds', true, 6000), 1);
    }).then(function () {
      rememberResolved(resolved);
      return bumpRevision();
    }).then(function () { return list.length; });
  }

  function reject(id) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    return commitChecked(function (batch) {
      batch.delete(store.collection('pending').doc(id));
    }, confirmDoc('pending', id, false, 6000), 1);
  }

  // Öneriyi reddet: misafirin "bekliyor" işaretini kaldırmak için çözüldü kaydı yaz.
  function rejectSuggestion(doc) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const key = suggestionKey(doc);
    // Çözüldü işareti + pending silme tek batch'te: atomik. Onay kaybolursa
    // pending belgesinin sunucuda gerçekten silindiği okunarak doğrulanır.
    return commitChecked(function (batch) {
      if (key) {
        batch.set(store.collection('meta').doc('words'), {
          resolvedSuggestions: firebase.firestore.FieldValue.arrayUnion(key)
        }, { merge: true });
      }
      batch.delete(store.collection('pending').doc(doc.id));
    }, confirmDoc('pending', doc.id, false, 6000), 1).then(function () {
      rememberResolved([key]);
    });
  }

  function rejectSuggestions(items) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const list = (items || []).filter(function (x) { return x && x.id; });
    if (!list.length) return Promise.resolve(0);
    const keys = Array.from(new Set(list.map(suggestionKey).filter(Boolean)));
    const metaRef = store.collection('meta').doc('words');
    // Önceden her öneri için ayrı meta yazması yapılıyordu (N ardışık yazma).
    // Şimdi tüm anahtarlar tek arrayUnion ile yazılıyor.
    return chunk(keys, 400).reduce(function (chain, part) {
      return chain.then(function () {
        return commitChecked(function (batch) {
          batch.set(metaRef, { resolvedSuggestions: firebase.firestore.FieldValue.arrayUnion.apply(null, part) }, { merge: true });
        }, confirmKeysResolved(part, 8000), 1);
      });
    }, Promise.resolve()).then(function () {
      return chunk(list, BATCH_SIZE).reduce(function (chain, part) {
        return chain.then(function () {
          return commitChecked(function (batch) {
            part.forEach(function (doc) { batch.delete(store.collection('pending').doc(doc.id)); });
          }, confirmDoc('pending', part[0].id, false, 6000), 1);
        });
      }, Promise.resolve());
    }).then(function () {
      rememberResolved(keys);
      return list.length;
    });
  }

  function approveMany(items) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const rows = (items || []).filter(function (doc) {
      return doc && doc.id && (wordId(clean(doc)) !== '::');
    });
    if (!rows.length) return Promise.resolve(0);
    return chunk(rows, BATCH_SIZE).reduce(function (chain, part) {
      return chain.then(function () {
        return commitChecked(function (batch) {
          part.forEach(function (doc) {
            const w = clean(doc);
            const target = docId((doc.wordId && doc.wordId !== '::') ? doc.wordId : w);
            batch.set(store.collection('words').doc(target), Object.assign({}, w, {
              approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
            }));
            batch.delete(store.collection('pending').doc(doc.id));
          });
        }, confirmDoc('pending', part[0].id, false, 6000), 1);
      });
    }, Promise.resolve()).then(bumpRevision).then(function () { return rows.length; });
  }

  function rejectMany(ids) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const list = (ids || []).filter(Boolean);
    if (!list.length) return Promise.resolve(0);
    return chunk(list, BATCH_SIZE).reduce(function (chain, part) {
      return chain.then(function () {
        return commitChecked(function (batch) {
          part.forEach(function (id) { batch.delete(store.collection('pending').doc(id)); });
        }, confirmDoc('pending', part[0], false, 6000), 1);
      });
    }, Promise.resolve()).then(function () { return list.length; });
  }

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  // Sunucudan okuma bazen (bağlantı yarı kopukken) ne sonuç ne hata döndürür.
  // Bu yüzden her okumaya üst sınır koyuyoruz; yoksa doğrulama döngüsü kilitlenir.
  function serverGet(ref, timeoutMs) {
    const read = ref.get({ source: 'server' }).catch(function () { return null; });
    return Promise.race([read, wait(timeoutMs).then(function () { return null; })]);
  }

  // Sunucudaki gerçeği oku: belge var mı / yok mu? Okuma tek seferlik HTTP
  // isteği olduğu için yazma onayı kaybolsa bile çalışır.
  function confirmDoc(colName, id, shouldExist, timeoutMs) {
    return function (stopped) {
      const ref = store.collection(colName).doc(id);
      const deadline = Date.now() + timeoutMs;
      const step = function () {
        if (typeof stopped === 'function' && stopped()) return Promise.resolve(false);
        return serverGet(ref, 4000).then(function (snap) {
          return !!snap && (!!snap.exists === !!shouldExist);
        }).then(function (ok) {
          if (ok) return true;
          if (Date.now() >= deadline) return false;
          return wait(800).then(step);
        });
      };
      return step();
    };
  }

  // Belge gerçekten istediğimiz fa/tr ile sunucuda mı? (düzenleme doğrulaması)
  // Belge sunucuda gerçekten "silindi" olarak işaretlendi mi?
  function confirmDeleted(id, timeoutMs) {
    return function (stopped) {
      const ref = store.collection('words').doc(id);
      const deadline = Date.now() + timeoutMs;
      const step = function () {
        if (typeof stopped === 'function' && stopped()) return Promise.resolve(false);
        return serverGet(ref, 4000).then(function (snap) {
          if (!snap) return false;
          if (!snap.exists) return true;
          return !!(snap.data() && snap.data().deleted);
        }).then(function (ok) {
          if (ok) return true;
          if (Date.now() >= deadline) return false;
          return wait(800).then(step);
        });
      };
      return step();
    };
  }
  function confirmWord(id, data, timeoutMs) {
    return function (stopped) {
      const ref = store.collection('words').doc(id);
      const deadline = Date.now() + timeoutMs;
      const wantFa = String((data && data.fa) || '');
      const wantTr = String((data && data.tr) || '');
      const step = function () {
        if (typeof stopped === 'function' && stopped()) return Promise.resolve(false);
        return serverGet(ref, 4000).then(function (snap) {
          if (!snap || !snap.exists) return false;
          const d = snap.data() || {};
          return String(d.fa || '') === wantFa && String(d.tr || '') === wantTr;
        }).then(function (ok) {
          if (ok) return true;
          if (Date.now() >= deadline) return false;
          return wait(800).then(step);
        });
      };
      return step();
    };
  }

  // meta/words.resolvedSuggestions içinde verilen anahtarların hepsi var mı?
  function confirmKeysResolved(keys, timeoutMs) {
    return function (stopped) {
      const deadline = Date.now() + timeoutMs;
      const wanted = keys.slice();
      const step = function () {
        if (typeof stopped === 'function' && stopped()) return Promise.resolve(false);
        return serverGet(store.collection('meta').doc('words'), 4000).then(function (d) {
          const list = (d && d.data() && d.data().resolvedSuggestions) || [];
          const have = new Set(list);
          return wanted.every(function (k) { return have.has(k); });
        }).then(function (ok) {
          if (ok) return true;
          if (Date.now() >= deadline) return false;
          return wait(800).then(step);
        });
      };
      return step();
    };
  }

  // Batch yazımını "onay kaybına" dayanıklı yap:
  // - onay (ack) gelirse biter,
  // - gelmezse yazıldığı sunucudan okunarak doğrulanır,
  // - o da olmazsa bağlantı tazelenip bir kez daha denenir.
  // Belge kimlikleri fa::tr olduğu için tekrar yazma veri çoğaltmaz.
  function commitChecked(makeBatch, confirm, attempt) {
    const batch = store.batch();
    makeBatch(batch);
    let acked = false;
    let done = false;
    // Onay 1.5 sn içinde gelmezse bağlantıyı tazele: kuyrukta bekleyen yazma
    // hemen gönderilir. Böylece 10 sn'lik zaman aşımını beklemeden toparlanır.
    const kick = setTimeout(function () {
      if (done || acked) return;
      try { reconnect(); } catch (e) {}
    }, 1500);
    const commit = batch.commit().then(function () {
      acked = true;
      return 'ack';
    }, function (err) {
      return { error: err };
    });
    const confirmed = confirm(function () { return acked; }).then(function (ok) {
      return ok ? 'confirmed' : 'unknown';
    });
    return Promise.race([commit, confirmed]).then(function (res) {
      done = true;
      clearTimeout(kick);
      if (res === 'ack' || res === 'confirmed') return true;
      if (res && res.error) {
        // Kalıcı hata (izin vb.) ise hemen bildir; geçici ise doğrulamayı dene.
        const text = String((res.error && res.error.code) || '') + ' ' + String((res.error && res.error.message) || '');
        if (!/unavailable|network|deadline|aborted|internal|unknown|timeout/i.test(text)) throw res.error;
        return confirm(function () { return acked; }).then(function (ok) {
          if (ok) return true;
          throw res.error;
        });
      }
      if (attempt >= 2) throw new Error('Sunucuya yazma onayı gelmedi. İnternet bağlantısını kontrol edip tekrar deneyin.');
      return reconnect().then(function () { return wait(400); }).then(function () {
        return commitChecked(makeBatch, confirm, attempt + 1);
      });
    });
  }

  // Misafir yazmaları için: onay gelmezse kısa bir süre sonra bağlantıyı
  // tazeleyip yazmayı kuyruktan gönderir; belge kimliği sabit olduğu için
  // tekrar gönderim kopya oluşturmaz. Kullanıcıyı dakikalarca bekletmeyiz.
  function commitAck(makeBatch) {
    const batch = store.batch();
    makeBatch(batch);
    let acked = false;
    const commit = batch.commit().then(function () {
      acked = true;
      return 'ack';
    }, function (err) {
      return { error: err };
    });
    const kick = setTimeout(function () {
      if (acked) return;
      try { reconnect(); } catch (e) {}
    }, 1500);
    return Promise.race([commit, wait(3000).then(function () { return 'grace'; })]).then(function (res) {
      clearTimeout(kick);
      if (res === 'ack' || res === 'grace') return true;
      // Kalıcı hata (izin vb.) ise bildir; geçici ise kuyrukta kalsın,
      // bir sonraki senkron aynı belgeye yeniden yazmayı dener.
      const text = String((res.error && res.error.code) || '') + ' ' + String((res.error && res.error.message) || '');
      if (!/unavailable|network|deadline|aborted|internal|unknown|timeout/i.test(text)) throw res.error;
      throw new Error('Sunucuya yazma onayı gelmedi. İnternet bağlantısını kontrol edip tekrar deneyin.');
    });
  }

  function upsertApproved(items, onProgress) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const rows = (items || []).map(clean).filter(function (w) { return wordId(w) !== '::'; });
    if (!rows.length) return Promise.resolve({ count: 0, ids: [] });
    // 500'lük batch: Firestore yazma sınırıyla uyumlu, kota dostu.
    // İlerleme kelime bazında bildirilir.
    const parts = chunk(rows, BATCH_SIZE);
    let done = 0;

    const writePart = function (part, attempt) {
      const batch = store.batch();
      part.forEach(function (w) {
        batch.set(store.collection('words').doc(docId(w)), Object.assign({}, w, {
          deleted: firebase.firestore.FieldValue.delete(),
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        }), { merge: true });
      });
      let acked = false;
      const kick = setTimeout(function () { if (!acked) { try { reconnect(); } catch (e) {} } }, 1500);
      return batch.commit().then(function () {
        acked = true;
        clearTimeout(kick);
        return true;
      }).catch(function (err) {
        clearTimeout(kick);
        const text = String((err && err.code) || '') + ' ' + String((err && err.message) || '');
        if (!/unavailable|network|deadline|aborted|internal|unknown|timeout/i.test(text)) throw err;
        if (attempt >= 2) throw err;
        return reconnect().then(function () { return wait(400); }).then(function () { return writePart(part, attempt + 1); });
      });
    };

    return parts.reduce(function (chain, part) {
      return chain.then(function () {
        if (typeof onProgress === 'function') onProgress(done, rows.length, parts.length);
        return writePart(part, 1).then(function () {
          done += part.length;
          if (typeof onProgress === 'function') onProgress(done, rows.length, parts.length);
        });
      });
    }, Promise.resolve()).then(function () {
      // Rev yazımı sonda 1 kez (her kelime için değil).
      return bumpRevision().catch(function () {}).then(function () {
        return { count: rows.length, ids: rows.map(function (w) { return { id: docId(w), wordId: wordId(w) }; }) };
      });
    });
  }
  function updateApproved(id, data) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const w = clean(data);
    return commitChecked(function (batch) {
      batch.set(store.collection('words').doc(id), Object.assign({}, w, {
        deleted: firebase.firestore.FieldValue.delete(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      }), { merge: true });
    }, confirmWord(id, w, 6000), 1).then(bumpRevision);
  }

  // Düzenlemede fa/tr değişince belge kimliği de değişir.
  // Eski belgeyi tombstone yapıp yenisini yazar; delta ile silme yayılır.
  function replaceApproved(oldId, data) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const w = clean(data);
    if (!w.fa || !w.tr) return Promise.reject(new Error('Farsça ve Türkçe gerekli'));
    const oldDoc = oldId ? docId(String(oldId)) : '';
    const newDoc = docId(w);
    return commitChecked(function (batch) {
      if (oldDoc && oldDoc !== newDoc) {
        batch.set(store.collection('words').doc(oldDoc), { deleted: true, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
      }
      batch.set(store.collection('words').doc(newDoc), Object.assign({}, w, {
        deleted: firebase.firestore.FieldValue.delete(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      }), { merge: true });
    }, confirmWord(newDoc, w, 6000), 1).then(bumpRevision).then(function () {
      return { id: newDoc, oldId: oldDoc, moved: !!oldDoc && oldDoc !== newDoc };
    });
  }
  function deleteApproved(id) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    // Tombstone: fiziksel silme yok. Delta ile diğer cihazlara "silindi" yayılır.
    return commitChecked(function (batch) {
      batch.set(store.collection('words').doc(id), {
        deleted: true,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
    }, confirmDeleted(id, 6000), 1).then(bumpRevision);
  }

  function deleteApprovedMany(ids) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const list = (ids || []).filter(Boolean);
    if (!list.length) return Promise.resolve(0);
    return chunk(list, BATCH_SIZE).reduce(function (chain, part) {
      return chain.then(function () {
        return commitChecked(function (batch) {
          part.forEach(function (id) {
            batch.set(store.collection('words').doc(id), {
              deleted: true,
              updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
          });
        }, confirmDeleted(part[0], 6000), 1);
      });
    }, Promise.resolve()).then(bumpRevision).then(function () { return list.length; });
  }
  function readAllCloud() {
    return Promise.all([
      store.collection('words').get(),
      store.collection('pending').get(),
    ]).then(function (snaps) {
      return {
        words: snaps[0].docs.map(fromDoc),
        pending: snaps[1].docs.map(fromDoc),
      };
    });
  }

  // Silmeden önce yedek almak için tüm bulut verisini okur (yazmaz).
  function exportAllCloud() {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    return readAllCloud();
  }

  // Tüm bulut verisini (onaylı + bekleyen) parçalar hâlinde siler.
  function clearAllCloud() {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    return readAllCloud().then(function (data) {
      const targets = data.words.map(function (w) { return { col: 'words', id: w.id }; })
        .concat(data.pending.map(function (w) { return { col: 'pending', id: w.id }; }));
      return chunk(targets, BATCH_SIZE).reduce(function (chain, part) {
        return chain.then(function () {
          const batch = store.batch();
          part.forEach(function (t) {
            if (t.col === 'words') {
              // Tombstone: silme diğer cihazlara delta ile yayılır.
              batch.set(store.collection('words').doc(t.id), {
                deleted: true,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
              }, { merge: true });
            } else {
              batch.delete(store.collection(t.col).doc(t.id));
            }
          });
          return batch.commit();
        });
      }, Promise.resolve()).then(bumpRevision).then(function () {
        return { words: data.words.length, pending: data.pending.length };
      });
    });
  }

  // Eski kayıtlara updatedAt damgası (tek seferlik, admin). Delta senkron için gerekir.
  function backfillUpdatedAt(onProgress) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    return Promise.all([
      store.collection('words').get(),
      store.collection('stories').get(),
    ]).then(function (snaps) {
      const todo = [];
      snaps[0].docs.forEach(function (d) { const x = d.data() || {}; if (!x.updatedAt && !x.deleted) todo.push({ col: 'words', id: d.id }); });
      snaps[1].docs.forEach(function (d) { const x = d.data() || {}; if (!x.updatedAt && !x.deleted) todo.push({ col: 'stories', id: d.id }); });
      const parts = chunk(todo, BATCH_SIZE);
      let done = 0;
      return parts.reduce(function (chain, part) {
        return chain.then(function () {
          if (typeof onProgress === 'function') onProgress(done, todo.length);
          const batch = store.batch();
          part.forEach(function (t) {
            batch.set(store.collection(t.col).doc(t.id), { updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
          });
          return batch.commit().then(function () { done += part.length; if (typeof onProgress === 'function') onProgress(done, todo.length); });
        });
      }, Promise.resolve()).then(function () { return { updated: done, total: todo.length }; });
    }).then(function (r) {
      return bumpRevision().catch(function () {}).then(function () { return r; });
    });
  }
  window.AppCloud = {
    init: init,
    isReady: isReady,
    isNative: isNativeApp,
    currentUser: currentUser,
    isAdmin: isAdmin,
    restore: restore,
    existsApproved: existsApproved,
    signIn: signIn,
    signOut: signOut,
    pull: pull,
    hasRemoteChanges: hasRemoteChanges,
    reconnect: reconnect,
    cached: cached,
    submit: submit,
    submitSuggestion: submitSuggestion,
    pullPending: pullPending,
    approve: approve,
    applySuggestion: applySuggestion,
    applySuggestionMany: applySuggestionMany,
    hideSeed: hideSeed,
    pullHiddenSeeds: pullHiddenSeeds,
    pullIgnoredDuplicates: pullIgnoredDuplicates,
    saveIgnoredDuplicates: saveIgnoredDuplicates,
    pullResolvedSuggestions: pullResolvedSuggestions,
    markSuggestionResolved: markSuggestionResolved,
    reject: reject,
    rejectSuggestion: rejectSuggestion,
    rejectSuggestions: rejectSuggestions,
    approveMany: approveMany,
    rejectMany: rejectMany,
    upsertApproved: upsertApproved,
    updateApproved: updateApproved,
    replaceApproved: replaceApproved,
    deleteApproved: deleteApproved,
    deleteApprovedMany: deleteApprovedMany,
    exportAllCloud: exportAllCloud,
    clearAllCloud: clearAllCloud,
    backfillUpdatedAt: backfillUpdatedAt,
    tombstoned: function () { return load(KEY_TOMBSTONES, []); },
    pullStories: pullStories,
    cachedStories: cachedStories,
    saveStory: saveStory,
    saveStoryWordOverride: saveStoryWordOverride,
    deleteStory: deleteStory,
  };
})();
