/* Firebase Firestore katmanı — çevrimdışı önbellek + onay kuyruğu */
(function () {
  'use strict';

  const CFG = window.FIREBASE_CONFIG;
  const KEY_CLOUD = 'fatr.cloud.v1';
  const KEY_REV = 'fatr.rev.v1';
  const KEY_HIDDEN = 'fatr.hiddenSeeds.v1';
  const KEY_RESOLVED = 'fatr.resolvedSuggestions.v1';
  const KEY_STORIES = 'fatr.stories.v1';
  const KEY_STORIES_REV = 'fatr.storiesRev.v1';
  const BATCH_SIZE = 500; // Firestore tek batch işlem sınırı
  const IMPORT_BATCH_SIZE = 200; // toplu eklemede daha küçük parçalar: hızlı geri bildirim

  let auth = null;
  let store = null;
  let ready = false;
  let user = null;
  let admin = false;

  function load(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function save(key, value) {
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

  function fromDoc(doc) {
    const raw = doc.data() || {};
    const d = clean(raw);
    const wid = wordId(d);
    // kind/targetId/original/suggested gibi ek alanları koru; onay kuyruğu bunları kullanır.
    const extra = {};
    Object.keys(raw).forEach(function (k) { if (!(k in d)) extra[k] = raw[k]; });
    // Eski kayıtların doc.id'si fa::tr idi, yeniler sanitize docId.
    // İkisini de tutuyoruz ki tekrar kontrolü ve silme güvenilir olsun.
    return Object.assign({ id: doc.id, wordId: wid, docId: doc.id, legacyId: wid }, extra, d);
  }

  function storyId(s) {
    const raw = String((s && s.id) || '').trim();
    let id = raw.replace(/\//g, '_').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+|\.+$/g, '').trim();
    if (!id) id = 'hikaye_' + Date.now();
    if (id === '__proto__' || id === 'constructor' || id === 'prototype') id = '_' + id;
    return id.slice(0, 200);
  }

  function cleanStory(s) {
    const level = String((s && s.level) || 'kolay').trim().toLowerCase();
    return {
      id: storyId(s),
      level: (level === 'kolay' || level === 'orta' || level === 'zor') ? level : 'kolay',
      titleFa: String((s && s.titleFa) || '').trim(),
      titleTr: String((s && s.titleTr) || '').trim(),
      fa: String((s && s.fa) || '').trim(),
      tr: String((s && s.tr) || '').trim(),
      pron: String((s && s.pron) || '').trim(),
    };
  }

  function fromStoryDoc(doc) {
    const raw = doc.data() || {};
    return Object.assign(cleanStory(Object.assign({}, raw, { id: doc.id })), { id: doc.id });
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
    if (!CFG || !window.firebase || !firebase.apps) return Promise.resolve(false);
    try {
      const app = firebase.apps.length ? firebase.app() : firebase.initializeApp(CFG);
      auth = app.auth();
      store = app.firestore();
      // Android WebView'de Firestore'un uzun ömürlü akışı, uygulama arka plana
      // geçip dönünce (ör. dosya seçici) veya ağ değişince sessizce ölebiliyor.
      // Bu durumda yazmalar sunucuya ulaşsa bile yazma onayı istemciye hiç
      // dönmüyor ve "Buluta yazılıyor…" ekranı takılı kalıyor. Uzun yoklama
      // her isteği ayrı HTTP çağrısıyla yaptığı için bu ortamda güvenilir.
      try {
        if (isNativeApp()) store.settings({ experimentalForceLongPolling: true });
      } catch (e) { /* eski SDK sürümü desteklemiyorsa yok say */ }
      ready = true;
      auth.onAuthStateChanged(function (u) {
        user = u || null;
        if (!u) admin = false;
      });
      return Promise.resolve(true);
    } catch (e) {
      return Promise.resolve(false);
    }
  }

  // Takılmış Firestore bağlantısını tazele (ağ katmanını kapat-aç).
  // Bekleyen yazmalar kuyrukta kalır ve ağ geri gelince yeniden gönderilir.
  function reconnect() {
    if (!ready) return Promise.resolve(false);
    return new Promise(function (resolve) {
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
    });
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

  // Kelime listesi değişmediyse 10 bin dokümanı yeniden indirme.
  // force = true ise (Senkronize et düğmesi) her zaman tam çekiş yap.
  function pull(force) {
    ensure();
    const revRef = store.collection('meta').doc('words');
    const cachedRev = Number(load(KEY_REV, 0)) || 0;
    return revRef.get().then(function (d) {
      const rev = Number((d.data() && d.data().rev) || 0) || 0;
      // meta/words silinmis ya da rev sifirlanmissa (wipe+restore) eski yerel rev
      // daha buyuk kalip otomatik senkronu sonsuza dek atliyordu; rev>0 oldugunda kiyasla.
      if (!force && cachedRev > 0 && rev > 0 && rev === cachedRev) return cached();
      return store.collection('words').get().then(function (snap) {
        const list = snap.docs.map(fromDoc);
        save(KEY_CLOUD, list);
        if (rev > 0) save(KEY_REV, rev);
        return list;
      });
    }).catch(function (err) {
      console.warn('AppCloud pull(words) fallback:', err);
      // meta dokümanı yoksa / okunamıyorsa eski davranış: tam çekiş.
      return store.collection('words').get().then(function (snap) {
        const list = snap.docs.map(fromDoc);
        save(KEY_CLOUD, list);
        return list;
      });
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

  function pullStories(force) {
    if (!ready || !online()) return Promise.resolve(cachedStories());
    const revRef = store.collection('meta').doc('stories');
    const cachedRev = Number(load(KEY_STORIES_REV, 0)) || 0;
    return revRef.get().then(function (d) {
      const rev = Number((d.data() && d.data().rev) || 0) || 0;
      // meta/stories yoksa ya da rev sifirlandiysa eski yerel rev yuzunden atlamayi onle.
      if (!force && cachedRev > 0 && rev > 0 && rev === cachedRev) return cachedStories();
      return store.collection('stories').get().then(function (snap) {
        const list = snap.docs.map(fromStoryDoc);
        save(KEY_STORIES, list);
        if (rev > 0) save(KEY_STORIES_REV, rev);
        return list;
      });
    }).catch(function (err) {
      console.warn('AppCloud pull(stories) fallback:', err);
      return store.collection('stories').get().then(function (snap) {
        const list = snap.docs.map(fromStoryDoc);
        save(KEY_STORIES, list);
        return list;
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
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }), { merge: true }).then(bumpStoriesRevision).then(function () { return s.id; });
  }

  function deleteStory(id) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const sid = storyId({ id: id });
    return store.collection('stories').doc(sid).delete().then(bumpStoriesRevision);
  }

  // Yönetici yazışmalarından sonra sürüm numarasını artır; diğer cihazlar bunu görür.
  function bumpRevision() {
    if (!ready || !admin || !online()) return Promise.resolve();
    const ref = store.collection('meta').doc('words');
    // Eski kod set'ten sonra ayrıca get() yapıyordu; her yazmaya fazladan bir gidiş-dönüş
    // ekliyordu. Yerel rev'i iyimser biçimde bir artırıp get()'i kaldırıyoruz.
    const cachedRev = Number(load(KEY_REV, 0)) || 0;
    return ref.set({ rev: firebase.firestore.FieldValue.increment(1) }, { merge: true })
      .then(function () { save(KEY_REV, cachedRev + 1); })
      .catch(function (err) { console.warn('AppCloud bumpRevision:', err); }); // meta yazilamazsa senkronu kirma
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

  // Reddedilen/uygulanan önerileri meta/words içinde tutar; misafirler okuyabilir.
  function suggestionKey(doc) {
    return String((doc && doc.suggestionKey) || (doc && doc.targetId) || (doc && doc.id) || '');
  }

  function markSuggestionResolved(key) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const k = String(key || '');
    if (!k) return Promise.resolve();
    return store.collection('meta').doc('words').set({
      resolvedSuggestions: firebase.firestore.FieldValue.arrayUnion(k)
    }, { merge: true }).catch(function () {});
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
    return store.collection('pending').add(Object.assign({}, w, {
      wordId: wordId(w),
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    }));
  }

  // Kullanıcı düzeltme önerisi: yeni kelime gibi görünmesin diye kind alanı taşır.
  function submitSuggestion(item) {
    ensure();
    const suggested = clean((item && item.suggested) || {});
    if (!suggested.fa || !suggested.tr) return Promise.reject(new Error('Farsça ve Türkçe gerekli'));
    const original = clean((item && item.original) || {});
    return store.collection('pending').add({
      kind: 'fix',
      suggestionKey: String((item && item.suggestionKey) || ''),
      targetId: String((item && item.targetId) || docId(original)),
      targetSeed: !!(item && item.targetSeed),
      seedKey: String((item && item.seedKey) || ''),
      original: original,
      suggested: suggested,
      wordId: wordId(suggested),
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
  }

  function pullPending() {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    return store.collection('pending').get().then(function (snap) {
      return snap.docs.map(fromDoc);
    });
  }

  function approve(doc) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const w = clean(doc);
    const target = docId((doc && doc.wordId && doc.wordId !== '::') ? doc.wordId : w);
    return store.collection('words').doc(target).set(Object.assign({}, w, {
      approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
    })).then(function () {
      return store.collection('pending').doc(doc.id).delete();
    }).then(bumpRevision);
  }

  // Öneriyi uygula: hedef kaydı güncelle, öneri kaydını sil.
  function applySuggestion(doc) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const suggested = clean((doc && doc.suggested) || {});
    const original = clean((doc && doc.original) || {});
    if (!suggested.fa || !suggested.tr) return Promise.reject(new Error('Öneride Farsça ve Türkçe gerekli'));
    const pendingRef = store.collection('pending').doc(doc.id);
    const resolvedKey = suggestionKey(doc);

    if (doc.targetSeed) {
      const oldKey = String(doc.seedKey || (original.fa + '|' + original.tr));
      const keyChanged = original.fa !== suggested.fa || original.tr !== suggested.tr;
      return upsertApproved([suggested]).then(function () {
        return keyChanged ? hideSeed(oldKey) : null;
      }).then(function () {
        return pendingRef.delete();
      }).then(function () { return markSuggestionResolved(resolvedKey); }).then(bumpRevision);
    }

    const oldId = docId(String(doc.targetId || docId(original)));
    const newId = docId(suggested);
    const batch = store.batch();
    if (oldId !== newId) batch.delete(store.collection('words').doc(oldId));
    batch.set(store.collection('words').doc(newId), Object.assign({}, suggested, {
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }));
    batch.delete(pendingRef);
    return batch.commit()
      .then(function () { return markSuggestionResolved(resolvedKey); })
      .then(bumpRevision);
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
        const batch = store.batch();
        part.forEach(function (op) {
          if (op.del) batch.delete(store.collection('words').doc(op.del));
          if (op.set) batch.set(store.collection('words').doc(op.set), Object.assign({}, op.data, {
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
          }));
        });
        return batch.commit();
      });
    }, Promise.resolve()).then(function () {
      return chunk(pendingDeletes, 400).reduce(function (chain, part) {
        return chain.then(function () {
          const batch = store.batch();
          part.forEach(function (id) { batch.delete(store.collection('pending').doc(id)); });
          return batch.commit();
        });
      }, Promise.resolve());
    }).then(function () {
      const tasks = [];
      const rk = Array.from(new Set(resolved.filter(Boolean)));
      if (rk.length) tasks.push(store.collection('meta').doc('words').set({
        resolvedSuggestions: firebase.firestore.FieldValue.arrayUnion.apply(null, rk)
      }, { merge: true }));
      const hk = Array.from(new Set(hidden.filter(Boolean)));
      if (hk.length) tasks.push(store.collection('meta').doc('hiddenSeeds').set({
        keys: firebase.firestore.FieldValue.arrayUnion.apply(null, hk)
      }, { merge: true }));
      return Promise.all(tasks);
    }).then(bumpRevision).then(function () { return list.length; });
  }

  function reject(id) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    return store.collection('pending').doc(id).delete();
  }

  // Öneriyi reddet: misafirin "bekliyor" işaretini kaldırmak için çözüldü kaydı yaz.
  function rejectSuggestion(doc) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const key = suggestionKey(doc);
    const batch = store.batch();
    if (key) {
      // Çözüldü işareti + pending silme tek batch'te: tek gidiş-dönüş, atomik.
      batch.set(store.collection('meta').doc('words'), {
        resolvedSuggestions: firebase.firestore.FieldValue.arrayUnion(key)
      }, { merge: true });
    }
    batch.delete(store.collection('pending').doc(doc.id));
    return batch.commit();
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
        return metaRef.set({ resolvedSuggestions: firebase.firestore.FieldValue.arrayUnion.apply(null, part) }, { merge: true });
      });
    }, Promise.resolve()).then(function () {
      return chunk(list, BATCH_SIZE).reduce(function (chain, part) {
        return chain.then(function () {
          const batch = store.batch();
          part.forEach(function (doc) { batch.delete(store.collection('pending').doc(doc.id)); });
          return batch.commit();
        });
      }, Promise.resolve());
    }).then(function () { return list.length; });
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
        const batch = store.batch();
        part.forEach(function (doc) {
          const w = clean(doc);
          const target = docId((doc.wordId && doc.wordId !== '::') ? doc.wordId : w);
          batch.set(store.collection('words').doc(target), Object.assign({}, w, {
            approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
          }));
          batch.delete(store.collection('pending').doc(doc.id));
        });
        return batch.commit();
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
        const batch = store.batch();
        part.forEach(function (id) { batch.delete(store.collection('pending').doc(id)); });
        return batch.commit();
      });
    }, Promise.resolve()).then(function () { return list.length; });
  }

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  // Firestore yazma onayı (ack) kaybolabildiği için "gerçekten yazıldı mı?"
  // sorusunu sunucudan okuyarak doğrula. Okumalar tek seferlik HTTP isteği
  // olduğundan, yazma akışı ölmüş olsa bile çalışır.
  // Batch atomik olduğu için parçadaki tek bir belgeyi doğrulamak yeterli.
  function confirmPart(part, timeoutMs, stopped) {
    const probe = store.collection('words').doc(docId(part[0]));
    const deadline = Date.now() + timeoutMs;
    const step = function () {
      if (typeof stopped === 'function' && stopped()) return Promise.resolve(false);
      return probe.get({ source: 'server' }).then(function (snap) {
        return !!snap.exists;
      }).catch(function () {
        return false;
      }).then(function (ok) {
        if (ok) return true;
        if (Date.now() >= deadline) return false;
        return wait(1200).then(step);
      });
    };
    return step();
  }

  function upsertApproved(items, onProgress) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const rows = (items || []).map(clean).filter(function (w) { return wordId(w) !== '::'; });
    if (!rows.length) return Promise.resolve({ count: 0, ids: [] });
    // Küçük içe aktarmalarda daha küçük parçalar: sayaç adım adım ilerler (0/3 → 1/3 …).
    const partSize = rows.length <= 100 ? 25 : (rows.length <= 400 ? 100 : IMPORT_BATCH_SIZE);
    const parts = chunk(rows, partSize);
    let done = 0;

    // Parçayı yaz. Yazma onayı gelmezse sunucudan doğrula; o da olmazsa
    // bağlantıyı tazeleyip bir kez daha dene. Belge kimlikleri fa::tr olduğu
    // için tekrar yazmak veri çoğaltmaz (idempotent).
    const writePart = function (part, attempt) {
      const batch = store.batch();
      part.forEach(function (w) {
        batch.set(store.collection('words').doc(docId(w)), Object.assign({}, w, {
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        }));
      });
      let acked = false;
      const commit = batch.commit().then(function () {
        acked = true;
        return 'ack';
      }, function (err) {
        return { error: err };
      });
      const confirmed = confirmPart(part, 10000, function () { return acked; }).then(function (ok) {
        return ok ? 'confirmed' : 'unknown';
      });
      return Promise.race([commit, confirmed]).then(function (res) {
        if (res === 'ack' || res === 'confirmed') return true;
        if (res && res.error) {
          // Kalıcı hata (izin vb.) ise hemen bildir; geçici ise doğrulamayı dene.
          const text = String((res.error && res.error.code) || '') + ' ' + String((res.error && res.error.message) || '');
          if (!/unavailable|network|deadline|aborted|internal|unknown|timeout/i.test(text)) throw res.error;
          return confirmPart(part, 2500).then(function (ok) {
            if (ok) return true;
            throw res.error;
          });
        }
        // Ne onay ne doğrulama geldi: yazı hâlâ yolda olabilir, son bir şans.
        return confirmPart(part, 4000).then(function (ok) {
          if (ok) return true;
          if (attempt >= 2) {
            throw new Error('Sunucuya yazma onayı gelmedi. İnternet bağlantısını kontrol edip tekrar deneyin.');
          }
          return reconnect().then(function () { return wait(600); }).then(function () {
            return writePart(part, attempt + 1);
          });
        });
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
      // Rev yazımı arkada sürsün: ekran başarıyı hemen görsün (hata olursa bumpRevision kendi yakalar).
      bumpRevision();
      return { count: rows.length, ids: rows.map(function (w) { return { id: docId(w), wordId: wordId(w) }; }) };
    });
  }

  function updateApproved(id, data) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    return store.collection('words').doc(id).set(Object.assign({}, clean(data), {
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    })).then(bumpRevision);
  }

  // Düzenlemede fa/tr değişince belge kimliği de değişir.
  // Eski belgeyi silip yenisini tek batch'te yazar; böylece çift kayıt oluşmaz.
  function replaceApproved(oldId, data) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const w = clean(data);
    if (!w.fa || !w.tr) return Promise.reject(new Error('Farsça ve Türkçe gerekli'));
    const oldDoc = oldId ? docId(String(oldId)) : '';
    const newDoc = docId(w);
    const batch = store.batch();
    if (oldDoc && oldDoc !== newDoc) batch.delete(store.collection('words').doc(oldDoc));
    batch.set(store.collection('words').doc(newDoc), Object.assign({}, w, {
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }));
    return batch.commit().then(bumpRevision).then(function () {
      return { id: newDoc, oldId: oldDoc, moved: !!oldDoc && oldDoc !== newDoc };
    });
  }

  function deleteApproved(id) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    return store.collection('words').doc(id).delete().then(bumpRevision);
  }

  function deleteApprovedMany(ids) {
    ensure();
    if (!admin) return Promise.reject(new Error('Bu hesap yönetici değil'));
    const list = (ids || []).filter(Boolean);
    if (!list.length) return Promise.resolve(0);
    return chunk(list, BATCH_SIZE).reduce(function (chain, part) {
      return chain.then(function () {
        const batch = store.batch();
        part.forEach(function (id) { batch.delete(store.collection('words').doc(id)); });
        return batch.commit();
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
          part.forEach(function (t) { batch.delete(store.collection(t.col).doc(t.id)); });
          return batch.commit();
        });
      }, Promise.resolve()).then(bumpRevision).then(function () {
        return { words: data.words.length, pending: data.pending.length };
      });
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
    pullStories: pullStories,
    cachedStories: cachedStories,
    saveStory: saveStory,
    deleteStory: deleteStory,
  };
})();
