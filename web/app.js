(function () {
  'use strict';

  /* ============================== Ayarlar / depolama ============================== */

  const KEYS = {
    settings: 'fatr.settings.v1',
    custom: 'fatr.custom.v1',
    favs: 'fatr.favorites.v1',
    favReview: 'fatr.favorites.review.v1',
    reminder: 'fatr.reminder.v1',
    history: 'fatr.history.v1',
    cloud: 'fatr.cloud.v1',
    submitted: 'fatr.submitted.v1',
    outbox: 'fatr.outbox.v1',
    suggested: 'fatr.suggested.v1',
    ignoredDuplicates: 'fatr.ignoredDuplicates.v1',
  };

  /* ============ YÖNETİCİ PIN'İ — KENDİ PIN'İNİ BURAYA YAZ ============ */
  const ADMIN_PIN = '1234';
  /* Uygulama tamamen cihazda çalıştığı için bu PIN ileri düzey koruma değildir;
     günlük kullanım için yeterlidir. Değiştirmek için yukarıdaki sayıyı düzenle. */

  let isAdmin = false;

  const DEFAULT_SETTINGS = {
    appName: 'Farsça Sözlük',
    subtitle: '',
    theme: 'system',
    color: '#0b4f8a',
    font: 'medium',
    examples: true,
    onlyCustom: false,
    dir: 'auto',
  };

  // Büyük sözlük önbelleği ve senkron kayıtları IndexedDB'de (FatrStore) tutulur;
  // localStorage yalnızca küçük ayarlar için kullanılır.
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
      // Asenkron IDB yazması; hata olsa bile çağıran akış durmaz
      // (özellikle toplu CSV içe aktarmasında bulut yazımı devam eder).
      FatrStore.set(key, value);
      return;
    }
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      toast('Depolama dolu olabilir');
    }
  }

  function removeLocal(key) {
    if (usesIdb(key)) return FatrStore.remove(key);
    try { localStorage.removeItem(key); } catch (e) {}
    return Promise.resolve();
  }

  /* ================= Favori tekrar verisi (tamamen yerel) ================= */

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function dateKey(d) {
    const x = d || new Date();
    return x.getFullYear() + '-' + pad2(x.getMonth() + 1) + '-' + pad2(x.getDate());
  }

  function todayKey() { return dateKey(new Date()); }

  function addDaysKey(days, base) {
    const d = base ? new Date(base + 'T12:00:00') : new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + Number(days || 0));
    return dateKey(d);
  }

  function isValidDateKey(value) {
    const s = String(value || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(s + 'T12:00:00');
    return !isNaN(d.getTime()) && dateKey(d) === s;
  }

  function defaultReview() {
    return { streak: 0, nextReviewDate: todayKey(), isLearned: false };
  }

  // Eski kayıtların eksik/null alanlarını veri kaybetmeden tamamlar.
  function normalizeReviewRecord(raw) {
    const record = defaultReview();
    let changed = false;
    if (!raw || typeof raw !== 'object') {
      return { record: record, changed: true, empty: true };
    }
    const streak = Number(raw.streak);
    if (raw.streak == null || raw.streak === '' || !isFinite(streak)) {
      record.streak = 0;
      changed = true;
    } else {
      record.streak = Math.max(0, Math.floor(streak));
      if (record.streak !== streak) changed = true;
    }
    if (!isValidDateKey(raw.nextReviewDate)) {
      record.nextReviewDate = todayKey();
      changed = true;
    } else {
      record.nextReviewDate = String(raw.nextReviewDate);
    }
    if (typeof raw.isLearned === 'boolean') {
      record.isLearned = raw.isLearned;
    } else if (raw.isLearned === 1 || raw.isLearned === '1' || raw.isLearned === 'true') {
      record.isLearned = true;
      changed = true;
    } else {
      record.isLearned = false;
      changed = true;
    }
    return { record: record, changed: changed, empty: false };
  }

  function normalizeReminder(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    let hour = Number(src.hour);
    let minute = Number(src.minute);
    if (!isFinite(hour) || hour < 0 || hour > 23) hour = 20;
    if (!isFinite(minute) || minute < 0 || minute > 59) minute = 0;
    return { enabled: src.enabled === true, hour: Math.floor(hour), minute: Math.floor(minute) };
  }

  // v1 favori dizisini (ve varsa nesne kayıtlarını) güvenli biçimde taşır.
  // Mevcut favoriler silinmez; yalnızca eksik tekrar alanları eklenir.
  function normalizeFavoritesStore() {
    const rawList = load(KEYS.favs, []);
    const list = Array.isArray(rawList) ? rawList : [];
    const existing = (favReview && typeof favReview === 'object' && !Array.isArray(favReview)) ? favReview : {};
    const nextReview = Object.assign({}, existing);
    const ids = [];
    const seen = new Set();
    let changed = false;

    list.forEach(function (item) {
      let id = '';
      let embedded = null;
      if (typeof item === 'string') {
        id = item;
      } else if (item && typeof item === 'object') {
        id = String(item.id || item.wordId || '');
        embedded = item;
        changed = true;
      }
      id = String(id || '').trim();
      if (!id || seen.has(id)) return;
      seen.add(id);
      ids.push(id);
      const raw = Object.prototype.hasOwnProperty.call(existing, id) ? existing[id] : embedded;
      const normalized = normalizeReviewRecord(raw);
      if (!Object.prototype.hasOwnProperty.call(existing, id) || normalized.changed) changed = true;
      nextReview[id] = normalized.record;
    });

    // Favoriden çıkarılmış eski kayıtlar varsa veri kaybı olmasın diye korunur.
    favReview = nextReview;
    favorites = ids;
    if (changed || ids.length !== list.length || !Array.isArray(rawList)) {
      save(KEYS.favs, favorites);
      save(KEYS.favReview, favReview);
    }
  }

  function reviewFor(id) {
    let record = favReview[id];
    if (!record || typeof record !== 'object') {
      record = defaultReview();
      favReview[id] = record;
      save(KEYS.favReview, favReview);
    }
    return record;
  }

  function hasDueReview(entry) {
    const record = reviewFor(entry.id);
    return !record.isLearned && String(record.nextReviewDate) <= todayKey();
  }

  // Rozet ve bildirim sayımı sözlük havuzundan bağımsız, doğrudan yerel favori
  // kayıtlarından hesaplanır; "sadece benim kelimelerim" filtresi sayıyı düşürmez.
  function dueFavoriteIds() {
    return favorites.filter(function (id) { return hasDueReview({ id: id }); });
  }

  function dueFavoritesCount() {
    return dueFavoriteIds().length;
  }

  function dueFavoriteEntries() {
    return favoriteEntries().filter(hasDueReview);
  }

  function activeFavoriteEntries() {
    return favoriteEntries().filter(function (entry) { return !reviewFor(entry.id).isLearned; });
  }

  function learnedFavoriteEntries() {
    return favoriteEntries().filter(function (entry) { return !!reviewFor(entry.id).isLearned; });
  }

  function saveFavorites() {
    save(KEYS.favs, favorites);
    save(KEYS.favReview, favReview);
    updateFavBadge();
    scheduleReminder();
  }

  function updateFavBadge() {
    const badge = $('#favCount');
    if (badge) badge.textContent = String(dueFavoritesCount());
  }

  function addFavorite(id) {
    const key = String(id || '');
    if (!key) return;
    if (!favorites.includes(key)) favorites = [key].concat(favorites);
    if (!favReview[key] || typeof favReview[key] !== 'object') favReview[key] = defaultReview();
    saveFavorites();
  }

  function removeFavorite(id) {
    const key = String(id || '');
    favorites = favorites.filter(function (x) { return x !== key; });
    delete favReview[key];
    saveFavorites();
  }

  let settings = Object.assign({}, DEFAULT_SETTINGS, load(KEYS.settings, {}));
  let custom = load(KEYS.custom, []);
  let favorites = load(KEYS.favs, []);
  let favReview = load(KEYS.favReview, {});
  let reminder = normalizeReminder(load(KEYS.reminder, {}));
  let favFilter = 'due';
  let history = load(KEYS.history, []);

  normalizeFavoritesStore();
  let approvedCloud = load(KEYS.cloud, []);
  let submittedIds = load(KEYS.submitted, []);
  let outbox = load(KEYS.outbox, []);
  let suggestedIds = load(KEYS.suggested, []);
  let hiddenSeeds = load('fatr.hiddenSeeds.v1', []);
  // Eşsesli (homograph) tekrarlarda kalıcı olarak gizlenen yazımlar:
  // [{ fa: normalize edilmiş yazım, count: gizlendiği andaki kayıt sayısı }]
  let ignoredDuplicates = load(KEYS.ignoredDuplicates, []);
  let cloudAuthed = false;
  let cloudTab = 'queue';
  let editingCloudId = null;
  let editingCloudCat = '';
  let editingLocal = null;
  let editingSuggestion = null;
  let pendingCloud = [];
  let pendingSuggestions = [];
  let cloudVisibleWords = [];
  let cloudRenderedWords = [];
  let cloudSelectedIds = new Set();
  let cloudDeleteTargets = [];
  let cloudShowAll = false;
  let cloudDupMode = false;

  // Donanımsal geri tuşu için gezinme yığınları.
  // sheetStack: o anda açık paneller (üsttekiler sonda).
  // tabStack: gezilen sekmeler (her zaman 'search' ile başlar).
  const sheetStack = [];
  const tabStack = ['search'];

  const STORY_LEVELS = [
    { key: 'kolay', label: 'Kolay' },
    { key: 'orta', label: 'Orta' },
    { key: 'zor', label: 'Zor' },
  ];
  const STORY_LEVEL_KEYS = new Set(STORY_LEVELS.map((l) => l.key));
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

  function normalizeStory(s, i) {
    const level = String((s && s.level) || '').trim().toLowerCase();
    const out = {
      id: String((s && s.id) || `hikaye-${i + 1}`),
      level: STORY_LEVEL_KEYS.has(level) ? level : 'kolay',
      titleFa: String((s && s.titleFa) || '').trim(),
      titleTr: String((s && s.titleTr) || '').trim(),
      fa: String((s && s.fa) || '').trim(),
      tr: String((s && s.tr) || '').trim(),
      pron: String((s && s.pron) || '').trim(),
    };
    const overrides = cleanStoryWordOverrides(s && s.wordOverrides);
    if (Object.keys(overrides).length) out.wordOverrides = overrides;
    return out;
  }
  function mergeStories(primary, fallback) {
    const out = [];
    const seen = new Set();
    const fallbackById = new Map();
    (fallback || []).forEach((s, i) => {
      const n = normalizeStory(s, i);
      if (n.id && !fallbackById.has(n.id)) fallbackById.set(n.id, n);
    });
    // Bulut kaydı yalnızca kelime düzenlemeleri (wordOverrides) içeriyorsa
    // gömülü hikâyenin başlık/metin alanları korunur.
    (primary || []).forEach((s, i) => {
      const n = normalizeStory(s, i);
      if (!n.id || seen.has(n.id)) return;
      const fb = fallbackById.get(n.id);
      if (fb) {
        const shellOnly = !n.titleFa && !n.titleTr && !n.fa && !n.tr && !n.pron;
        ['titleFa', 'titleTr', 'fa', 'tr', 'pron'].forEach((k) => { if (!n[k] && fb[k]) n[k] = fb[k]; });
        if (shellOnly) n.level = fb.level;
      }
      if (!(n.titleFa || n.titleTr || n.fa || n.tr || n.pron)) return;
      seen.add(n.id);
      out.push(n);
    });
    (fallback || []).forEach((s, i) => {
      const n = normalizeStory(s, i);
      if (!n.id || seen.has(n.id)) return;
      seen.add(n.id);
      out.push(n);
    });
    return out;
  }
  const BUNDLED_STORIES = (Array.isArray(window.STORIES) ? window.STORIES : []).map(normalizeStory)
    .filter((s) => STORY_LEVEL_KEYS.has(s.level) && (s.titleFa || s.titleTr || s.fa || s.tr || s.pron));
  let cloudStories = load('fatr.stories.v1', []);
  let STORIES = mergeStories(cloudStories, BUNDLED_STORIES);
  let storyLevel = 'kolay';
  let editingStoryId = null;
  let storyShowTr = load('fatr.storyShowTr.v1', true) !== false;
  let openStoryId = null;
  let storySig = '';
  // Okundu bilgisi yalnızca bu cihazda tutulur; Firebase'e yazılmaz.
  const READ_STORIES_KEY = 'fatr.storyRead.v1';
  let readStories = load(READ_STORIES_KEY, []);
  if (!Array.isArray(readStories)) readStories = [];
  readStories = readStories.map(function (x) { return String(x || '').trim(); }).filter(Boolean);

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  /* ============================== Metin normalizasyonu ============================== */

  const FA_MARKS = /[\u064B-\u065F\u0670\u06D6-\u06ED]/g;

  // Gevsek normalizasyon: ARAMA icin. Harekeleri yok sayar, benzer harfleri esitler.
  // Boylece kullanici ""سبک"" (harekesiz) yazinca ""سبُک"" (harekeli) da bulunur.
  function normFa(s) {
    return String(s || '')
      .replace(FA_MARKS, '')
      .replace(/[\u0649\u064A]/g, '\u06CC')   // ي ى -> ی
      .replace(/\u0643/g, '\u06A9')           // ك -> ک
      .replace(/\u0629/g, '\u0647')           // ة -> ه
      .replace(/[\u0622\u0623\u0625]/g, '\u0627') // آ أ إ -> ا
      .replace(/\u200c/g, '')            // ZWNJ
      .replace(/\u0640/g, '')            // tatweel
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  // Siki normalizasyon: TEKRAR KONTROLU / KIMLIK icin.
  // Harekeleri ve anlam ayrimi yapan yazimlari (آ/ا, shadda vb.) KORUR.
  // Boylece ""اسم/آسم"", ""آره/ارّه"", ""سبُک/سبک"" farkli kelime sayilir.
  function normFaStrict(s) {
    return String(s || '')
      .replace(/[\u0649\u064A]/g, '\u06CC')   // ي ى -> ی (sadece yazim varyanti)
      .replace(/\u0643/g, '\u06A9')           // ك -> ک
      .replace(/\u0629/g, '\u0647')           // ة -> ه
      .replace(/\u200c/g, '')            // ZWNJ
      .replace(/\u0640/g, '')            // tatweel
      .replace(/\s+/g, ' ')
      .trim();
    // NOT: FA_MARKS (harekeler) ve آ/أ/إ -> ا donusumu BILEREK YAPILMIYOR.
  }
  function normTr(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[iİı]/g, 'i')
      .replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ü/g, 'u')
      .replace(/ö/g, 'o').replace(/ç/g, 'c')
      .replace(/[âîû]/g, (c) => ({ 'â': 'a', 'î': 'i', 'û': 'u' }[c]))
      .replace(/['’`]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeKeyMap(obj, fn) {
    const out = {};
    Object.keys(obj || {}).forEach((k) => { out[fn(k)] = obj[k]; });
    return out;
  }

  const FA_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

  function detectDir(q) {
    return FA_RE.test(q) ? 'fa-tr' : 'tr-fa';
  }

  function lev(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length];
  }

  function makeId(entry) {
    return String(entry.id || (entry.fa + '::' + entry.tr));
  }


  // Buluttaki docId ile aynı (db.js ile uyumlu) yerel kimlik.
  function docIdLocal(fa, tr) {
    const raw = String(fa || '').trim() + '::' + String(tr || '').trim();
    let id = String(raw || '').replace(/\//g, '／').replace(/[\u0000-\u001f\u007f]/g, '');
    id = id.replace(/^\.+|\.+$/g, '').trim();
    if (!id || id === '::' || id === '／／') id = 'kelime_' + Date.now();
    if (id === '__proto__' || id === 'constructor' || id === 'prototype') id = '_' + id;
    return id.slice(0, 1500);
  }
  function normalizePron(fa, pron) {
    let p = String(pron || '');
    if (!p) return p;
    const src = String(fa || '');
    const hasKh = /[\u062E]/.test(src);
    const hasGh = /[\u063A]/.test(src);
    const hasQ = /[\u0642]/.test(src);
    if (hasKh) p = p.replace(/kh/gi, 'x');
    if (hasGh) p = p.replace(/gh/gi, 'ğ');
    if (hasQ) p = p.replace(/gh/gi, 'q');
    if (hasKh && !/[xX]/.test(p) && !/[\u0647\u062D\u0629]/.test(src)) {
      p = p.replace(/h/g, 'x').replace(/H/g, 'X');
    }
    return p;
  }

  function pronIssues(fa, pron) {
    const src = String(fa || '');
    const p = String(pron || '');
    const issues = [];
    if (/[\u062E]/.test(src) && !/[xX]/.test(p)) issues.push('خ → x olmalı');
    if (/[\u063A]/.test(src) && !/ğ|Ğ/.test(p)) issues.push('غ → ğ olmalı');
    if (/[\u0642]/.test(src) && !/q|Q/.test(p)) issues.push('ق → q olmalı');
    if (/[\u06CC\u064A\u0626]/.test(src) && /j/i.test(p)) {
      const jCount = (p.match(/j/gi) || []).length;
      const jimZhCount = (src.match(/[\u062C\u0698]/g) || []).length;
      if (jCount > jimZhCount) issues.push('ی → y olmalı (j şüpheli)');
    }
    return issues;
  }

  function prepare(entry) {
    const fa = String(entry.fa || '').trim();
    const e = {
      id: makeId(entry),
      fa: fa,
      tr: String(entry.tr || '').trim(),
      pron: normalizePron(fa, String(entry.pron || '').trim()),
      pos: String(entry.pos || '').trim(),
      cat: String(entry.cat || '').trim(),
      exFa: String(entry.exFa || '').trim(),
      exTr: String(entry.exTr || '').trim(),
      custom: !!entry.custom,
    };
    e.nfa = normFa(e.fa);
    e.ntr = normTr(e.tr);
    e.npron = normTr(e.pron);
    return e;
  }

  /* ============================== Uygulama güncelleme ============================== */

  const APP_VERSION = String(window.APP_VERSION || '1.0.0');
  const APP_VERSION_CODE = Number(window.APP_VERSION_CODE || 1);
  const APP_REPO = String(window.APP_REPO || 'emrekus-png/farsca-turkce-sozluk');
  const APP_APK_NAME = String(window.APP_APK_NAME || 'farsca-turkce-sozluk-apk');
  const UPDATE_CHECK_KEY = 'fatr.updateCheck.v1';
  let latestUpdate = null;

  function parseSemver(v) {
    return String(v || '').replace(/^v/i, '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
  }
  function isNewerVersion(a, b) {
    const A = parseSemver(a), B = parseSemver(b);
    for (let i = 0; i < Math.max(A.length, B.length); i++) {
      const x = A[i] || 0, y = B[i] || 0;
      if (x > y) return true;
      if (x < y) return false;
    }
    return false;
  }
  function updateDownloadUrl(release) {
    const assets = (release && release.assets) || [];
    const apk = assets.find(function (a) { return /\.apk$/i.test(a.name || ''); });
    if (apk && apk.browser_download_url) return apk.browser_download_url;
    return (release && release.html_url) || ('https://github.com/' + APP_REPO + '/releases/latest');
  }
  function showUpdate(release) {
    latestUpdate = release;
    const latest = String(release.tag_name || '').replace(/^v/i, '');
    const cur = $('#updateCurrent'); if (cur) cur.textContent = APP_VERSION;
    const lat = $('#updateLatest'); if (lat) lat.textContent = latest;
    const txt = $('#updateText'); if (txt) txt.textContent = 'Yeni sürüm hazır. Güncelleyince yeni özellikleri ve düzeltmeleri alırsın.';
    const msg = $('#appUpdateMsg'); if (msg) msg.textContent = 'Yeni sürüm: v' + latest;
    openSheet('updateSheet');
  }
  function checkForUpdate(manual) {
    const msg = $('#appUpdateMsg');
    if (msg) msg.textContent = 'G\u00fcncelleme kontrol ediliyor\u2026';
    const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const timer = setTimeout(function () { if (controller) controller.abort(); }, 8000);
    const opts = { cache: 'no-store' };
    if (controller) opts.signal = controller.signal;
    return fetch('https://api.github.com/repos/' + APP_REPO + '/releases/latest', opts)
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (release) {
        clearTimeout(timer);
        localStorage.setItem(UPDATE_CHECK_KEY, String(Date.now()));
        const latest = String(release.tag_name || '').replace(/^v/i, '');
        if (isNewerVersion(latest, APP_VERSION)) {
          showUpdate(release);
        } else {
          if (msg) msg.textContent = 'Uygulama güncel (v' + APP_VERSION + ')';
          if (manual) toast('Uygulama güncel');
        }
      }).catch(function () {
        clearTimeout(timer);
        if (msg) msg.textContent = manual ? 'Güncelleme kontrol edilemedi.' : 'Sürüm v' + APP_VERSION;
        if (manual) toast('Güncelleme kontrol edilemedi');
      });
  }

  /* ============================== Fiil çekimleri ============================== */

  const CONJ = window.CONJUGATIONS || {};
  const C_STEMS = normalizeKeyMap(CONJ.stems || {}, normFa);
  const C_TR = normalizeKeyMap(CONJ.trOverride || {}, normTr);
  const C_ALIAS = normalizeKeyMap(CONJ.aliases || {}, normFa);
  const C_TR_ALIAS = normalizeKeyMap(CONJ.trAlias || {}, normTr);
  const C_COPULA = CONJ.copula || { keys: [], rows: [] };
  const C_CP = CONJ.copulaPersons || {};
  const COP_KEYS = new Set((C_COPULA.keys || []).map(normFa));
  const NO_IMP = new Set((CONJ.noImperative || []).map(normFa));
  const NO_PRES_POS = new Set((CONJ.noPresentPosParticle || []).map(normFa));
  // Gayrişahsi bileşik fiiller: kişi eki isme bitişir, ana fiil 3. tekil kalır.
  const C_IMPERSONAL = new Map(
    (CONJ.impersonalCompounds || []).map((x) => [normFa(x.infinitive), x])
  );
  const P = CONJ.particles || {};
  const POS_PARTICLE = P.pos || 'می';
  const P_WANT = P.want || ['خواهم', 'خواهی', 'خواهد', 'خواهیم', 'خواهید', 'خواهند'];
  const P_WANT_LATIN = P.wantLatin || ['xâham', 'xâhi', 'xâhad', 'xâhim', 'xâhid', 'xâhand'];

  // كوتاح آمدن: kullanıcıya özel Imâmî/Farsça yazım. Genel آمدن kuralını etkilemez.
  const KOTAH_PRES = [
    '\u0643\u0648\u062A\u0627\u062D \u0645\u0649 \u0622\u064A\u0645',
    '\u0643\u0648\u062A\u0627\u062D \u0645\u0649 \u0622\u064A\u0649',
    '\u0643\u0648\u062A\u0627\u062D \u0645\u0649 \u0622\u064A\u062F',
    '\u0643\u0648\u062A\u0627\u062D \u0645\u0649 \u0622\u064A\u064A\u0645',
    '\u0643\u0648\u062A\u0627\u062D \u0645\u0649 \u0622\u064A\u064A\u062F',
    '\u0643\u0648\u062A\u0627\u062D \u0645\u0649 \u0622\u064A\u0646\u062F',
  ];
  const PRES_FA_EXACT = normalizeKeyMap({
    'کوتاه آمدن': KOTAH_PRES,
    'کوتاح آمدن': KOTAH_PRES,
  }, normFa);

  const PERSONS = [
    { fa: 'من', tr: 'ben' },
    { fa: 'تو', tr: 'sen' },
    { fa: 'او', tr: 'o' },
    { fa: 'ما', tr: 'biz' },
    { fa: 'شما', tr: 'siz' },
    { fa: 'آنها', tr: 'onlar' },
  ];
  const TENSES = [
    { key: 'past', label: 'Geçmiş' },
    { key: 'pres', label: 'Şimdi' },
    { key: 'fut', label: 'Gelecek' },
    { key: 'imp', label: 'Emir' },
  ];
  let conjState = { data: null, tense: 'past' };

  function canonicalFa(raw) {
    let key = normFa(raw);
    if (C_ALIAS[key]) key = C_ALIAS[key];
    if (COP_KEYS.has(key)) key = 'هست';
    return key;
  }

  // Fiil: Tür "fiil" ise ya da Farsça mastar (-n) + Türkçe mastar (mak/mek) ise.
  // Not: yalnız "isim" olarak işaretli sözlük girdileri (örn. نان=ekmek) fiil sayılmaz.
  function isVerb(entry) {
    if (!entry) return false;
    const fa = normFa(entry.fa);
    if (!fa) return false;
    if (COP_KEYS.has(canonicalFa(fa))) return true;
    const word = fa.split(' ').pop();
    const pos = normTr(entry.pos || '');
    const tr = normTr(entry.tr || '');
    if (pos.indexOf('fiil') >= 0) return true;
    if (pos && pos.indexOf('fiil') < 0 && pos.indexOf('isim') >= 0) return false;
    // Bazı fiillerin Türkçe karşılığı parantezle biter: "olmak (dönüşmek)".
    return /ن$/.test(word) && /(mak|mek)(?:\s|$|\()/.test(tr);
  }

  function splitWord(text) {
    const parts = String(text || '').trim().split(/\s+/).filter(Boolean);
    return {
      prefix: parts.length > 1 ? parts.slice(0, -1).join(' ') : '',
      last: parts[parts.length - 1] || '',
    };
  }

  const IRREG_NOW = {
    'نوشت':'نویس','نوشتن':'نویس','گفت':'گو','گفتن':'گو','رفت':'رو','رفتن':'رو','آمد':'آ','آمدن':'آ',
    'شد':'شو','شدن':'شو','داد':'ده','دادن':'ده','زد':'زن','زدن':'زن','دید':'بین','دیدن':'بین',
    'کرد':'کن','کردن':'کن','بود':'باش','بودن':'باش','خواست':'خواه','خواستن':'خواه','توانست':'توان',
    'دانست':'دان','نشست':'نشین','خاست':'خیز','جست':'جو','بست':'بند','شکست':'شکن','گرفت':'گیر',
    'پذیرفت':'پذیر','مرد':'میر','خورد':'خور','برد':'بر','سپرد':'سپار','شمرد':'شمار','گذشت':'گذر',
    'گذاشت':'گذار','داشت':'دار','برداشت':'بردار','انداخت':'انداز','ساخت':'ساز','پرداخت':'پرداز',
    'شناخت':'شناس','فروخت':'فروش','سوخت':'سوز','آموخت':'آموز','افروخت':'افروز','انگیخت':'انگیز',
    'پخت':'پز','ریخت':'ریز','آویخت':'آویز','سوخت':'سوز','دوخت':'دوز','آمیخت':'آمیز','فشرد':'فشار',
    'خرید':'خر','پرید':'پر','چرید':'چر','دمید':'دم','وزید':'وز','جهید':'جه','رمید':'رم','گزید':'گزین',
    'افزود':'افزا','آزمود':'آزما','فزود':'فزا','گشود':'گشا','نمود':'نما','فرمود':'فرما','سود':'سا',
    'ربود':'ربا','پالود':'پالا','زدود':'زدا','شنید':'شنو','درید':'در','کشید':'کش',
    'نوشت':'نویس','نوشته':'نویس','یافت':'یاب','بافت':'باف','شکافت':'شکاف','شتافت':'شتاب','کافت':'کاو',
    'فرستاد':'فرست','ایستاد':'ایست','افتاد':'افت','داد':'ده','ستاد':'ستان'
  };
  const IRREG_PNOW = {
    'رو':'rav','آ':'ây','شو':'şav','ده':'deh','زن':'zan','بین':'bin','کن':'kon','باش':'bâş',
    'خواه':'xâh','توان':'tavân','دان':'dân','نشین':'neşin','خیز':'xiz','جو':'ju','بند':'band',
    'شکن':'şekan','گیر':'gir','پذیر':'pazir','میر':'mir','خور':'xor','بر':'bar','سپار':'sepâr',
    'شمار':'şomâr','گذر':'gozar','گذار':'gozâr','دار':'dâr','بردار':'bardâr','انداز':'andâz','ساز':'sâz',
    'پرداز':'pardâz','شناس':'şenâs','فروش':'foruş','سوز':'suz','آموز':'âmuz','پز':'paz','ریز':'riz',
    'دوز':'duz','خر':'xar','پر':'par','گزین':'gozin','افزا':'afzâ','آزما':'âzmâ','گشا':'goşâ','نما':'namâ',
    'فرما':'farmâ','شنو':'şenav','کش':'keş','نویس':'nevis','یاب':'yâb','ایست':'ist','افت':'oft'
  };

  function guessStems(verbFa, verbPron, compound) {
    const past = verbFa.replace(/ن$/, '') || verbFa;
    let now = IRREG_NOW[past] || IRREG_NOW[verbFa];
    if (!now) {
      if (/یدن$/.test(verbFa)) now = past.slice(0, -2); // رسیدن->رسید->رس
      else if (/استن$/.test(verbFa) && past.length > 3) now = past.slice(0, -1); // نشستن -> نشست -> نشس (imperfect, but better than past)
      else if (/ادن$/.test(verbFa)) now = past; // افتادن->افتاد ? irregular, fallback handled below
      else if (/ودن$/.test(verbFa)) now = past.slice(0, -2) + 'و'; // افزودن->افزود->افزو? rare
      else if (/د$/.test(past)) now = past.slice(0, -1);
      else now = past;
    }
    // اگر هنوز گذشته ساقه بنزرسی، حداقل می/ب ekiyle anlamsız olmasın diye past'tan ayır
    if (now === past && /[تد]$/.test(past)) {
      // نوشت/گشت/خورد gibi durumlar: bilinen değilse emniyetli fallback
      now = past.replace(/[تد]$/, '') || past;
    }

    const pPast = String(verbPron || '').replace(/(an|en|ân)$/i, '');
    let pNow = IRREG_PNOW[now];
    if (!pNow) {
      if (/id$/.test(pPast)) pNow = pPast.slice(0, -2);
      else if (/d$/.test(pPast) && pPast.length > 2) pNow = pPast.slice(0, -1);
      else pNow = pPast;
    }

    const vowelStart = /^[آاأإئیوي]/.test(now);
    const imp = vowelStart ? 'بی' + now : 'ب' + now;
    const pImp = vowelStart ? 'bi' + pNow : 'be' + pNow;
    return {
      past, now, imp,
      impPl: imp + 'ید',
      cImp: vowelStart ? 'بی' + now : now,
      cImpPl: (vowelStart ? 'بی' + now : now) + 'ید',
      pPast, pNow,
      p1: pNow + 'am',
      p1Past: pPast + 'am',
      pImp,
      pImpPl: pImp + 'id',
      pCImp: pNow,
      pCImpPl: pNow + 'id',
      compound,
    };
  }

  function stemOf(verbFa, verbPron, compound) {
    const key = canonicalFa(verbFa);
    const known = C_STEMS[key];
    if (known) return Object.assign({}, known, { compound });
    return guessStems(verbFa, verbPron, compound);
  }

  // Şimdiki/geniş zaman gövdesini şahıs eklerine hazırlar.
  // Kural: ی kaynaştırması yalnızca ا/آ ile biten gövdede gerekir (می‌آیم).
  // و ile biten gövdelerde ek doğrudan gelir: می‌روم، می‌شوم، می‌دوم، می‌شنوم.
  // Bazı eski veri kopyalarında "روی/شوی/دوی/شنوی" şeklinde fazladan ی
  // bulunabildiği için bu gövdeleri burada güvenli biçimde sadeleştiriyoruz.
  const PRES_STEM_NO_GLIDE = new Set(['رو', 'شو', 'دو', 'شنو']);
  function faPresentStem(rawStem) {
    let stem = String(rawStem || '').trim();
    if (!stem) return stem;
    if (stem.length > 2 && /\u06CC$/.test(stem)) {
      const bare = stem.slice(0, -1);
      if (PRES_STEM_NO_GLIDE.has(bare)) stem = bare;
    }
    if (/[\u0622\u0627]$/.test(stem)) stem += '\u06CC';
    return stem;
  }

  function trVowel(s) {
    const found = String(s || '').match(/[aeıiouöü]/gi);
    return found ? found[found.length - 1].toLowerCase() : 'a';
  }

  function trHarmony(s, a, i, o, u) {
    const v = trVowel(s);
    if (v === 'a' || v === 'ı') return a;
    if (v === 'e' || v === 'i') return i;
    if (v === 'o' || v === 'u') return o;
    return u;
  }

  // Tanınmayan Türkçe fiiller için yaklaşık çekim.
  function guessTrForms(word) {
    const stem = String(word || '').replace(/(mak|mek)$/, '') || String(word || '');
    const vowelEnd = /[aeıiouöü]$/i.test(stem);
    const lastChar = stem.slice(-1);
    const voiceless = /[çfhkpsşt]/.test(lastChar);
    const presSuf = vowelEnd ? 'yorum' : trHarmony(stem, 'ıyorum', 'iyorum', 'uyorum', 'üyorum');
    const pastSuf = (lastChar === 't' || voiceless ? 't' : 'd') + trHarmony(stem, 'ım', 'im', 'um', 'üm');
    const futBase = lastChar === 't' ? stem.slice(0, -1) + 'd' : stem;
    const futSuf = (vowelEnd ? 'y' : '') + trHarmony(stem, 'acağım', 'eceğim', 'acağım', 'eceğim');
    const plSuf = (vowelEnd ? 'y' : '') + trHarmony(stem, 'ın', 'in', 'un', 'ün');
    return {
      pres: stem + presSuf,
      past: stem + pastSuf,
      fut: futBase + futSuf,
      imp: stem,
      impPl: stem + plSuf,
    };
  }

  function trForms(rawTr) {
    // "bakmak, incelemek, gözlemlemek" gibi çok anlamlı kayıtlarda çekim ilk
    // (birincil) anlamdan üretilir; yoksa son kelime yanlış çekilir.
    const first = String(rawTr || '').split(/[;,]/)[0].replace(/\([^)]*\)/g, '').trim();
    const clean = C_TR_ALIAS[normTr(first)] || first;
    const split = splitWord(clean);
    const whole = C_TR[normTr(clean)];
    const forms = whole || C_TR[normTr(split.last)] || guessTrForms(split.last);
    return { prefix: whole ? '' : split.prefix, forms };
  }

  // Birinci şahıs çekiminden 6 kişilik Türkçe dizi üretir.
  function trPersons(rawFirst, kind, prefix) {
    let w = String(rawFirst || '').trim();
    if (!w) return ['', '', '', '', '', ''];
    let pfx = prefix || '';
    if (!pfx && /\s/.test(w)) {
      const sp = splitWord(w);
      if (sp.prefix) { pfx = sp.prefix + ' '; w = sp.last; }
    }
    const add = (arr) => arr.map((x) => pfx + x);
    const maps = {
      pres: [
        ['ıyorum', 'ıyorsun', 'ıyor', 'ıyoruz', 'ıyorsunuz', 'ıyorlar'],
        ['iyorum', 'iyorsun', 'iyor', 'iyoruz', 'iyorsunuz', 'iyorlar'],
        ['uyorum', 'uyorsun', 'uyor', 'uyoruz', 'uyorsunuz', 'uyorlar'],
        ['üyorum', 'üyorsun', 'üyor', 'üyoruz', 'üyorsunuz', 'üyorlar'],
        ['yorum', 'yorsun', 'yor', 'yoruz', 'yorsunuz', 'yorlar'],
      ],
    };
    if (maps[kind]) {
      for (const m of maps[kind]) {
        if (w.endsWith(m[0])) {
          const base = w.slice(0, -m[0].length);
          return add([w].concat(m.slice(1).map((x) => base + x)));
        }
      }
      if (/im$/.test(w)) {
        const base = w.slice(0, -2);
        return add([w, base + 'sin', base, base + 'iz', base + 'siniz', base + 'ler']);
      }
    }
    if (kind === 'past') {
      const m = w.match(/([dt])([ıiuü])m$/);
      if (m) {
        const base = w.slice(0, -m[0].length);
        const v = m[2];
        const pl = v === 'ı' ? 'nız' : (v === 'i' ? 'niz' : (v === 'u' ? 'nuz' : 'nüz'));
        const ar = v === 'ı' ? 'lar' : (v === 'i' ? 'ler' : (v === 'u' ? 'lar' : 'ler'));
        const stem = base + m[1] + v;
        return add([w, stem + 'n', stem, stem + 'k', stem + pl, stem + ar]);
      }
    }
    if (kind === 'fut' && (w.endsWith('acağım') || w.endsWith('eceğim'))) {
      const a = w.endsWith('acağım');
      const base = w.slice(0, -6);
      return add(a
        ? [w, base + 'acaksın', base + 'acak', base + 'acağız', base + 'acaksınız', base + 'acaklar']
        : [w, base + 'eceksin', base + 'ecek', base + 'eceğiz', base + 'eceksiniz', base + 'ecekler']);
    }
    return add([w, w, w, w, w, w]);
  }

  // Farsça olumlu emir: kök normalde ب/بی ile başlar. Bileşik/prefixli fiillerde
  // kök zaten doğru biçimdedir (برگرد، بیاور، درآور) — çift ب eklenmez.
  function imperativeFa(form, stemPre) {
    const s = String(form || '');
    if (!s) return s;
    if (s.indexOf('\u0628') === 0) return s; // zaten ب/بر/با/بی...
    const pre = String(stemPre || '');
    if (pre) return pre + 'ب' + s; // prefix + ب + kök (örn. بر + ب + گرد)
    const vowelStart = /^[\u0622\u0627\u0623\u0625\u0626\u06CC\u0648]/.test(s);
    return (vowelStart ? 'بی' : 'ب') + s;
  }
  function imperativePron(form, stemPrePron, vowelStart) {
    const s = String(form || '');
    if (!s) return s;
    if (/^(be|bi|ba|bâ|bo|bar|baz|dar|foru|farâ|vâ|var)/i.test(s)) return s;
    const pre = String(stemPrePron || '');
    if (pre) return pre + (vowelStart ? 'bi' : 'be') + s;
    return (vowelStart ? 'bi' : 'be') + s;
  }

  const IMP_POSSESSIVES = ['م', 'ت', 'ش', 'مان', 'تان', 'شان'];

  // İsim sesli harf (özellikle ه) ile bitiyorsa نیم‌فاصله ve tekillerde elif eklenir:
  // حوصله‌ام، حوصله‌مان / لجم، لجمان
  function impersonalNounForm(noun, index) {
    const n = String(noun || '');
    const suffix = IMP_POSSESSIVES[index] || '';
    if (!n || !suffix) return n;
    if (/ه$/.test(n)) return n + '\u200c' + (index < 3 ? 'ا' : '') + suffix;
    return n + suffix;
  }

  // Ana fiilin yalnızca 3. tekil şimdiki zamanı: می‌رود، می‌آید، می‌شود...
  function impersonalPresentThird(now) {
    const root = String(now || '');
    if (!root) return '';
    return (/[\u0622]$/.test(root) ? root + '\u06CC' : root) + 'د';
  }

  function buildImpersonalConj(entry, def) {
    const verbSplit = splitWord(def.verb);
    const pronSplit = splitWord(entry.pron);
    const s = stemOf(verbSplit.last, pronSplit.last, !!verbSplit.prefix);
    const pfx = verbSplit.prefix ? verbSplit.prefix + ' ' : '';
    const nowThird = POS_PARTICLE + '\u200c' + impersonalPresentThird(s.now);
    const pastThird = pfx + s.past;
    const presThird = pfx + nowThird;
    const futThird = pfx + P_WANT[2] + ' ' + s.past;

    const nouns = IMP_POSSESSIVES.map(function (_, i) { return impersonalNounForm(def.noun, i); });
    const pastFa = nouns.map(function (n) { return n + ' ' + pastThird; });
    const presFa = nouns.map(function (n) { return n + ' ' + presThird; });
    const futFa = nouns.map(function (n) { return n + ' ' + futThird; });

    // Türkçe: şahıs, isimdeki iyelik ekiyle değişir; fiil 3. tekil kalır.
    // Tablo varsa doğrudan kullan, yoksa mevcut üreticiye geri düş.
    const tr = trForms(entry.tr);
    const pfxTr = tr.prefix ? tr.prefix + ' ' : '';
    const trTable = def.tr || {};
    const trPast = Array.isArray(trTable.past) && trTable.past.length === 6
      ? trTable.past : trPersons(tr.forms.past, 'past', pfxTr);
    const trPres = Array.isArray(trTable.pres) && trTable.pres.length === 6
      ? trTable.pres : trPersons(tr.forms.pres, 'pres', pfxTr);
    const trFut = Array.isArray(trTable.fut) && trTable.fut.length === 6
      ? trTable.fut : trPersons(tr.forms.fut, 'fut', pfxTr);

    const rows = function (fa, trs) {
      return fa.map(function (x, i) { return { fa: x, pron: '', tr: trs[i] || '' }; });
    };

    return {
      title: entry.fa,
      note: 'Gayrişahsi bileşik fiil: iyelik eki isme eklenir; ana fiil 3. tekil kalır, emir kipi yoktur.',
      tenses: {
        past: rows(pastFa, trPast),
        pres: rows(presFa, trPres),
        fut: rows(futFa, trFut),
        imp: [],
      },
    };
  }

  function conjugateFull(entry) {
    const faKey = canonicalFa(entry.fa);
    if (COP_KEYS.has(faKey)) {
      return {
        title: entry.fa,
        note: 'Otomatik üretildi — kökleri kontrol et.',
        tenses: {
          past: C_CP.past || [],
          pres: C_CP.pres || [],
          fut: C_CP.fut || [],
          imp: [],
        },
      };
    }

    const impersonal = C_IMPERSONAL.get(normFa(entry.fa));
    if (impersonal) return buildImpersonalConj(entry, impersonal);

    const faSplit = splitWord(entry.fa);
    const pronSplit = splitWord(entry.pron);
    const compound = !!faSplit.prefix;
    const verbKey = canonicalFa(faSplit.last);
    // NO_IMP / NO_PRES_POS sadece tam fiilin kendisi için (bileşiklerde "نگه داشتن" gibi uygulanmaz)
    const isExactRestricted = !compound && (faKey === verbKey);
    const noImp = isExactRestricted && NO_IMP.has(verbKey);
    const noPresPos = isExactRestricted && NO_PRES_POS.has(verbKey);
    const s = stemOf(faSplit.last, pronSplit.last, compound);
    const tr = trForms(entry.tr);

    const pfx = faSplit.prefix ? faSplit.prefix + ' ' : '';
    const pfxPron = pronSplit.prefix ? pronSplit.prefix + ' ' : '';
    const pfxTr = tr.prefix ? tr.prefix + ' ' : '';
    const posPron = 'mi';

    // Prefix-aware present/imperative: bazı fiillerin gövdesinden önce ayrılabilir önek gelir
    // (örn. برگشتن -> pre:"بر", now:"گرد" => برمی‌گردم; درآوردن -> pre:"در", now:"آور" => درمی‌آورم)
    const stemPre = String(s.pre || '');
    const stemPrePron = String(s.prePron || '');
    const pastPre = (s.pastPre !== undefined) ? String(s.pastPre) : stemPre;
    const pastPrePron = (s.pastPrePron !== undefined) ? String(s.pastPrePron) : stemPrePron;

    const faEnds = ['م', 'ی', '', 'یم', 'ید', 'ند'];
    // آمدن gibi ا/آ ile biten köklerde kaynaştırma ی girer (می‌آیم).
    // و ile biten köklerde (رو، شو، دو، شنو) ek doğrudan gelir: می‌روم، می‌روی...
    const nowBase = faPresentStem(s.now);
    const pNowBase = String(s.p1 || '').replace(/am$/, '');
    const pPastBase = String(s.p1Past || '').replace(/am$/, '');

    const nowEnds = ['م', 'ی', 'د', 'یم', 'ید', 'ند'];
    const nowLatEnds = ['am', 'i', 'ad', 'im', 'id', 'and'];
    const presPos = POS_PARTICLE + '\u200c'; // می‌
    const presPosPron = posPron;
    const presFa = PRES_FA_EXACT[canonicalFa(entry.fa)] || nowEnds.map((x) => {
      if (noPresPos) return pfx + stemPre + nowBase + x;
      return pfx + stemPre + presPos + nowBase + x;
    });
    const presPron = nowLatEnds.map((x) => {
      if (noPresPos) return pfxPron + stemPrePron + pNowBase + x;
      return pfxPron + stemPrePron + presPosPron + pNowBase + x;
    });

    const pastFa = faEnds.map((x) => pfx + pastPre + s.past + x);
    const pastPron = [s.p1Past].concat(['i', '', 'im', 'id', 'and'].map((x) => pPastBase + x))
      .map((x) => pfxPron + pastPrePron + x);

    const futFa = P_WANT.map((w) => pfx + pastPre + w + ' ' + s.past);
    const futPron = P_WANT_LATIN.map((w) => pfxPron + pastPrePron + w + ' ' + s.pPast);

    // Emir: prefixli fiillerde önek + ب/ن + gövde (برگرد / برنگرد). Kök veri "imp"/"cImp" ile gelebilir.
    const impVowelStart = /^[\u0622\u0627\u0623\u0625\u0626\u06CC\u0648]/.test(String(s.now || ''));
    const impPosBase = String(s.imp || (impVowelStart ? ('بی' + s.now) : ('ب' + s.now)));
    const impPosPlBase = String(s.impPl || (impPosBase + 'ید'));
    const pImpBase = String(s.pImp || ((impVowelStart ? 'bi' : 'be') + pNowBase));
    const pImpPlBase = String(s.pImpPl || (pImpBase + 'id'));
    const impPosFaFinal = [impPosBase, impPosPlBase].map((x) => pfx + (stemPre && x.indexOf(stemPre) === 0 ? '' : stemPre) + x);
    const impPosPronFinal = [pImpBase, pImpPlBase].map((x) => pfxPron + (stemPrePron && x.toLowerCase().indexOf(stemPrePron.toLowerCase()) === 0 ? '' : stemPrePron) + x);
    const impTrPos = [tr.forms.imp, tr.forms.impPl].map((x) => pfxTr + x);

    const trPres = trPersons(tr.forms.pres, 'pres', pfxTr);
    const trPast = trPersons(tr.forms.past, 'past', pfxTr);
    const trFut = trPersons(tr.forms.fut, 'fut', pfxTr);

    const rows = (fa, pron, trs) => fa.map((x, i) => ({ fa: x, pron: pron[i] || '', tr: trs[i] || '' }));
    const impRows = (fa, pron, trs) => [
      { fa: '', pron: '', tr: '' },
      { fa: fa[0], pron: pron[0], tr: trs[0] },
      { fa: '', pron: '', tr: '' },
      { fa: '', pron: '', tr: '' },
      { fa: fa[1], pron: pron[1], tr: trs[1] },
      { fa: '', pron: '', tr: '' },
    ];

    const note = C_STEMS[verbKey]
      ? 'Bilinen fiil kökü kullanıldı.'
      : 'Otomatik üretildi — düzensiz fiillerde şimdiki/emir kökü farklı olabilir.';

    return {
      title: entry.fa,
      note: note,
      tenses: {
        past: rows(pastFa, pastPron, trPast),
        pres: rows(presFa, presPron, trPres),
        fut: rows(futFa, futPron, trFut),
        imp: noImp ? [] : impRows(impPosFaFinal, impPosPronFinal, impTrPos),
      },
    };
  }

  function renderConj() {
    const data = conjState.data;
    if (!data) return;
    $('#conjTitle').textContent = data.title;
    const body = $('#conjBody');
    body.innerHTML = '';

    body.appendChild(el('div', 'conj-note', data.note));

    const tabs = el('div', 'conj-tabs');
    TENSES.filter((t) => (data.tenses[t.key] || []).length).forEach((t) => {
      const b = el('button', 'conj-tab' + (conjState.tense === t.key ? ' active' : ''), t.label);
      b.type = 'button';
      b.addEventListener('click', () => {
        conjState.tense = t.key;
        renderConj();
      });
      tabs.appendChild(b);
    });
    body.appendChild(tabs);

    const list = el('div', 'conj-rows');
    const items = data.tenses[conjState.tense] || [];
    items.forEach((r, i) => {
      if (!r.fa) return;
      const row = el('div', 'conj-row');
      row.appendChild(el('span', 'conj-person', PERSONS[i] ? PERSONS[i].tr : ''));
      const faCell = el('div', 'conj-fa-cell');
      const fa = el('div', 'conj-fa', r.fa);
      fa.setAttribute('dir', 'rtl');
      faCell.appendChild(fa);
      if (r.pron) faCell.appendChild(el('div', 'conj-lat', r.pron));
      row.appendChild(faCell);
      row.appendChild(el('div', 'conj-tr', r.tr || '—'));
      list.appendChild(row);
    });
    body.appendChild(list);
  }

  function openConj(entry, tense) {
    const data = conjugateFull(entry);
    const want = String(tense || '');
    let t = want;
    if (!data || !data.tenses || !data.tenses[t] || !data.tenses[t].length) t = 'past';
    if (!data || !data.tenses || !data.tenses[t] || !data.tenses[t].length) {
      const first = TENSES.find(function (x) { return data && data.tenses && (data.tenses[x.key] || []).length; });
      t = first ? first.key : 'past';
    }
    conjState = { data: data, tense: t };
    renderConj();
    openSheet('conjSheet');
  }

  function seedKey(e) { return normFa(e.fa) + '|' + normTr(e.tr); }
  function saveHiddenSeeds() { save('fatr.hiddenSeeds.v1', hiddenSeeds.slice(0, 5000)); }

  /* ---- Görmezden gelinen tekrarlar (eşsesli kelimeler) ---- */

  function normalizeIgnoredDuplicates(list) {
    const map = new Map();
    (Array.isArray(list) ? list : []).forEach(function (x) {
      const raw = (x && typeof x === 'object') ? x : { fa: x, count: 0 };
      const fa = normFa(raw.fa);
      if (!fa) return;
      const count = Math.max(0, Math.floor(Number(raw.count) || 0));
      const prev = map.get(fa);
      if (!prev || count > prev.count) map.set(fa, { fa: fa, count: count });
    });
    return Array.from(map.values()).sort(function (a, b) { return a.fa.localeCompare(b.fa, 'fa'); });
  }

  function saveIgnoredDuplicates() {
    ignoredDuplicates = normalizeIgnoredDuplicates(ignoredDuplicates);
    save(KEYS.ignoredDuplicates, ignoredDuplicates.slice(0, 5000));
  }

  // Değişikliği buluttaki meta/ignoredDuplicates belgesine de yaz (admin).
  function pushIgnoredDuplicatesToCloud() {
    try {
      if (window.AppCloud && typeof AppCloud.saveIgnoredDuplicates === 'function') {
        AppCloud.saveIgnoredDuplicates(ignoredDuplicates).catch(function () {});
      }
    } catch (e) {}
  }

  // Bulut listesi temel alınır; yalnızca yerelde daha yeni (daha yüksek sayılı)
  // kayıtlar korunur. Böylece başka cihazda kaldırılan bir kayıt geri gelmez.
  function mergeIgnoredFromCloud(cloudList) {
    const base = new Map();
    normalizeIgnoredDuplicates(cloudList).forEach(function (x) { base.set(x.fa, x.count); });
    normalizeIgnoredDuplicates(ignoredDuplicates).forEach(function (x) {
      if (!base.has(x.fa) || x.count > base.get(x.fa)) base.set(x.fa, x.count);
    });
    ignoredDuplicates = Array.from(base, function (p) { return { fa: p[0], count: p[1] }; });
    saveIgnoredDuplicates();
  }

  function buildPool() {
    const hidden = new Set(hiddenSeeds || []);
    const seed = (window.SEED_DICTIONARY || []).map((x) => Object.assign({}, x, { custom: false, seed: true }));
    const customPrepared = custom.map((x) => Object.assign({}, x, { custom: true, seed: false }));
    const cloudPrepared = approvedCloud.map((x) => Object.assign({}, x, { custom: false, seed: false }));
    const localWords = customPrepared.concat(cloudPrepared);
    const override = new Set(localWords.map(seedKey));
    const base = settings.onlyCustom ? [] : seed.filter((x) => !hidden.has(seedKey(x)) && !override.has(seedKey(x)));
    const all = localWords.concat(base).map(function (x) {
      const p = prepare(x);
      p.seed = !!x.seed;
      p._seedKey = seedKey(x);
      return p;
    });
    const seen = new Set();
    return all.filter((x) => {
      if (!x.fa || !x.tr || seen.has(x.id)) return false;
      seen.add(x.id);
      return true;
    });
  }

  let pool = buildPool();
  let featured = [];

  let faWordIndex = new Map();
  let faFormIndex = new Map();

  // Zincirleme ek soyma, Aşama 1: en dıştaki iyelik/kişi zamiri ekleri.
  // Uzun varyantlar önce denenir; kaynaştırmalı biçimler (ام/ات/اش/امان/اتان/اشان)
  // ünsüz sonrası kısa biçimlerle (م/ت/ش/مان/تان/شان) aynı şahsa bağlanır.
  const FA_POSSESSIVE_SUFFIXES = ['اشان', 'امان', 'اتان', 'شان', 'تان', 'مان', 'ام', 'ات', 'اش', 'م', 'ت', 'ش'];
  // Aşama 2: çoğul ve izafe ekleri. Kaynaştırma varyantları (یان/گان/انی)
  // düz `ان` ekinden önce gelir. Tek başına `ی` çoğul değil belirsizlik
  // ekidir (yâ-yi nekire); zincirde türüyle ayrılır.
  const FA_PLURAL_SUFFIXES = ['های', 'ها', 'یان', 'گان', 'انی', 'ان', 'ی'];
  function faSuffixKind(suf) { return suf === 'ی' ? 'indef' : 'plural'; }
  // Ses değişimi (kaynaştırma): ek çıkarıldıktan sonra kök yeniden kurulur.
  // -گان: sonu okunmayan ه düşer (پرنده -> پرندگان), kökü bulmak için geri eklenir.
  const FA_SUFFIX_STEM_FIX = { 'گان': function (stem) { return stem + 'ه'; } };
  const STORY_PLURAL_SUFFIXES = new Set(['ها', 'های']);
  const STORY_PRONOUN_SUFFIXES = new Set(['اشان', 'امان', 'اتان', 'اش', 'ام', 'ات', 'شان', 'مان', 'تان']);

  function normFaLookup(s) {
    return normFa(s).replace(/\s+/g, '');
  }

  // Çok kelimeli bağlaç anahtarı: normal boşluk ve ZWNJ aynı kabul edilir
  // ("در حالی که" = "در حالی‌که" = "درحالیکه").
  function faPhraseKey(s) {
    return normFaLookup(s).replace(/\u200C/g, '');
  }

  function addFaFormIndex(form, entry, tense) {
    const raw = String(form || '').trim();
    if (!raw) return;
    const k = normFa(raw);
    const k2 = normFaLookup(raw);
    const val = { entry: entry, tense: tense || '', form: raw };
    if (k && !faWordIndex.has(k) && !faFormIndex.has(k)) faFormIndex.set(k, val);
    if (k2 && !faWordIndex.has(k2) && !faFormIndex.has(k2)) faFormIndex.set(k2, val);
  }

  function buildFaWordIndex() {
    const m = new Map();
    pool.forEach(function (e) {
      if (!e || !e.fa) return;
      const k = normFa(e.fa);
      const k2 = normFaLookup(e.fa);
      if (k && !m.has(k)) m.set(k, e);
      if (k2 && !m.has(k2)) m.set(k2, e);
    });
    faWordIndex = m;

    const fm = new Map();
    faFormIndex = fm;
    pool.forEach(function (e) {
      if (!e || !isVerb(e)) return;
      let data;
      try { data = conjugateFull(e); } catch (err) { return; }
      const tenses = (data && data.tenses) || {};
      Object.keys(tenses).forEach(function (tk) {
        (tenses[tk] || []).forEach(function (row) {
          if (row && row.fa) addFaFormIndex(row.fa, e, tk);
        });
      });
      // Gayrişahsi bileşik fiillerde yanlış şahıs varyantları indekslenmesin.
      if (C_IMPERSONAL.has(normFa(e.fa))) return;
      // Common present variants: رویم/روم, شویم/شوم, می‌آیم already ok
      const faSplit = splitWord(e.fa);
      const pronSplit = splitWord(e.pron);
      const s = stemOf(faSplit.last, pronSplit.last, !!faSplit.prefix);
      const pfx = faSplit.prefix ? faSplit.prefix + ' ' : '';
      const stemPre = String(s.pre || '');
      const rawNow = String(s.now || '');
      const now = faPresentStem(rawNow);
      const noPresPos = (!faSplit.prefix && canonicalFa(e.fa) === canonicalFa(faSplit.last)) && NO_PRES_POS.has(canonicalFa(faSplit.last));
      if (/[\u0648\u0627]$/.test(rawNow)) { // و/ا sonu: kaynaştırma ی'siz varyantları da indeksle
        const ends = ['م','ی','د','یم','ید','ند'];
        const pos = noPresPos ? '' : POS_PARTICLE + '\u200c';
        ends.forEach(function (end) { addFaFormIndex(pfx + stemPre + pos + now + end, e, 'pres'); });
      }
    });
  }

  function lookupFaCore(raw) {
    const clean = stripFaPunctuation(raw);
    const k = normFa(clean);
    const k2 = normFaLookup(clean);
    if (!k && !k2) return null;
    const direct = faWordIndex.get(k) || faWordIndex.get(k2);
    if (direct) return { entry: direct, inflected: false, tense: '', form: raw };
    const form = faFormIndex.get(k) || faFormIndex.get(k2);
    if (form) return { entry: form.entry, inflected: true, tense: form.tense || '', form: raw };
    return null;
  }

  /* ================= Farsça fiil mastar çözücü (lemmatizer) ================= */

  // Düzensiz fiillerin geçmiş (ماضی) ve geniş/şimdiki (مضارع) gövdeleri.
  // [mastar, geçmiş gövdesi, geniş gövdesi] birebir verilir; böylece "رو"dan
  // "روییدن", "شو"dan yanlış mastar seçimi önlenir.
  const EXTRA_VERB_STEMS = {
    'رفتن': ['رفت', 'رو'],
    'روییدن': ['رویید', 'روی'],
    'شدن': ['شد', 'شو'],
    'شستن': ['شست', 'شوی'],
    'گفتن': ['گفت', 'گو'],
    'دیدن': ['دید', 'بین'],
    'کردن': ['کرد', 'کن'],
    'دادن': ['داد', 'ده'],
    'آمدن': ['آمد', 'آ'],
    'گرفتن': ['گرفت', 'گیر'],
    'داشتن': ['داشت', 'دار'],
    'نوشتن': ['نوشت', 'نویس'],
    'شنیدن': ['شنید', 'شنو'],
    'خواستن': ['خواست', 'خواه'],
    'توانستن': ['توانست', 'توان'],
    'زدن': ['زد', 'زن'],
    'خوردن': ['خورد', 'خور'],
    'بردن': ['برد', 'بر'],
    'آوردن': ['آورد', 'آور'],
    'ساختن': ['ساخت', 'ساز'],
    'نشستن': ['نشست', 'نشین'],
    'پرداختن': ['پرداخت', 'پرداز'],
    'فروختن': ['فروخت', 'فروش'],
    'خواندن': ['خواند', 'خوان'],
    'گذراندن': ['گذراند', 'گذران'],
    'گشتن': ['گشت', 'گرد'],
    'برگشتن': ['برگشت', 'برگرد'],
    'بودن': ['بود', 'باش'],
  };

  // Yalın/emir biçimleri: kök soyulmadan doğrudan mastara bağlanır.
  // شویم/شوید gibi belirsiz biçimler gövde tablosuna bırakılır (bağlamla çözülür).
  const IRREG_VERB_FORMS = {
    'بر': 'بردن', 'برم': 'بردن', 'بری': 'بردن', 'برید': 'بردن', 'بریم': 'بردن', 'بروند': 'بردن',
    'رو': 'رفتن', 'روم': 'رفتن', 'روی': 'رفتن', 'رویم': 'رفتن', 'روند': 'رفتن',
    'شو': 'شدن', 'شوم': 'شدن', 'شوند': 'شدن',
    'گو': 'گفتن', 'گوم': 'گفتن', 'گوی': 'گفتن', 'گوییم': 'گفتن', 'گویند': 'گفتن',
    'بین': 'دیدن', 'بینم': 'دیدن', 'بینی': 'دیدن', 'بینیم': 'دیدن', 'بینند': 'دیدن',
    'کن': 'کردن', 'کنم': 'کردن', 'کنی': 'کردن', 'کنیم': 'کردن', 'کنند': 'کردن',
    'ده': 'دادن', 'دهم': 'دادن', 'دهی': 'دادن', 'دهیم': 'دادن', 'دهند': 'دادن',
    'آ': 'آمدن', 'آیم': 'آمدن', 'آیی': 'آمدن', 'آییم': 'آمدن', 'آیند': 'آمدن',
    'گیر': 'گرفتن', 'گیرم': 'گرفتن', 'گیری': 'گرفتن', 'گیریم': 'گرفتن', 'گیرند': 'گرفتن',
    'دار': 'داشتن', 'دارم': 'داشتن', 'داری': 'داشتن', 'داریم': 'داشتن', 'دارند': 'داشتن',
    'نویس': 'نوشتن', 'نویسم': 'نوشتن', 'نویسی': 'نوشتن', 'نویسیم': 'نوشتن', 'نویسند': 'نوشتن',
    'زن': 'زدن', 'زنم': 'زدن', 'زنی': 'زدن', 'زنیم': 'زدن', 'زنند': 'زدن',
  };
  const FA_VERB_PREFIXES = ['نمی', 'می', 'بی', 'ب', 'ن'];
  // Şahıs ekleri ve geçmiş zaman ortacı (زده، کرده) için uzun ek önce denenir.
  const FA_VERB_SUFFIXES = ['ایم', 'اید', 'اند', 'یم', 'ید', 'ند', 'ام', 'ای', 'م', 'ی', 'د'];

  let verbLemmaIndex = null;

  // Gövde tablosundaki çakışmaları kesin çözen ek eşleşmeler.
  // Bunlar EN SON yazılır; C_STEMS/tahminler aynı gövdeyi başka bir mastara
  // bağlamış olsa bile kanonik eşleşme kazanır.
  const CANONICAL_STEM_EXTRAS = {
    'روی': 'رفتن',   // روی = "gidersin" (رفتن); büyüme bağlamı ayrıca değerlendirilir.
    'آی': 'آمدن',
    'گوی': 'گفتن',
    'شوی': 'شستن',
    'شویم': 'شستن',
    'شوید': 'شستن',
  };

  function getVerbLemmaIndex() {
    if (verbLemmaIndex) return verbLemmaIndex;
    const rows = [];
    const seen = new Set();
    function add(inf, past, pres) {
      const infKey = normFa(inf);
      const pastKey = normFa(past);
      const presKey = normFa(pres || '');
      if (!infKey || !pastKey) return;
      const key = infKey + '|' + pastKey + '|' + presKey;
      if (seen.has(key)) return;
      seen.add(key);
      rows.push({ inf: infKey, past: pastKey, pres: presKey });
    }
    Object.keys(C_STEMS).forEach(function (inf) {
      const s = C_STEMS[inf];
      add(inf, s.past, s.now);
    });
    Object.keys(EXTRA_VERB_STEMS).forEach(function (inf) {
      add(inf, EXTRA_VERB_STEMS[inf][0], EXTRA_VERB_STEMS[inf][1]);
    });
    const pastMap = new Map();
    const presMap = new Map();
    const infSet = new Set();
    rows.forEach(function (r) {
      infSet.add(r.inf);
      if (r.past && !pastMap.has(r.past)) pastMap.set(r.past, r);
      if (r.pres && !presMap.has(r.pres)) presMap.set(r.pres, r);
    });
    // Kanonik gövdeler tabloya en son yazılır (override).
    Object.keys(EXTRA_VERB_STEMS).forEach(function (inf) {
      const pair = EXTRA_VERB_STEMS[inf];
      const row = { inf: normFa(inf), past: normFa(pair[0]), pres: normFa(pair[1]) };
      infSet.add(row.inf);
      pastMap.set(row.past, row);
      presMap.set(row.pres, row);
    });
    Object.keys(CANONICAL_STEM_EXTRAS).forEach(function (stem) {
      const inf = normFa(CANONICAL_STEM_EXTRAS[stem]);
      const row = { inf: inf, past: stem, pres: stem };
      infSet.add(inf);
      // Bunlar geniş/şimdiki zaman gövde varyantlarıdır; geçmiş zaman
      // gövdesi olarak işaretlenirlerse çekim zamanı yanlış gösterilir.
      presMap.set(stem, row);
    });
    verbLemmaIndex = { pastMap: pastMap, presMap: presMap, infSet: infSet };
    return verbLemmaIndex;
  }

  // Aynı yüzey biçimin birden fazla mastara düşebildiği durumlarda bağlam
  // kullanılır: شست/شستیم geçmiş biçimleri شستن'i, شو/شوند geniş gövdesi
  // شدن'i gösterir. شوی/شویم/شوید ise uzun kök üzerinden شستن'e bağlanır.
  function disambiguateVerbLemma(lemma, surface, ctx) {
    if (!lemma) return lemma;
    const context = ctx || {};
    const sentence = String(context.sentenceRaw || [context.prevRaw, surface, context.nextRaw].filter(Boolean).join(' '));
    const compact = normFa(sentence).replace(/\u200C/g, '').replace(/\s+/g, '');
    const surf = normFa(surface || '').replace(/\u200C/g, '').replace(/\s+/g, '');

    const washEvidence = /(?:^|[^ا-ی])شست(?:م|ی|یم|ید|ند)?(?:[^ا-ی]|$)/.test(compact)
      || ['دست', 'صورت', 'مو', 'لباس', 'ظرف', 'ماشین', 'بدن', 'پا', 'چهره'].some(function (w) {
        return compact.indexOf(normFa(w)) !== -1;
      });
    const becomeEvidence = /(?:^|[^ا-ی])شد(?:م|ی|یم|ید|ند)?(?:[^ا-ی]|$)/.test(compact);

    if (lemma.infinitive === 'شستن' || /^شوی/.test(surf) || lemma.stem === 'شوی') {
      if (becomeEvidence && !washEvidence && !/^شست/.test(surf)) {
        return Object.assign({}, lemma, { infinitive: 'شدن', stem: 'شو' });
      }
      return Object.assign({}, lemma, { infinitive: 'شستن', stem: 'شوی' });
    }
    if (lemma.infinitive === 'شدن' || /^شو/.test(surf) || lemma.stem === 'شو') {
      if (washEvidence && !/^شد/.test(surf)) {
        return Object.assign({}, lemma, { infinitive: 'شستن', stem: 'شوی' });
      }
      return Object.assign({}, lemma, { infinitive: 'شدن', stem: 'شو' });
    }

    // "روی"، büyüme/bitki bağlamı yoksa "رفتن" (روی = gidersin) sayılır.
    if (lemma.infinitive === 'روییدن' && !/رویید|رویند|روییدن|کشت|گیاه|درخت/.test(compact)) {
      return Object.assign({}, lemma, { infinitive: 'رفتن', stem: 'رو' });
    }
    if (lemma.stem === 'گوی' && lemma.infinitive !== 'گفتن') {
      return Object.assign({}, lemma, { infinitive: 'گفتن', stem: 'گوی' });
    }
    return lemma;
  }

  // Çekimli Farsça fiilden mastar adayı: می روم، زدم، گرفتم، خواهم رفت...
  function faVerbLemma(raw, ctx) {
    const idx = getVerbLemmaIndex();
    const s = normFa(stripFaPunctuation(raw)).replace(/\s+/g, '');
    if (!s) return null;
    if (idx.infSet.has(s)) return { infinitive: s, tense: 'inf', stem: s };

    const bases = [{ text: s, prefix: '' }];
    FA_VERB_PREFIXES.forEach(function (p) {
      if (s.length > p.length && s.slice(0, p.length) === p) {
        bases.push({ text: s.slice(p.length), prefix: p });
      }
    });
    // Ön ek + mi: "برمی دارم" -> "بردارم" (بر + می + دارم)
    ['بر', 'باز', 'فرو', 'ور', 'پس'].forEach(function (pv) {
      if (s.length > pv.length + 2 && s.slice(0, pv.length) === pv) {
        const rest = s.slice(pv.length);
        ['نمی', 'می'].forEach(function (mi) {
          const at = rest.indexOf(mi);
          if (at >= 0) bases.push({ text: pv + rest.slice(0, at) + rest.slice(at + mi.length), prefix: pv });
        });
      }
    });

    const hits = [];
    bases.forEach(function (b) {
      const stems = new Set([b.text]);
      FA_VERB_SUFFIXES.forEach(function (suf) {
        if (b.text.length > suf.length + 1 && b.text.slice(-suf.length) === suf) {
          stems.add(b.text.slice(0, -suf.length));
        }
      });
      // Geçmiş zaman ortacı: زده -> زد، کرده -> کرد
      if (b.text.length > 2 && b.text.slice(-1) === 'ه') stems.add(b.text.slice(0, -1));
      stems.forEach(function (st) {
        const past = idx.pastMap.get(st);
        if (past) hits.push({ infinitive: past.inf, tense: 'past', stem: st, prefix: b.prefix });
        const pres = idx.presMap.get(st);
        if (pres) hits.push({ infinitive: pres.inf, tense: 'pres', stem: st, prefix: b.prefix });
      });
    });

    if (!hits.length) {
      const irr = IRREG_VERB_FORMS[s];
      const out = irr ? { infinitive: irr, tense: 'imp', stem: '' } : null;
      return out ? disambiguateVerbLemma(out, s, ctx) : null;
    }
    // En uzun kök eşleşmesi en güvenilir olanıdır (ekler daha az soyulmuş).
    hits.sort(function (a, b) { return b.stem.length - a.stem.length; });
    return disambiguateVerbLemma(hits[0], s, ctx);
  }

  const STORY_VERB_PREFIXES = new Set(['می', 'نمی', 'بی', 'ب', 'ن']);
  const STORY_FUTURE_AUX = new Set(['خواهم', 'خواهی', 'خواهد', 'خواهیم', 'خواهید', 'خواهند',
    'نخواهم', 'نخواهی', 'نخواهد', 'نخواهیم', 'نخواهید', 'نخواهند']);

  function isStoryVerbPrefix(raw) { return STORY_VERB_PREFIXES.has(normFa(raw)); }
  function isStoryFutureAux(raw) { return STORY_FUTURE_AUX.has(normFa(raw)); }

  function lemmaOnlyHit(lemma, form) {
    return {
      entry: { id: 'lemma::' + lemma.infinitive, fa: lemma.infinitive, tr: '', pron: '' },
      inflected: true, lemma: lemma.infinitive, tense: lemma.tense,
      form: form, missingInfinitive: true,
    };
  }

  // Birleşik mastarı (isim + yardımcı fiil mastarı) ana sözlükte arar.
  function lookupCompoundInfinitive(noun, inf) {
    const n = String(noun || '').trim().replace(/\s+/g, ' ');
    const i = String(inf || '').trim();
    if (!n || !i) return null;
    const infKey = normFa(i);
    const forms = [n + ' ' + i, n + i];
    for (let f = 0; f < forms.length; f++) {
      const hit = lookupFaCore(forms[f]);
      if (!hit || !hit.entry) continue;
      const entryFa = normFa(hit.entry.fa || '');
      if (isVerb(hit.entry) || entryFa.slice(-infKey.length) === infKey) return hit;
    }
    return null;
  }

  // Önek + fiil grubunu (می روم / نمی دانم / خواهم رفت) tek fiil gibi çözer.
  function lookupVerbGroup(parts, ctx) {
    const merged = parts.join(' ');
    const lemma = faVerbLemma(parts[parts.length - 1], ctx);
    const direct = lookupFaCore(merged);
    // Çekim formu indeksi bazen yanlış mastara işaret eder (میشویم -> شد,
    // میروند -> روییدن). Mastar çözümleyici kesin sonuç verdiyse onu esas al.
    function matchesLemma(entryFa) {
      if (!lemma) return true;
      const e = normFa(entryFa || '');
      const inf = normFa(lemma.infinitive || '');
      return !inf || e === inf || e.slice(-inf.length) === inf;
    }
    if (direct && direct.entry && (!isVerb(direct.entry) || matchesLemma(direct.entry.fa))) {
      return Object.assign({}, direct, { inflected: true, form: merged });
    }
    if (!lemma) return null;
    const infHit = lookupFaCore(lemma.infinitive);
    if (infHit) {
      return Object.assign({}, infHit, {
        inflected: true, lemma: infHit.entry.fa || lemma.infinitive, tense: lemma.tense, form: merged,
      });
    }
    return lemmaOnlyHit(lemma, merged);
  }

  // Tıklanan indeksi içeren 2'li/3'lü kelime penceresi bir fiil öbeği oluşturuyor mu?
  // ZWNJ (نیم‌فاصله) normal boşluk gibi davranır: "حرف‌زدیم" = "حرف زدیم".
  function expandStoryToken(raw) {
    return String(raw || '').split('\u200C').map(function (x) { return x.trim(); }).filter(Boolean);
  }

  function tryStoryWindow(raws, start, len, ctx) {
    const rawParts = raws.slice(start, start + len);
    if (!rawParts.length) return null;
    if (len === 1) {
      const context = Object.assign({}, ctx || {});
      const next = raws[start + 1] || '';
      const prev = raws[start - 1] || '';
      context.nextRaw = next;
      context.prevRaw = prev;
      context.sentenceRaw = (ctx && ctx.sentenceRaw) || raws.join(' ');
      context.sentenceEnd = isSentenceBoundaryToken(next) || (start === raws.length - 1);
      const direct = lookupFaWord(rawParts[0], context);
      if (direct) return direct;
      const expanded = expandStoryToken(rawParts[0]);
      if (expanded.length > 1) return tryStoryParts(expanded, context);
      return null;
    }
    // Çok kelimeli bağlaç penceresi (تا اینکه / در حالی که ...).
    // 4 kelimelik öbek edatlar (örn. به گونه ای که) de tek blok sayılır.
    const phraseKey = rawParts.map(function (r) { return normFa(stripFaPunctuation(r)).replace(/\u200C/g, ''); }).join('');
    const phrase = STORY_PHRASE_BY_KEY.get(phraseKey);
    if (phrase) return storyPhraseHit(phrase, rawParts.map(stripFaPunctuation).join(' '));
    const parts = [];
    rawParts.forEach(function (r) {
      expandStoryToken(r).forEach(function (p) { parts.push(p); });
    });
    const context = Object.assign({}, ctx || {});
    context.nextRaw = raws[start + len] || '';
    context.prevRaw = raws[start - 1] || '';
    context.sentenceRaw = (ctx && ctx.sentenceRaw) || raws.join(' ');
    context.sentenceEnd = isSentenceBoundaryToken(context.nextRaw) || ((start + len) >= raws.length);
    return tryStoryParts(parts, context);
  }
  function tryStoryParts(parts, ctx) {
    if (!parts.length) return null;
    const last = parts[parts.length - 1];

    if (parts.length === 1) return lookupFaWord(last, ctx || {});

    const verb = faVerbLemma(last, ctx);
    if (!verb) return null;

    // Sondaki fiilden önceki önek zinciri: نمی می کنم -> prefix=[می], noun=[نم]
    let p = parts.length - 2;
    while (p >= 0 && isStoryVerbPrefix(parts[p])) p--;
    const prefixParts = parts.slice(p + 1, parts.length - 1);
    const nounParts = parts.slice(0, p + 1);

    // Gelecek zaman: خواهم کرد / خواهند کرد
    if (!prefixParts.length && nounParts.length === 1 && isStoryFutureAux(nounParts[0])) {
      const hit = lookupVerbGroup([nounParts[0], last], ctx);
      if (hit) return Object.assign({}, hit, { future: true });
    }

    // Yalnızca önek + fiil: می رود / نمی کنم / بکن
    if (!nounParts.length && prefixParts.length) {
      const hit = lookupVerbGroup(parts, ctx);
      if (hit) return hit;
    }

    // İsim + çekimli yardımcı fiil: حرف زد / پیدا کردم / خسته شدیم
    if (nounParts.length) {
      const noun = nounParts.join(' ');
      // شو/شوی belirsizliği bileşik fiilde netleşir: خسته شدن veya شستن.
      const infCandidates = [verb.infinitive];
      if (verb.infinitive === 'شستن') infCandidates.push('شدن');
      if (verb.infinitive === 'شدن') infCandidates.push('شستن');
      for (let ci = 0; ci < infCandidates.length; ci++) {
        const compound = lookupCompoundInfinitive(noun, infCandidates[ci]);
        if (compound) {
          return Object.assign({}, compound, {
            inflected: true, compound: true, noun: noun,
            lemma: infCandidates[ci], form: parts.join(' '), tense: verb.tense,
          });
        }
      }
      // Tam grup çekimli halde sözlükte varsa (ör. bileşik fiil çekimi) onu kullan.
      const groupHit = lookupFaCore(parts.join(' '));
      if (groupHit && groupHit.entry) {
        let chosenInf = verb.infinitive;
        const entryInf = normFa(groupHit.entry.fa || '');
        if (verb.infinitive === 'شستن' && /شدن$/.test(entryInf)) chosenInf = 'شدن';
        if (verb.infinitive === 'شدن' && /شستن$/.test(entryInf)) chosenInf = 'شستن';
        return Object.assign({}, groupHit, {
          inflected: true, compound: true, noun: noun,
          lemma: chosenInf, form: parts.join(' '),
        });
      }
    }
    return null;
  }
  function storyTokensAdjacent(wordEls, a, b) {
    if (Math.abs(a - b) !== 1) return false;
    const hi = Math.max(a, b);
    const gap = wordEls[hi] ? wordEls[hi].dataset.gap : '';
    if (gap == null) return true;
    return /^[\s\u200C]*$/.test(gap);
  }

  function storySuffixMarker(raw) {
    const n = normFa(stripFaPunctuation(raw));
    if (STORY_PLURAL_SUFFIXES.has(n)) return n;
    if (STORY_PRONOUN_SUFFIXES.has(n)) return n;
    return '';
  }

  // İyelik/kişi zamiri eklerinin şahıs karşılıkları. Sonu ه ile biten kelimelerde
  // kaynaştırma elifiyle gelen uzun formlar (ام/ات/اش/امان/اتان/اشان) ile ünsüz
  // sonrası doğrudan gelen kısa formlar (م/ت/ش/مان/تان/شان) aynı şahsa bağlanır.
  const POSSESSIVE_SUFFIX_INFO = {
    'م': { person: '1. Tekil', owner: 'Benim' },
    'ام': { person: '1. Tekil', owner: 'Benim' },
    'ت': { person: '2. Tekil', owner: 'Senin' },
    'ات': { person: '2. Tekil', owner: 'Senin' },
    'ش': { person: '3. Tekil', owner: 'Onun' },
    'اش': { person: '3. Tekil', owner: 'Onun' },
    'مان': { person: '1. Çoğul', owner: 'Bizim' },
    'امان': { person: '1. Çoğul', owner: 'Bizim' },
    'تان': { person: '2. Çoğul', owner: 'Sizin' },
    'اتان': { person: '2. Çoğul', owner: 'Sizin' },
    'شان': { person: '3. Çoğul', owner: 'Onların' },
    'اشان': { person: '3. Çoğul', owner: 'Onların' },
  };

  function storyRootLabel(base, baseTr) {
    const b = String(base || '').replace(/[\s\u200C]+$/, '');
    const tr = String(baseTr || '').split(';')[0].trim();
    return 'Kök: ' + b + (tr ? ' (' + tr + ')' : '');
  }

  // Türkçe çoğul karşılığı: son sesli harfe göre -lar / -ler.
  function trPluralize(word) {
    const w = String(word || '').trim();
    if (!w) return '';
    const vowels = w.toLowerCase().match(/[aeıioöuüâîû]/g) || [];
    const last = vowels.length ? vowels[vowels.length - 1] : 'e';
    return w + ('aıouâû'.indexOf(last) >= 0 ? 'lar' : 'ler');
  }

  // Türkçe dörtlü ünlü uyumu: son ünlüye göre ı / i / u / ü.
  function trVowel4(word) {
    const vowels = String(word || '').toLowerCase().match(/[aeıioöuüâîû]/g) || [];
    const last = vowels.length ? vowels[vowels.length - 1] : 'e';
    if (last === 'a' || last === 'ı' || last === 'â') return 'ı';
    if (last === 'e' || last === 'i' || last === 'î') return 'i';
    if (last === 'o' || last === 'u' || last === 'û') return 'u';
    return 'ü';
  }

  // Anlamın ilk karşılığını çoğullaştır: "kuş" -> "kuşlar", "arkadaş; dost" -> "arkadaşlar".
  // Çok kelimeli karşılıklarda Türkçe iyelik/çoğul kuralı karmaşıklaştığı için
  // (örn. "üniversite öğrencisi") yanlış üretmek yerine yalnızca ek gösterilir.
  function storyPluralMeaning(baseTr) {
    const first = String(baseTr || '').split(';')[0].split(',')[0].trim();
    if (!first || /\s/.test(first)) return '';
    return trPluralize(first);
  }

  // Çoğul + iyelik birlikteyken Türkçe karşılık: "kitap" -> "kitaplarım" (Benim).
  // Yalnızca tek kelimelik ilk karşılıkta üretilir; çok kelimeli anlamlarda boş döner.
  function trPossessedMeaning(baseTr, info) {
    if (!info) return '';
    const first = String(baseTr || '').split(';')[0].split(',')[0].trim();
    if (!first || /\s/.test(first)) return '';
    const plural = trPluralize(first);
    const h = trVowel4(plural);
    let poss = '';
    if (info.person === '1. Tekil') poss = plural + h + 'm';
    else if (info.person === '2. Tekil') poss = plural + h + 'n';
    else if (info.person === '3. Tekil' || info.person === '3. Çoğul') poss = plural + h;
    else if (info.person === '1. Çoğul') poss = plural + h + 'm' + h + 'z';
    else if (info.person === '2. Çoğul') poss = plural + h + 'n' + h + 'z';
    if (!poss) return '';
    return info.owner + ' ' + poss;
  }

  // Belirsizlik eki (yâ-yi nekire) rozeti: "-ی" hem "bir ..." hem de bağlama
  // göre nisbet sıfatı ("-sal / -î") okuması verebilir.
  const STORY_INDEF_NOTE = 'Belirsizlik Eki (-ی / Yâ-yi Nekire): "Bir ..." anlamı katar (bağlama göre aidiyet sıfatı "-sal / -î" de olabilir)';

  function storyIndefLayer(chain) {
    return (chain || []).find(function (c) { return c && c.kind === 'indef'; }) || null;
  }

  function storyFirstMeaning(baseTr) {
    return String(baseTr || '').split(';')[0].split(',')[0].trim();
  }

  // Kök anlamından belirsizlik karşılığı: "kitap" -> "Bir kitap".
  function storyIndefiniteMeaning(baseTr) {
    const first = storyFirstMeaning(baseTr);
    return first ? 'Bir ' + first : '';
  }

  // "یک کتابی": kelimenin hemen önündeki یک pekiştirilmiş belirsizlik yapısıdır.
  function storyYekBefore(wordEls, indices) {
    const first = indices && indices.length ? indices[0] : -1;
    if (first <= 0 || !storyTokensAdjacent(wordEls, first - 1, first)) return false;
    const prev = wordEls[first - 1];
    const raw = prev ? (prev.dataset.raw || prev.textContent) : '';
    return normFa(stripFaPunctuation(raw)) === 'یک';
  }

  function storySuffixNote(suffix, base, baseTr, chain) {
    if (!suffix) return '';
    const b = String(base || '').replace(/[\s\u200C]+$/, '');
    const root = storyRootLabel(base, baseTr);
    const s = normFa(suffix);
    const layers = (chain || []).filter(function (c) { return c && c.suf; });
    const pluralLayer = layers.find(function (c) { return c.kind === 'plural'; });
    const indefLayer = layers.find(function (c) { return c.kind === 'indef'; });
    const possLayer = layers.find(function (c) { return c.kind === 'poss'; });
    // Belirsizlik eki: kök anlamı "Bir ..." olarak verilir; iyelik varsa eklenir.
    if (indefLayer && !pluralLayer) {
      const p = possLayer ? POSSESSIVE_SUFFIX_INFO[possLayer.suf] : null;
      return STORY_INDEF_NOTE
        + (p ? ' • ' + p.person + ' İyelik (-' + possLayer.suf + '): ' + p.owner : '');
    }
    // Çoğul + iyelik zinciri: her iki eki ve Türkçe karşılığını birlikte göster.
    if (pluralLayer && possLayer) {
      const p = POSSESSIVE_SUFFIX_INFO[possLayer.suf];
      if (p) {
        // های = çoğul ها + izafe ی; rozette çoğul eki olarak -ها gösterilir.
        const pluralLabel = pluralLayer.suf === 'های' ? 'ها' : pluralLayer.suf;
        const meaning = trPossessedMeaning(baseTr, p);
        return root + ' • Çoğul (-' + pluralLabel + ') + ' + p.person + ' İyelik (-' + possLayer.suf + ')'
          + (meaning ? ': ' + meaning : '');
      }
    }
    const info = POSSESSIVE_SUFFIX_INFO[s];
    if (info) {
      return root + ' • ' + info.person + ' İyelik Eki (-' + suffix + '): ' + info.owner;
    }
    // Çoğul + iyelik birlikte: هایم / هایت / هایش
    const pluralPoss = /^های(م|ت|ش)$/.exec(s);
    if (pluralPoss && POSSESSIVE_SUFFIX_INFO[pluralPoss[1]]) {
      const p = POSSESSIVE_SUFFIX_INFO[pluralPoss[1]];
      return root + ' • Çoğul + ' + p.person + ' İyelik Eki (-' + suffix + '): ' + p.owner;
    }
    if (s === 'های') return root + ' • Çoğul/izafe eki (-های)';
    if (s === 'ها') return root + ' • Çoğul eki (-ها)';
    // Farsça çoğul ekleri: -ان ve kaynaştırma varyantları (-یان/-گان/-انی).
    if (s === 'ان' || s === 'یان' || s === 'گان' || s === 'انی') {
      const plural = storyPluralMeaning(baseTr);
      return root + ' • Çoğul Eki (-' + s + ')' + (plural ? ': ' + plural : '');
    }
    if (s === 'ی') return STORY_INDEF_NOTE;
    return 'Ekli form · ' + b + ' (-' + suffix + ')';
  }

  function makeSeparateSuffixHit(baseRaw, suffix, indices) {
    const base = stripFaPunctuation(baseRaw);
    if (!base) return null;
    const hit = lookupFaWord(base);
    if (!hit) return null;
    return {
      hit: Object.assign({}, hit, {
        suffix: suffix, suffixChain: null, base: base, form: base + ' ' + suffix, separateSuffix: true,
      }),
      indices: indices,
    };
  }

  function tryStorySuffixGroup(wordEls, raws, idx) {
    const n = raws.length;
    const curMarker = idx > 0 && storyTokensAdjacent(wordEls, idx - 1, idx) ? storySuffixMarker(raws[idx]) : '';
    if (curMarker) {
      const group = makeSeparateSuffixHit(raws[idx - 1], curMarker, [idx - 1, idx]);
      if (group) return group;
    }
    const nextMarker = (idx + 1 < n && storyTokensAdjacent(wordEls, idx, idx + 1)) ? storySuffixMarker(raws[idx + 1]) : '';
    if (nextMarker) {
      const group = makeSeparateSuffixHit(raws[idx], nextMarker, [idx, idx + 1]);
      if (group) return group;
    }
    return null;
  }

  function storyTokenNorm(raw) {
    return normFa(stripFaPunctuation(raw)).replace(/\u200C/g, '');
  }

  // Cümle sınırı yalnızca gerçek noktalamadır; "و" gibi bağlaçlar sınır sayılmaz
  // (نه ... و نه yapısının ikinci parçası aynı cümlede kalmalı).
  function storyHardSentenceBoundary(gap) {
    return /[.!?؟؛…۔]/.test(String(gap || ''));
  }

  function storyCollectSentenceTokens(wordEls, idx) {
    let start = 0;
    let end = wordEls.length - 1;
    for (let i = idx - 1; i >= 0; i--) {
      const nextEl = wordEls[i + 1];
      if (nextEl && storyHardSentenceBoundary(nextEl.dataset.gap)) { start = i + 1; break; }
    }
    for (let j = idx; j < wordEls.length - 1; j++) {
      const nextEl = wordEls[j + 1];
      if (nextEl && storyHardSentenceBoundary(nextEl.dataset.gap)) { end = j; break; }
    }
    const out = [];
    for (let i = start; i <= end; i++) {
      const raw = (wordEls[i] && (wordEls[i].dataset.raw || wordEls[i].textContent)) || '';
      const norm = storyTokenNorm(raw);
      if (norm) out.push({ i: i, raw: raw, norm: norm });
    }
    return out;
  }

  const CORRELATIVE_NOTE = 'Dilbilgisi Yapısı: Eşli Bağلاچ (حرف ربط جفتی)';

  function makeCorrelativeHit(pairKey, display, meaning) {
    return {
      entry: { id: 'corr::' + pairKey, fa: display, tr: meaning, pron: '' },
      phrase: true,
      correlative: true,
      noFav: true,
      grammarNote: CORRELATIVE_NOTE,
      form: display,
    };
  }

  // Aynı cümle içinde eşli bağlaç çifti aranır. Eşleşme yoksa normal sözlük
  // çözümlemesine düşülür; eşleşme varsa tüm parçalar birlikte işaretlenir.
  function tryCorrelativePair(wordEls, idx) {
    const toks = storyCollectSentenceTokens(wordEls, idx);
    if (!toks.length) return null;
    const clicked = storyTokenNorm((wordEls[idx] && (wordEls[idx].dataset.raw || wordEls[idx].textContent)) || '');
    if (!clicked) return null;

    function nextOf(norms, afterIdx) {
      const set = new Set(norms);
      for (let i = 0; i < toks.length; i++) {
        if (toks[i].i > afterIdx && set.has(toks[i].norm)) return toks[i];
      }
      return null;
    }
    function prevOf(norms, beforeIdx) {
      const set = new Set(norms);
      for (let i = toks.length - 1; i >= 0; i--) {
        if (toks[i].i < beforeIdx && set.has(toks[i].norm)) return toks[i];
      }
      return null;
    }
    function vaBetween(a, b) {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      return nextOf(['و'], lo) && nextOf(['و'], lo).i < hi ? nextOf(['و'], lo) : null;
    }
    function pair(parts, key, display, meaning) {
      return {
        hit: makeCorrelativeHit(key, display, meaning),
        indices: parts.map(function (t) { return t.i; }).sort(function (a, b) { return a - b; }),
      };
    }

    // و, eşli bağlacın ortasındaysa çiftin bir parçası olarak tıklanabilir.
    if (clicked === 'و') {
      const va = toks.find(function (t) { return t.i === idx; });
      const prevNe = prevOf(['نه'], idx);
      const nextNe = nextOf(['نه'], idx);
      if (prevNe && nextNe) return pair([prevNe, va, nextNe],
        'ne-ne', 'نه ... و نه', 'ne ... ne de ...');
      const prevHam = prevOf(['هم'], idx);
      const nextHam = nextOf(['هم'], idx);
      if (prevHam && nextHam) return pair([prevHam, va, nextHam],
        'ham-ham', 'هم ... و هم', 'hem ... hem de ...');
      return null;
    }

    // نه ... بلکه / نه ... و نه / نه ... نه
    if (clicked === 'نه') {
      const otherNe = nextOf(['نه'], idx) || prevOf(['نه'], idx);
      if (otherNe) {
        const va = vaBetween(idx, otherNe.i);
        const parts = va ? [toks.find(function (t) { return t.i === idx; }), va, otherNe]
          : [toks.find(function (t) { return t.i === idx; }), otherNe];
        return pair(parts, 'ne-ne', va ? 'نه ... و نه' : 'نه ... نه', 'ne ... ne de ...');
      }
      const balke = nextOf(['بلکه'], idx) || prevOf(['بلکه'], idx);
      if (balke) {
        return pair([toks.find(function (t) { return t.i === idx; }), balke],
          'ne-balke', 'نه ... بلکه', '... değil, aksine (bilakis) ...');
      }
      return null;
    }
    if (clicked === 'بلکه') {
      const ne = prevOf(['نه'], idx) || nextOf(['نه'], idx);
      if (ne) return pair([ne, toks.find(function (t) { return t.i === idx; })],
        'ne-balke', 'نه ... بلکه', '... değil, aksine (bilakis) ...');
      return null;
    }

    // هم ... هم / هم ... و هم
    if (clicked === 'هم') {
      const other = nextOf(['هم'], idx) || prevOf(['هم'], idx);
      if (!other) return null;
      const va = vaBetween(idx, other.i);
      const parts = va ? [toks.find(function (t) { return t.i === idx; }), va, other]
        : [toks.find(function (t) { return t.i === idx; }), other];
      return pair(parts, 'ham-ham', va ? 'هم ... و هم' : 'هم ... هم', 'hem ... hem de ...');
    }

    // یا ... یا
    if (clicked === 'یا') {
      const other = nextOf(['یا'], idx) || prevOf(['یا'], idx);
      if (other) return pair([toks.find(function (t) { return t.i === idx; }), other],
        'ya-ya', 'یا ... یا', 'ya ... ya da ...');
      return null;
    }

    // چه ... چه
    if (clicked === 'چه') {
      const other = nextOf(['چه'], idx) || prevOf(['چه'], idx);
      if (other) return pair([toks.find(function (t) { return t.i === idx; }), other],
        'che-che', 'چه ... چه', 'ister ... ister ... / gerek ... gerekse ...');
      return null;
    }

    // اگرچه/گرچه ... اما/ولی  ve  هرچند ... ولی/اما
    if (clicked === 'اگرچه' || clicked === 'گرچه' || clicked === 'هرچند') {
      const other = nextOf(['اما', 'ولی'], idx) || prevOf(['اما', 'ولی'], idx);
      if (!other) return null;
      const isHarchand = clicked === 'هرچند';
      return pair([toks.find(function (t) { return t.i === idx; }), other],
        isHarchand ? 'harchand-vali' : 'agarche-ama',
        isHarchand ? 'هرچند ... ولی/اما' : (clicked === 'اگرچه' ? 'اگرچه ... اما/ولی' : 'گرچه ... اما/ولی'),
        isHarchand ? 'gerçi ... ama / ne kadar ... da olsa ...' : 'her ne kadar ... ise de / -mesine rağmen ...');
    }
    if (clicked === 'اما' || clicked === 'ولی') {
      const opener = prevOf(['اگرچه', 'گرچه', 'هرچند'], idx) || nextOf(['اگرچه', 'گرچه', 'هرچند'], idx);
      if (!opener) return null;
      const isHarchand = opener.norm === 'هرچند';
      return pair([opener, toks.find(function (t) { return t.i === idx; })],
        isHarchand ? 'harchand-vali' : 'agarche-ama',
        isHarchand ? 'هرچند ... ولی/اما' : (opener.norm === 'اگرچه' ? 'اگرچه ... اما/ولی' : 'گرچه ... اما/ولی'),
        isHarchand ? 'gerçi ... ama / ne kadar ... da olsa ...' : 'her ne kadar ... ise de / -mesine rağmen ...');
    }
    return null;
  }

  function resolveStoryGroup(wordEls, idx) {
    const raws = wordEls.map(function (n) { return n.dataset.raw || n.textContent; });
    const n = raws.length;
    const sentenceRaw = raws.join(' ');
    // Öncelik 1 (override) tıklama yolunda hit'e uygulanır; çözümleme sırası:
    // 2) bitişik öbek/edat, 3) eşli bağlaç, 4) fiil/ek/standart çözümleme.

    // 2) Bitişik çok kelimeli bağlaçlar ve birleşik/öbek edatlar (4->2 kelime).
    for (let len = Math.min(4, n); len >= 2; len--) {
      const first = Math.max(0, idx - len + 1);
      const last = Math.min(idx, n - len);
      for (let start = first; start <= last; start++) {
        const context = {
          sentenceRaw: sentenceRaw,
          sentenceEnd: isSentenceBoundaryToken(raws[start + len] || '') || ((start + len) >= n),
          nextRaw: raws[start + len] || '',
          prevRaw: raws[start - 1] || '',
        };
        const hit = tryStoryWindow(raws, start, len, context);
        if (hit && (hit.phrase || hit.correlative)) {
          const indices = [];
          for (let k = start; k < start + len; k++) indices.push(k);
          return { hit: hit, indices: indices };
        }
      }
    }

    // 3) Cümle içi eşli/ikili bağlaçlar.
    const corr = tryCorrelativePair(wordEls, idx);
    if (corr) return corr;

    // 4) Ayrı yazılan ek grubu, fiil mastarı ve standart sözlük/ek çözümlemesi.
    const suffixGroup = tryStorySuffixGroup(wordEls, raws, idx);
    if (suffixGroup) return suffixGroup;
    for (let len = Math.min(4, n); len >= 1; len--) {
      const first = Math.max(0, idx - len + 1);
      const last = Math.min(idx, n - len);
      for (let start = first; start <= last; start++) {
        const context = {
          sentenceRaw: sentenceRaw,
          sentenceEnd: isSentenceBoundaryToken(raws[start + len] || '') || ((start + len) >= n),
          nextRaw: raws[start + len] || '',
          prevRaw: raws[start - 1] || '',
        };
        const hit = tryStoryWindow(raws, start, len, context);
        if (hit) {
          const indices = [];
          for (let k = start; k < start + len; k++) indices.push(k);
          return { hit: hit, indices: indices };
        }
      }
    }
    return null;
  }
  // Ek soyma için hafif normalizasyon: harekeler ve ZWNJ kaldırılır, Arapça
  // ي/ك/ة varyantları Farsça biçimlerine çevrilir; آ korunur (kök olarak
  // gösterilebilsin).
  function faSuffixText(raw) {
    return String(raw || '')
      .replace(FA_MARKS, '')
      .replace(/[\u0649\u064A]/g, '\u06CC')
      .replace(/\u0643/g, '\u06A9')
      .replace(/\u0629/g, '\u0647')
      .replace(/\u200C/g, '')
      .replace(/\u0640/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Belirsizlik ekinin (yâ-yi nekire) kaynaştırmalı yüzey biçimleri. ZWNJ'siz
  // metinde: -ه‌ای (های) -> -ای (خانه‌ای -> خانه),
  // -یی -> -یی (دانشجویی -> دانشجو, yalnız ا/و sonrası kaynaştırma).
  // DİKKAT: ـه‌ی / هی (tek ی) belirsizlik DEĞİL, izafedir (kural 3); burada üretilmez.
  function faIndefiniteOptions(text) {
    const opts = [];
    if (text.endsWith('های')) opts.push({ stem: text.slice(0, -2), suf: 'ای', kind: 'indef' });
    if (text.endsWith('یی') && /[او]$/.test(text.slice(0, -2))) {
      opts.push({ stem: text.slice(0, -2), suf: 'یی', kind: 'indef' });
    }
    return opts;
  }

  // Kural 3: Kesin izafe biçimleri.
  //  - ـه‌ی / هی  (he + yeh)  -> izafe, kök = -ه
  //  - ۀ          (heh with yeh above, U+06C0) -> izafe, kök = -ه
  //  - ا/و + tek ی (یی değil) -> izafe, kök = ی çıkarılmış hali
  function faIzafeOptions(text) {
    const opts = [];
    if (text.endsWith('هی')) {
      opts.push({ stem: text.slice(0, -1), suf: 'ی', kind: 'izafe', note: 'İzafe Bağlantısı (-ye): Tamlama eki' });
    }
    if (text.endsWith('\u06C0')) {
      opts.push({ stem: text.slice(0, -1) + 'ه', suf: 'ۀ', kind: 'izafe', note: 'İzafe Bağlantısı (-ye): Tamlama eki' });
    }
    // ا/و + tek ی => izafe (ama ا/و + یی => belirsizliktir)
    if (text.length > 2 && text.endsWith('ی') && !text.endsWith('یی') && /[او]$/.test(text.slice(-2, -1))) {
      opts.push({ stem: text.slice(0, -1), suf: 'ی', kind: 'izafe', note: 'İzafe Bağlantısı (-ye): Tamlama eki' });
    }
    return opts;
  }

  // Zincirleme ek soyma (en dıştan köke doğru):
  //   Aşama 1: iyelik/kişi zamiri eki (م/ت/ش/مان/تان/شان ve kaynaştırmalı varyantları),
  //   Aşama 2: çoğul/izafe eki (ها/های/ان/یان/گان ...) veya belirsizlik eki (-ی),
  //   Aşama 3: kalan kökün sözlükte aranması.
  // Her ara gövde de sözlükte kontrol edilir; en az katmanlı geçerli çözümleme
  // tercih edilir (yanlış aşırı soymayı önler).
  // Zincirleme ek soyma (en dıştan köke doğru):
  //   Aşama 1: iyelik/kişi zamiri eki (م/ت/ش/مان/تان/شان ve kaynaştırmalı varyantları),
  //   Aşama 2: çoğul eki (ها/ان/یان/گان ...) veya belirsizlik eki (-ی),
  //   Aşama 3: kalan kökün sözlükte aranması.
  // Her ara gövde de sözlükte kontrol edilir.
  // NOT (Kural 1): Doğrudan sözlük kaydı olsa bile çözümleme durdurulmaz;
  // adaylar toplanır ve bağlama göre sıralanır.
  function faSuffixChain(text) {
    const src = String(text || '');
    if (!src) return null;
    const direct = lookupFaCore(src);
    const candidates = [];
    function consider(stem, chain, meta) {
      if (normFa(stem).length < 2) return;
      const hit = lookupFaCore(stem);
      if (!hit || !hit.entry) return;
      const m = meta || {};
      candidates.push({ hit: hit, stem: stem, chain: chain, izafe: !!m.izafe, note: m.note || '' });
    }
    const possOpts = [{ suf: '', kind: '' }].concat(FA_POSSESSIVE_SUFFIXES.map(function (s) {
      return { suf: s, kind: 'poss' };
    }));
    possOpts.forEach(function (p) {
      if (p.suf && (!src.endsWith(p.suf) || src.length <= p.suf.length + 1)) return;
      const afterPoss = p.suf ? src.slice(0, -p.suf.length) : src;
      // Aşama 1 ara kontrolü: iyelik eki tek başına da geçerli olabilir.
      if (p.suf) consider(afterPoss, [{ suf: p.suf, kind: 'poss' }]);
      // Aşama 2: kalan gövdenin sonundaki çoğul veya belirsizlik eki.
      FA_PLURAL_SUFFIXES.forEach(function (pl) {
        if (!afterPoss.endsWith(pl)) return;
        let stem = afterPoss.slice(0, -pl.length);
        const fix = FA_SUFFIX_STEM_FIX[pl];
        if (fix) stem = fix(stem);
        const chain = [{ suf: pl, kind: faSuffixKind(pl) }];
        if (p.suf) chain.push({ suf: p.suf, kind: 'poss' });
        consider(stem, chain);
      });
      // Aşama 2b: belirsizlik ekinin kaynaştırmalı varyantları (-ای / -یی).
      faIndefiniteOptions(afterPoss).forEach(function (opt) {
        const chain = [{ suf: opt.suf, kind: opt.kind || 'indef' }];
        if (p.suf) chain.push({ suf: p.suf, kind: 'poss' });
        consider(opt.stem, chain);
      });
    });

    // Kural 3: Kesin izafe biçimleri (هی/ۀ ve ا/و+ی). Bunlar belirsizlik değildir.
    const definitiveIzafe = faIzafeOptions(src);
    definitiveIzafe.forEach(function (opt) {
      consider(opt.stem, [{ suf: opt.suf, kind: 'izafe' }], { izafe: true, note: opt.note });
    });
    possOpts.forEach(function (p) {
      if (!p.suf) return;
      if (!src.endsWith(p.suf) || src.length <= p.suf.length + 2) return;
      const afterPoss = src.slice(0, -p.suf.length);
      faIzafeOptions(afterPoss).forEach(function (opt) {
        consider(opt.stem, [{ suf: opt.suf, kind: 'izafe' }, { suf: p.suf, kind: 'poss' }], { izafe: true, note: opt.note });
      });
    });

    // Kesin izafe yüzeyi varsa (هی / ۀ / ا+ی / و+ی) aynı yüzeyden üretilen düz
    // belirsizlik (-ی) adayını ele. Bu, kural 3'ü "kesin" yapar.
    let filtered = candidates;
    if (definitiveIzafe.length) {
      filtered = candidates.filter(function (c) {
        const hasIndefOnlyY = c.chain && c.chain.length === 1 && c.chain[0].kind === 'indef' && (c.chain[0].suf === 'ی');
        return !hasIndefOnlyY;
      });
      // Güvenlik: filtre her şeyi silerse orijinali koru.
      if (!filtered.length) filtered = candidates;
    }

    if (!filtered.length) return null;
    function chainLen(x) {
      return x.chain.reduce(function (t, c) { return t + c.suf.length; }, 0);
    }
    function kindRank(x) {
      if (x.chain.some(function (c) { return c.kind === 'izafe'; })) return 3;
      if (x.chain.some(function (c) { return c.kind === 'indef'; })) return 0;
      if (x.chain.some(function (c) { return c.kind === 'plural'; })) return 1;
      return 2;
    }
    filtered.sort(function (a, b) {
      if (a.chain.length !== b.chain.length) return a.chain.length - b.chain.length;
      if (kindRank(a) !== kindRank(b)) return kindRank(a) - kindRank(b);
      return chainLen(b) - chainLen(a);
    });
    const best = filtered[0];
    best.all = filtered;
    best.direct = direct;
    return best;
  }
  function faHitKey(hit) {
    if (!hit) return '';
    const e = hit.entry || {};
    const kind = hit.izafe ? 'izafe' : (hit.suffix ? ('suf:' + (hit.suffixChain || []).map(function(c){return c.kind;}).join('+')) : (hit.inflected ? 'infl' : 'direct'));
    return kind + '|' + (e.id || '') + '|' + normFa(e.fa || '') + '|' + (hit.lemma || '');
  }

  function mergeAltHits(list) {
    const out = [];
    const seen = new Set();
    (list || []).forEach(function (h) {
      if (!h || !h.entry) return;
      const k = faHitKey(h);
      if (seen.has(k)) return;
      seen.add(k);
      out.push(h);
    });
    return out;
  }

  function isSentenceBoundaryToken(raw) {
    const t = String(raw || '').trim();
    if (!t) return false;
    return /[.!?؟،؛»\)\]]$/.test(t) || /^(و|اما|ولی|که|تا)$/.test(normFa(stripFaPunctuation(t)));
  }

  function isNextAdjToken(raw) {
    const clean = stripFaPunctuation(raw);
    const hit = lookupFaCore(clean);
    if (!hit || !hit.entry) return false;
    const pos = normTr(hit.entry.pos || '');
    return pos.indexOf('sifat') >= 0 || pos.indexOf('sıfat') >= 0 || pos.indexOf('adj') >= 0;
  }

  function lookupFaWord(raw, ctx) {
    const text = stripFaPunctuation(raw);
    const context = ctx || {};
    const direct = lookupFaCore(text);
    // Çok kelimeli bağlaç: tamamı tek aramada çözülür.
    const phrase = storyPhraseByText(text);
    if (phrase) return storyPhraseHit(phrase, text);

    // Aday 2 için önce mastar çözümlenir; çekim formu indeksi yanlış mastara
    // işaret ediyorsa (örn. شویم -> شدن yerine شستن) düzeltilmiş mastar esas alınır.
    const lemma = faVerbLemma(text, context);

    // Aday 1: doğrudan sözlük kaydı (isim/sıfat/fiil/çekimli form dahil)
    const directCandidates = [];
    if (direct && direct.entry) {
      let directHit = direct;
      if (lemma && direct.inflected && isVerb(direct.entry)
          && normFa(direct.entry.fa) !== normFa(lemma.infinitive)) {
        const corrected = lookupFaCore(lemma.infinitive);
        if (corrected && corrected.entry) {
          directHit = Object.assign({}, corrected, {
            inflected: true, lemma: corrected.entry.fa || lemma.infinitive,
            tense: lemma.tense, form: text, source: 'verb',
          });
        }
      }
      directCandidates.push(Object.assign({}, directHit, {
        lemma: directHit.inflected ? (directHit.entry.fa || '') : '',
        source: directHit.inflected ? 'infl-index' : 'direct',
      }));
    }

    // Aday 2: fiil çekim / mastar çözümlemesi
    const verbCandidates = [];
    if (lemma) {
      const infHit = lookupFaCore(lemma.infinitive);
      if (infHit && infHit.entry) {
        verbCandidates.push(Object.assign({}, infHit, {
          inflected: true,
          lemma: infHit.entry.fa || lemma.infinitive,
          tense: lemma.tense,
          form: text,
          source: 'verb',
        }));
      } else {
        verbCandidates.push(Object.assign(lemmaOnlyHit(lemma, text), { source: 'verb' }));
      }
    }

    // Aday 3: izafe / belirsizlik / ek çözümlemesi
    const chain = faSuffixChain(faSuffixText(text));
    const suffixCandidates = [];
    if (chain) {
      const chainList = (chain.all || [chain]).filter(function (c) { return c && c.hit && c.hit.entry; });
      chainList.forEach(function (c) {
        suffixCandidates.push(Object.assign({}, c.hit, {
          suffix: c.chain.map(function (x) { return x.suf; }).join(''),
          suffixChain: c.chain,
          base: c.stem,
          form: text,
          izafe: !!c.izafe,
          izafeNote: c.note || '',
          source: c.izafe ? 'izafe' : 'suffix',
        }));
      });
    }

    const all = mergeAltHits([].concat(directCandidates, verbCandidates, suffixCandidates));
    if (!all.length) return null;

    function scoreHit(hit) {
      let score = 0;
      const entry = hit.entry || {};
      const isVerbEntry = isVerb(entry);
      const isInflectedVerb = !!hit.inflected && (!!hit.lemma || hit.tense || hit.source === 'verb' || hit.source === 'infl-index');
      const hasIndef = !!storyIndefLayer(hit.suffixChain);
      const hasIzafe = !!hit.izafe || (hit.suffixChain || []).some(function (c) { return c && c.kind === 'izafe'; });
      const directDict = !!(direct && direct.entry && !direct.inflected && entry.id === direct.entry.id && !hit.suffix && !hit.inflected);
      const nextRaw = context.nextRaw || '';
      const atSentenceEnd = !!context.sentenceEnd;

      // Kural 2: cümle/yan cümle sonu -> fiil öncelikli.
      if (atSentenceEnd && isInflectedVerb) score += 120;
      if (atSentenceEnd && isVerbEntry && !hit.suffix) score += 60;

      // Kural 4: homograph (hem sözlükte tam kayıt hem -ی ekiyle çözümlenmiş)
      const hasDirectNounLike = direct && direct.entry && !isVerb(direct.entry);
      if (hasIndef && hasDirectNounLike) {
        if (nextRaw && isNextAdjToken(nextRaw)) score += 110; // "جوانی کنجکاو" => Bir genç
        else if (!atSentenceEnd) score += 40;
      }

      // Kural 3: izafe kesinse onu düzgün göster (ama anlamı ezmesin)
      if (hasIzafe) score += 35;

      // Cümle içi isim/fiil çakışması: isim önce
      if (!atSentenceEnd && !hasIndef && directDict && !isVerbEntry) score += 30;
      if (!atSentenceEnd && isInflectedVerb && direct && direct.entry && !isVerb(direct.entry)) score -= 10;

      // Doğrudan sözlük kaydı genel güven
      if (directDict) score += 20;

      // Belirsizlik eki (kural 4, ünsüz+ی) - kök bulunduysa anlamlı
      if (hasIndef) score += 25;

      // Çekimli fiil formu indeksi doğrudan eşleştiyse
      if (direct && direct.inflected && hit.source === 'infl-index' && isVerbEntry) score += 15;

      return score;
    }

    const ranked = all.slice().sort(function (a, b) { return scoreHit(b) - scoreHit(a); });
    const primary = ranked[0];
    const alts = ranked.slice(1);
    if (alts.length) primary.alts = alts;
    return primary;
  }
  buildFaWordIndex();

  function pickRandom(arr, n, excludeIds) {
    const exclude = excludeIds || new Set();
    const src = arr.filter((e) => !exclude.has(e.id));
    const list = (src.length >= n ? src : arr.slice());
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = list[i]; list[i] = list[j]; list[j] = tmp;
    }
    return list.slice(0, Math.min(n, list.length));
  }

  function refreshFeatured(avoidCurrent) {
    const exclude = avoidCurrent ? new Set(featured.map((e) => e.id)) : null;
    featured = pickRandom(pool, 12, exclude);
  }

  // Havuzun içeriğini ucuz bir imzayla özetle: değişmediyse pahalı
  // (fiil çekimi indeksi) kurulumunu ve rastgele kelime seçimini atla.
  let poolSig = '';
  function poolSignature(list) {
    let h = 5381;
    for (let i = 0; i < list.length; i++) {
      const s = String(list[i].id || '');
      for (let j = 0; j < s.length; j++) h = ((h * 33) ^ s.charCodeAt(j)) >>> 0;
    }
    return list.length + ':' + h;
  }

  function storySignature(list) {
    let h = 5381;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      const ov = s && s.wordOverrides ? JSON.stringify(s.wordOverrides) : '';
      const k = String(s.id || '') + '|' + String(s.level || '') + '|' + String(s.titleFa || '') + '|' + String(s.titleTr || '') + '|' + String(s.fa || '') + '|' + String(s.tr || '') + '|' + String(s.pron || '') + '|' + ov;
      for (let j = 0; j < k.length; j++) h = ((h * 33) ^ k.charCodeAt(j)) >>> 0;
    }
    return list.length + ':' + h;
  }

  function refreshPool() {
    const next = buildPool();
    const sig = poolSignature(next);
    if (sig === poolSig) {
      // İçerik aynı olsa bile ana ekran listesi boş kalmamalı.
      if (!featured.length && pool.length) refreshFeatured(false);
      return; // içerik aynı: öne çıkan kelimeler ve indeks korunur
    }
    poolSig = sig;
    pool = next;
    refreshFeatured(false);
    buildFaWordIndex();
    $('#footerCount').textContent = pool.length + ' kelime';
    $('#resultInfo').textContent = pool.length + ' kelime yüklendi';
    updateFavBadge();
  }

  function refreshStories(forceRender) {
    const next = mergeStories(cloudStories, BUNDLED_STORIES);
    const sig = storySignature(next);
    const changed = sig !== storySig;
    if (changed) {
      storySig = sig;
      STORIES = next;
    }
    // Liste içeriği değişmediyse okuma ekranını yeniden kurma (açık hikaye kapanmasın).
    if (changed || forceRender) {
      // Okuma ekranındaki bir hata ana sözlük listesinin çizimini engellemesin.
      try { renderReading(); } catch (e) { console.warn('renderReading failed:', e); }
    } else if (openStoryId && !STORIES.some(function (s) { return s.id === openStoryId; })) {
      openStoryId = null;
    }
    if (cloudTab === 'stories' && cloudAuthed) renderCloudStories();
  }

  /* ============================== Arama ============================== */

  // Güçlü eşleşme: tam, baştan, kelime başı, içinde geçme, okunuş, çok kelimeli isabet.
  function scoreStrong(e, q, dir) {
    const targets = dir === 'fa-tr' ? [e.nfa] : dir === 'tr-fa' ? [e.ntr] : [e.nfa, e.ntr];
    let best = 0;
    for (const t of targets) {
      if (!t) continue;
      if (t === q) best = Math.max(best, 100);
      else if (t.startsWith(q)) best = Math.max(best, 82 - Math.min(12, t.length - q.length));
      else if (t.includes(q)) best = Math.max(best, 64);
      else if (q.length >= 4 && t.split(' ').some((w) => w.startsWith(q))) best = Math.max(best, 56);
    }
    if (e.npron && e.npron.includes(q)) best = Math.max(best, 44);
    const words = q.split(' ').filter(Boolean);
    if (words.length > 1) {
      const hay = targets.join(' ');
      const hits = words.filter((w) => hay.includes(w)).length;
      // Yalnızca sorgudaki bütün kelimeler geçiyorsa eşleşme say.
      // "alay etmek" aramasında sadece "etmek" geçen kayıtlar listeye dolmasın.
      if (hits === words.length) best = Math.max(best, 58);
    }
    // Sırası bozuk eski içe aktarımlarda Farsça kelime "tr" veya "pron" alanına
    // düşmüş olabilir; yine de bulunabilsin.
    if (!best && q.length >= 2) {
      const extra = dir === 'fa-tr' ? [e.ntr, e.npron] : dir === 'tr-fa' ? [e.nfa, e.npron] : [e.ntr, e.npron];
      if (extra.some((t) => t && (t === q || t.includes(q)))) best = 40;
    }
    return best;
  }

  // Zayıf eşleşme: yalnızca tek harf hatası, ilk iki harf aynı ve uzunluk yakın.
  // Güçlü sonuç varken hiç kullanılmaz; "açacak" araması "alacak/bacanak" getirmez.
  function scoreFuzzy(e, q, dir) {
    if (q.length < 4) return 0;
    const targets = dir === 'fa-tr' ? [e.nfa] : dir === 'tr-fa' ? [e.ntr] : [e.nfa, e.ntr];
    let best = 0;
    for (const t of targets) {
      if (!t) continue;
      for (const w of t.split(' ')) {
        if (w.length < 3) continue;
        if (w[0] !== q[0] || w[1] !== q[1]) continue;
        const gap = Math.abs(w.length - q.length);
        if (gap > 2) continue;
        if (lev(q, w) === 1) best = Math.max(best, 24 - gap * 3);
      }
    }
    return best;
  }

  // "alay etmek" gibi çok kelimeli aramalarda tek kelimeye düşerken
  // yardımcı fiilleri atlarız; yoksa "etmek" geçen her kayıt gelir.
  const TR_AUX_VERBS = new Set([
    'etmek', 'olmak', 'yapmak', 'vermek', 'almak', 'gelmek', 'gitmek', 'kalmak',
    'cikmak', 'girmek', 'bulmak', 'demek', 'gormek', 'bilmek', 'istemek',
    'gerekmek', 'baslamak', 'durmak', 'koymak', 'tutmak', 'birakmak', 'gecmek',
    'atmak', 'vurmak', 'surmek',
  ]);
  const WORD_SPLIT = /[\s,;:.!?()\[\]{}"'“”‘’\/\\|–—-]+/;

  function tokenHas(t, word) {
    if (!t || !word) return false;
    if (t === word) return true;
    return t.split(WORD_SPLIT).includes(word);
  }

  const TR_IRREG_INF = { di: 'de', yi: 'ye' };
  const TR_VOWELS = ['a', 'e', 'i', 'u'];

  function trTail(stem) {
    return trHarmony(stem, 'mak', 'mek', 'mak', 'mek');
  }

  function trStemVariants(stem) {
    const out = new Set([stem]);
    // "d" ile biten gövde aslında "t" olabilir: edecek -> etmek, gidecek -> gitmek.
    if (/d$/.test(stem)) out.add(stem.slice(0, -1) + 't');
    // Ünsüzle biten gövdeye sesli harf eklenmiş olabilir: ar(ıyor) -> ara(mak).
    if (!/[aeiou]$/.test(stem)) TR_VOWELS.forEach((v) => out.add(stem + v));
    if (TR_IRREG_INF[stem]) out.add(TR_IRREG_INF[stem]);
    return Array.from(out);
  }

  // "açacak", "açıyor", "açtı" gibi çekimli Türkçe fiilden mastar adayları üretir.
  // Adaylar sözlükteki karşılıklarla birebir eşleşirse fiil kartı bulunur.
  function trInfinitiveCandidates(raw) {
    const s = String(raw || '').trim();
    const out = new Set();
    if (s.length < 4) return out;
    const add = (stem) => {
      if (!stem || stem.length < 2) return;
      trStemVariants(stem).forEach((x) => out.add(x + trTail(x)));
    };
    // Gelecek: açacak, alacak, arayacak, edecek, gidecek.
    let m = s.match(/^(.*?)(acak|ecek)$/);
    if (m && m[1].length >= 2) {
      let stem = m[1];
      if (/[aeiou]y$/.test(stem)) stem = stem.slice(0, -1);
      add(stem);
    }
    // Gelecek 1. tekil: açacağım, edeceğim.
    m = s.match(/^(.*?)(acagim|ecegim)$/);
    if (m && m[1].length >= 2) {
      let stem = m[1];
      if (/[aeiou]y$/.test(stem)) stem = stem.slice(0, -1);
      add(stem);
    }
    // Şimdiki zaman: açıyor, arıyor, okuyor, geliyor (+ kişi ekleri).
    m = s.match(/^(.*?)(iyor|uyor)(um|sun|uz|lar|sunuz)?$/);
    if (m && m[1].length >= 2) add(m[1]);
    // Geçmiş: açtı, aldı, geldi, okudu (+ kişi ekleri).
    m = s.match(/^(.*?)(di|ti|du|tu)(m|n|k|niz|nuz|ler|lar)?$/);
    if (m && m[1].length >= 2) add(m[1]);
    // Geniş zaman yalnızca kişi eki varsa: gelirim, yaparım, okurum.
    m = s.match(/^(.*?)(ir|ur|ar|er)(im|sin|iz|siniz|ler)$/);
    if (m && m[1].length >= 2) add(m[1]);
    return out;
  }

  function trInfMatches(e, candidates) {
    if (!candidates || !candidates.size || !e.tr) return false;
    const parts = String(e.tr).split(/[;,/()]/).map(normTr).filter(Boolean);
    return parts.some((p) => candidates.has(p));
  }

  function search(raw) {
    const q = normFa(raw).trim();
    if (!q) {
      // İlk açılışta arama boşken başlangıç listesi her zaman dolu olsun.
      if (!featured.length && pool.length) refreshFeatured(false);
      return { list: featured, similar: [] };
    }
    const dir = settings.dir === 'auto' ? detectDir(raw) : settings.dir;
    const nq = dir === 'tr-fa' ? normTr(raw).trim() : q;
    const infs = dir === 'tr-fa' ? trInfinitiveCandidates(nq) : null;
    const scored = pool
      .map((e) => {
        let s = scoreStrong(e, nq, dir);
        if (s < 69 && infs && infs.size && trInfMatches(e, infs)) s = 69;
        return { e, s };
      })
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.e.fa.localeCompare(b.e.fa, 'tr'))
      .slice(0, 60)
      .map((x) => x.e);
    if (scored.length) return { list: scored, similar: [] };
    // Çok kelimeli sorguda hiçbir kayıt bütün kelimeleri içermiyorsa,
    // yardımcı fiil olmayan ilk anlamlı kelimeyle "Benzer kelimeler" göster.
    const qWords = nq.split(' ').filter((w) => w.length >= 3);
    if (qWords.length > 1) {
      const key = qWords.find((w) => !TR_AUX_VERBS.has(w)) || qWords[0];
      const near = pool
        .filter((e) => {
          const targets = dir === 'fa-tr' ? [e.nfa] : dir === 'tr-fa' ? [e.ntr] : [e.nfa, e.ntr];
          return targets.some((t) => tokenHas(t, key));
        })
        .map((e) => ({ e, s: scoreStrong(e, key, dir) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || a.e.fa.localeCompare(b.e.fa, 'tr'))
        .slice(0, 5)
        .map((x) => x.e);
      if (near.length) return { list: [], similar: near };
    }
    const similar = pool
      .map((e) => ({ e, s: scoreFuzzy(e, nq, dir) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.e.fa.localeCompare(b.e.fa, 'tr'))
      .slice(0, 5)
      .map((x) => x.e);
    return { list: [], similar };
  }

  /* ============================== Arayüz yardımcıları ============================== */

  const ICONS = {
    conj: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1.2" fill="currentColor" stroke="none"/></svg>',
    star: '<svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9L12 3Z"/></svg>',
    copy: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5Z"/></svg>',
    suggest: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-8 8H7l-4 2 1.2-4.2A8 8 0 1 1 21 12Z"/><path d="M12 8v5"/><path d="M12 16.5h.01"/></svg>',
  };

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast('Kopyalandı')).catch(() => toast('Kopyalanamadı'));
    } else {
      toast('Kopyalama bu cihazda kullanılamıyor');
    }
  }

  function addToHistory(q) {
    const text = String(q || '').trim();
    if (text.length < 2) return;
    history = [{ q: text, dir: settings.dir === 'auto' ? detectDir(text) : settings.dir, t: Date.now() }]
      .concat(history.filter((h) => normFa(h.q) !== normFa(text)))
      .slice(0, 40);
    save(KEYS.history, history);
    renderHistory();
  }

  /* ============================== Kart oluşturma ============================== */

  function card(entry) {
    const wrap = el('article', 'card');
    wrap.dataset.id = entry.id;

    const main = el('div', 'card-main');

    const line = el('div', 'word-line');
    const fa = el('span', 'word-fa', entry.fa);
    fa.setAttribute('dir', 'rtl');
    line.appendChild(fa);
    if (entry.pron) line.appendChild(el('span', 'word-pron', entry.pron));
    main.appendChild(line);
    main.appendChild(el('div', 'word-tr', entry.tr));

    const meta = el('div', 'meta');
    if (entry.pos) meta.appendChild(el('span', 'tag pos', entry.pos));
    if (entry.cat) meta.appendChild(el('span', 'tag', entry.cat));
    if (entry.custom) meta.appendChild(el('span', 'tag', 'senin eklediğin'));
    if (submittedIds.includes(entry.id)) meta.appendChild(el('span', 'cloud-wait', 'Onay bekliyor'));
    if (suggestedIds.includes(entry.id)) meta.appendChild(el('span', 'cloud-wait', 'Önerin bekliyor'));
    const actions = el('div', 'card-actions');

    if (isVerb(entry)) {
      const conjBtn = el('button', 'mini-btn');
      conjBtn.type = 'button';
      conjBtn.title = 'Fiil çekimlerini aç';
      conjBtn.setAttribute('aria-label', 'Fiil çekimlerini aç');
      conjBtn.innerHTML = ICONS.conj;
      conjBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openConj(entry);
      });
      actions.appendChild(conjBtn);
    }

    if (isAdmin && cloudAuthed) {
      const editBtn = el('button', 'mini-btn');
      editBtn.type = 'button';
      editBtn.title = entry.seed ? 'Gömülü kelimeyi düzelt' : 'Kelimeyi düzenle';
      editBtn.setAttribute('aria-label', editBtn.title);
      editBtn.innerHTML = ICONS.edit;
      editBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openWordEdit(entry);
      });
      actions.appendChild(editBtn);
    }


    const favBtn = el('button', 'mini-btn fav-btn' + (favorites.includes(entry.id) ? ' active' : ''));
    favBtn.type = 'button';
    favBtn.title = 'Favorilere ekle/çıkar';
    favBtn.innerHTML = ICONS.star;
    favBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      toggleFav(entry.id);
    });

    const copyBtn = el('button', 'mini-btn');
    copyBtn.type = 'button';
    copyBtn.title = 'Kopyala';
    copyBtn.innerHTML = ICONS.copy;
    copyBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      copyText(entry.fa + ' — ' + entry.tr);
    });

    const sent = suggestedIds.includes(entry.id);
    const suggestBtn = el('button', 'mini-btn' + (sent ? ' active' : ''));
    suggestBtn.type = 'button';
    suggestBtn.title = sent ? 'Önerin gönderildi' : 'Düzeltme öner';
    suggestBtn.setAttribute('aria-label', suggestBtn.title);
    suggestBtn.innerHTML = ICONS.suggest;
    suggestBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (sent) { toast('Bu kelime için önerin zaten gönderildi'); return; }
      openSuggestion(entry);
    });

    actions.append(favBtn, copyBtn, suggestBtn);

    const foot = el('div', 'card-foot');
    foot.append(meta, actions);
    main.appendChild(foot);

    if (settings.examples && (entry.exFa || entry.exTr)) {
      const ex = el('div', 'example');
      if (entry.exFa) {
        const x = el('div', 'ex-fa', entry.exFa);
        x.setAttribute('dir', 'rtl');
        ex.appendChild(x);
      }
      if (entry.exTr) ex.appendChild(el('div', 'ex-tr', entry.exTr));
      main.appendChild(ex);
    }

    wrap.appendChild(main);
    return wrap;
  }

  function renderResults() {
    const q = $('#searchInput').value;
    const box = $('#results');
    box.innerHTML = '';
    const res = search(q);
    const list = res.list || [];
    const similar = res.similar || [];
    const refreshBtn = $('#btnRefreshWords');
    const searching = !!q.trim();
    if (refreshBtn) refreshBtn.hidden = searching;
    if (!list.length && !similar.length) {
      const empty = el('div', 'empty');
      empty.appendChild(el('div', 'big', '🔎'));
      empty.appendChild(el('div', '', 'Sonuç bulunamadı.'));
      const sub = el('div', 'small', 'Farklı bir yazım dene veya kendi kelimeni ekle.');
      sub.style.marginTop = '6px';
      empty.appendChild(sub);
      box.appendChild(empty);
      $('#resultInfo').textContent = '0 sonuç';
      return;
    }
    const frag = document.createDocumentFragment();
    if (list.length) {
      list.forEach((e) => frag.appendChild(card(e)));
      $('#resultInfo').textContent = list.length + (searching ? ' sonuç' : ' rastgele kelime');
    } else {
      frag.appendChild(el('div', 'similar-head', 'Benzer kelimeler'));
      similar.forEach((e) => frag.appendChild(card(e)));
      $('#resultInfo').textContent = similar.length + ' benzer kelime';
    }
    box.appendChild(frag);
  }

  function reviewProgress(record) {
    const wrap = el('span', 'review-progress');
    const filled = record.isLearned ? 3 : Math.max(0, Math.min(3, Number(record.streak) || 0));
    wrap.title = record.isLearned
      ? 'Öğrenildi (3/3)'
      : 'Öğrenme serisi: ' + filled + '/3' + (record.nextReviewDate ? ' · Sonraki tekrar: ' + record.nextReviewDate : '');
    for (let i = 0; i < 3; i++) {
      wrap.appendChild(el('i', i < filled ? 'on' : ''));
    }
    return wrap;
  }

  function renderFavorites() {
    const box = $('#favList');
    if (!box) return;
    box.innerHTML = '';
    const all = favoriteEntries();
    const active = activeFavoriteEntries();
    const learned = learnedFavoriteEntries();
    const due = all.filter(hasDueReview);

    const smartBtn = $('#btnSmartQuiz');
    if (smartBtn) {
      smartBtn.textContent = due.length
        ? 'Akıllı Tekrar Quizi (' + due.length + ')'
        : 'Tüm Favorilerle Pratik Yap';
      smartBtn.disabled = !all.length;
      smartBtn.title = !all.length
        ? 'Önce favorilere kelime ekle'
        : (due.length ? 'Tekrar zamanı gelen ' + due.length + ' kelimeyle çalış' : 'Tüm favori kelimelerinle pratik yap');
    }
    const generalBtn = $('#btnGeneralQuiz');
    if (generalBtn) {
      generalBtn.disabled = pool.length < 4;
      generalBtn.title = pool.length < 4 ? 'Genel sözlük quizzesi için en az 4 kelime gerekli' : 'Ana sözlükten rastgele 10 soru';
    }

    const dueCount = $('#favDueCount');
    const learnedCount = $('#favLearnedCount');
    if (dueCount) dueCount.textContent = String(active.length);
    if (learnedCount) learnedCount.textContent = String(learned.length);
    $$('#favFilters .chip').forEach(function (b) {
      const on = (b.dataset.favFilter || 'due') === favFilter;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    updateFavBadge();

    if (!all.length) {
      const e = el('div', 'empty');
      e.appendChild(el('div', 'big', '☆'));
      e.appendChild(el('div', '', 'Henüz favori yok'));
      e.appendChild(el('div', 'small', 'Kelime kartındaki yıldıza dokun.'));
      box.appendChild(e);
      return;
    }

    const list = favFilter === 'learned' ? learned : active;
    if (!list.length) {
      const e = el('div', 'empty');
      e.appendChild(el('div', 'big', favFilter === 'learned' ? '✓' : '☆'));
      e.appendChild(el('div', '', favFilter === 'learned' ? 'Henüz öğrenilen kelime yok' : 'Tekrar edilecek kelime yok'));
      e.appendChild(el('div', 'small', favFilter === 'learned' ? '3 doğru cevapla kelimeler buraya taşınır.' : 'Tüm favorilerin öğrenildi.'));
      box.appendChild(e);
      return;
    }

    list.slice().sort(function (a, b) {
      const ra = reviewFor(a.id);
      const rb = reviewFor(b.id);
      if (favFilter === 'learned') {
        return String(rb.nextReviewDate || '').localeCompare(String(ra.nextReviewDate || '')) ||
          String(a.tr || '').localeCompare(String(b.tr || ''), 'tr');
      }
      return String(ra.nextReviewDate || '').localeCompare(String(rb.nextReviewDate || '')) ||
        String(a.tr || '').localeCompare(String(b.tr || ''), 'tr');
    }).forEach(function (entry) {
      const node = card(entry);
      const record = reviewFor(entry.id);
      const line = node.querySelector('.word-line');
      if (line) {
        line.appendChild(reviewProgress(record));
        if (hasDueReview(entry)) line.appendChild(el('span', 'review-due', 'Tekrar zamanı'));
      }
      if (record.isLearned) {
        const restore = el('button', 'fav-restore-btn', '↺ Tekrar havuzuna al');
        restore.type = 'button';
        restore.title = 'Kelimeyi yeniden tekrar listesine al';
        restore.addEventListener('click', function () {
          record.isLearned = false;
          record.streak = 0;
          record.nextReviewDate = todayKey();
          saveFavorites();
          renderFavorites();
          toast('Kelime tekrar listesine alındı');
        });
        node.appendChild(restore);
      }
      box.appendChild(node);
    });
  }

  function renderHistory() {
    const box = $('#historyList');
    box.innerHTML = '';
    if (!history.length) {
      const e = el('div', 'empty');
      e.appendChild(el('div', 'big', '↺'));
      e.appendChild(el('div', '', 'Geçmiş boş'));
      box.appendChild(e);
      return;
    }
    history.forEach((h) => {
      const row = el('div', 'history-item');
      const q = el('div', 'q', h.q);
      if (FA_RE.test(h.q)) q.setAttribute('dir', 'rtl');
      const when = new Date(h.t);
      const time = el('time', '', when.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' }) + ' ' + when.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }));
      const go = el('button', '', '↗');
      go.type = 'button';
      go.title = 'Tekrar ara';
      go.addEventListener('click', () => {
        $('#searchInput').value = h.q;
        switchTab('search');
        renderResults();
      });
      row.append(q, time, go);
      box.appendChild(row);
    });
  }

  // Farsça kelime aralığı: noktalama (، ؛ ؟ ٬ ٫ ۔), rakamlar ve harekeler
  // bilerek dışarıda. Böylece "کتاب،" kelimesi "کتاب" + virgül olarak okunur.
  const FA_TOKEN_RE = /[\u0621-\u063A\u0641-\u064A\u066E-\u06D5\u06FA-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\u200C]+/g;

  const FA_EDGE_PUNCT_RE = /^[\s\u200C\u060C\u061B\u061F\u06D4.,;:!?'"«»‹›\[\](){}\-–—…٪\u066A-\u066D]+|[\s\u200C\u060C\u061B\u061F\u06D4.,;:!?'"«»‹›\[\](){}\-–—…٪\u066A-\u066D]+$/g;
  // Görünen metin bozulmaz; sözlük araması ve kök bulma yalnızca saf kelimeyle yapılır.
  function stripFaPunctuation(raw) {
    return String(raw || '').replace(FA_EDGE_PUNCT_RE, '').trim();
  }

  // Çok kelimeli Farsça bağlaçlar ve birleşik/öbek edatlar tek blok halinde
  // işaretlenir ve tek aramada çözülür.
  const STORY_PHRASES = [
    // --- Bağlaç öbekleri ---
    { fa: 'تا اینکه', tr: '-e kadar; ta ki; ... olana kadar', pron: 'tā inke' },
    { fa: 'در حالی که', tr: 'oysa; halbuki; -iken', pron: 'dar hāli ke' },
    { fa: 'به خاطر اینکه', tr: '...dığı için; ... yüzünden', pron: 'be xāter-e inke' },
    { fa: 'برای اینکه', tr: '...mek için; ...sı için', pron: 'barāye inke' },
    { fa: 'با وجود اینکه', tr: '...e rağmen', pron: 'bā vojud-e inke' },
    { fa: 'از آنجا که', tr: '-dığı için; mademki', pron: 'az āncā ke' },
    { fa: 'همان طور که', tr: '...dığı gibi; tıpkı', pron: 'hamān tur ke' },
    { fa: 'به محض اینکه', tr: '...er ...mez; ...dığı anda', pron: 'be mahz-e inke' },
    { fa: 'چنانچه', tr: 'eğer; şayet', pron: 'čenānče' },
    { fa: 'هر چند که', tr: 'her ne kadar ... olsa da', pron: 'har čand ke' },
    { fa: 'پیش از اینکه', tr: '...den önce', pron: 'piš az inke' },
    { fa: 'پس از اینکه', tr: '...den sonra', pron: 'pas az inke' },
    { fa: 'زیرا که', tr: 'çünkü', pron: 'zirā ke' },
    { fa: 'با این که', tr: '...e rağmen; her ne kadar', pron: 'bā in ke' },
    { fa: 'با اینکه', tr: '...e rağmen; her ne kadar', pron: 'bā inke' },
    { fa: 'به طوری که', tr: 'öyle ki; ...ecek şekilde', pron: 'be towri ke' },
    { fa: 'به گونه ای که', tr: 'öyle ki; ...ecek şekilde', pron: 'be gune-i ke' },

    // --- Birleşik / Öbek Edatlar (حروف اضافه مرکب) ---
    { fa: 'به دلیل', tr: '... nedeniyle; ... sebebiyle', pron: 'be dalil-e' },
    { fa: 'به دلیل اینکه', tr: '...dığı için; ... nedeniyle', pron: 'be dalil-e inke' },
    { fa: 'به خاطر', tr: '... yüzünden; ... için', pron: 'be xāter-e' },
    { fa: 'به علت', tr: '... sebebiyle', pron: 'be ellat-e' },
    { fa: 'به علت اینکه', tr: '...dığı için; ... sebebiyle', pron: 'be ellat-e inke' },
    { fa: 'به سبب', tr: '... dolayısıyla; ... sebebiyle', pron: 'be sabab-e' },
    { fa: 'بر اثر', tr: '... sonucunda; ... etkisiyle', pron: 'bar asar-e' },
    { fa: 'به واسطه', tr: '... aracılığıyla; ... sayesinde', pron: 'be vāsete-ye' },
    { fa: 'به واسطه ی', tr: '... aracılığıyla; ... sayesinde', pron: 'be vāsete-ye' },
    { fa: 'به واسطه‌ی', tr: '... aracılığıyla; ... sayesinde', pron: 'be vāsete-ye' },
    { fa: 'به لطف', tr: '... sayesinde', pron: 'be lotf-e' },
    { fa: 'در نتیجه', tr: '... sonucunda', pron: 'dar natije-ye' },
    { fa: 'در نتیجه ی', tr: '... sonucunda', pron: 'dar natije-ye' },
    { fa: 'در نتیجه‌ی', tr: '... sonucunda', pron: 'dar natije-ye' },
    { fa: 'به منظور', tr: '... amacıyla', pron: 'be manzur-e' },
    { fa: 'به قصد', tr: '... niyetiyle', pron: 'be qasd-e' },
    { fa: 'به هدف', tr: '... hedefiyle', pron: 'be hadaf-e' },
    { fa: 'در جهت', tr: '... doğrultusunda', pron: 'dar jahat-e' },
    { fa: 'در مورد', tr: '... hakkında', pron: 'dar mowred-e' },
    { fa: 'در کنار', tr: '... yanında', pron: 'dar kenār-e' },
    { fa: 'در مقابل', tr: '... karşısında', pron: 'dar moqābel-e' },
    { fa: 'در برابر', tr: '... karşısında', pron: 'dar barābar-e' },
    { fa: 'در میان', tr: '... arasında', pron: 'dar miyān-e' },
    { fa: 'در بین', tr: '... arasında', pron: 'dar beyn-e' },
    { fa: 'در داخل', tr: '... içinde', pron: 'dar dāxel-e' },
    { fa: 'در درون', tr: '... içinde', pron: 'dar darun-e' },
    { fa: 'در خارج', tr: '... dışında', pron: 'dar xārej-e' },
    { fa: 'در بالای', tr: '... üzerinde', pron: 'dar bālā-ye' },
    { fa: 'در زیر', tr: '... altında', pron: 'dar zir-e' },
    { fa: 'در اطراف', tr: '... etrafında', pron: 'dar atrāf-e' },
    { fa: 'به سوی', tr: '... doğru; ... yönüne', pron: 'be su-ye' },
    { fa: 'به طرف', tr: '... doğru; ... yönüne', pron: 'be taraf-e' },
    { fa: 'به سمت', tr: '... doğru; ... yönüne', pron: 'be samt-e' },
    { fa: 'در طول', tr: '... boyunca', pron: 'dar tul-e' },
    { fa: 'در مدت', tr: '... boyunca; ... süresince', pron: 'dar moddat-e' },
    { fa: 'در حین', tr: '... sırasında; ... esnasında', pron: 'dar heyn-e' },
    { fa: 'در هنگام', tr: '... sırasında; ... esnasında', pron: 'dar hengām-e' },
    { fa: 'در زمان', tr: '... sırasında; ... zamanında', pron: 'dar zamān-e' },
    { fa: 'پیش از', tr: '... önce', pron: 'piš az' },
    { fa: 'قبل از', tr: '... önce', pron: 'qabl az' },
    { fa: 'پس از', tr: '... sonra', pron: 'pas az' },
    { fa: 'بعد از', tr: '... sonra', pron: "ba'd az" },
    { fa: 'تا قبل از', tr: '... öncesine kadar', pron: 'tā qabl az' },
    { fa: 'با وجود', tr: '... rağmen', pron: 'bā vojud-e' },
    { fa: 'برخلاف', tr: '... aksine', pron: 'bar xelāf-e' },
    { fa: 'به جای', tr: '... yerine', pron: 'be jā-ye' },
    { fa: 'بر اساس', tr: '... göre; ... dayanarak', pron: 'bar asās-e' },
    { fa: 'نسبت به', tr: '... göre; ... karşı', pron: 'nesbat be' },
    { fa: 'به جز', tr: '... hariç; ... dışında', pron: 'be joz' },
    { fa: 'به غیر از', tr: '... hariç; ... dışında', pron: 'be qeyr az' },
  ].map(function (p) { return Object.assign({}, p, { key: faPhraseKey(p.fa) }); });
  const STORY_PHRASE_BY_KEY = new Map(STORY_PHRASES.map(function (p) { return [p.key, p]; }));

  function storyPhraseByText(text) {
    const key = faPhraseKey(stripFaPunctuation(text));
    return key ? (STORY_PHRASE_BY_KEY.get(key) || null) : null;
  }

  function storyPhraseHit(phrase, form) {
    const dict = lookupFaCore(phrase.fa);
    if (dict && dict.entry) {
      return Object.assign({}, dict, { phrase: true, form: form || phrase.fa });
    }
    // Sözlükte yoksa bağlacın tam karşılığını yine de göster; favoriye ekleme kapalı.
    return {
      entry: { id: 'phr::' + phrase.key, fa: phrase.fa, tr: phrase.tr, pron: phrase.pron || '' },
      phrase: true, noFav: true, form: form || phrase.fa,
    };
  }

  let storyPopover = null;
  let storyPopoverEntryId = null;

  function closeStoryPopover() {
    if (storyPopover) { storyPopover.remove(); storyPopover = null; }
    const sheet = $('#storyWordSheet');
    if (sheet && !sheet.hidden) closeSheet('storyWordSheet');
    storyPopoverEntryId = null;
    $$('.story-token.active').forEach(function (n) { n.classList.remove('active'); });
  }

  function openMissingWordPrompt(fa) {
    const raw = String(fa || '').trim();
    if (!raw) return;
    closeStoryPopover();
    // Mevcut önerme/ekleme formuna yönlendir (kullanıcı düzenleyip gönderebilir)
    resetAddSheet();
    const intro = $('#addSheetIntro');
    if (intro) intro.innerHTML = 'Bu kelime yerel sözlükte bulunamadı. İsterseniz aşağıdan hızlıca öneri/ekleme formunu doldurabilirsiniz.';
    $('#addSheet .sheet-head h2').textContent = 'Kelime öner / ekle';
    $('#newFa').value = raw;
    $('#addOneMsg').textContent = 'Kelime sözlükte yok: "' + raw + '"';
    openSheet('addSheet');
    setTimeout(() => { const tr = $('#newTr'); if (tr) tr.focus(); }, 60);
  }

  function storyGroupKey(hit, indices) {
    const id = (hit && hit.entry && hit.entry.id) || '';
    return indices.join(',') + '::' + id;
  }

  function onStoryTokenClick(wordEls, idx, storyId) {
    const raws = wordEls.map(function (n) { return n.dataset.raw || n.textContent; });
    const resolved = resolveStoryGroup(wordEls, idx);
    const hit = resolved ? resolved.hit : null;
    const indices = resolved ? resolved.indices : [idx];
    const tokenIndex = (wordEls[idx] && wordEls[idx].dataset && wordEls[idx].dataset.tokenIndex) || '';
    const override = storyOverrideFor(storyId, tokenIndex);
    const keyHit = (hit && override) ? applyStoryOverrideToHit(hit, override) : hit;
    const key = keyHit ? (storyGroupKey(keyHit, indices) + '::' + tokenIndex) : ('miss::' + normFa(stripFaPunctuation(raws[idx])) + '::' + tokenIndex);
    // Aynı gruba tekrar dokunmak kartı kapatır.
    if (storyPopoverEntryId === key && wordEls[idx].classList.contains('active')) {
      closeStoryPopover();
      return;
    }
    closeStoryPopover();
    if (hit) {
      openStoryPopover(wordEls, indices, hit, raws, idx, { storyId: storyId, tokenIndex: tokenIndex });
    } else {
      const missId = 'miss::' + normFa(raws[idx]);
      openStoryPopover(wordEls, [idx], {
        missing: true, fa: raws[idx],
        entry: { id: missId, fa: raws[idx], tr: '', pron: '' },
      }, raws, idx, { storyId: storyId, tokenIndex: tokenIndex });
    }
  }
  function storyHitLabel(hit, primary) {
    if (!hit) return '';
    if (storyIsIzafeHit(hit)) return 'İzafe';
    const indef = storyIndefLayer(hit.suffixChain);
    if (indef) return "Belirsizlik (-ی) / 'Bir ...'";
    if (hit.inflected && (hit.lemma || hit.tense || hit.source === 'verb')) return 'Fiil çekimi';
    if (hit.suffix) return 'Ekli biçim';
    if (primary && hit !== primary) return 'Sözlük anlamı';
    return 'Sözlük kaydı';
  }

  function storyIsIzafeHit(hit) {
    return !!(hit && (hit.izafe || (hit.suffixChain || []).some(function (c) { return c && c.kind === 'izafe'; })));
  }

  // Otomatik çözümleyicinin ürettiği dilbilgisi/ek notları. Rozetler ve
  // anlamın altındaki notlar ayrı döner; admin formunda tek tek düzenlenir.
  function storyAutoNotes(hit, wordEls, indices, raws, clickIdx) {
    const badges = [];
    const subnotes = [];
    const empty = { badges: badges, subnotes: subnotes, all: [] };
    if (!hit) return empty;
    const entry = hit.entry || hit;
    if (!!hit.missing || !entry.tr) return empty;
    const inflected = !!hit.inflected;
    const verb = isVerb(entry);
    const indefLayer = storyIndefLayer(hit.suffixChain);
    const isIzafe = storyIsIzafeHit(hit);
    const firstMeaning = storyFirstMeaning(entry.tr);

    if (hit.correlative && hit.grammarNote) {
      badges.push(hit.grammarNote);
    }
    if (hit.compound) {
      badges.push('Birleşik fiil · mastar: ' + (entry.fa || hit.lemma));
    } else if (isIzafe) {
      const base = hit.base || stripFaPunctuation(entry.fa || '');
      badges.push('İzafe Bağlantısı (-ye): Tamlama eki · Kök: ' + base);
    } else if (hit.suffix) {
      let note = storySuffixNote(hit.suffix, hit.base, entry.tr, hit.suffixChain);
      if (indefLayer && storyYekBefore(wordEls, indices)) {
        note += ' • Pekiştirilmiş belirsizlik (یک + ...)';
      }
      badges.push(note + (hit.separateSuffix ? ' · ayrı yazım' : ''));
    } else if (inflected) {
      const lemma = hit.lemma || (entry.fa || '');
      const tense = hit.tense || '';
      const tenseLabel = tense === 'past' ? 'Geçmiş zaman gövdesi / çekimli geçmiş' : (tense === 'pres' ? 'Geniş/şimdiki zaman gövdesi' : (tense === 'imp' ? 'Emir/çekimli form' : 'Çekimli form'));
      let note = (lemma ? ('Mastar: ' + lemma + ' · ') : '') + tenseLabel;
      const nextRaw = (raws && typeof clickIdx === 'number') ? (raws[indices[indices.length - 1] + 1] || '') : '';
      if (nextRaw && isSentenceBoundaryToken(nextRaw)) note += ' · Cümle/yan cümle sonu: yüklem (fiil) olasılığı yüksek';
      badges.push(note);
    }

    if (isIzafe) {
      subnotes.push('Kök: ' + (hit.base || stripFaPunctuation(entry.fa || '')) + (entry.tr ? ' (' + firstMeaning + ')' : '') + ' + İzafe eki (-ye)');
    } else if (indefLayer && !verb && firstMeaning) {
      const gloss = !/\s/.test(firstMeaning) && /^[a-zçğıöşü]/.test(firstMeaning)
        ? '(herhangi bir ' + firstMeaning + ') · ' : '';
      subnotes.push(gloss + storyRootLabel(hit.base, entry.tr));
    } else if (inflected && (hit.lemma || hit.source === 'verb' || verb)) {
      const tenseLabel = hit.tense === 'past' ? 'Geçmiş zaman' : (hit.tense === 'pres' ? 'Geniş/şimdiki zaman' : 'Çekimli form');
      subnotes.push(tenseLabel + (hit.lemma ? ' · Mastar: ' + hit.lemma : ''));
    }
    return { badges: badges, subnotes: subnotes, all: badges.concat(subnotes) };
  }

  // Admin override'ından gelen bağlı sözlük kaydı ve özel notlar.
  function storyCustomNotesBlock(block, hit) {
    const notes = (hit && Array.isArray(hit.customNotes)) ? hit.customNotes : [];
    const linked = (hit && hit.entry) ? String(hit.entry.linkedFrom || '') : '';
    if (linked) {
      const line = el('div', 'story-word-linked');
      line.appendChild(el('span', 'story-word-linked-label', 'Bağlı sözlük: '));
      const fa = el('span', 'story-word-linked-fa', linked);
      fa.setAttribute('dir', 'rtl');
      line.appendChild(fa);
      block.appendChild(line);
    }
    if (!notes.length) return;
    const box = el('div', 'story-custom-notes');
    notes.forEach(function (n) { box.appendChild(el('span', 'story-custom-note', n)); });
    block.appendChild(box);
  }


  // Anlamın yanındaki kalem: admin düzenleme formunu açar ve ilgili alana odaklanır.
  function focusOverrideEditorForMeaning(targetText) {
    const body = $('#storyWordBody');
    if (!body) return;
    const form = body.querySelector('.story-override-form');
    const toggle = body.querySelector('.story-override-toggle');
    if (!form || !toggle) return;
    if (form.hidden) toggle.click();
    // Manuel Farsça/Türkçe alanları kaldırıldı; karşılık yalnızca sözlükten
    // seçilerek bağlanır. Kalemler bu nedenle sözlük arama alanına odaklanır.
    const target = form.querySelector('.ov-search');
    if (!target) return;
    if (target.scrollIntoView) target.scrollIntoView({ block: 'center' });
    try {
      target.focus();
      if (target.select) target.select();
    } catch (e) {}
  }

  function storyMeaningEditButton(targetText) {
    const btn = el('button', 'story-meaning-edit', '✎');
    btn.type = 'button';
    btn.title = 'Karşılığı düzenle (Admin)';
    btn.setAttribute('aria-label', 'Karşılığı düzenle (Admin)');
    btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      focusOverrideEditorForMeaning(targetText);
    });
    return btn;
  }

  function renderStoryHitBody(body, hit, wordEls, indices, raws, clickIdx, opts) {
    const entry = hit.entry || hit;
    const missing = !!hit.missing || !entry.tr;
    const inflected = !!hit.inflected;
    const verb = !missing && isVerb(entry);
    const indefLayer = storyIndefLayer(hit.suffixChain);
    const isIzafe = storyIsIzafeHit(hit);
    const hideAuto = !!hit.hideAutoNotes;
    const auto = storyAutoNotes(hit, wordEls, indices, raws, clickIdx);
    const showLabel = opts && opts.showLabel;
    const label = opts && opts.label;

    const block = el('div', 'story-meaning-block' + ((opts && opts.primary) ? ' primary' : ' alt'));
    if (showLabel && label) block.appendChild(el('div', 'story-meaning-label', label));
    if (hit.overridden && (opts && opts.primary)) block.appendChild(el('div', 'story-override-badge', '✎ Admin düzenlemesi'));

    const head = el('div', 'story-word-head');
    const faWrap = el('div', 'story-word-fa-wrap');
    const faRow = el('div', 'story-word-tr-row');
    const fa = el('div', 'story-word-fa', entry.fa || hit.fa || '');
    fa.setAttribute('dir', 'rtl');
    faRow.appendChild(fa);
    if (readingAdminOn() && (opts && opts.primary)) {
      const editFaBtn = el('button', 'story-meaning-edit', '✎');
      editFaBtn.type = 'button';
      editFaBtn.title = 'Farsça kelimeyi düzenle (Admin)';
      editFaBtn.setAttribute('aria-label', 'Farsça kelimeyi düzenle (Admin)');
      editFaBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        const body = $('#storyWordBody');
        if (!body) return;
        const form = body.querySelector('.story-override-form');
        const toggle = body.querySelector('.story-override-toggle');
        if (!form || !toggle) return;
        if (form.hidden) toggle.click();
        // Farsça alanı kaldırıldı: sözlük aramasına odaklan, seçim tek adımda bağlar.
        const target = form.querySelector('.ov-search');
        if (target) { if (target.scrollIntoView) target.scrollIntoView({ block: 'center' }); try { target.focus(); target.select(); } catch (e) {} }
      });
      faRow.appendChild(editFaBtn);
    }
    faWrap.appendChild(faRow);

    if (!hideAuto) {
      auto.badges.forEach(function (note) {
        faWrap.appendChild(el('div', 'story-word-note' + ((isIzafe || hit.suffix) ? ' suffix-note' : ''), note));
      });
    }
    head.appendChild(faWrap);

    if (!missing && !hit.noFav) {
      const fav = el('button', 'mini-btn fav-btn story-word-fav' + (favorites.includes(entry.id) ? ' active' : ''), favorites.includes(entry.id) ? '★ Favorilerde' : '☆ Favoriye ekle');
      fav.type = 'button';
      fav.title = favorites.includes(entry.id) ? 'Favoriden çıkar' : 'Favoriye ekle';
      fav.addEventListener('click', function (ev) {
        ev.stopPropagation();
        toggleFav(entry.id);
        const on = favorites.includes(entry.id);
        fav.classList.toggle('active', on);
        fav.textContent = on ? '★ Favorilerde' : '☆ Favoriye ekle';
        fav.title = on ? 'Favoriden çıkar' : 'Favoriye ekle';
      });
      head.appendChild(fav);
    }
    block.appendChild(head);

    if (missing) {
      block.appendChild(el('div', 'story-word-missing', hit.lemma ? 'Mastar sözlükte yok: ' + hit.lemma : 'Bu kelime henüz sözlükte yok.'));
      const actions = el('div', 'story-word-actions');
      const addBtn = el('button', 'primary-btn', 'Kelime öner / ekle');
      addBtn.type = 'button';
      addBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        openMissingWordPrompt(entry.fa || hit.fa || '');
      });
      actions.appendChild(addBtn);
      block.appendChild(actions);
      storyCustomNotesBlock(block, hit);
      body.appendChild(block);
      return;
    }

    if (entry.pron) block.appendChild(el('div', 'story-word-pron', entry.pron));
    const firstMeaning = storyFirstMeaning(entry.tr);

    let meaningText;
    if (hideAuto || hit.meaningLocked) meaningText = entry.tr || '';
    else if (isIzafe) meaningText = entry.tr || firstMeaning || (hit.base || '');
    else if (indefLayer && !verb && firstMeaning) meaningText = storyIndefiniteMeaning(entry.tr);
    else meaningText = entry.tr || '';
    const trRow = el('div', 'story-word-tr-row');
    trRow.appendChild(el('div', 'story-word-tr', meaningText));
    if (readingAdminOn()) {
      trRow.appendChild(storyMeaningEditButton((opts && opts.editTarget != null) ? opts.editTarget : ''));
    }
    block.appendChild(trRow);
    if (!hideAuto) {
      auto.subnotes.forEach(function (note) { block.appendChild(el('div', 'story-word-subnote', note)); });
    }
    storyCustomNotesBlock(block, hit);

    const actions = el('div', 'story-word-actions');
    if (verb || isVerb(entry)) {
      const openBtn = el('button', 'ghost-btn', 'Sözlükte aç');
      openBtn.type = 'button';
      openBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        closeStoryPopover();
        openDictionaryEntry(entry);
      });
      actions.appendChild(openBtn);
    }
    if (actions.childNodes.length) block.appendChild(actions);

    body.appendChild(block);
  }

  function getStoryById(id) {
    return (STORIES || []).find(function (s) { return String(s.id) === String(id); }) || null;
  }
  function storyOverrideFor(storyId, tokenIndex) {
    const story = getStoryById(storyId);
    if (!story || !story.wordOverrides || !tokenIndex) return null;
    return story.wordOverrides[tokenIndex] || null;
  }
  function applyStoryOverrideToHit(hit, override) {
    if (!hit || !override) return hit;
    const baseEntry = (hit.entry && typeof hit.entry === 'object') ? Object.assign({}, hit.entry) : { fa: hit.fa || '', tr: '', pron: '' };
    let entry = baseEntry;
    const linked = override.linkedDictId
      ? pool.find(function (e) { return String(e.id) === String(override.linkedDictId); })
      : null;
    if (linked) {
      // Tek adımda bağlama: seçilen sözlük kaydının Farsçası ve Türkçesi ana kart olur.
      entry = Object.assign({}, linked, { fa: linked.fa, tr: linked.tr || '', linkedFrom: linked.fa || '' });
    } else if (override.linkedFa) {
      entry.linkedFrom = override.linkedFa;
    }
    if (String(override.customFa || '').trim()) {
      entry.fa = String(override.customFa).trim();
    }
    if (String(override.customTr || '').trim()) {
      entry.tr = String(override.customTr).trim();
    }
    const out = Object.assign({}, hit, { entry: entry, overridden: true });
    if (linked) {
      // Eski yanlış kelime/ek/çekim bilgilerini tamamen sıfırla.
      out.fa = linked.fa;
      out.form = linked.fa;
      out.base = linked.fa;
      out.suffix = '';
      out.suffixChain = null;
      out.inflected = false;
      out.lemma = '';
      out.compound = false;
      out.tense = '';
      out.izafe = false;
      out.separateSuffix = false;
      // Override, öbek/eşli bağlaç çözümlemesinden önce gelir.
      out.phrase = false;
      out.correlative = false;
      out.grammarNote = '';
      out.noFav = false;
    }
    if (String(override.customFa || '').trim()) {
      out.fa = String(override.customFa).trim();
      out.form = out.fa;
      out.base = out.fa;
      // Manuel Farsça düzeltmesi: otomatik ek/çekim çözümlemesini ezmesin.
      out.suffix = '';
      out.suffixChain = null;
      out.inflected = false;
      out.lemma = '';
      out.izafe = false;
      out.izafeNote = '';
      out.compound = false;
      out.tense = '';
      out.separateSuffix = false;
      out.phrase = false;
      out.correlative = false;
      out.grammarNote = '';
      out.noFav = false;
    }
    // Admin bir karşılık girdiyse "sözlükte yok" durumu artık geçerli değildir.
    if (String(entry.tr || '').trim()) out.missing = false;
    // Adminin girdiği karşılık/bağladığı kayıt, otomatik ek/dilbilgisi
    // dönüşümlerine uğramadan kartta aynen gösterilir.
    if (String(override.customTr || '').trim() || linked) out.meaningLocked = true;
    if (override.hideAutoNotes) out.hideAutoNotes = true;
    if (Array.isArray(override.customNotes)) out.customNotes = override.customNotes.slice();
    return out;
  }

  function findDictEntryById(id) {
    return pool.find(function (e) { return String(e.id) === String(id); }) || null;
  }

  // Manuel düzenlemeyi yerel listelere hemen yansıtır; bir sonraki bulut
  // senkronunda Firestore'daki gerçek kayıt aynı sonucu verir.
  function applyStoryOverrideLocally(storyId, tokenIndex, override) {
    const patch = function (s) {
      if (String(s.id) !== String(storyId)) return s;
      const copy = Object.assign({}, s);
      const map = Object.assign({}, copy.wordOverrides || {});
      if (override) map[tokenIndex] = override;
      else delete map[tokenIndex];
      if (Object.keys(map).length) copy.wordOverrides = map;
      else delete copy.wordOverrides;
      return copy;
    };
    let inCloud = false;
    cloudStories = cloudStories.map(function (s) {
      if (String(s.id) !== String(storyId)) return s;
      inCloud = true;
      return patch(s);
    });
    if (inCloud) save('fatr.stories.v1', cloudStories);
    // Gömülü hikâye: yerel kopya güncellenir; kalıcı kayıt Firestore'dan geri gelir.
    for (let i = 0; i < BUNDLED_STORIES.length; i++) {
      if (String(BUNDLED_STORIES[i].id) === String(storyId)) BUNDLED_STORIES[i] = patch(BUNDLED_STORIES[i]);
    }
    STORIES = mergeStories(cloudStories, BUNDLED_STORIES);
    storySig = storySignature(STORIES);
  }

  function reopenStoryPopover(ctx) {
    if (!ctx) return;
    openStoryPopover(ctx.wordEls, ctx.indices, ctx.rawHit, ctx.raws, ctx.clickIdx, {
      storyId: ctx.storyId,
      tokenIndex: ctx.tokenIndex,
    });
  }

  function searchPoolForOverride(query, limit) {
    const q = String(query || '').trim();
    if (!q) return [];
    const nqFa = normFa(q);
    const nqTr = normTr(q);
    const scored = [];
    for (let i = 0; i < pool.length; i++) {
      const e = pool[i];
      let score = 0;
      if (e.nfa === nqFa || e.ntr === nqTr) score = 120;
      else if (e.nfa.indexOf(nqFa) === 0 || e.ntr.indexOf(nqTr) === 0) score = 90;
      else if (e.nfa.indexOf(nqFa) !== -1 || e.ntr.indexOf(nqTr) !== -1) score = 70;
      if (!score) continue;
      score += Math.max(0, 20 - Math.min(20, e.nfa.length));
      scored.push({ e: e, s: score });
    }
    return scored
      .sort(function (a, b) { return b.s - a.s || a.e.fa.localeCompare(b.e.fa, 'tr'); })
      .slice(0, limit || 8)
      .map(function (x) { return x.e; });
  }

  // Yalnızca yönetici oturumu açıkken kelime kartına eklenen manuel
  // düzenleme formu: sözlükten bağla + not yönetimi.
  function renderStoryOverrideEditor(body, ctx) {
    const existing = ctx.override || null;
    const wrap = el('div', 'story-override');
    const head = el('div', 'story-override-head');
    head.appendChild(el('span', 'admin-badge', 'Admin'));
    const toggle = el('button', 'story-override-toggle', existing ? '✎ Kelimeyi Düzenle (Admin) · düzenleme var' : '✎ Kelimeyi Düzenle (Admin)');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', 'false');
    head.appendChild(toggle);
    wrap.appendChild(head);

    const form = el('div', 'story-override-form');
    form.hidden = true;
    wrap.appendChild(form);
    toggle.addEventListener('click', function () {
      form.hidden = !form.hidden;
      toggle.setAttribute('aria-expanded', form.hidden ? 'false' : 'true');
      if (!form.hidden) {
        const first = form.querySelector('input, textarea');
        if (first) setTimeout(function () { first.focus(); }, 30);
      }
    });

    const autoNotes = storyAutoNotes(ctx.rawHit, ctx.wordEls, ctx.indices, ctx.raws, ctx.clickIdx).all;
    let hideAuto = !!(existing && existing.hideAutoNotes);
    let materializedRows = [];
    let customRows = (existing && Array.isArray(existing.customNotes)) ? existing.customNotes.slice() : [];
    let linked = (existing && existing.linkedDictId) ? findDictEntryById(existing.linkedDictId) : null;
    let linkedFa = (existing && existing.linkedFa) ? existing.linkedFa : (linked ? linked.fa : '');

    /* ---- Sözlükten ara ve bağla ---- */
    const linkField = el('div', 'ov-field');
    linkField.appendChild(el('div', 'ov-label', 'Sözlükten ara ve bağla'));
    linkField.appendChild(el('p', 'ov-hint', 'Bir kayıt seçildiğinde Farsça kelime ve Türkçe karşılık ana karta otomatik bağlanır ve kaydedilir.'));
    const searchInput = el('input', 'ov-search');
    searchInput.type = 'search';
    searchInput.placeholder = 'Farsça veya Türkçe ara (örn. رفتن, gitmek)';
    searchInput.autocomplete = 'off';
    linkField.appendChild(searchInput);
    const resultsBox = el('div', 'ov-results');
    linkField.appendChild(resultsBox);
    const linkedBox = el('div', 'ov-linked');
    linkField.appendChild(linkedBox);

    function renderLinked() {
      linkedBox.innerHTML = '';
      const faText = linked ? linked.fa : linkedFa;
      if (!faText) { linkedBox.hidden = true; return; }
      linkedBox.hidden = false;
      linkedBox.appendChild(el('span', 'ov-linked-label', 'Bağlı: '));
      const fa = el('span', 'ov-linked-fa', faText);
      fa.setAttribute('dir', 'rtl');
      linkedBox.appendChild(fa);
      if (linked && linked.tr) linkedBox.appendChild(el('span', 'ov-linked-tr', ' — ' + linked.tr));
      const rm = el('button', 'ov-note-del', '×');
      rm.type = 'button';
      rm.title = 'Bağlantıyı kaldır';
      rm.addEventListener('click', function () {
        linked = null;
        linkedFa = '';
        renderLinked();
      });
      linkedBox.appendChild(rm);
    }
    renderLinked();

    let searchTimer = null;
    function runOverrideSearch() {
      const list = searchPoolForOverride(searchInput.value, 8);
      resultsBox.innerHTML = '';
      if (!list.length) {
        if (String(searchInput.value || '').trim()) resultsBox.appendChild(el('div', 'ov-empty', 'Eşleşen kayıt yok.'));
        return;
      }
      list.forEach(function (e) {
        const row = el('button', 'ov-result');
        row.type = 'button';
        const fa = el('span', 'ov-result-fa', e.fa);
        fa.setAttribute('dir', 'rtl');
        row.appendChild(fa);
        row.appendChild(el('span', 'ov-result-tr', e.tr || ''));
        row.addEventListener('click', function () {
          linked = e;
          linkedFa = e.fa;
          searchInput.value = '';
          resultsBox.innerHTML = '';
          renderLinked();
          // Tek adımda bağla + kaydet: seçilen sözlük kaydının Farsça/Türkçe karşılığı ana karta atanır.
          persist(collectOverride());
        });
        resultsBox.appendChild(row);
      });
    }
    searchInput.addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(runOverrideSearch, 160);
    });

    /* ---- Ek bilgi ve not yönetimi ---- */
    const notesField = el('div', 'ov-field');
    notesField.appendChild(el('div', 'ov-label', 'Ek bilgi ve notlar'));
    const hideRow = el('label', 'ov-hide-auto');
    const hideCb = el('input');
    hideCb.type = 'checkbox';
    hideCb.checked = hideAuto;
    hideRow.append(hideCb, document.createTextNode(' Otomatik dilbilgisi/ek notlarını gizle'));
    notesField.appendChild(hideRow);

    const noteList = el('div', 'ov-note-list');
    notesField.appendChild(noteList);
    const addNoteBtn = el('button', 'ov-add-note', '+ Yeni not ekle');
    addNoteBtn.type = 'button';
    notesField.appendChild(addNoteBtn);
    notesField.appendChild(el('p', 'ov-hint', 'Otomatik bir notu düzenler veya silersen otomatik notlar gizlenir; kalanlar özel not olarak kaydedilir.'));

    function currentVisibleTexts() {
      return Array.from(noteList.querySelectorAll('.ov-note-input')).map(function (n) { return String(n.value || ''); });
    }

    function syncFromDom() {
      const values = currentVisibleTexts();
      if (hideAuto) {
        const matCount = materializedRows.length;
        materializedRows = values.slice(0, matCount);
        customRows = values.slice(matCount);
      } else {
        customRows = values.slice(autoNotes.length);
      }
    }

    function renderNotes() {
      noteList.innerHTML = '';
      const visibleAuto = hideAuto ? materializedRows : autoNotes;
      const items = visibleAuto.map(function (text, i) {
        return { text: text, source: hideAuto ? 'materialized' : 'auto', index: i };
      }).concat(customRows.map(function (text, i) {
        return { text: text, source: 'custom', index: i };
      }));
      if (!items.length) { noteList.appendChild(el('div', 'ov-empty', 'Not yok. Otomatik not üretilmediyse aşağıdan ekleyebilirsin.')); return; }
      items.forEach(function (item) {
        const row = el('div', 'ov-note ' + (item.source === 'custom' ? 'custom' : 'auto'));
        const input = el('input', 'ov-note-input');
        input.value = item.text;
        input.placeholder = 'Not metni';
        const tag = el('span', 'ov-note-tag', item.source === 'custom' ? 'Özel' : (item.source === 'materialized' ? 'Otomatik → Özel' : 'Otomatik'));
        const del = el('button', 'ov-note-del', '×');
        del.type = 'button';
        del.title = 'Notu sil';
        input.addEventListener('change', function () {
          if (item.source === 'custom') {
            customRows[item.index] = input.value;
            return;
          }
          syncFromDom();
          const values = currentVisibleTexts();
          values[item.index] = input.value;
          materializedRows = values.slice(0, visibleAuto.length);
          hideAuto = true;
          hideCb.checked = true;
          renderNotes();
        });
        del.addEventListener('click', function () {
          syncFromDom();
          if (item.source === 'custom') {
            customRows.splice(item.index, 1);
          } else {
            const autoPart = currentVisibleTexts().slice(0, visibleAuto.length);
            autoPart.splice(item.index, 1);
            materializedRows = autoPart;
            hideAuto = true;
            hideCb.checked = true;
          }
          renderNotes();
        });
        row.append(input, tag, del);
        noteList.appendChild(row);
      });
    }
    renderNotes();

    hideCb.addEventListener('change', function () {
      syncFromDom();
      hideAuto = !!hideCb.checked;
      if (!hideAuto) materializedRows = [];
      renderNotes();
    });
    addNoteBtn.addEventListener('click', function () {
      syncFromDom();
      customRows.push('');
      renderNotes();
      const inputs = noteList.querySelectorAll('.ov-note-input');
      if (inputs.length) inputs[inputs.length - 1].focus();
    });

    /* ---- Kaydet / sıfırla ---- */
    const actions = el('div', 'ov-actions');
    const saveBtn = el('button', 'primary-btn ov-save', 'Kaydet');
    saveBtn.type = 'button';
    const resetBtn = el('button', 'ghost-btn ov-reset', 'Otomatik Çözümlemeye Geri Dön (Override Sil)');
    resetBtn.type = 'button';
    resetBtn.hidden = !existing;
    actions.append(saveBtn, resetBtn);
    const formMsg = el('p', 'ov-msg');
    formMsg.setAttribute('role', 'status');

    function collectOverride() {
      const rows = Array.from(noteList.querySelectorAll('.ov-note .ov-note-input'));
      const autoCount = hideAuto ? materializedRows.length : autoNotes.length;
      const notes = [];
      rows.forEach(function (input, i) {
        const value = String(input.value || '').trim();
        if (!value) return;
        if (i < autoCount && !hideAuto) return;
        notes.push(value);
      });
      return cleanStoryWordOverride({
        customFa: linked ? linked.fa : (existing && existing.customFa ? existing.customFa : ''),
        customTr: linked ? (linked.tr || '') : '',
        linkedDictId: linked ? linked.id : '',
        linkedFa: linked ? linked.fa : linkedFa,
        customNotes: notes,
        hideAutoNotes: hideAuto,
      });
    }

    function persist(next) {
      if (!window.AppCloud || typeof AppCloud.saveStoryWordOverride !== 'function') {
        formMsg.textContent = 'Bulut bağlantısı hazır değil.';
        return;
      }
      saveBtn.disabled = true;
      resetBtn.disabled = true;
      formMsg.textContent = 'Kaydediliyor…';
      let request;
      try {
        request = AppCloud.saveStoryWordOverride(ctx.storyId, ctx.tokenIndex, next);
      } catch (e) {
        formMsg.textContent = friendlyCloudError(e, 'Kaydedilemedi');
        saveBtn.disabled = false;
        resetBtn.disabled = false;
        return;
      }
      Promise.resolve(request).then(function (res) {
        const saved = (res && Object.prototype.hasOwnProperty.call(res, 'override')) ? res.override : next;
        applyStoryOverrideLocally(ctx.storyId, ctx.tokenIndex, saved);
        toast(saved ? 'Kelime düzenlemesi kaydedildi' : 'Otomatik çözümlemeye dönüldü');
        reopenStoryPopover(ctx);
      }).catch(function (e) {
        formMsg.textContent = friendlyCloudError(e, 'Kaydedilemedi');
        saveBtn.disabled = false;
        resetBtn.disabled = false;
      });
    }

    saveBtn.addEventListener('click', function () { persist(collectOverride()); });
    resetBtn.addEventListener('click', function () { persist(null); });

    form.append(linkField, notesField, actions, formMsg);
    body.appendChild(wrap);
  }
  function openStoryPopover(wordEls, indices, hit, raws, clickIdx, ctx) {
    const body = $('#storyWordBody');
    if (!body) return;
    body.innerHTML = '';
    const storyId = ctx && ctx.storyId ? ctx.storyId : ((wordEls[clickIdx] && wordEls[clickIdx].dataset && wordEls[clickIdx].dataset.storyId) || openStoryId);
    const tokenIndex = ctx && ctx.tokenIndex ? ctx.tokenIndex : ((wordEls[clickIdx] && wordEls[clickIdx].dataset && wordEls[clickIdx].dataset.tokenIndex) || '');
    const override = storyOverrideFor(storyId, tokenIndex);
    const baseHit = override ? applyStoryOverrideToHit(hit, override) : hit;

    renderStoryHitBody(body, baseHit, wordEls, indices, raws, clickIdx, {
      primary: true,
      showLabel: false,
      label: '',
      storyId: storyId,
      tokenIndex: tokenIndex,
      override: override,
      editTarget: '',
    });

    if (readingAdminOn() && storyId && tokenIndex) {
      renderStoryOverrideEditor(body, { storyId: storyId, tokenIndex: tokenIndex, hit: baseHit, rawHit: hit, override: override, wordEls: wordEls, indices: indices, raws: raws, clickIdx: clickIdx });
    }

    wordEls.forEach(function (n) { n.classList.remove('active'); });
    indices.forEach(function (k) { if (wordEls[k]) wordEls[k].classList.add('active'); });
    storyPopover = null;
    storyPopoverEntryId = (storyGroupKey(baseHit, indices) + '::' + tokenIndex);
    openSheet('storyWordSheet');
  }
  function renderStoryFa(text, tokenCounter, storyId) {
    const frag = document.createDocumentFragment();
    const src = String(text || '');
    const wordEls = [];
    let last = 0;
    let m;
    FA_TOKEN_RE.lastIndex = 0;
    while ((m = FA_TOKEN_RE.exec(src)) !== null) {
      if (m.index > last) frag.appendChild(document.createTextNode(src.slice(last, m.index)));
      const raw = m[0];
      const hit = lookupFaWord(raw);
      const tokenIndex = 'token_' + ((tokenCounter && typeof tokenCounter.n === 'number') ? tokenCounter.n : 0);
      if (tokenCounter) tokenCounter.n++;
      const cls = 'story-token'
        + (hit ? (hit.inflected ? ' inflected' : '') + (hit.suffix ? ' suffixed' : '') : ' missing');
      const btn = el('button', cls, raw);
      btn.type = 'button';
      btn.setAttribute('dir', 'rtl');
      btn.dataset.raw = raw;
      btn.dataset.tokenIndex = tokenIndex;
      if (storyId) btn.dataset.storyId = String(storyId);
      // Söz-cükler arası gerçek boşluk: ayrı yazılmış ekleri (كتاب را) bağlamak için.
      btn.dataset.gap = src.slice(last, m.index);
      if (hit && hit.entry) btn.dataset.wordId = hit.entry.id;
      const idx = wordEls.length;
      wordEls.push(btn);
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        // Kelimeye dokununca cümle değişmez, hikaye kapanmaz; sözlük kartı açılır.
        onStoryTokenClick(wordEls, idx, storyId);
      });
      frag.appendChild(btn);
      last = m.index + raw.length;
    }
    if (last < src.length) frag.appendChild(document.createTextNode(src.slice(last)));
    return frag;
  }
  function splitStorySentences(text) {
    const raw = String(text || '').trim();
    if (!raw) return [];
    const parts = raw.match(/[^.!?؟…۔]+[.!?؟…۔]+|[^.!?؟…۔]+$/g) || [raw];
    return parts.map(function (s) { return s.trim(); }).filter(Boolean);
  }

  function alignStorySentences(faText, trText) {
    const fa = String(faText || '').trim();
    const tr = String(trText || '').trim();
    if (!fa) return [];
    const faLines = fa.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    const trLines = tr.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    if (faLines.length > 1 && faLines.length === trLines.length) {
      return faLines.map(function (line, i) { return { fa: line, tr: trLines[i] }; });
    }
    const faSentences = splitStorySentences(fa);
    const trSentences = tr ? splitStorySentences(tr) : [];
    if (faSentences.length && faSentences.length === trSentences.length) {
      return faSentences.map(function (line, i) { return { fa: line, tr: trSentences[i] }; });
    }
    if (faSentences.length > 1 && !trSentences.length) {
      return faSentences.map(function (line) { return { fa: line, tr: '' }; });
    }
    return [{ fa: fa, tr: tr }];
  }

  function applyStoryInterlinearMode(root) {
    const scope = root || document;
    $$('.story-sentence-inline', scope).forEach(function (sentenceEl) {
      const hasTr = !!sentenceEl.getAttribute('data-tr');
      const trLine = $('.story-sentence-tr-inline', sentenceEl);
      const faLine = $('.story-sentence-fa-inline', sentenceEl);
      // Türkçe çeviri yalnızca üstteki anahtarla yönetilir. Farsça hep sabit.
      sentenceEl.classList.toggle('interlinear', !!storyShowTr);
      sentenceEl.classList.remove('translated');
      if (faLine) faLine.hidden = false;
      if (trLine) trLine.hidden = !(storyShowTr && hasTr);
      sentenceEl.setAttribute('aria-expanded', (storyShowTr && hasTr) ? 'true' : 'false');
    });
  }

  function setStoryShowTr(on) {
    storyShowTr = !!on;
    try { localStorage.setItem('fatr.storyShowTr.v1', JSON.stringify(storyShowTr)); } catch (e) {}
    syncStoryControls();
    applyStoryInterlinearMode(document);
  }

  function syncStoryControls() {
    $$('.story-tt-input').forEach(function (input) { input.checked = !!storyShowTr; });
    $$('.story-tt-state').forEach(function (state) { state.textContent = storyShowTr ? 'Açık' : 'Kapalı'; });
  }

  // Cümle toggle davranışı kaldırıldı: Türkçe yalnızca anahtarla gösterilir.
  function setStorySentenceTranslated() { return; }
  function restoreStorySentences() { return false; }
  function clearStorySentenceSelection() { return false; }
  function toggleStorySentence() { return; }
  function openDictionaryEntry(entry) {
    if (!entry || !entry.fa) return;
    closeStoryPopover();
    const input = $('#searchInput');
    if (!input) return;
    if (settings.dir === 'tr-fa') {
      settings.dir = 'auto';
      commitSettings();
    }
    input.value = entry.fa;
    switchTab('search');
    renderResults();
    const target = $$('#results .card').find(function (node) {
      return node.dataset.id === entry.id;
    });
    if (!target) return;
    target.classList.add('card-target');
    if (target.scrollIntoView) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(function () { target.classList.remove('card-target'); }, 1600);
  }

  function readingAdminOn() {
    return !!(isAdmin && cloudAuthed && window.AppCloud && AppCloud.isAdmin());
  }

  function storyWordCount(story) {
    const text = String((story && story.fa) || '').trim();
    if (!text) return 0;
    const words = text.match(FA_TOKEN_RE);
    return words ? words.length : 0;
  }

  function storyReadMinutes(count) {
    if (!count) return 0;
    return Math.max(1, Math.ceil(count / 90));
  }

  function isStoryRead(id) {
    return readStories.indexOf(String(id)) !== -1;
  }

  function markStoryRead(id) {
    const key = String(id || '');
    if (!key || isStoryRead(key)) return;
    readStories.push(key);
    save(READ_STORIES_KEY, readStories);
    const card = $$('#readingList .story-card').find(function (n) { return n.dataset.storyId === key; });
    if (card) {
      const badge = $('.story-read-badge', card);
      if (badge) badge.hidden = false;
    }
  }

  function storyAdminIcon(kind) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', kind === 'edit'
      ? 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z'
      : 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v5M14 11v5');
    svg.appendChild(path);
    return svg;
  }

  function storyToolbarToggle() {
    const tt = el('label', 'story-translate-toggle');
    const label = el('span', 'story-translate-label', 'Satır Altı Çeviri');
    const state = el('span', 'story-translate-state story-tt-state', storyShowTr ? 'Açık' : 'Kapalı');
    const switchWrap = el('span', 'toggle-switch');
    switchWrap.setAttribute('aria-hidden', 'true');
    const input = el('input', 'story-tt-input');
    input.type = 'checkbox';
    input.checked = !!storyShowTr;
    const slider = el('span', 'toggle-slider');
    switchWrap.append(input, slider);
    tt.append(label, state, switchWrap);
    input.addEventListener('change', function () { setStoryShowTr(!!input.checked); });
    return tt;
  }

  function renderReading() {
    const box = $('#readingList');
    if (!box) return;
    closeStoryPopover();
    box.innerHTML = '';
    syncStoryControls();
    $$('#readingLevels .chip').forEach((b) => b.classList.toggle('active', b.dataset.level === storyLevel));

    const canAdmin = readingAdminOn();
    const adminBar = $('#readingAdminBar');
    if (adminBar) adminBar.hidden = !canAdmin;

    const list = STORIES.filter((s) => s.level === storyLevel);
    const info = $('#readingInfo');
    if (info) info.textContent = list.length ? list.length + ' hikaye' : '';

    // Açık hikaye artık mevcut listede yoksa durumu temizle.
    if (openStoryId && !list.some(function (s) { return s.id === openStoryId; })) openStoryId = null;

    if (!list.length) {
      const e = el('div', 'empty');
      e.appendChild(el('div', 'big', '📖'));
      e.appendChild(el('div', '', STORIES.length ? 'Bu seviyede henüz hikaye yok.' : 'Henüz hikaye eklenmedi.'));
      e.appendChild(el('div', 'small', canAdmin
        ? 'Yukarıdaki "+ Yeni Hikâye Ekle" düğmesiyle ilk hikâyeyi ekleyebilirsin.'
        : 'Yönetici girişiyle yeni hikâye eklenebilir.'));
      box.appendChild(e);
      return;
    }

    list.forEach((story, i) => {
      const wrap = el('article', 'story-card');
      wrap.dataset.storyId = story.id;

      const summary = el('button', 'story-summary');
      summary.type = 'button';
      summary.setAttribute('aria-expanded', 'false');
      const title = el('span', 'story-title');
      const fa = el('span', 'story-title-fa', story.titleFa || `Hikaye ${i + 1}`);
      fa.setAttribute('dir', 'rtl');
      title.append(fa, el('span', 'story-title-tr', story.titleTr || ''));

      const wordCount = storyWordCount(story);
      const readMins = storyReadMinutes(wordCount);
      const meta = el('span', 'story-meta');
      meta.append(el('span', 'story-level-badge level-' + story.level, storyLevelLabel(story.level)));
      const readBadge = el('span', 'story-read-badge', '✓ Okundu');
      readBadge.hidden = !isStoryRead(story.id);
      meta.appendChild(readBadge);
      if (readMins) {
        meta.appendChild(el('span', 'story-meta-dot', '•'));
        const time = el('span', 'story-meta-item');
        time.append(el('span', 'story-meta-ico', '⏱'), document.createTextNode(' ' + readMins + ' dk'));
        meta.appendChild(time);
      }
      if (wordCount) {
        meta.appendChild(el('span', 'story-meta-dot', '•'));
        const words = el('span', 'story-meta-item');
        words.append(el('span', 'story-meta-ico', '📖'), document.createTextNode(' ' + wordCount + ' kelime'));
        meta.appendChild(words);
      }
      title.appendChild(meta);

      const arrow = el('span', 'story-arrow', '→');
      arrow.setAttribute('aria-hidden', 'true');
      summary.append(title, arrow);

      const body = el('div', 'story-body');
      body.hidden = true;

      // Üst araç çubuğu: çeviri anahtarı ve hikayeyi kapatma.
      const toolbar = el('div', 'story-body-toolbar');
      const toolbarMain = el('div', 'story-toolbar-main');
      toolbarMain.appendChild(storyToolbarToggle());
      toolbarMain.appendChild(el('div', 'story-hint', 'Kelimeye dokun → anlam/favori. Türkçe çeviri için anahtarı kullan.'));
      const closeBtn = el('button', 'story-close-btn', 'Kapat');
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        closeStoryPopover();
        body.hidden = true;
        summary.setAttribute('aria-expanded', 'false');
        if (openStoryId === story.id) openStoryId = null;
      });
      toolbar.append(toolbarMain, closeBtn);
      body.appendChild(toolbar);

      // Body içi tıklamalar asla hikayeyi kapatmasın (bubbling/sızıntı koruması).
      body.addEventListener('click', function (ev) { ev.stopPropagation(); });

      if (story.fa) {
        const prose = el('p', 'story-prose');
        prose.setAttribute('dir', 'rtl');
        const pairs = alignStorySentences(story.fa, story.tr);
        const tokenCounter = { n: 0 };
        pairs.forEach(function (pair, idx) {
          const sentence = el('span', 'story-sentence-inline');
          // Cümle toggle kaldırıldı: Farsça sabit, Türkçe sadece anahtarla.
          if (pair.tr) sentence.setAttribute('data-tr', pair.tr);
          else sentence.classList.add('no-tr');
          const faLine = el('span', 'story-sentence-fa-inline');
          faLine.setAttribute('dir', 'rtl');
          faLine.appendChild(renderStoryFa(pair.fa, tokenCounter, story.id));
          sentence.appendChild(faLine);
          if (pair.tr) {
            const trLine = el('span', 'story-sentence-tr-inline', pair.tr);
            trLine.setAttribute('dir', 'ltr');
            trLine.hidden = true;
            sentence.appendChild(trLine);
          }
          prose.appendChild(sentence);
          if (idx < pairs.length - 1) prose.appendChild(document.createTextNode(' '));
        });
        body.appendChild(prose);
        applyStoryInterlinearMode(body);
      } else if (story.tr) {
        const node = el('div', 'story-text story-tr');
        node.textContent = story.tr;
        body.appendChild(node);
      }
      if (story.pron) {
        const node = el('div', 'story-text story-pron');
        node.textContent = story.pron;
        body.appendChild(node);
      }
      if (!story.fa && !story.tr && !story.pron) {
        body.appendChild(el('div', 'muted small', 'Bu hikayede metin yok.'));
      }

      summary.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        // Hikaye yalnızca açıkça "Kapat" butonuyla kapansın; tekrar dokunmak kapatmasın.
        if (!body.hidden) return;
        $$('#readingList .story-body').forEach((x) => { x.hidden = true; });
        closeStoryPopover();
        $$('#readingList .story-summary').forEach((x) => x.setAttribute('aria-expanded', 'false'));
        body.hidden = false;
        summary.setAttribute('aria-expanded', 'true');
        openStoryId = story.id;
        markStoryRead(story.id);
        applyStoryInterlinearMode(body);
      });

      wrap.append(summary, body);

      if (canAdmin) {
        const admin = el('div', 'story-card-admin');
        const editBtn = el('button', 'story-admin-btn');
        editBtn.type = 'button';
        editBtn.title = 'Hikâyeyi düzenle';
        editBtn.setAttribute('aria-label', 'Hikâyeyi düzenle');
        editBtn.appendChild(storyAdminIcon('edit'));
        editBtn.addEventListener('click', function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          fillStoryForm(story);
          openSheet('storyEditSheet');
        });
        const delBtn = el('button', 'story-admin-btn danger');
        delBtn.type = 'button';
        delBtn.title = 'Hikâyeyi sil';
        delBtn.setAttribute('aria-label', 'Hikâyeyi sil');
        delBtn.appendChild(storyAdminIcon('trash'));
        delBtn.addEventListener('click', function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          deleteCloudStory(story);
        });
        admin.append(editBtn, delBtn);
        wrap.appendChild(admin);
      }

      box.appendChild(wrap);
    });

    // Periyodik senkron/yenileme sonrası açık hikayeyi koru (yalnızca içerik gerçekten değiştiyse render buraya gelir).
    if (openStoryId) {
      const card = $$('#readingList .story-card').find(function (n) { return n.dataset.storyId === openStoryId; });
      if (card) {
        const body = $('.story-body', card);
        const summary = $('.story-summary', card);
        if (body && body.hidden) {
          $$('#readingList .story-body').forEach((x) => { x.hidden = true; });
          $$('#readingList .story-summary').forEach((x) => x.setAttribute('aria-expanded', 'false'));
          body.hidden = false;
          if (summary) summary.setAttribute('aria-expanded', 'true');
          applyStoryInterlinearMode(body);
        }
      } else {
        openStoryId = null;
      }
    }
  }
  function toggleFav(id) {
    if (favorites.includes(id)) removeFavorite(id);
    else addFavorite(id);
    renderResults();
    renderFavorites();
  }

  /* ============================== Sekmeler ============================== */

  function switchTab(name) {
    // Quiz ayrı bir sekme değil; Favoriler ekranının alt görünümüdür.
    const activeTab = name === 'quiz' ? 'favorites' : name;
    $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === activeTab));
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
    if (tabStack[tabStack.length - 1] !== name) tabStack.push(name);
    if (name === 'favorites') renderFavorites();
    if (name === 'history') renderHistory();
    if (name === 'reading') renderReading();
  }

  // Aktif sekmenin liste çizimini yap. Varsayılan sekme Sözlük'tür; ilk açılışta
  // kullanıcı sekme değiştirmeden ana listeyi görmesi gerekir.
  function renderActiveTab() {
    const active = $('.tab.active');
    const name = active ? active.dataset.tab : 'search';
    if (name === 'search') renderResults();
    else if (name === 'favorites') renderFavorites();
    else if (name === 'history') renderHistory();
    else if (name === 'reading') renderReading();
  }

  /* ============================== Quiz ============================== */

  // Akıllı tekrar quizi favorilerden, genel sözlük quizi ana sözlükten çalışır.
  // İkisi de yalnızca yerel `pool` / `favReview` verisini kullanır (Firebase yok).
  const quiz = {
    mode: 'smart',
    list: [],
    i: 0,
    score: 0,
    dir: 'fa-tr',
    answered: false,
    wrongEntries: [],
    requeuedIds: new Set(),
    reviewedIds: new Set(),
    fallback: false,
  };

  function favoriteEntries() {
    const byId = new Map(pool.map((e) => [e.id, e]));
    return favorites.map((id) => byId.get(id)).filter(Boolean);
  }

  function shuffleList(list) {
    const out = (list || []).slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  function startSmartQuiz() {
    const favEntries = favoriteEntries();
    if (!favEntries.length) {
      toast('Önce favorilere kelime ekle');
      return;
    }
    if (pool.length < 4) {
      toast('Quiz için en az 4 kelime gerekli');
      return;
    }
    const due = favEntries.filter(hasDueReview);
    const source = due.length ? due : favEntries;
    quiz.mode = 'smart';
    quiz.fallback = !due.length;
    quiz.list = shuffleList(source);
    quiz.i = 0;
    quiz.score = 0;
    quiz.dir = 'fa-tr';
    quiz.answered = false;
    quiz.wrongEntries = [];
    quiz.requeuedIds = new Set();
    quiz.reviewedIds = new Set();
    $('#quizBody').innerHTML = '';
    switchTab('quiz');
    showQuestion();
  }

  function startDictionaryQuiz() {
    if (pool.length < 4) {
      toast('Genel sözlük quizzesi için en az 4 kelime gerekli');
      return;
    }
    quiz.mode = 'dictionary';
    quiz.fallback = false;
    quiz.list = shuffleList(pool).slice(0, 10);
    quiz.i = 0;
    quiz.score = 0;
    quiz.dir = 'fa-tr';
    quiz.answered = false;
    quiz.wrongEntries = [];
    quiz.requeuedIds = new Set();
    quiz.reviewedIds = new Set();
    $('#quizBody').innerHTML = '';
    switchTab('quiz');
    showQuestion();
  }

  function recordReviewAnswer(id, correct) {
    const record = reviewFor(id);
    if (correct) {
      record.streak = (Number(record.streak) || 0) + 1;
      if (record.streak === 1) record.nextReviewDate = addDaysKey(2);
      else if (record.streak === 2) record.nextReviewDate = addDaysKey(7);
      if (record.streak >= 3) {
        record.isLearned = true;
        record.nextReviewDate = todayKey();
      }
    } else {
      record.streak = 0;
      record.nextReviewDate = addDaysKey(1);
      record.isLearned = false;
    }
    save(KEYS.favReview, favReview);
    updateFavBadge();
    scheduleReminder();
  }

  function requeueWrongQuestion(current) {
    if (!current || quiz.requeuedIds.has(current.id)) return;
    quiz.requeuedIds.add(current.id);
    const insertAt = Math.min(quiz.i + 4, quiz.list.length);
    quiz.list.splice(insertAt, 0, current);
  }

  function addWrongEntry(entry) {
    if (!entry || quiz.wrongEntries.some(function (x) { return x.id === entry.id; })) return;
    quiz.wrongEntries.push(entry);
  }

  function quizOptionsFor(current) {
    const labelOf = function (e) { return quiz.dir === 'fa-tr' ? e.tr : e.fa; };
    const correctLabel = labelOf(current);
    const seen = new Set([correctLabel]);
    const picked = [];
    const candidates = shuffleList(pool.filter(function (e) {
      const label = labelOf(e);
      return e && e.id !== current.id && label && !seen.has(label);
    }));
    candidates.forEach(function (e) {
      if (picked.length >= 3) return;
      const label = labelOf(e);
      if (seen.has(label)) return;
      seen.add(label);
      picked.push(e);
    });
    // Aşırı küçük özel sözlüklerde bile 4 şık üretmeye çalış.
    if (picked.length < 3) {
      const used = new Set([current.id].concat(picked.map(function (e) { return e.id; })));
      shuffleList(pool).forEach(function (e) {
        if (picked.length >= 3) return;
        if (!e || used.has(e.id) || !labelOf(e)) return;
        used.add(e.id);
        picked.push(e);
      });
    }
    return [current].concat(picked).sort(function () { return Math.random() - 0.5; });
  }

  function quizResultWrongList(body) {
    if (!quiz.wrongEntries.length) {
      body.appendChild(el('div', 'quiz-result-note', 'Yanlışın yok, hepsini doğru bildin. 🎉'));
      return;
    }
    body.appendChild(el('div', 'similar-head', 'Yanlış yaptıkların'));
    const list = el('div', 'quiz-wrong-list');
    quiz.wrongEntries.forEach(function (entry) {
      const row = el('div', 'quiz-wrong-item');
      const info = el('div', 'quiz-wrong-info');
      const fa = el('div', 'quiz-wrong-fa', entry.fa);
      fa.setAttribute('dir', 'rtl');
      info.append(fa, el('div', 'quiz-wrong-tr', entry.tr));
      row.appendChild(info);
      const inFav = favorites.includes(entry.id);
      const add = el('button', 'fav-add-btn' + (inFav ? ' added' : ''), inFav ? '★ Favoride' : '☆ Favorilere ekle');
      add.type = 'button';
      add.disabled = inFav;
      add.title = inFav ? 'Bu kelime zaten favorilerinde' : 'Kelimeyi favori/tekrar listesine ekle';
      add.addEventListener('click', function () {
        addFavorite(entry.id);
        add.textContent = '★ Favoride';
        add.classList.add('added');
        add.disabled = true;
        toast('Favorilere eklendi');
      });
      row.appendChild(add);
      list.appendChild(row);
    });
    body.appendChild(list);
  }

  function renderQuizResult() {
    const body = $('#quizBody');
    body.innerHTML = '';
    const total = quiz.list.length;
    $('#quizProgress').textContent = (quiz.mode === 'smart' ? 'Akıllı tekrar · ' : 'Genel sözlük · ') + 'Tamamlandı';

    const score = el('div', 'score');
    score.appendChild(el('b', '', quiz.score + '/' + total));
    if (quiz.score === total) score.appendChild(el('div', '', 'Muhteşem! 🎉'));
    else if (quiz.score >= total / 2) score.appendChild(el('div', '', 'İyi gidiyorsun 👍'));
    else score.appendChild(el('div', '', 'Tekrar denemek ister misin?'));
    body.appendChild(score);

    if (quiz.mode === 'smart') {
      const due = dueFavoriteEntries().length;
      body.appendChild(el('div', 'quiz-result-note', quiz.fallback
        ? 'Tüm favorilerinle pratik yaptın.'
        : (due ? 'Yanlış cevaplar yarın tekrar sorulacak. ' + due + ' kelime kaldı.' : 'Bugünkü tekrarlarını tamamladın. ✨')));
    } else {
      quizResultWrongList(body);
    }

    const actions = el('div', 'quiz-actions');
    const again = el('button', 'primary-btn full', quiz.mode === 'smart' ? 'Tekrar başlat' : 'Yeni 10 soru');
    again.type = 'button';
    again.addEventListener('click', quiz.mode === 'smart' ? startSmartQuiz : startDictionaryQuiz);
    const back = el('button', 'secondary-btn full', 'Favorilere dön');
    back.type = 'button';
    back.addEventListener('click', function () { switchTab('favorites'); });
    actions.append(again, back);
    body.appendChild(actions);
  }

  function showQuestion() {
    quiz.answered = false;
    const body = $('#quizBody');
    if (!body) return;
    body.innerHTML = '';
    if (quiz.i >= quiz.list.length) {
      renderQuizResult();
      return;
    }

    $('#quizProgress').textContent = (quiz.mode === 'smart'
      ? (quiz.fallback ? 'Tüm favoriler · ' : 'Akıllı tekrar · ')
      : 'Genel sözlük · ') +
      (quiz.i + 1) + ' / ' + quiz.list.length + ' · ' + quiz.score + ' doğru';
    const current = quiz.list[quiz.i];
    const answer = quiz.dir === 'fa-tr' ? current.tr : current.fa;

    const word = el('div', 'quiz-word');
    const prompt = el('div', quiz.dir === 'fa-tr' ? 'fa' : 'tr', quiz.dir === 'fa-tr' ? current.fa : current.tr);
    if (quiz.dir === 'fa-tr') prompt.setAttribute('dir', 'rtl');
    word.appendChild(prompt);
    body.appendChild(word);

    const options = quizOptionsFor(current);
    const optBox = el('div', 'quiz-options');
    options.forEach(function (o) {
      const label = quiz.dir === 'fa-tr' ? o.tr : o.fa;
      const b = el('button', 'option', label);
      b.type = 'button';
      if (quiz.dir === 'tr-fa') b.setAttribute('dir', 'rtl');
      b.addEventListener('click', function () {
        if (quiz.answered) return;
        quiz.answered = true;
        const correct = o.id === current.id;
        if (correct) quiz.score++;
        b.classList.add(correct ? 'correct' : 'wrong');
        if (!correct) {
          const right = options.find(function (x) { return x.id === current.id; });
          const rightBtn = $$('.option', optBox).find(function (x) {
            return x.textContent === (quiz.dir === 'fa-tr' ? right.tr : right.fa);
          });
          if (rightBtn) rightBtn.classList.add('correct');
        }
        if (quiz.mode === 'smart') {
          // Aynı kelimenin oturum içinde tekrar sorulması kayıtlı tekrar tarihini
          // ikinci kez değiştirmez; ilk cevap esas alınır.
          if (!quiz.reviewedIds.has(current.id)) {
            quiz.reviewedIds.add(current.id);
            recordReviewAnswer(current.id, correct);
            if (!correct) requeueWrongQuestion(current);
          }
        } else if (!correct) {
          addWrongEntry(current);
        }
        const feedback = el('div', 'quiz-feedback', correct ? '✓ Doğru!' : '✗ Doğrusu: ' + answer);
        feedback.style.color = correct ? '#2e8b50' : 'var(--danger)';
        body.appendChild(feedback);
        setTimeout(function () { quiz.i++; showQuestion(); }, 1100);
      });
      optBox.appendChild(b);
    });
    body.appendChild(optBox);
  }

  /* ==================== Yerel tekrar hatırlatıcısı (offline) ==================== */
  // Bildirimler yalnızca cihazda planlanır. Firebase'e hiçbir okuma/yazma yapılmaz.
  // Gelecek günlerin tekrar sayıları yerel favori verisinden önceden hesaplanır;
  // uygulama kapalıyken de planlanan yerel bildirimler çalışır.

  const REVIEW_NOTIFICATION_BASE = 8100000;
  const REVIEW_NOTIFICATION_COUNT = 31;
  let reminderScheduleTimer = null;
  let reminderApplyToken = 0;

  function getLocalNotificationsPlugin() {
    try {
      const cap = window.Capacitor;
      if (!cap) return null;
      const headers = cap.PluginHeaders || [];
      const hasNative = headers.some(function (h) { return h && h.name === 'LocalNotifications'; });
      if (!hasNative) return null;
      if (!cap.Plugins) cap.Plugins = {};
      if (!cap.Plugins.LocalNotifications && typeof cap.registerPlugin === 'function') {
        cap.registerPlugin('LocalNotifications');
      }
      return cap.Plugins.LocalNotifications || null;
    } catch (e) {
      return null;
    }
  }

  function reminderTimeText() {
    return pad2(reminder.hour) + ':' + pad2(reminder.minute);
  }

  function syncReminderUI() {
    const toggle = $('#reminderEnabled');
    if (toggle) toggle.checked = !!reminder.enabled;
    const time = $('#reminderTime');
    if (time) time.value = reminderTimeText();
    const status = $('#reminderStatus');
    if (!status) return;
    if (!reminder.enabled) {
      status.textContent = 'Hatırlatıcı kapalı.';
      return;
    }
    const due = dueFavoritesCount();
    const native = !!getLocalNotificationsPlugin();
    status.textContent = 'Açık · Her gün ' + reminderTimeText() +
      ' · Bugün tekrar zamanı gelen ' + due + ' kelime var.' +
      (native ? '' : ' (Bu önizlemede arka plan bildirimi planlanamaz.)');
  }

  function openReminderSheet() {
    syncReminderUI();
    openSheet('reminderSheet');
  }

  function requestNotificationPermission() {
    const plugin = getLocalNotificationsPlugin();
    if (plugin) {
      return Promise.resolve()
        .then(function () { return plugin.checkPermissions(); })
        .then(function (perm) {
          if (perm && perm.display === 'granted') return true;
          return plugin.requestPermissions().then(function (res) {
            return !!(res && res.display === 'granted');
          });
        })
        .catch(function () { return false; });
    }
    if (typeof window !== 'undefined' && typeof window.Notification !== 'undefined') {
      if (window.Notification.permission === 'granted') return Promise.resolve(true);
      try {
        return window.Notification.requestPermission().then(function (res) { return res === 'granted'; })
          .catch(function () { return false; });
      } catch (e) { return Promise.resolve(false); }
    }
    return Promise.resolve(false);
  }

  function bindReminderNotifications() {
    const plugin = getLocalNotificationsPlugin();
    if (!plugin || typeof plugin.addListener !== 'function') return;
    plugin.addListener('localNotificationActionPerformed', function () {
      try {
        switchTab('favorites');
        renderFavorites();
      } catch (e) {}
    }).catch(function () {});
  }

  // Android 13+ bildirim izni requestNotificationPermission içinde istenir.
  // Android 12+ kesin alarm ayarı ayrıca kontrol edilir; kapalıysa sistem ayarına yönlendirilir.
  function prepareExactAlarms(plugin) {
    if (!plugin || typeof plugin.checkExactNotificationSetting !== 'function') {
      return Promise.resolve(true);
    }
    return Promise.resolve()
      .then(function () { return plugin.checkExactNotificationSetting(); })
      .then(function (res) {
        if (res && res.exact_alarm === 'granted') return true;
        if (typeof plugin.changeExactNotificationSetting !== 'function') return false;
        return Promise.resolve()
          .then(function () { return plugin.changeExactNotificationSetting(); })
          .then(function (second) { return !!(second && second.exact_alarm === 'granted'); })
          .catch(function () { return false; });
      })
      .catch(function () { return false; });
  }

  function handleReminderResume() {
    updateFavBadge();
    if (reminder.enabled) scheduleReminder();
    const sheet = document.getElementById('reminderSheet');
    if (sheet && !sheet.hidden) syncReminderUI();
    const favView = document.getElementById('view-favorites');
    if (favView && favView.classList.contains('active')) renderFavorites();
  }

  function cancelReminderNotifications(includeDelivered) {
    const plugin = getLocalNotificationsPlugin();
    if (!plugin) return Promise.resolve();
    return Promise.resolve()
      .then(function () { return plugin.getPending ? plugin.getPending() : { notifications: [] }; })
      .then(function (res) {
        const pending = (res && res.notifications) || [];
        const ours = pending.filter(function (n) {
          return n && n.id >= REVIEW_NOTIFICATION_BASE && n.id < REVIEW_NOTIFICATION_BASE + 1000;
        }).map(function (n) { return { id: n.id }; });
        if (!ours.length) return null;
        return plugin.cancel({ notifications: ours });
      })
      .catch(function () {})
      .then(function () {
        if (includeDelivered && plugin.removeAllDeliveredNotifications) {
          return plugin.removeAllDeliveredNotifications().catch(function () {});
        }
        return null;
      });
  }

  // Bugünden itibaren her gün için, o gün tekrar zamanı gelmiş olacak
  // (isLearned == false ve nextReviewDate <= gün) favori sayısı.
  function projectedDueCounts() {
    const records = favorites.map(function (id) {
      return reviewFor(id);
    }).filter(function (record) { return !record.isLearned; });
    const out = [];
    for (let d = 0; d < REVIEW_NOTIFICATION_COUNT; d++) {
      const key = addDaysKey(d);
      out.push({
        date: key,
        offset: d,
        count: records.filter(function (record) {
          return String(record.nextReviewDate) <= key;
        }).length,
      });
    }
    return out;
  }

  function applyReminderSchedule() {
    const token = ++reminderApplyToken;
    if (!reminder.enabled) return Promise.resolve();
    const plugin = getLocalNotificationsPlugin();
    if (!plugin) return Promise.resolve();
    return Promise.resolve()
      .then(function () { return plugin.checkPermissions(); })
      .then(function (perm) {
        if (token !== reminderApplyToken) return null;
        if (!perm || perm.display !== 'granted') return null;
        const plan = projectedDueCounts().filter(function (day) { return day.count >= 3; });
        return cancelReminderNotifications(false).then(function () {
          if (token !== reminderApplyToken || !plan.length) return null;
          if (plugin.createChannel) {
            return plugin.createChannel({
              id: 'review-reminders',
              name: 'Tekrar Hatırlatmaları',
              description: 'Favori kelime tekrar zamanı bildirimleri',
              importance: 3,
              visibility: 1,
            }).catch(function () {});
          }
          return null;
        }).then(function () {
          if (token !== reminderApplyToken || !plan.length) return null;
          const notifications = [];
          plan.forEach(function (day) {
            const at = new Date(day.date + 'T' + pad2(reminder.hour) + ':' + pad2(reminder.minute) + ':00');
            if (!isFinite(at.getTime()) || at.getTime() <= Date.now()) return;
            notifications.push({
              id: REVIEW_NOTIFICATION_BASE + day.offset,
              title: 'Farsça Tekrar Zamanı',
              body: 'Bugün gözden geçirmen gereken ' + day.count + ' favori kelimen var.',
              schedule: { at: at, allowWhileIdle: true },
              channelId: 'review-reminders',
              autoCancel: true,
              extra: { date: day.date, count: day.count },
            });
          });
          if (!notifications.length) return null;
          return plugin.schedule({ notifications: notifications });
        });
      })
      .catch(function (err) {
        console.warn('Yerel bildirim planlanamadı:', err);
      });
  }

  function scheduleReminder() {
    if (!reminder.enabled) return;
    if (reminderScheduleTimer) clearTimeout(reminderScheduleTimer);
    reminderScheduleTimer = setTimeout(function () {
      reminderScheduleTimer = null;
      applyReminderSchedule();
    }, 350);
  }

  function setReminderEnabled(on) {
    if (!on) {
      reminder.enabled = false;
      save(KEYS.reminder, reminder);
      syncReminderUI();
      cancelReminderNotifications(true).then(function () {
        toast('Hatırlatıcı kapatıldı');
      });
      return;
    }
    const plugin = getLocalNotificationsPlugin();
    if (!plugin) {
      reminder.enabled = false;
      save(KEYS.reminder, reminder);
      syncReminderUI();
      toast('Arka plan bildirimi yalnızca mobil uygulamada planlanabilir');
      return;
    }
    requestNotificationPermission().then(function (ok) {
      if (!ok) {
        reminder.enabled = false;
        save(KEYS.reminder, reminder);
        syncReminderUI();
        toast('Bildirim izni verilmedi');
        return;
      }
      return prepareExactAlarms(plugin).then(function (exactOk) {
        reminder.enabled = true;
        save(KEYS.reminder, reminder);
        syncReminderUI();
        return applyReminderSchedule().then(function () {
          toast(exactOk
            ? 'Hatırlatıcı açıldı · ' + reminderTimeText()
            : 'Hatırlatıcı açıldı · kesin alarm izni verilmedi, bildirim yaklaşık saatte gelebilir');
        });
      });
    });
  }

  /* ============================== İçe / dışa aktarma ============================== */

  function parseCSV(text) {
    const rows = [];
    let row = [], cell = '', quoted = false;
    // Ayırıcıyı otomatik algıla (virgül / noktalı virgül / tab) - ilk satıra bak.
    const firstLine = String(text || '').split(/\r?\n/, 1)[0] || '';
    const counts = { ',': 0, ';': 0, '\t': 0 };
    let q = false;
    for (let i = 0; i < firstLine.length; i++) {
      const ch = firstLine[i];
      if (ch === '"') q = !q;
      else if (!q && Object.prototype.hasOwnProperty.call(counts, ch)) counts[ch]++;
    }
    let delim = ',';
    if (counts[';'] > counts[delim]) delim = ';';
    if (counts['\t'] > counts[delim]) delim = '\t';

    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === delim) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        if (row.some((x) => x.trim())) rows.push(row);
        row = [];
      } else cell += c;
    }
    row.push(cell);
    if (row.some((x) => x.trim())) rows.push(row);
    return rows;
  }

  function normalizeImported(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const get = (...names) => {
      for (const n of names) {
        const v = raw[n];
        if (v != null && String(v).trim()) return String(v).trim();
      }
      return '';
    };
    const fa = get('fa', 'farsça', 'farsça kelime', 'persian', 'word_fa', 'word');
    const tr = get('tr', 'türkçe', 'türkçe karşılık', 'turkish', 'translation', 'meaning', 'word_tr');
    if (!fa || !tr) return null;
    return {
      id: get('id') || (fa + '::' + tr),
      fa, tr,
      pron: get('pron', 'telaffuz', 'pronunciation'),
      pos: get('pos', 'tür', 'part of speech'),
      cat: get('cat', 'kategori', 'category'),
      exFa: get('exFa', 'exfa', 'örnek_fa', 'ornek_fa', 'example_fa'),
      exTr: get('exTr', 'extr', 'örnek_tr', 'ornek_tr', 'example_tr'),
      custom: true,
    };
  }

  // CSV başlıklarını tek bir kanonik ada çevir. normTr() küçük harfe indirdiği
  // için exFa/exTr gibi camelCase alanlar aksi hâlde kayboluyordu.
  const IMPORT_HEADER_KEYS = {
    fa: 'fa', farsca: 'fa', persian: 'fa', word_fa: 'fa', word: 'fa', farsca_kelime: 'fa',
    tr: 'tr', turkce: 'tr', turkish: 'tr', translation: 'tr', meaning: 'tr', word_tr: 'tr', turkce_karsilik: 'tr', anlam: 'tr',
    pron: 'pron', telaffuz: 'pron', okunus: 'pron', okunusu: 'pron', pronunciation: 'pron',
    pos: 'pos', tur: 'pos', 'part of speech': 'pos',
    cat: 'cat', kategori: 'cat', category: 'cat',
    exfa: 'exFa', ornek_fa: 'exFa', example_fa: 'exFa',
    extr: 'exTr', ornek_tr: 'exTr', example_tr: 'exTr',
    id: 'id',
  };

  function csvBlockToItems(lines) {
    const rows = parseCSV(lines.join('\n'));
    if (!rows.length) return [];
    const rawHead = rows[0].map(function (x) { return normTr(x); });
    const head = rawHead.map(function (x) { return IMPORT_HEADER_KEYS[x] || x; });
    const known = new Set(['fa','tr','pron','pos','cat','exFa','exTr','id']);
    const knownCount = head.filter(function (k) { return known.has(k); }).length;
    const hasFaTr = head.includes('fa') && (head.includes('tr') || head.includes('meaning'));
    const looksLikeHeader = hasFaTr || knownCount >= 2 || rawHead.some(function (x) { return IMPORT_HEADER_KEYS[x]; });
    if (looksLikeHeader && rows.length > 1) {
      lastImportHeaderRows += 1;
      const keys = head;
      return rows.slice(1).map((cells) => {
        const o = {};
        keys.forEach((k, i) => { if (cells[i] != null) o[k] = cells[i]; });
        return o;
      });
    }
    const keys = ['fa', 'tr', 'pron', 'pos', 'cat', 'exFa', 'exTr'];
    return rows.map((cells) => {
      const o = {};
      keys.forEach((k, i) => { if (cells[i] != null) o[k] = cells[i]; });
      return o;
    });
  }

  let lastImportSkipped = 0;
  let lastImportHeaderRows = 0;

  function trHints() {
    const map = new Map();
    pool.forEach((e) => {
      if (!e.nfa || !e.ntr) return;
      if (!map.has(e.nfa)) map.set(e.nfa, new Set());
      map.get(e.nfa).add(e.ntr);
    });
    return map;
  }

  // "Farsça - Türkçe - Telaffuz" sırası bozulmuş satırları kurtarmaya çalışır.
  function dashParts(s, hints) {
    const parts = s.split(' - ').map((x) => x.trim()).filter(Boolean);
    if (!parts.length) return null;
    const a = parts[0] || '';
    const b = parts[1] || '';
    const c = parts[2] || '';
    const o = {};
    if (FA_RE.test(b) && !FA_RE.test(a)) {
      // Farsça ikinci alan: "anlam - فارسça - telaffuz"
      o.fa = b;
      const known = hints.get(normFa(b));
      if (known && known.has(normTr(c)) && !known.has(normTr(a))) { o.tr = c; o.pron = a; }
      else { o.tr = a; o.pron = c; }
    } else {
      o.fa = a;
      if (parts.length >= 3) {
        const known = hints.get(normFa(a));
        // "فارسça - telaffuz - anlam" yazılmışsa anlamı yerine koy
        if (known && known.has(normTr(c)) && !known.has(normTr(b))) { o.tr = c; o.pron = b; }
        else { o.tr = b; o.pron = c; }
      } else {
        o.tr = b;
        if (c) o.pron = c;
      }
    }
    if (parts[3]) o.pos = parts[3];
    return o;
  }

  function parseImport(text) {
    const t = String(text || '').trim();
    lastImportSkipped = 0;
    lastImportHeaderRows = 0;
    if (!t) return [];
    const rawLines = t.split(/\r?\n/).filter((x) => x.trim()).length;
    let items;
    if (t[0] === '[' || t[0] === '{') {
      const json = JSON.parse(t);
      items = Array.isArray(json) ? json : [json];
    } else {
      items = [];
      let csvLines = [];
      const hints = trHints();
      const keys = ['fa', 'tr', 'pron', 'pos', 'cat', 'exFa', 'exTr'];
      const flushCsv = () => {
        if (csvLines.length) items = items.concat(csvBlockToItems(csvLines));
        csvLines = [];
      };
      t.split(/\r?\n/).forEach((line) => {
        const s = line.trim();
        if (!s) return;
        if (s.includes(' - ') && !s.includes(',')) {
          // Her satır ayrı bir kelime: "کتاب - kitap - ketab"
          flushCsv();
          const o = dashParts(s, hints);
          if (o) items.push(o);
        } else if (s.includes('|')) {
          flushCsv();
          const o = {};
          s.split('|').forEach((cell, i) => { if (keys[i]) o[keys[i]] = cell.trim(); });
          items.push(o);
        } else {
          csvLines.push(s);
        }
      });
      flushCsv();
    }
    // Her satır kendi kimliğiyle ayrı bir kelime olur; aramada tek tek çıkar.
    const prepared = items.map(normalizeImported).filter(Boolean).map(prepare);
    if (t[0] !== '[' && t[0] !== '{') lastImportSkipped = Math.max(0, rawLines - lastImportHeaderRows - prepared.length);
    return prepared;
  }

  function saveCustom() {
    save(KEYS.custom, custom.map((x) => ({
      id: x.id, fa: x.fa, tr: x.tr, pron: x.pron,
      pos: x.pos, cat: x.cat, exFa: x.exFa, exTr: x.exTr, custom: true,
    })));
  }

  function upsert(items, skipCloud) {
    const map = new Map(custom.map((x) => [x.id, prepare(x)]));
    const before = new Set(custom.map((x) => x.id));
    items.forEach((x) => map.set(x.id, x));
    custom = Array.from(map.values());
    saveCustom();
    if (!skipCloud) items.forEach(function (x) { if (!before.has(x.id)) queueForCloud(x); });
    refreshPool();
    renderResults();
    renderFavorites();
  }

  function doImport(text) {
    let items;
    try {
      items = parseImport(text);
    } catch (e) {
      $('#importMsg').textContent = 'Dosya okunamadı: ' + e.message;
      return;
    }
    if (!items.length) {
      $('#importMsg').textContent = 'Geçerli kelime bulunamadı. "fa" ve "tr" alanları gerekli.';
      return;
    }
    if (cloudAuthed && isAdmin) { cloudBulkImport(text); return; }
    upsert(items);
    const skipped = lastImportSkipped ? ' · ' + lastImportSkipped + ' satır atlandı (Farsça veya Türkçe eksik)' : '';
    $('#importMsg').textContent = items.length + ' satır = ' + items.length + ' ayrı kelime eklendi/güncellendi. Toplam: ' + pool.length + skipped;
    $('#pasteArea').value = '';
    toast(items.length + ' kelime eklendi');
  }

  const ADD_INTRO_HTML = '- Eklemek istediğiniz kelimeyi ve telaffuzunu belirtilen yerlere giriniz. (Farsça ve Türkçe)<br>- Dilerseniz eklediğiniz kelimeyle Farsça ve Türkçe örnek cümle de girebilirsiniz.';
  const SUGGEST_INTRO_HTML = 'Yanlış olduğunu düşündüğün alanları düzelt ve gönder. Değişiklik yönetici onayına kadar sözlükte görünmez.';
  const SUGGEST_FIELDS = ['fa', 'tr', 'pron', 'pos', 'exFa', 'exTr'];

  function resetAddSheet() {
    editingLocal = null;
    editingSuggestion = null;
    $('#addSheet .sheet-head h2').textContent = 'Kelime ekle';
    $('#btnAddOne').textContent = 'Kelimeyi kaydet';
    const intro = $('#addSheetIntro');
    if (intro) intro.innerHTML = ADD_INTRO_HTML;
    ['#newFa', '#newTr', '#newPron', '#newPos', '#newExFa', '#newExTr'].forEach((s) => { $(s).value = ''; });
    $('#addOneMsg').textContent = '';
  }

  // Düzenlenen kelimenin buluttaki gerçek belge kimliğini bul.
  // Gömülü/kullanıcı kelimesi aynı anahtarla bulutta da olabilir.
  function cloudDocIdFor(entry) {
    if (!entry) return '';
    if (entry.docId) return entry.docId;
    const key = seedKey(entry);
    const hit = (approvedCloud || []).find(function (x) { return seedKey(x) === key; });
    if (hit) return hit.docId || hit.id || '';
    if (!entry.seed && !entry.custom) return entry.id || '';
    // Önbellekte yoksa eski fa::tr belgesini yine de temizlemeyi dene.
    // Yoksa Firestore'da silme işlemi zararsızdır.
    return String(entry.fa || '') + '::' + String(entry.tr || '');
  }

  function openWordEdit(entry) {
    if (!(isAdmin && cloudAuthed)) { toast('Düzeltme sadece yönetici içindir'); return; }
    editingLocal = {
      id: entry.id,
      docId: cloudDocIdFor(entry),
      seed: !!entry.seed,
      seedKey: entry._seedKey || seedKey(entry),
      original: { fa: entry.fa, tr: entry.tr, pron: entry.pron, pos: entry.pos, cat: entry.cat, exFa: entry.exFa, exTr: entry.exTr }
    };
    $('#addSheet .sheet-head h2').textContent = entry.seed ? 'Gömülü kelimeyi düzelt' : 'Kelimeyi düzenle';
    $('#btnAddOne').textContent = 'Kaydet';
    $('#newFa').value = entry.fa || '';
    $('#newTr').value = entry.tr || '';
    $('#newPron').value = entry.pron || '';
    $('#newPos').value = entry.pos || '';
    $('#newExFa').value = entry.exFa || '';
    $('#newExTr').value = entry.exTr || '';
    $('#addOneMsg').textContent = entry.seed ? 'Gömülü kelimeyi düzelt: kaydedince bu cihazda override edilir; yöneticiysen buluta da yazılır.' : '';
    openSheet('addSheet');
    setTimeout(() => $('#newFa').focus(), 60);
  }

  function saveSuggested() { save(KEYS.suggested, suggestedIds.slice(0, 5000)); }

  function openSuggestion(entry) {
    const id = entry.id || (normFaStrict(entry.fa) + '::' + normTr(entry.tr));
    if (suggestedIds.includes(id)) { toast('Bu kelime için önerin zaten gönderildi'); return; }
    editingSuggestion = {
      id: id,
      targetId: entry.docId || entry.id || id,
      targetSeed: !!entry.seed,
      seedKey: entry._seedKey || seedKey(entry),
      original: {
        fa: entry.fa || '', tr: entry.tr || '', pron: entry.pron || '', pos: entry.pos || '',
        cat: entry.cat || '', exFa: entry.exFa || '', exTr: entry.exTr || ''
      }
    };
    $('#addSheet .sheet-head h2').textContent = 'Düzeltme öner';
    $('#btnAddOne').textContent = 'Öneriyi gönder';
    const intro = $('#addSheetIntro');
    if (intro) intro.innerHTML = SUGGEST_INTRO_HTML;
    $('#newFa').value = entry.fa || '';
    $('#newTr').value = entry.tr || '';
    $('#newPron').value = entry.pron || '';
    $('#newPos').value = entry.pos || '';
    $('#newExFa').value = entry.exFa || '';
    $('#newExTr').value = entry.exTr || '';
    $('#addOneMsg').textContent = '';
    openSheet('addSheet');
    setTimeout(() => $('#newFa').focus(), 60);
  }

  function submitSuggestion() {
    if (!editingSuggestion) return;
    const fa = $('#newFa').value.trim();
    const tr = $('#newTr').value.trim();
    if (!fa || !tr) { $('#addOneMsg').textContent = 'Farsça ve Türkçe alanları zorunlu.'; return; }
    const suggested = {
      fa: fa, tr: tr,
      pron: normalizePron(fa, $('#newPron').value.trim()),
      pos: $('#newPos').value.trim(),
      cat: editingSuggestion.original.cat || '',
      exFa: $('#newExFa').value.trim(),
      exTr: $('#newExTr').value.trim(),
    };
    const changed = SUGGEST_FIELDS.some(function (k) {
      return String(suggested[k] || '') !== String(editingSuggestion.original[k] || '');
    });
    if (!changed) {
      $('#addOneMsg').textContent = 'En az bir alanı değiştirmelisin.';
      return;
    }
    if (suggestedIds.includes(editingSuggestion.id)) {
      $('#addOneMsg').textContent = 'Bu kelime için önerin zaten gönderildi.';
      return;
    }
    outbox.push({
      id: 'fix::' + editingSuggestion.id,
      kind: 'fix',
      suggestionKey: editingSuggestion.id,
      targetId: editingSuggestion.targetId,
      targetSeed: editingSuggestion.targetSeed,
      seedKey: editingSuggestion.seedKey,
      original: editingSuggestion.original,
      suggested: suggested,
    });
    saveOutbox();
    if (!suggestedIds.includes(editingSuggestion.id)) suggestedIds.push(editingSuggestion.id);
    saveSuggested();
    const msg = 'Önerin gönderildi. Yönetici inceleyene kadar sözlük değişmez.';
    resetAddSheet();
    closeSheet('addSheet');
    $('#addOneMsg').textContent = msg;
    toast('Düzeltme önerin gönderildi');
    renderResults();
    syncCloud();
  }

  function addOne() {
    if (editingSuggestion) { submitSuggestion(); return; }
    const fa = $('#newFa').value.trim();
    const tr = $('#newTr').value.trim();
    if (!fa || !tr) {
      $('#addOneMsg').textContent = 'Farsça ve Türkçe alanları zorunlu.';
      return;
    }
    const pron = normalizePron(fa, $('#newPron').value.trim());
    const pos = $('#newPos').value.trim();
    const cat = editingLocal ? (editingLocal.original.cat || '') : '';
    const exFa = $('#newExFa').value.trim();
    const exTr = $('#newExTr').value.trim();
    const entry = prepare({ fa, tr, pron, pos, cat, exFa, exTr, custom: true });
    const clearForm = function () {
      resetAddSheet();
      $('#newFa').focus();
    };

    if (editingLocal) {
      const wasSeed = !!editingLocal.seed;
      const oldId = editingLocal.id;
      const oldSeedKey = editingLocal.seedKey;
      const oldKey = normFaStrict(editingLocal.original.fa) + '|' + normTr(editingLocal.original.tr);
      const newKey = normFaStrict(fa) + '|' + normTr(tr);

      // Aynı Farsça-Türkçe çiftine dönüştürmek yeni bir kopya üretmesin.
      if (newKey !== oldKey) {
        const clash = pool.find(function (x) {
          return x.id !== editingLocal.id && normFaStrict(x.fa) === normFaStrict(fa) && normTr(x.tr) === normTr(tr);
        });
        if (clash) {
          $('#addOneMsg').textContent = 'Bu Farsça-Türkçe çifti zaten var: ' + fa + ' — ' + tr;
          return;
        }
      }

      const applyLocalOverride = function (msg, res) {
        if (res && res.id) entry.id = res.id;
        // Eski custom override'ı temizle (fa/tr değiştiyse)
        custom = custom.filter(function (x) { return !(normFaStrict(x.fa) + '|' + normTr(x.tr) === oldKey && x.id !== entry.id); });
        // Eski bulut kaydını yerel listeden hemen düşür; senkronizasyon gelene kadar çift görünmesin.
        approvedCloud = (approvedCloud || []).filter(function (x) {
          const xid = x.docId || x.id;
          if (res && res.oldId && xid === res.oldId) return false;
          return !(normFa(x.fa) + '|' + normTr(x.tr) === oldKey);
        });
        save(KEYS.cloud, approvedCloud);
        // favori/geçmiş id taşınması (tekrar verisi de yeni id'ye taşınır)
        if (oldId !== entry.id) {
          const moved = new Set();
          favorites = favorites.map(function (id) { return id === oldId ? entry.id : id; })
            .filter(function (id) {
              if (moved.has(id)) return false;
              moved.add(id);
              return true;
            });
          if (favReview && Object.prototype.hasOwnProperty.call(favReview, oldId)) {
            favReview[entry.id] = favReview[oldId];
            delete favReview[oldId];
          }
          save(KEYS.favs, favorites);
          save(KEYS.favReview, favReview);
        }
        if (wasSeed && oldSeedKey && oldSeedKey !== newKey) {
          hiddenSeeds = Array.from(new Set(hiddenSeeds.concat([oldSeedKey])));
          saveHiddenSeeds();
          try {
            if (window.AppCloud && AppCloud.hideSeed) AppCloud.hideSeed(oldSeedKey).catch(function () {});
          } catch (e) {}
        }
        upsert([entry], true);
        clearForm();
        $('#addOneMsg').textContent = msg;
        renderResults(); renderFavorites();
      };

      if (!(cloudAuthed && isAdmin && window.AppCloud)) {
        $('#addOneMsg').textContent = 'Düzeltme sadece yönetici içindir.';
        return;
      }
      $('#addOneMsg').textContent = 'Buluta yazılıyor…';
      const data = { fa: fa, tr: tr, pron: pron, pos: pos, cat: cat, exFa: exFa, exTr: exTr };
      try {
        AppCloud.replaceApproved(editingLocal.docId || '', data).then(function (res) {
          applyLocalOverride(wasSeed ? 'Gömülü kelime düzeltildi ve buluta yazıldı.' : 'Kelime güncellendi.', res);
          toast(wasSeed ? 'Gömülü kelime düzeltildi' : 'Kelime güncellendi');
        }).catch(function (e) { $('#addOneMsg').textContent = e.message || 'Bulut hatası'; });
      } catch (e) { $('#addOneMsg').textContent = e.message || 'Bağlantı hatası'; }
      return;
    }

    if (cloudAuthed && isAdmin && window.AppCloud) {
      // Önce yerelde göster (anında geri bildirim), buluta yazmayı arkada yap.
      // Yazma başarısız olursa yerel kayıt geri alınır ve form eski hâline döner.
      upsert([entry], true);
      clearForm();
      $('#addOneMsg').textContent = 'Eklendi: ' + fa + ' — ' + tr + ' · Buluta yazılıyor…';
      toast('Kelime eklendi');
      const revert = function () {
        custom = custom.filter(function (x) { return x.id !== entry.id; });
        saveCustom();
        refreshPool();
        renderResults();
        renderFavorites();
        $('#newFa').value = fa; $('#newTr').value = tr; $('#newPron').value = pron;
        $('#newPos').value = pos; $('#newExFa').value = exFa; $('#newExTr').value = exTr;
      };
      try {
        AppCloud.upsertApproved([{ fa: fa, tr: tr, pron: pron, pos: pos, cat: '', exFa: exFa, exTr: exTr }]).then(function () {
          $('#addOneMsg').textContent = 'Onaylı olarak eklendi: ' + fa + ' — ' + tr;
        }).catch(function (e) {
          revert();
          $('#addOneMsg').textContent = friendlyCloudError(e, 'Kelime buluta yazılamadı');
        });
      } catch (e) {
        revert();
        $('#addOneMsg').textContent = friendlyCloudError(e, 'Kelime buluta yazılamadı');
      }
      return;
    }

    // Misafir eklemesi: aynı kelime zaten varsa gereksiz pending kaydı oluşturma.
    const addAsGuest = function () {
      upsert([entry]);
      clearForm();
      $('#addOneMsg').textContent = 'Eklendi: ' + fa + ' — ' + tr + ' · Onay bekliyor · Toplam: ' + pool.length;
      toast('Kelime eklendi');
    };
    const duplicate = function () {
      $('#addOneMsg').textContent = 'Bu kelime zaten sözlükte: ' + fa + ' — ' + tr;
    };
    const localDup = pool.some(function (x) {
      return normFaStrict(x.fa) === normFaStrict(fa) && normTr(x.tr) === normTr(tr);
    });
    if (localDup) { duplicate(); return; }
    if (!window.AppCloud || !AppCloud.isReady() || navigator.onLine === false || !AppCloud.existsApproved) {
      addAsGuest();
      return;
    }
    $('#addOneMsg').textContent = 'Kontrol ediliyor…';
    try {
      // docId/wordId ham fa::tr kullandigi icin ham anahtarla kontrol et (hareke/آ farki korunur)
      AppCloud.existsApproved(fa.trim() + '::' + tr.trim()).then(function (exists) {
        if (exists) { duplicate(); return; }
        addAsGuest();
      }).catch(addAsGuest);
    } catch (e) { addAsGuest(); }
  }

  function download(filename, text, mimeType) {
    const type = mimeType || (/\.csv$/i.test(filename) ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8');
    const blob = new Blob([text], { type: type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  /* ============================== Ayarların uygulanması ============================== */

  function applySettings() {
    if (settings.appName === 'Farsça Türkçe Sözlük' || settings.appName === 'Kolay Farsça Sözlük') settings.appName = DEFAULT_SETTINGS.appName;
    if (settings.subtitle === 'Çift yönlü · Çevrimdışı · Senin sözlüğün' || settings.subtitle === 'Senin sözlüğün') settings.subtitle = '';
    const root = document.documentElement;
    const dark = settings.theme === 'dark' ||
      (settings.theme === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    root.dataset.theme = dark ? 'dark' : 'light';
    root.dataset.font = settings.font;
    root.style.setProperty('--accent', settings.color);
    const rgb = hexToRgb(settings.color);
    root.style.setProperty('--on-accent', onAccent(rgb));
    root.style.setProperty('--accent-soft', 'rgba(' + rgb + ',.14)');
    applyBranding();

    const dirAuto = settings.dir === 'auto';
    const dirAutoBtn = $('#btnDirAuto');
    const dirToggleBtn = $('#btnDirToggle');
    const dirToggleLabel = $('#dirToggleLabel');
    const dirCurrent = settings.dir === 'tr-fa' ? 'Türkçe → Farsça' : 'Farsça → Türkçe';
    const dirNext = settings.dir === 'tr-fa' ? 'Farsça → Türkçe' : 'Türkçe → Farsça';
    if (dirAutoBtn) dirAutoBtn.classList.toggle('active', dirAuto);
    if (dirToggleBtn) {
      dirToggleBtn.classList.toggle('active', !dirAuto);
      dirToggleBtn.title = dirAuto
        ? 'Arama yönü: otomatik. Dokununca ' + dirCurrent + ' yönüne geçer.'
        : 'Arama yönü: ' + dirCurrent + '. Dokununca ' + dirNext + ' yönüne geçer.';
      dirToggleBtn.setAttribute('aria-label', dirToggleBtn.title);
    }
    if (dirToggleLabel) dirToggleLabel.textContent = dirCurrent;
    syncSettingsUI();
  }

  // Uygulama adı/alt başlık marka alanıdır: sadece yönetici değiştirebilir.
  // Misafirde kayıtlı özel ad olsa bile başlık varsayılan olarak kalır; admin girişinde geri gelir.
  function applyBranding() {
    const name = isAdmin ? (settings.appName || DEFAULT_SETTINGS.appName) : DEFAULT_SETTINGS.appName;
    const sub = isAdmin ? (settings.subtitle || '') : '';
    $('#appTitle').textContent = name;
    $('#appSubtitle').textContent = sub;
    document.title = name;
  }

  function hexToRgb(hex) {
    const m = String(hex).replace('#', '');
    const v = m.length === 3 ? m.split('').map((c) => c + c).join('') : m;
    const n = parseInt(v, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].join(',');
  }

  // Vurgu rengi açıksa koyu metin, koyuysa beyaz metin kullan (kontrast için).
  function onAccent(rgb) {
    const p = String(rgb || '').split(',').map(Number);
    if (p.length !== 3 || p.some((n) => !isFinite(n))) return '#fff';
    const lum = 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
    return lum > 165 ? '#0b1c30' : '#fff';
  }

  function syncSettingsUI() {
    $('#setAppName').value = settings.appName;
    const ver = $('#appVersionText'); if (ver) ver.textContent = 'v' + APP_VERSION;
    $('#setSubtitle').value = settings.subtitle;
    $('#setExamples').checked = !!settings.examples;
    $('#setOnlyCustom').checked = !!settings.onlyCustom;
    $$('#setTheme button').forEach((b) => b.classList.toggle('active', b.dataset.value === settings.theme));
    $$('#setColor button').forEach((b) => b.classList.toggle('active', b.dataset.value === settings.color));
    $$('#setFont button').forEach((b) => b.classList.toggle('active', b.dataset.value === settings.font));
    const backup = document.getElementById('cloudBackupField');
    if (backup) backup.hidden = !isAdmin;
  }

  function commitSettings() {
    save(KEYS.settings, settings);
    applySettings();
  }

  function openSheet(id) {
    const node = $('#' + id);
    if (!node) return;
    node.hidden = false;
    if (sheetStack.indexOf(id) === -1) sheetStack.push(id);
  }

  function closeSheet(id) {
    const node = $('#' + id);
    if (!node) return;
    node.hidden = true;
    const i = sheetStack.indexOf(id);
    if (i !== -1) sheetStack.splice(i, 1);
    if (id === 'storyWordSheet') {
      storyPopoverEntryId = null;
      $$('.story-token.active').forEach(function (n) { n.classList.remove('active'); });
    }
  }

  function getAppPlugin() {
    try {
      const cap = window.Capacitor;
      if (!cap) return null;
      const headers = cap.PluginHeaders || [];
      const hasNative = headers.some(function (h) { return h && h.name === 'App'; });
      if (!hasNative) return null; // tarayıcı önizlemesi
      if (!cap.Plugins) cap.Plugins = {};
      if (!cap.Plugins.App && typeof cap.registerPlugin === 'function') cap.registerPlugin('App');
      return cap.Plugins.App || null;
    } catch (e) {
      return null;
    }
  }

  // Android geri tuşu / Escape için tek gezinme noktası.
  function handleBack() {
    if (storyPopover) {
      closeStoryPopover();
      return;
    }
    if (sheetStack.length) {
      closeSheet(sheetStack[sheetStack.length - 1]);
      return;
    }
    // "Geri" açık hikayeyi kapatır (yalnızca okuma sekmesi görünürken).
    if (openStoryId) {
      const readingView = $('#view-reading');
      if (readingView && readingView.classList.contains('active')) {
        const card = $$('#readingList .story-card').find(function (n) { return n.dataset.storyId === openStoryId; });
        const body = card ? $('.story-body', card) : null;
        if (body && !body.hidden) {
          const arrow = $('.story-arrow', card);
          const summary = $('.story-summary', card);
          body.hidden = true;
          if (arrow) arrow.textContent = '▾';
          if (summary) summary.setAttribute('aria-expanded', 'false');
          openStoryId = null;
          closeStoryPopover();
          return;
        }
        openStoryId = null;
      }
    }
    if (tabStack.length > 1) {
      tabStack.pop();
      switchTab(tabStack[tabStack.length - 1]);
      return;
    }
    try {
      const app = getAppPlugin();
      if (app && typeof app.exitApp === 'function') {
        app.exitApp();
        return;
      }
    } catch (e) {}
    // Tarayıcı önizlemesinde native çıkış yok; zaten ana sayfayı gösteriyoruz.
  }

  function applyAdmin() {
    $('#adminTools').hidden = !isAdmin;
    if (!isAdmin) closeSheet('importSheet');
    const branding = $('#brandingFields');
    if (branding) branding.hidden = !isAdmin;
    const wipe = $('#btnWipeCloud');
    if (wipe) wipe.hidden = !(isAdmin && cloudAuthed && window.AppCloud && AppCloud.isAdmin());
    const backup = document.getElementById('cloudBackupField');
    if (backup) backup.hidden = !isAdmin;
    applyBranding();
    // Okuma pratiğindeki yönetici araçları oturum durumuna göre anında güncellenir.
    if ($('#view-reading')) {
      try { renderReading(); } catch (e) { console.warn('renderReading failed:', e); }
    }
  }

  function adminLogin() {
    const value = $('#adminPin').value.trim();
    if (value === ADMIN_PIN) {
      $('#adminPin').value = '';
      $('#adminMsg').textContent = '';
      closeSheet('adminSheet');
      if (window.AppCloud && AppCloud.isReady()) {
        $('#cloudEmail').value = '';
        $('#cloudPass').value = '';
        $('#cloudLoginMsg').textContent = '';
        openSheet('cloudLoginSheet');
        setTimeout(function () { $('#cloudEmail').focus(); }, 60);
      } else {
        isAdmin = true;
        applyAdmin();
        openSheet('importSheet');
        toast('Yönetici girişi yapıldı');
      }
    } else {
      $('#adminMsg').textContent = 'PIN hatalı.';
      $('#adminPin').value = '';
      $('#adminPin').focus();
    }
  }

  function adminLogout() {
    isAdmin = false;
    cloudAuthed = false;
    applyAdmin();
    try { if (window.AppCloud) AppCloud.signOut(); } catch (e) {}
    toast('Yönetici çıkışı yapıldı');
  }

  /* ============================== Bulut / Firebase ============================== */

  function saveSubmitted() { save(KEYS.submitted, submittedIds); }
  function saveOutbox() { save(KEYS.outbox, outbox); }

  // Kullanıcının eklediği kelimeyi yerel kuyruğa al ve buluta göndermeyi dene.
  function queueForCloud(entry) {
    const id = entry.id || (normFaStrict(entry.fa) + '::' + normTr(entry.tr));
    if (!submittedIds.includes(id)) { submittedIds.push(id); saveSubmitted(); }
    if (!outbox.some((x) => x.id === id)) {
      outbox.push({ id: id, fa: entry.fa, tr: entry.tr, pron: entry.pron, pos: entry.pos, cat: entry.cat, exFa: entry.exFa, exTr: entry.exTr });
      saveOutbox();
    }
    syncCloud();
  }

  // Kuyruktaki kelimeleri gönder, onaylı kelimeleri çek, arayüzü yenile.
  let syncInFlight = null;
  let syncNeedForce = false;
  let autoSyncPaused = false; // toplu içe aktarma sırasında 15 sn'lik kontrol duraklar
  function syncCloud(force) {
    if (syncInFlight) {
      if (force) syncNeedForce = true;
      return syncInFlight;
    }
    const run = (function () {
      if (!window.AppCloud || !AppCloud.isReady()) {
        if (force) toast('Bulut bağlantısı hazır değil (ayarları / interneti kontrol edin).');
        return Promise.resolve(false);
      }
      // 1) Önce bekleyen yerel yazmaları gönder (cihazda olup buluta gitmemiş).
      const writes = outbox.slice().map(function (item) {
        try {
          const send = (item.kind === 'fix' && AppCloud.submitSuggestion)
            ? AppCloud.submitSuggestion(item)
            : AppCloud.submit(item);
          return send.then(function () {
            outbox = outbox.filter(function (x) { return x.id !== item.id; });
            saveOutbox();
            return { ok: true };
          }).catch(function (e) {
            console.warn('AppCloud outbox write failed:', item && item.id, e);
            return { ok: false, err: e };
          });
        } catch (e) { return Promise.resolve({ ok: false, err: e }); }
      });

      return Promise.all(writes).then(function (writeResults) {
        const failed = (writeResults || []).filter(function (r) { return r && r.ok === false; }).length;
        if (force && failed) toast(failed + ' bekleyen kayıt gönderilemedi (sonra tekrar denenecek).');

        // 2) Admin ise local custom kelimelerden bulutta olmayanları önce buluta yaz
        // (bulut eski verisi yerel eklemeleri silmesin).
        const pushLocal = function () {
          if (!(isAdmin && cloudAuthed && AppCloud.isAdmin && AppCloud.isAdmin())) return Promise.resolve();
          const cloudIds = new Set((approvedCloud || []).map(function (x) { return x.wordId || normFaStrict(x.fa) + '::' + normTr(x.tr); }));
          // Buluttan silinmiş (tombstone) kayıtları yerelden geri itme.
          let dead = new Set();
          try { dead = new Set((AppCloud.tombstoned ? AppCloud.tombstoned() : []) || []); } catch (e) {}
          const missing = (custom || []).filter(function (x) {
            const id = x.wordId || normFaStrict(x.fa) + '::' + normTr(x.tr);
            if (!id || id === '::' || cloudIds.has(id)) return false;
            if (dead.has(id) || dead.has(x.id)) return false;
            return true;
          }).map(function (x) { return { fa: x.fa, tr: x.tr, pron: x.pron, pos: x.pos, cat: x.cat, exFa: x.exFa, exTr: x.exTr }; });
          if (!missing.length) return Promise.resolve();
          try { return AppCloud.upsertApproved(missing); } catch (e) { return Promise.resolve(); }
        };

        return pushLocal().then(function () {
          // 3) Sonra buluttan delta çek + yerel önbellekle birleştir.
          try { return AppCloud.pull(!!force); } catch (e) { return Promise.reject(e); }
        });
      }).then(function (list) {
        if (Array.isArray(list)) {
          approvedCloud = list;
          save(KEYS.cloud, list);
          const approvedIds = new Set(list.map(function (x) { return x.wordId || x.id; }));
          submittedIds = submittedIds.filter(function (id) { return !approvedIds.has(id); });
          saveSubmitted();
        }
        try {
          // Hikâyeler: rev+delta (yalnızca değişen). Gizli/çözülen listeler küçük meta
          // belgeleridir; manuel senkron dışında yerel önbellekten kullanılır.
          return Promise.all([
            (function () { try { return (force && AppCloud.pullHiddenSeeds) ? AppCloud.pullHiddenSeeds() : null; } catch (e) { return null; } })(),
            (function () { try { return AppCloud.pullResolvedSuggestions ? AppCloud.pullResolvedSuggestions() : null; } catch (e) { return null; } })(),
            (function () { try { return AppCloud.pullStories ? AppCloud.pullStories(!!force) : null; } catch (e) { return null; } })(),
            (function () { try { return (force && AppCloud.pullIgnoredDuplicates) ? AppCloud.pullIgnoredDuplicates() : null; } catch (e) { return null; } })()
          ]);
        } catch (e) { return [null, null, null, null]; }
      }).then(function (cloudMeta) {
        const hidden = (cloudMeta && cloudMeta[0]) || null;
        const resolved = (cloudMeta && cloudMeta[1]) || null;
        const stories = (cloudMeta && cloudMeta[2]) || null;
        const ignored = (cloudMeta && cloudMeta[3]) || null;
        if (Array.isArray(ignored)) mergeIgnoredFromCloud(ignored);
        if (Array.isArray(hidden) && hidden.length) {
          hiddenSeeds = Array.from(new Set(hiddenSeeds.concat(hidden)));
          saveHiddenSeeds();
        }
        if (Array.isArray(resolved) && resolved.length) {
          const done = new Set(resolved);
          const before = suggestedIds.length;
          suggestedIds = suggestedIds.filter(function (id) { return !done.has(id); });
          if (suggestedIds.length !== before) saveSuggested();
          const outBefore = outbox.length;
          outbox = outbox.filter(function (x) { return !(x.kind === 'fix' && done.has(x.suggestionKey)); });
          if (outbox.length !== outBefore) saveOutbox();
        }
        if (Array.isArray(stories)) {
          cloudStories = stories;
          save('fatr.stories.v1', stories);
        }
        try { refreshPool(); } catch (e) { console.warn('refreshPool failed during sync:', e); }
        // Ana liste, hikâye çiziminden bağımsız olarak her zaman yenilensin.
        renderResults();
        renderFavorites();
        try { refreshStories(); } catch (e) { console.warn('refreshStories failed during sync:', e); }
        if (cloudAuthed) renderCloudAdmin();
        if (force) toast('Senkron tamamlandı (' + (approvedCloud || []).length + ' kelime).');
        return true;
      }).catch(function (e) {
        console.warn('syncCloud failed:', e);
        if (force) toast(friendlyCloudError(e, 'Senkronizasyon başarısız'));
        return false;
      });
    })();
    syncInFlight = run.then(function (res) {
      syncInFlight = null;
      if (syncNeedForce) { syncNeedForce = false; return syncCloud(true); }
      return res;
    }, function () {
      syncInFlight = null;
      if (syncNeedForce) { syncNeedForce = false; return syncCloud(true); }
      return false;
    });
    return syncInFlight;
  }
  // Firestore hatalarını kullanıcıya anlaşılır biçimde göster.
  function friendlyCloudError(e, action) {
    const raw = String((e && e.message) || '');
    if (/permission|insufficient/i.test(raw)) {
      return action + ': Firestore kurallarında yazma izni yok. Firebase Console > Firestore > Kurallar bölümünü kontrol edip yayınla.';
    }
    if (/unavailable|offline|network|failed to get document/i.test(raw)) {
      return action + ': Bağlantı kurulamadı. İnternete bağlanıp tekrar dene.';
    }
    return raw || (action + ' başarısız.');
  }

  // Silinen kelimeleri yerel onaylı listesinden de hemen çıkar.
  // Böylece silme sonrası on binlerce kelimeyi yeniden indirmeye gerek kalmaz.
  function removeFromApprovedCloud(words) {
    const list = Array.isArray(words) ? words : [words];
    const ids = new Set();
    list.forEach(function (w) {
      if (!w) return;
      [w.id, w.docId, w.wordId, w.legacyId, normFa(w.fa) + '::' + normTr(w.tr), normFaStrict(w.fa) + '::' + normTr(w.tr)].forEach(function (id) {
        if (id && id !== '::') ids.add(id);
      });
    });
    approvedCloud = approvedCloud.filter(function (w) {
      return !(ids.has(w.id) || ids.has(w.docId) || ids.has(w.wordId) || ids.has(w.legacyId));
    });
    save(KEYS.cloud, approvedCloud);
  }

  // Hikaye değişikliğinden sonra sadece hikaye listesini yenile;
  // tüm kelime listesini yeniden indirme.
  function refreshCloudStories() {
    if (!window.AppCloud || !AppCloud.pullStories) return Promise.resolve();
    return AppCloud.pullStories(true).then(function (list) {
      if (!Array.isArray(list)) return;
      cloudStories = list;
      save('fatr.stories.v1', list);
      refreshStories();
    }).catch(function () {});
  }

  function cloudLogin() {
    if (!window.AppCloud || !AppCloud.isReady()) {
      $('#cloudLoginMsg').textContent = 'Firebase bağlantısı hazır değil.';
      return;
    }
    const email = $('#cloudEmail').value.trim();
    const pass = $('#cloudPass').value;
    $('#cloudLoginMsg').textContent = 'Giriş yapılıyor…';
    try {
      AppCloud.signIn(email, pass).then(function (res) {
        if (!res.admin) {
          $('#cloudLoginMsg').textContent = 'Bu hesap yönetici değil.';
          try { AppCloud.signOut(); } catch (e) {}
          return;
        }
        cloudAuthed = true;
        isAdmin = true;
        applyAdmin();
        // Yönetici oturumu açıldı: cihazdaki yazılmamış kelimeleri önce buluta gönder.
        syncCloud();
        $('#cloudPass').value = '';
        $('#cloudLoginMsg').textContent = '';
        closeSheet('adminSheet');
        closeSheet('cloudLoginSheet');
        openCloudAdmin();
        toast('Yönetici girişi yapıldı');
      }).catch(function (e) {
        $('#cloudLoginMsg').textContent = e.message || 'Giriş başarısız.';
      });
    } catch (e) {
      $('#cloudLoginMsg').textContent = e.message || 'Bağlantı hatası.';
    }
  }

  function cloudLogout() {
    clearCloudSelection();
    cloudAuthed = false;
    isAdmin = false;
    applyAdmin();
    closeSheet('cloudAdminSheet');
    try { if (window.AppCloud) AppCloud.signOut(); } catch (e) {}
    toast('Çıkış yapıldı');
  }

  function openCloudAdmin() {
    cloudTab = 'queue';
    clearCloudSelection();
    $$('[data-cloud-tab]').forEach(function (b) { b.classList.toggle('active', b.dataset.cloudTab === 'queue'); });
    $('#cloudStatus').textContent = 'Bağlanıyor…';
    openSheet('cloudAdminSheet');
    renderCloudAdmin();
  }

  function renderCloudAdmin() {
    if (!cloudAuthed) return;
    const bulk = $('#cloudBulkBar');
    const sug = $('#cloudSuggestionBar');
    const search = $('#cloudSearchBar');
    const dup = $('#cloudDupBar');
    const selectBar = $('#cloudSelectBar');
    const storyBar = $('#cloudStoryBar');
    if (bulk) bulk.hidden = cloudTab !== 'queue';
    if (sug) sug.hidden = cloudTab !== 'suggestions';
    if (search) search.hidden = !(cloudTab === 'words' && cloudDupMode);
    if (dup) dup.hidden = cloudTab !== 'words';
    if (selectBar) selectBar.hidden = cloudTab !== 'words';
    const ignPanel = $('#cloudIgnoredPanel');
    if (ignPanel && cloudTab !== 'words') ignPanel.hidden = true;
    if (storyBar) storyBar.hidden = cloudTab !== 'stories';
    if (cloudTab === 'queue') renderCloudQueue();
    else if (cloudTab === 'suggestions') renderCloudSuggestions();
    else if (cloudTab === 'stories') renderCloudStories();
    else renderCloudWords();
  }

  // Buluttan silinen kelimelerin cihazdaki kopyalarını da temizle.
  // Toplu silmede render'ı her kelime için yapmamak için quiet = true kullanılır.
  function removeWordsEverywhere(words, quiet) {
    const list = Array.isArray(words) ? words : [words];
    const ids = new Set();
    list.forEach(function (w) {
      if (!w) return;
      [w.id, w.docId, w.wordId, w.legacyId, normFa(w.fa) + '::' + normTr(w.tr), normFaStrict(w.fa) + '::' + normTr(w.tr)].forEach(function (id) {
        if (id && id !== '::') ids.add(id);
      });
    });
    const has = (x) => ids.has(x.id);
    custom = custom.filter((x) => !has(x));
    saveCustom();
    submittedIds = submittedIds.filter((id) => !ids.has(id));
    saveSubmitted();
    suggestedIds = suggestedIds.filter((id) => !ids.has(id));
    saveSuggested();
    outbox = outbox.filter((x) => !ids.has(x.id));
    saveOutbox();
    favorites = favorites.filter((id) => !ids.has(id));
    Object.keys(favReview || {}).forEach(function (id) { if (ids.has(id)) delete favReview[id]; });
    save(KEYS.favs, favorites);
    save(KEYS.favReview, favReview);
    if (!quiet) { refreshPool(); renderFavorites(); }
  }

  function removeWordEverywhere(w) { removeWordsEverywhere([w]); }

  function cloudWordId(w) { return w && w.id ? String(w.id) : ''; }

  function selectedCloudWords() {
    if (!cloudSelectedIds.size) return [];
    return approvedCloud.filter(function (w) { return cloudSelectedIds.has(cloudWordId(w)); });
  }

  function updateCloudSelectionBar() {
    const n = cloudSelectedIds.size;
    const del = $('#btnCloudDeleteSelected');
    if (del) {
      del.disabled = !n;
      del.textContent = 'Seçilenleri sil (' + n + ')';
    }
    const ign = $('#btnCloudIgnoreSelected');
    if (ign) ign.disabled = !n;
    const info = $('#cloudSelectInfo');
    if (info) info.textContent = n ? n + ' kelime seçili' : '0 seçili';
    const clear = $('#btnCloudClearSelection');
    if (clear) clear.disabled = !n;
    const all = $('#btnCloudSelectAll');
    if (all) all.disabled = !cloudRenderedWords.length;
    const ignoredBtn = $('#btnCloudIgnoredList');
    if (ignoredBtn) ignoredBtn.textContent = 'Görmezden Gelinenler (' + normalizeIgnoredDuplicates(ignoredDuplicates).length + ')';
  }

  // Seçili yazımların o anki kayıt sayısı saklanır: aynı kelimeye yeni bir kayıt
  // eklenirse sayı artar ve kelime tekrar denetim listesine döner.
  function cloudSpellingCounts() {
    const counts = new Map();
    approvedCloud.forEach(function (w) {
      const k = normFa(w.fa);
      if (k) counts.set(k, (counts.get(k) || 0) + 1);
    });
    return counts;
  }

  function ignoreSelectedCloudWords() {
    const words = selectedCloudWords();
    if (!words.length) { toast('Önce kelime seç'); return; }
    const counts = cloudSpellingCounts();
    const map = new Map();
    normalizeIgnoredDuplicates(ignoredDuplicates).forEach(function (x) { map.set(x.fa, x.count); });
    const keys = [];
    words.forEach(function (w) {
      const k = normFa(w.fa);
      if (!k) return;
      const count = counts.get(k) || 1;
      if (!map.has(k) || map.get(k) < count) map.set(k, count);
      keys.push(k);
    });
    ignoredDuplicates = Array.from(map, function (p) { return { fa: p[0], count: p[1] }; });
    saveIgnoredDuplicates();
    pushIgnoredDuplicatesToCloud();
    clearCloudSelection();
    renderCloudWords();
    renderIgnoredDuplicatesPanel();
    toast(keys.length + ' kelime görmezden gelindi');
  }

  function unignoreDuplicate(fa) {
    const key = normFa(fa);
    ignoredDuplicates = normalizeIgnoredDuplicates(ignoredDuplicates).filter(function (x) { return x.fa !== key; });
    saveIgnoredDuplicates();
    pushIgnoredDuplicatesToCloud();
    renderIgnoredDuplicatesPanel();
    renderCloudWords();
    toast('Görmezden gelme kaldırıldı');
  }

  function renderIgnoredDuplicatesPanel() {
    const panel = $('#cloudIgnoredPanel');
    if (!panel) return;
    panel.innerHTML = '';
    const list = normalizeIgnoredDuplicates(ignoredDuplicates);
    if (!list.length) {
      panel.appendChild(el('div', 'cloud-empty', 'Görmezden gelinen tekrar yok.'));
      return;
    }
    list.forEach(function (rec) {
      const row = el('div', 'cloud-ignored-item');
      const fa = el('span', 'cloud-ignored-fa', rec.fa);
      fa.setAttribute('dir', 'rtl');
      row.appendChild(fa);
      row.appendChild(el('span', 'cloud-ignored-count', rec.count + ' kayıtta gizli'));
      const rm = el('button', 'cloud-btn quiet', 'Görmezden Gelmeyi Kaldır');
      rm.type = 'button';
      rm.addEventListener('click', function () { unignoreDuplicate(rec.fa); });
      row.appendChild(rm);
      panel.appendChild(row);
    });
  }

  function toggleIgnoredDuplicatesPanel(force) {
    const panel = $('#cloudIgnoredPanel');
    if (!panel) return;
    const show = (force == null) ? panel.hidden : !!force;
    panel.hidden = !show;
    if (show) renderIgnoredDuplicatesPanel();
  }

  function syncCloudSelectionUI() {
    $$('#cloudList input[data-cloud-id]').forEach(function (cb) {
      const on = cloudSelectedIds.has(String(cb.getAttribute('data-cloud-id')));
      cb.checked = on;
      const row = cb.closest('.cloud-item');
      if (row) row.classList.toggle('selected', on);
    });
    updateCloudSelectionBar();
  }

  function clearCloudSelection() {
    if (!cloudSelectedIds.size) { updateCloudSelectionBar(); return; }
    cloudSelectedIds.clear();
    syncCloudSelectionUI();
  }

  function pruneCloudSelection() {
    if (!cloudSelectedIds.size) return;
    const ids = new Set(approvedCloud.map(cloudWordId));
    Array.from(cloudSelectedIds).forEach(function (id) {
      if (!ids.has(id)) cloudSelectedIds.delete(id);
    });
  }

  function cloudItem(w, selectable) {
    const item = el('div', 'cloud-item');
    if (selectable) {
      const id = cloudWordId(w);
      if (id) {
        const check = el('label', 'cloud-check');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.setAttribute('data-cloud-id', id);
        cb.setAttribute('aria-label', (w.fa || w.tr || 'Kelime') + ' seç');
        cb.checked = cloudSelectedIds.has(id);
        cb.addEventListener('change', function () {
          if (cb.checked) cloudSelectedIds.add(id);
          else cloudSelectedIds.delete(id);
          item.classList.toggle('selected', cb.checked);
          updateCloudSelectionBar();
        });
        check.appendChild(cb);
        check.appendChild(document.createTextNode('Seç'));
        item.appendChild(check);
        if (cb.checked) item.classList.add('selected');
      }
    }
    item.appendChild(el('div', 'cw-fa', w.fa));
    item.appendChild(el('div', 'cw-tr', w.tr));
    if (w.pron) item.appendChild(el('div', 'cw-pron', w.pron));
    const issues = pronIssues(w.fa, w.pron);
    if (issues.length) item.appendChild(el('div', 'cw-pron', 'Pron: ' + issues.join(', ')));
    const actions = el('div', 'cw-actions');
    item.appendChild(actions);
    return { item: item, actions: actions };
  }

  function renderCloudQueue() {
    const box = $('#cloudList');
    box.innerHTML = '';
    $('#cloudBulkBar').hidden = false;
    $('#cloudSuggestionBar').hidden = true;
    $('#cloudSearchBar').hidden = true;
    $('#cloudDupBar').hidden = true;
    $('#cloudSelectBar').hidden = true;
    const storyBar = $('#cloudStoryBar'); if (storyBar) storyBar.hidden = true;
    $('#btnCloudApproveAll').disabled = true;
    $('#btnCloudRejectAll').disabled = true;
    $('#btnCloudDeleteFound').disabled = true;
    cloudDupMode = false;
    cloudVisibleWords = [];
    $('#cloudStatus').textContent = 'Bekleyen kelimeler yükleniyor…';
    try {
      AppCloud.pullPending().then(function (list) {
        const words = list.filter(function (w) { return w.kind !== 'fix'; });
        const fixCount = list.length - words.length;
        pendingCloud = words;
        $('#btnCloudApproveAll').disabled = !words.length;
        $('#btnCloudRejectAll').disabled = !words.length;
        $('#cloudStatus').textContent = AppCloud.currentUser() + ' · ' + words.length + ' bekleyen kelime'
          + (fixCount ? ' · ' + fixCount + ' düzeltme önerisi (Öneriler sekmesinde)' : '');
        if (!words.length) {
          box.appendChild(el('div', 'cloud-empty', fixCount
            ? 'Yeni kelime yok. Düzeltme önerileri için "Öneriler" sekmesine bak.'
            : 'Onay bekleyen kelime yok.'));
          return;
        }
        const frag = document.createDocumentFragment();
        words.forEach(function (w) {
          const row = cloudItem(w);
          const ok = el('button', 'cloud-btn primary', 'Onayla');
          ok.type = 'button';
          ok.addEventListener('click', function () {
            ok.disabled = true;
            try {
              AppCloud.approve(w).then(function () {
                toast('Onaylandı');
                renderCloudQueue();
                syncCloud();
              }).catch(function (e) { ok.disabled = false; alert(e.message || 'Onaylama hatası'); });
            } catch (e) { ok.disabled = false; alert(e.message || 'Onaylama hatası'); }
          });
          const no = el('button', 'cloud-btn danger', 'Reddet');
          no.type = 'button';
          no.addEventListener('click', function () {
            if (!confirm('Bu kelime reddedilecek. Emin misin?')) return;
            try {
              AppCloud.reject(w.id).then(function () {
                toast('Reddedildi');
                renderCloudQueue();
              }).catch(function (e) { alert(e.message || 'Silme hatası'); });
            } catch (e) { alert(e.message || 'Silme hatası'); }
          });
          row.actions.append(ok, no);
          frag.appendChild(row.item);
        });
        box.appendChild(frag);
      }).catch(function (e) {
        $('#cloudStatus').textContent = e.message || 'Yükleme hatası';
      });
    } catch (e) {
      $('#cloudStatus').textContent = e.message || 'Bağlantı hatası';
    }
  }

  function suggestionChanges(w) {
    const o = (w && w.original) || {};
    const s = (w && w.suggested) || {};
    const labels = [
      ['fa', 'Farsça'], ['tr', 'Türkçe'], ['pron', 'Telaffuz'],
      ['pos', 'Tür'], ['exFa', 'Örnek (FA)'], ['exTr', 'Örnek (TR)']
    ];
    return labels.filter(function (x) {
      return String(o[x[0]] || '') !== String(s[x[0]] || '');
    }).map(function (x) {
      return { label: x[1], from: String(o[x[0]] || ''), to: String(s[x[0]] || '') };
    });
  }

  function renderCloudSuggestions() {
    const box = $('#cloudList');
    box.innerHTML = '';
    $('#cloudBulkBar').hidden = true;
    $('#cloudSuggestionBar').hidden = false;
    $('#cloudSearchBar').hidden = true;
    $('#cloudDupBar').hidden = true;
    $('#cloudSelectBar').hidden = true;
    const storyBar = $('#cloudStoryBar'); if (storyBar) storyBar.hidden = true;
    $('#btnCloudDeleteFound').disabled = true;
    cloudDupMode = false;
    cloudVisibleWords = [];
    $('#btnSuggestionApplyAll').disabled = true;
    $('#btnSuggestionRejectAll').disabled = true;
    $('#cloudStatus').textContent = 'Düzeltme önerileri yükleniyor…';
    try {
      AppCloud.pullPending().then(function (list) {
        const fixes = list.filter(function (w) { return w.kind === 'fix'; });
        pendingSuggestions = fixes;
        $('#btnSuggestionApplyAll').disabled = !fixes.length;
        $('#btnSuggestionRejectAll').disabled = !fixes.length;
        $('#cloudStatus').textContent = AppCloud.currentUser() + ' · ' + fixes.length + ' düzeltme önerisi';
        if (!fixes.length) {
          box.appendChild(el('div', 'cloud-empty', 'Düzeltme önerisi yok.'));
          return;
        }
        const frag = document.createDocumentFragment();
        fixes.forEach(function (w) {
          const item = el('div', 'cloud-item');
          const head = el('div', 'cw-suggest-head', w.targetSeed ? 'Gömülü kelime önerisi' : 'Bulut kelimesi önerisi');
          item.appendChild(head);

          const oldLine = el('div', 'cw-suggest-line');
          const oldFa = el('span', 'cw-fa', (w.original && w.original.fa) || '');
          oldFa.setAttribute('dir', 'rtl');
          oldLine.append(el('span', 'cw-tag', 'Eski: '), oldFa, el('span', 'cw-tr', ' — ' + ((w.original && w.original.tr) || '')));
          item.appendChild(oldLine);

          const newLine = el('div', 'cw-suggest-line');
          const newFa = el('span', 'cw-fa', (w.suggested && w.suggested.fa) || '');
          newFa.setAttribute('dir', 'rtl');
          newLine.append(el('span', 'cw-tag', 'Öneri: '), newFa, el('span', 'cw-tr', ' — ' + ((w.suggested && w.suggested.tr) || '')));
          item.appendChild(newLine);

          suggestionChanges(w).forEach(function (c) {
            item.appendChild(el('div', 'cw-diff', c.label + ': ' + (c.from || '—') + ' → ' + (c.to || '—')));
          });
          if (w.pron) item.appendChild(el('div', 'cw-pron', w.pron));

          const actions = el('div', 'cw-actions');
          const apply = el('button', 'cloud-btn primary', 'Uygula');
          apply.type = 'button';
          apply.addEventListener('click', function () {
            apply.disabled = true;
            // Anında listeden çıkar; bulut işlemi arkada tamamlanır.
            item.remove();
            pendingSuggestions = pendingSuggestions.filter(function (x) { return x.id !== w.id; });
            $('#btnSuggestionApplyAll').disabled = !pendingSuggestions.length;
            $('#btnSuggestionRejectAll').disabled = !pendingSuggestions.length;
            try {
              AppCloud.applySuggestion(w).then(function () {
                toast('Öneri uygulandı');
                syncCloud(false);
              }).catch(function (e) {
                alert(e.message || 'Uygulama hatası');
                renderCloudSuggestions();
              });
            } catch (e) { alert(e.message || 'Uygulama hatası'); renderCloudSuggestions(); }
          });
          const no = el('button', 'cloud-btn danger', 'Reddet');
          no.type = 'button';
          no.addEventListener('click', function () {
            if (!confirm('Bu düzeltme önerisi reddedilecek. Emin misin?')) return;
            no.disabled = true;
            // Anında listeden çıkar; bulut işlemi arkada tamamlanır.
            const key = w.suggestionKey || w.targetId || w.id;
            item.remove();
            pendingSuggestions = pendingSuggestions.filter(function (x) { return x.id !== w.id; });
            $('#btnSuggestionApplyAll').disabled = !pendingSuggestions.length;
            $('#btnSuggestionRejectAll').disabled = !pendingSuggestions.length;
            try {
              AppCloud.rejectSuggestion(w).then(function () {
                suggestedIds = suggestedIds.filter(function (id) { return id !== key; });
                saveSuggested();
                outbox = outbox.filter(function (x) { return !(x.kind === 'fix' && x.suggestionKey === key); });
                saveOutbox();
                toast('Öneri reddedildi');
              }).catch(function (e) {
                alert(e.message || 'Silme hatası');
                renderCloudSuggestions();
              });
            } catch (e) { alert(e.message || 'Silme hatası'); renderCloudSuggestions(); }
          });
          actions.append(apply, no);
          item.appendChild(actions);
          frag.appendChild(item);
        });
        box.appendChild(frag);
      }).catch(function (e) {
        $('#cloudStatus').textContent = e.message || 'Yükleme hatası';
      });
    } catch (e) {
      $('#cloudStatus').textContent = e.message || 'Bağlantı hatası';
    }
  }

  function renderCloudWords() {
    const box = $('#cloudList');
    box.innerHTML = '';
    $('#cloudBulkBar').hidden = true;
    $('#cloudSuggestionBar').hidden = true;
    $('#cloudSearchBar').hidden = cloudDupMode;
    $('#cloudDupBar').hidden = false;
    $('#cloudSelectBar').hidden = false;
    const storyBar = $('#cloudStoryBar'); if (storyBar) storyBar.hidden = true;
    // Kuyruk düğmeleri bu sekmede hiçbir zaman aktif kalmasın.
    pendingCloud = [];
    cloudRenderedWords = [];
    pruneCloudSelection();
    $('#btnCloudApproveAll').disabled = true;
    $('#btnCloudRejectAll').disabled = true;

    const all = approvedCloud.slice().sort(function (a, b) { return String(a.tr).localeCompare(String(b.tr), 'tr'); });
    const rawQ = $('#cloudSearch').value.trim();
    const q = rawQ.toLocaleLowerCase('tr');
    const btnDup = $('#btnCloudFindDup');
    if (btnDup) {
      btnDup.textContent = cloudDupMode ? 'Tüm listeyi göster' : 'Tekrarları bul';
      btnDup.classList.toggle('primary', !cloudDupMode);
    }
    const dupHint = $('#cloudDupHint');
    if (dupHint) {
      if (cloudDupMode) dupHint.textContent = 'Tekrar taraması açık. İstemediğin kayıtları işaretleyip toplu sil.';
      else dupHint.textContent = '';
    }

    if (cloudDupMode) {
      renderCloudDuplicates(box, all);
      return;
    }

    $('#cloudStatus').textContent = AppCloud.currentUser() + ' · ' + all.length + ' onaylı kelime';
    const list = q ? all.filter(function (w) {
      return [w.fa, w.tr, w.pron].some(function (v) {
        return String(v || '').toLocaleLowerCase('tr').includes(q);
      });
    }) : all;
    cloudVisibleWords = list;
    // Arama yapılmadan toplu silme açılmaz.
    $('#btnCloudDeleteFound').disabled = !rawQ || !list.length;
    if (!list.length) {
      box.appendChild(el('div', 'cloud-empty', q ? 'Eşleşen kelime yok.' : 'Henüz onaylı kelime yok. Önce senkronize et.'));
      updateCloudSelectionBar();
      return;
    }
    // 10 bin satırı tek seferde DOM'a çizme; arama + sayfalama kullan.
    const limit = cloudShowAll ? list.length : 200;
    cloudRenderedWords = list.slice(0, limit);
    const frag = document.createDocumentFragment();
    cloudRenderedWords.forEach(function (w) {
      const row = cloudItem(w, true);
      const edit = el('button', 'cloud-btn', 'Düzenle');
      edit.type = 'button';
      edit.addEventListener('click', function () { openCloudEdit(w); });
      const del = el('button', 'cloud-btn danger', 'Sil');
      del.type = 'button';
      del.addEventListener('click', function () {
        if (!confirm('"' + w.tr + '" silinecek. Emin misin?')) return;
        // Anında yerelden kaldır; bulut silme arkada tamamlanır, hata olursa geri konur.
        removeFromApprovedCloud(w);
        removeWordEverywhere(w);
        renderCloudWords();
        toast('Kelime buluttan ve cihazdan silindi');
        const restore = function () {
          approvedCloud.push(w);
          save(KEYS.cloud, approvedCloud);
          refreshPool(); renderResults(); renderFavorites();
          renderCloudWords();
        };
        try {
          AppCloud.deleteApproved(w.id).catch(function (e) {
            restore();
            alert(friendlyCloudError(e, 'Kelime silinemedi'));
          });
        } catch (e) { restore(); alert(friendlyCloudError(e, 'Kelime silinemedi')); }
      });
      row.actions.append(edit, del);
      frag.appendChild(row.item);
    });
    box.appendChild(frag);
    if (list.length > limit) {
      const more = el('button', 'cloud-btn cloud-more', 'Daha fazla göster (' + (list.length - limit) + ' kelime)');
      more.type = 'button';
      more.addEventListener('click', function () { cloudShowAll = true; renderCloudWords(); });
      box.appendChild(more);
    } else if (cloudShowAll && list.length > 200) {
      const less = el('button', 'cloud-btn cloud-more', 'Daha az göster');
      less.type = 'button';
      less.addEventListener('click', function () { cloudShowAll = false; renderCloudWords(); });
      box.appendChild(less);
    }
    updateCloudSelectionBar();
  }

  function renderCloudDuplicates(box, all) {
    const btnDel = $('#btnCloudDeleteFound');
    btnDel.disabled = true;
    cloudVisibleWords = [];
    cloudRenderedWords = [];

    // Görmezden gelinen eşsesliler taranmadan çıkarılır; ancak aynı yazımın kayıt
    // sayısı gizlendiği andan fazlaysa (yeni kayıt eklendiyse) yeniden gösterilir.
    const spellingCounts = new Map();
    all.forEach(function (w) {
      const k = normFa(w.fa);
      if (k) spellingCounts.set(k, (spellingCounts.get(k) || 0) + 1);
    });
    const ignoredMap = new Map();
    normalizeIgnoredDuplicates(ignoredDuplicates).forEach(function (x) { ignoredMap.set(x.fa, x.count); });
    const visible = all.filter(function (w) {
      const k = normFa(w.fa);
      if (!k) return true;
      if (!ignoredMap.has(k)) return true;
      return (spellingCounts.get(k) || 0) > ignoredMap.get(k);
    });
    const hiddenCount = all.length - visible.length;

    // Tekrar grupları iki ölçütün birleşimi:
    // 1) Aynı Farsça yazım (harf farkı gözetilir; aynı yazımın farklı anlamları da girer).
    // 2) Aynı anlam + yazım varyantı (hareke/hamza/madde farkı: تأمین/تامین, سبُک/سبک).
    // İki ölçüt birleştirilir; böylece aynı kelime iki kez listelenmez ve bağlantılı
    // kayıtlar tek grupta toplanır. Tek liste hâlinde gösterilir.
    const uf = visible.map(function (_, i) { return i; });
    const findRoot = function (i) {
      while (uf[i] !== i) { uf[i] = uf[uf[i]]; i = uf[i]; }
      return i;
    };
    const join = function (a, b) {
      a = findRoot(a); b = findRoot(b);
      if (a !== b) uf[b] = a;
    };
    const firstByKey = new Map();
    const link = function (key, i) {
      if (firstByKey.has(key)) join(firstByKey.get(key), i);
      else firstByKey.set(key, i);
    };
    visible.forEach(function (w, i) {
      link('yazim:' + normFaStrict(w.fa), i);
      link('anlam:' + normFa(w.fa) + '::' + normTr(w.tr), i);
    });
    const grouped = new Map();
    visible.forEach(function (w, i) {
      const root = findRoot(i);
      if (!grouped.has(root)) grouped.set(root, []);
      grouped.get(root).push(w);
    });
    const dupGroups = Array.from(grouped.values()).filter(function (g) { return g.length > 1; });

    const totalDup = dupGroups.reduce(function (n, g) { return n + g.length; }, 0);
    $('#cloudStatus').textContent = AppCloud.currentUser() + ' · ' + dupGroups.length + ' tekrar grubu (' + totalDup + ' kayıt)'
      + (hiddenCount ? ' · ' + hiddenCount + ' kayıt gizli' : '');

    if (!dupGroups.length) {
      box.appendChild(el('div', 'cloud-empty', hiddenCount
        ? 'Tüm tekrarlar görmezden gelindi (' + hiddenCount + ' kayıt). "Görmezden Gelinenler" listesinden geri alabilirsin.'
        : 'Tekrar bulunamadı (aynı yazım veya aynı anlam).'));
      updateCloudSelectionBar();
      return;
    }

    const frag = document.createDocumentFragment();
    dupGroups.slice(0, 100).forEach(function (group) {
      const wrap = el('div', 'cloud-dup-group');
      const head = el('div', 'cloud-dup-head');
      head.appendChild(el('span', '', group[0].fa));
      head.appendChild(el('span', 'cloud-dup-count', group.length + ' kayıt'));
      wrap.appendChild(head);

      group.forEach(function (w) {
        cloudRenderedWords.push(w);
        const row = cloudItem(w, true);
        const edit = el('button', 'cloud-btn', 'Düzenle');
        edit.type = 'button';
        edit.addEventListener('click', function () { openCloudEdit(w); });
        const del = el('button', 'cloud-btn danger', 'Sil');
        del.type = 'button';
        del.addEventListener('click', function () {
          if (!confirm('"' + w.tr + '" silinecek. Emin misin?')) return;
          // Anında yerelden kaldır; bulut silme arkada tamamlanır, hata olursa geri konur.
          removeFromApprovedCloud(w);
          removeWordEverywhere(w);
          renderCloudWords();
          toast('Kelime silindi');
          const restore = function () {
            approvedCloud.push(w);
            save(KEYS.cloud, approvedCloud);
            refreshPool(); renderResults(); renderFavorites();
            renderCloudWords();
          };
          try {
            AppCloud.deleteApproved(w.id).catch(function (e) {
              restore();
              alert(friendlyCloudError(e, 'Kelime silinemedi'));
            });
          } catch (e) { restore(); alert(friendlyCloudError(e, 'Kelime silinemedi')); }
        });
        row.actions.append(edit, del);
        wrap.appendChild(row.item);
      });
      frag.appendChild(wrap);
    });
    box.appendChild(frag);
    if (dupGroups.length > 100) {
      box.appendChild(el('div', 'cloud-empty', 'İlk 100 tekrar grubu gösteriliyor. Silerek ilerleyin.'));
    }
    updateCloudSelectionBar();
  }

  function openCloudDeleteConfirm(list, title) {
    const words = (Array.isArray(list) ? list : cloudVisibleWords).slice();
    if (!words.length) { toast('Silinecek kelime yok'); return; }
    cloudDeleteTargets = words;
    const titleNode = $('#cloudDeleteTitle');
    if (titleNode) titleNode.textContent = title || 'Kelimeleri sil';
    $('#cloudDeleteInfo').textContent = words.length + ' kelime buluttan ve cihazlardan kalıcı olarak silinecek. Önce yedek dosyası indirilecek.';
    $('#cloudDeleteConfirm').value = '';
    $('#cloudDeleteMsg').textContent = '';
    openSheet('cloudDeleteSheet');
    setTimeout(function () { $('#cloudDeleteConfirm').focus(); }, 60);
  }

  function confirmCloudDelete() {
    const answer = $('#cloudDeleteConfirm').value.trim().toLocaleUpperCase('tr');
    if (answer !== 'SİL') {
      $('#cloudDeleteMsg').textContent = 'Onaylamak için "SİL" yazmalısın.';
      return;
    }
    const list = cloudDeleteTargets.slice();
    if (!list.length) return;
    // Silmeden önce kullanıcıya yedek indir.
    try {
      const backup = list.map(function (w) {
        return {
          fa: w.fa || '', tr: w.tr || '', pron: w.pron || '',
          pos: w.pos || '', cat: w.cat || '', exFa: w.exFa || '', exTr: w.exTr || ''
        };
      });
      download('bulut-kelimeleri-yedek-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(backup, null, 2));
    } catch (e) {}
    closeSheet('cloudDeleteSheet');
    const btn = $('#btnCloudDeleteFound');
    const selBtn = $('#btnCloudDeleteSelected');
    btn.disabled = true;
    if (selBtn) selBtn.disabled = true;
    $('#cloudStatus').textContent = list.length + ' kelime siliniyor…';
    // Önce yerelde kaldır (anında), bulut silme arkada; hata olursa liste yeniden çekilir.
    removeFromApprovedCloud(list);
    list.forEach(function (w) { cloudSelectedIds.delete(cloudWordId(w)); });
    cloudDeleteTargets = [];
    removeWordsEverywhere(list, true);
    refreshPool();
    renderFavorites();
    renderCloudWords();
    try {
      AppCloud.deleteApprovedMany(list.map(function (w) { return w.id; })).then(function (n) {
        toast(n + ' kelime silindi (yedek indirildi)');
        $('#cloudStatus').textContent = n + ' kelime silindi';
        btn.disabled = false;
        updateCloudSelectionBar();
      }).catch(function (e) {
        $('#cloudStatus').textContent = friendlyCloudError(e, 'Kelimeler silinemedi');
        btn.disabled = false;
        updateCloudSelectionBar();
        syncCloud(true);
      });
    } catch (e) {
      $('#cloudStatus').textContent = friendlyCloudError(e, 'Kelimeler silinemedi');
      btn.disabled = false;
      updateCloudSelectionBar();
    }
  }

  function bulkApprovePending() {
    if (!pendingCloud.length) return;
    const n = pendingCloud.length;
    if (!confirm(n + ' kelime onaylanacak. Emin misin?')) return;
    $('#cloudStatus').textContent = n + ' kelime onaylanıyor…';
    $('#btnCloudApproveAll').disabled = true;
    $('#btnCloudRejectAll').disabled = true;
    try {
      AppCloud.approveMany(pendingCloud).then(function () {
        toast(n + ' kelime onaylandı');
        pendingCloud = [];
        renderCloudQueue();
        syncCloud();
      }).catch(function (e) {
        $('#cloudStatus').textContent = e.message || 'Onaylama hatası';
        $('#btnCloudApproveAll').disabled = false;
        $('#btnCloudRejectAll').disabled = false;
      });
    } catch (e) {
      $('#cloudStatus').textContent = e.message || 'Bağlantı hatası';
      $('#btnCloudApproveAll').disabled = false;
      $('#btnCloudRejectAll').disabled = false;
    }
  }

  function bulkRejectPending() {
    if (!pendingCloud.length) return;
    const n = pendingCloud.length;
    if (!confirm(n + ' kelime reddedilecek. Emin misin?')) return;
    $('#cloudStatus').textContent = n + ' kelime reddediliyor…';
    $('#btnCloudApproveAll').disabled = true;
    $('#btnCloudRejectAll').disabled = true;
    try {
      AppCloud.rejectMany(pendingCloud.map(function (w) { return w.id; })).then(function () {
        toast(n + ' kelime reddedildi');
        pendingCloud = [];
        renderCloudQueue();
      }).catch(function (e) {
        $('#cloudStatus').textContent = e.message || 'Red hatası';
        $('#btnCloudApproveAll').disabled = false;
        $('#btnCloudRejectAll').disabled = false;
      });
    } catch (e) {
      $('#cloudStatus').textContent = e.message || 'Bağlantı hatası';
      $('#btnCloudApproveAll').disabled = false;
      $('#btnCloudRejectAll').disabled = false;
    }
  }

  function bulkApplySuggestions() {
    if (!pendingSuggestions.length) return;
    const n = pendingSuggestions.length;
    if (!confirm(n + ' düzeltme önerisi uygulanacak. Emin misin?')) return;
    $('#cloudStatus').textContent = n + ' öneri uygulanıyor…';
    $('#btnSuggestionApplyAll').disabled = true;
    $('#btnSuggestionRejectAll').disabled = true;
    try {
      AppCloud.applySuggestionMany(pendingSuggestions).then(function () {
        toast(n + ' öneri uygulandı');
        pendingSuggestions = [];
        syncCloud(true);
        renderCloudSuggestions();
      }).catch(function (e) {
        $('#cloudStatus').textContent = e.message || 'Uygulama hatası';
        $('#btnSuggestionApplyAll').disabled = false;
        $('#btnSuggestionRejectAll').disabled = false;
      });
    } catch (e) {
      $('#cloudStatus').textContent = e.message || 'Bağlantı hatası';
      $('#btnSuggestionApplyAll').disabled = false;
      $('#btnSuggestionRejectAll').disabled = false;
    }
  }

  function bulkRejectSuggestions() {
    if (!pendingSuggestions.length) return;
    const n = pendingSuggestions.length;
    if (!confirm(n + ' düzeltme önerisi reddedilecek. Emin misin?')) return;
    $('#cloudStatus').textContent = n + ' öneri reddediliyor…';
    $('#btnSuggestionApplyAll').disabled = true;
    $('#btnSuggestionRejectAll').disabled = true;
    try {
      AppCloud.rejectSuggestions(pendingSuggestions).then(function () {
        toast(n + ' öneri reddedildi');
        pendingSuggestions = [];
        syncCloud();
        renderCloudSuggestions();
      }).catch(function (e) {
        $('#cloudStatus').textContent = e.message || 'Red hatası';
        $('#btnSuggestionApplyAll').disabled = false;
        $('#btnSuggestionRejectAll').disabled = false;
      });
    } catch (e) {
      $('#cloudStatus').textContent = e.message || 'Bağlantı hatası';
      $('#btnSuggestionApplyAll').disabled = false;
      $('#btnSuggestionRejectAll').disabled = false;
    }
  }

  function openCloudEdit(w) {
    editingCloudId = w.id;
    editingCloudCat = w.cat || '';
    $('#cloudEditFa').value = w.fa || '';
    $('#cloudEditTr').value = w.tr || '';
    $('#cloudEditPron').value = w.pron || '';
    $('#cloudEditPos').value = w.pos || '';
    $('#cloudEditExFa').value = w.exFa || '';
    $('#cloudEditExTr').value = w.exTr || '';
    $('#cloudEditMsg').textContent = '';
    // Bulut yönetimi paneli altta açık kalsın; geri tuşu düzenlemeyi kapatıp ona döner.
    openSheet('cloudEditSheet');
  }

  function saveCloudEdit() {
    const fa = $('#cloudEditFa').value.trim();
    const tr = $('#cloudEditTr').value.trim();
    if (!fa || !tr) { $('#cloudEditMsg').textContent = 'Farsça ve Türkçe gerekli.'; return; }
    const clash = (approvedCloud || []).find(function (x) {
      return x.id !== editingCloudId && normFaStrict(x.fa) === normFaStrict(fa) && normTr(x.tr) === normTr(tr);
    });
    if (clash) {
      $('#cloudEditMsg').textContent = 'Bu Farsça-Türkçe çifti zaten var: ' + fa + ' — ' + tr;
      return;
    }
    const data = {
      fa: fa, tr: tr,
      pron: normalizePron(fa, $('#cloudEditPron').value.trim()),
      pos: $('#cloudEditPos').value.trim(),
      cat: editingCloudCat,
      exFa: $('#cloudEditExFa').value.trim(),
      exTr: $('#cloudEditExTr').value.trim(),
    };
    $('#cloudEditMsg').textContent = 'Kaydediliyor…';
    try {
      AppCloud.replaceApproved(editingCloudId, data).then(function (res) {
        // Eski belgeyi yerel listeden düşür, yeni hâli hemen göster.
        approvedCloud = (approvedCloud || []).filter(function (x) {
          const xid = x.docId || x.id;
          return xid !== editingCloudId && xid !== res.id;
        });
        approvedCloud.push(Object.assign({}, data, {
          id: res.id, docId: res.id, wordId: data.fa + '::' + data.tr,
        }));
        save(KEYS.cloud, approvedCloud);
        refreshPool();
        renderResults();
        renderFavorites();
        $('#cloudEditMsg').textContent = '';
        closeSheet('cloudEditSheet');
        toast('Güncellendi');
        // Düzenleme hangi sekmede yapıldıysa orada kal (tekrarlar listesi dahil).
        renderCloudAdmin();
      }).catch(function (e) { $('#cloudEditMsg').textContent = e.message || 'Hata'; });
    } catch (e) { $('#cloudEditMsg').textContent = e.message || 'Hata'; }
  }

  function cloudBulkImport(text) {
    let items;
    try { items = parseImport(text); } catch (e) { $('#importMsg').textContent = 'Dosya okunamadı: ' + e.message; return; }
    if (!items.length) { $('#importMsg').textContent = 'Geçerli kelime bulunamadı.'; return; }
    // Aynı fa::tr tekrarlarını tekilleştir (sonuncu kalır).
    const seen = new Set();
    const plain = [];
    items.forEach(function (x) {
      const key = normFaStrict(x.fa) + '::' + normTr(x.tr);
      if (seen.has(key)) return;
      seen.add(key);
      plain.push({ fa: x.fa, tr: x.tr, pron: normalizePron(x.fa, x.pron), pos: x.pos, cat: x.cat, exFa: x.exFa, exTr: x.exTr });
    });
    const skipped = lastImportSkipped ? ' · ' + lastImportSkipped + ' satır atlandı' : '';
    const deduped = items.length - plain.length;
    const dupMsg = deduped ? ' · ' + deduped + ' tekrar atlandı' : '';

    const started = Date.now();
    let lastProgress = 'Buluta yazılıyor…';
    let lastChange = Date.now();
    const showProgress = function () {
      let text = lastProgress;
      if (Math.round((Date.now() - lastChange) / 1000) >= 5) text += ' · bağlantı doğrulanıyor';
      $('#importMsg').textContent = text + ' · ' + Math.round((Date.now() - started) / 1000) + ' sn';
    };
    showProgress();
    const tick = setInterval(showProgress, 1000);
    autoSyncPaused = true;
    const finish = function () { clearInterval(tick); autoSyncPaused = false; };
    try {
      Promise.resolve().then(function () {
        return AppCloud.upsertApproved(plain, function (done, total) {
          // Her başarılı batch sonrası yerel önbelleğe de merge et (silinmez/ezilmez).
          // Yerel yazma hatası bulut yazımını asla durdurmaz.
          try {
            const upto = Math.min(total, Math.max(done, 0));
            const byId = new Map(approvedCloud.map(function (w) { return [w.docId || w.id, w]; }));
            for (let i = 0; i < upto; i++) {
              const x = plain[i];
              const id = (x.fa + '::' + x.tr);
              const doc = docIdLocal(x.fa, x.tr);
              byId.set(doc, Object.assign({}, x, { id: doc, docId: doc, wordId: id }));
            }
            approvedCloud = Array.from(byId.values());
            save(KEYS.cloud, approvedCloud);
            refreshPool(); renderResults(); renderFavorites();
          } catch (e) {
            console.warn('Yerel önbellek güncellenemedi (bulut yazımı devam ediyor):', e);
          }
          lastProgress = 'Buluta yazılıyor… ' + done + '/' + total + ' kelime';
          lastChange = Date.now();
          showProgress();
        });
      }).then(function (res) {
        // Son durum: tüm listeyi yerel önbelleğe işle. Yerel hata bulut sonucunu bozmaz.
        try {
          const ids = (res && res.ids) || [];
          const byId = new Map(approvedCloud.map(function (w) { return [w.docId || w.id, w]; }));
          plain.forEach(function (x, i) {
            const meta = ids[i] || {};
            const id = meta.id || docIdLocal(x.fa, x.tr);
            byId.set(id, Object.assign({}, x, { id: id, docId: id, wordId: meta.wordId || (x.fa + '::' + x.tr) }));
          });
          approvedCloud = Array.from(byId.values());
          save(KEYS.cloud, approvedCloud);
          refreshPool(); renderResults(); renderFavorites();
        } catch (e) {
          console.warn('Yerel önbellek güncellenemedi (bulut yazımı tamamlandı):', e);
        }
        finish();
        $('#importMsg').textContent = plain.length + ' kelime buluta eklendi' + dupMsg + skipped + '.';
        closeSheet('importSheet');
        toast(plain.length + ' kelime buluta eklendi');
      }).catch(function (e) { finish(); $('#importMsg').textContent = e.message || 'Hata'; });
    } catch (e) { finish(); $('#importMsg').textContent = e.message || 'Hata'; }
  }
  /* ============================== Hikayeler (Bulut) ============================== */

  function storyLevelLabel(level) {
    if (level === 'zor') return 'Zor';
    if (level === 'orta') return 'Orta';
    return 'Kolay';
  }

  function splitStoryLines(text) {
    return String(text || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
  }

  function storySentenceMismatch(faText, trText) {
    const fa = String(faText || '').trim();
    const tr = String(trText || '').trim();
    if (!fa || !tr) return null;
    const faLines = splitStoryLines(fa);
    const trLines = splitStoryLines(tr);
    if (faLines.length > 1 && faLines.length === trLines.length) return null;
    const faCount = splitStorySentences(fa).length;
    const trCount = splitStorySentences(tr).length;
    if (faCount === trCount) return null;
    return { fa: faCount, tr: trCount };
  }

  function updateStorySentenceWarn() {
    const warn = $('#storySentenceWarn');
    if (!warn) return;
    const fa = $('#storyFa') ? $('#storyFa').value : '';
    const tr = $('#storyTr') ? $('#storyTr').value : '';
    const mismatch = storySentenceMismatch(fa, tr);
    warn.hidden = !mismatch;
    warn.textContent = mismatch
      ? 'Dikkat: Farsça ' + mismatch.fa + ' cümle, Türkçe ' + mismatch.tr + ' cümle. Çeviriler sırayla eşleştirilir; sayılar eşit olmazsa tek parça çeviri gösterilir.'
      : '';
  }

  function resetStoryForm() {
    editingStoryId = null;
    const f = function (id) { const n = $('#' + id); if (n) n.value = ''; };
    f('storyTitleFa'); f('storyTitleTr'); f('storyFa'); f('storyTr'); f('storyPron');
    const lvl = $('#storyLevel'); if (lvl) lvl.value = 'kolay';
    const msg = $('#storyMsg'); if (msg) msg.textContent = '';
    const del = $('#btnStoryDelete'); if (del) del.hidden = true;
    updateStorySentenceWarn();
  }

  function fillStoryForm(s) {
    editingStoryId = s.id || null;
    const set = function (id, v) { const n = $('#' + id); if (n) n.value = v || ''; };
    set('storyTitleFa', s.titleFa); set('storyTitleTr', s.titleTr);
    set('storyFa', s.fa); set('storyTr', s.tr); set('storyPron', s.pron);
    const lvl = $('#storyLevel'); if (lvl) lvl.value = s.level || 'kolay';
    const del = $('#btnStoryDelete'); if (del) del.hidden = !editingStoryId;
    const msg = $('#storyMsg'); if (msg) msg.textContent = '';
    updateStorySentenceWarn();
  }

  function renderCloudStories() {
    const box = $('#cloudList');
    box.innerHTML = '';
    const bulk = $('#cloudBulkBar'); if (bulk) bulk.hidden = true;
    const sug = $('#cloudSuggestionBar'); if (sug) sug.hidden = true;
    const search = $('#cloudSearchBar'); if (search) search.hidden = true;
    const dup = $('#cloudDupBar'); if (dup) dup.hidden = true;
    const selectBar = $('#cloudSelectBar'); if (selectBar) selectBar.hidden = true;
    const storyBar = $('#cloudStoryBar'); if (storyBar) storyBar.hidden = false;

    const list = (STORIES || []).slice().sort(function (a, b) {
      const la = STORY_LEVELS.findIndex(function (x) { return x.key === a.level; });
      const lb = STORY_LEVELS.findIndex(function (x) { return x.key === b.level; });
      if (la !== lb) return la - lb;
      return String(a.titleTr || a.titleFa || a.id).localeCompare(String(b.titleTr || b.titleFa || b.id), 'tr');
    });
    $('#cloudStatus').textContent = AppCloud.currentUser() + ' • ' + list.length + ' hikaye';

    if (!list.length) {
      box.appendChild(el('div', 'cloud-empty', 'Henüz hikaye yok. Aşağıdan ekleyebilirsin.'));
    } else {
      const frag = document.createDocumentFragment();
      list.forEach(function (s) {
        const item = el('div', 'cloud-item');
        const head = el('div', 'cw-suggest-head', storyLevelLabel(s.level) + ' • ' + (s.titleTr || s.titleFa || s.id));
        item.appendChild(head);
        if (s.titleFa) {
          const fa = el('div', 'cw-fa', s.titleFa);
          fa.setAttribute('dir', 'rtl');
          item.appendChild(fa);
        }
        if (s.tr) item.appendChild(el('div', 'cw-tr', String(s.tr).slice(0, 120) + (String(s.tr).length > 120 ? '…' : '')));
        const actions = el('div', 'cw-actions');
        const edit = el('button', 'cloud-btn', 'Düzenle');
        edit.type = 'button';
        edit.addEventListener('click', function () { fillStoryForm(s); openSheet('storyEditSheet'); });
        const del = el('button', 'cloud-btn danger', 'Sil');
        del.type = 'button';
        del.addEventListener('click', function () { deleteCloudStory(s); });
        actions.append(edit, del);
        item.appendChild(actions);
        frag.appendChild(item);
      });
      box.appendChild(frag);
    }
  }

  function saveCloudStory() {
    if (!(isAdmin && cloudAuthed && window.AppCloud && AppCloud.isAdmin())) {
      $('#storyMsg').textContent = 'Bu işlem için yönetici girişi gerekli.';
      return;
    }
    const existingStory = editingStoryId ? getStoryById(editingStoryId) : null;
    const data = {
      id: editingStoryId || ('hikaye_' + Date.now()),
      level: ($('#storyLevel').value || 'kolay').trim(),
      titleFa: $('#storyTitleFa').value.trim(),
      titleTr: $('#storyTitleTr').value.trim(),
      fa: $('#storyFa').value.trim(),
      tr: $('#storyTr').value.trim(),
      pron: $('#storyPron').value.trim(),
    };
    // Hikâye düzenlenirken kelime bazlı admin düzenlemeleri korunur.
    if (existingStory && existingStory.wordOverrides) data.wordOverrides = existingStory.wordOverrides;
    if (!data.titleFa && !data.titleTr && !data.fa && !data.tr) {
      $('#storyMsg').textContent = 'En az bir başlık veya metin gir.';
      return;
    }
    if (existingStory && existingStory.wordOverrides && existingStory.fa !== data.fa) {
      if (!confirm('Farsça metin değişti. Kelime konumları kayacağı için mevcut manuel kelime düzenlemeleri yanlış kelimelere denk gelebilir. Yine de kaydedilsin mi?')) return;
    }
    $('#storyMsg').textContent = 'Kaydediliyor…';
    try {
      AppCloud.saveStory(data).then(function (id) {
        const saved = Object.assign({}, data, { id: id || data.id });
        cloudStories = cloudStories.filter(function (s) { return s.id !== saved.id; }).concat([saved]);
        save('fatr.stories.v1', cloudStories);
        refreshStories();
        $('#storyMsg').textContent = 'Kaydedildi.';
        closeSheet('storyEditSheet');
        resetStoryForm();
        toast('Hikaye kaydedildi');
        refreshCloudStories();
      }).catch(function (e) { $('#storyMsg').textContent = friendlyCloudError(e, 'Hikaye kaydedilemedi'); });
    } catch (e) { $('#storyMsg').textContent = friendlyCloudError(e, 'Hikaye kaydedilemedi'); }
  }

  function deleteCloudStory(s) {
    if (!(isAdmin && cloudAuthed && window.AppCloud && AppCloud.isAdmin())) return;
    if (!confirm('"' + (s.titleTr || s.titleFa || s.id) + '" hikayesi silinecek. Emin misin?')) return;
    try {
      AppCloud.deleteStory(s.id).then(function () {
        cloudStories = cloudStories.filter(function (x) { return x.id !== s.id; });
        save('fatr.stories.v1', cloudStories);
        refreshStories();
        closeSheet('storyEditSheet');
        resetStoryForm();
        toast('Hikaye silindi');
        refreshCloudStories();
      }).catch(function (e) { alert(friendlyCloudError(e, 'Hikaye silinemedi')); });
    } catch (e) { alert(friendlyCloudError(e, 'Hikaye silinemedi')); }
  }

  /* ============================== Olay bağlamaları ============================== */

  function bind() {
    $$('.tab').forEach((b) => b.addEventListener('click', () => {
      const wasActive = b.classList.contains('active');
      switchTab(b.dataset.tab);
      // Ana sözlük sekmesine dönüldüğünde öne çıkan kelimeler tazelenir.
      if (b.dataset.tab === 'search' && !wasActive) {
        refreshFeatured(true);
        renderResults();
      }
    }));
    $$('#readingLevels .chip').forEach((b) => b.addEventListener('click', () => {
      storyLevel = b.dataset.level;
      renderReading();
    }));
    const btnReadingNew = $('#btnReadingNewStory');
    if (btnReadingNew) btnReadingNew.addEventListener('click', function () {
      if (!readingAdminOn()) return;
      resetStoryForm();
      openSheet('storyEditSheet');
    });

    // Yönetici girişi: üstteki başlığa basılı tut (normal kullanıcıya görünmez).
    const brand = $('#brand');
    let pressTimer = null;
    const startPress = (e) => {
      if (e.type === 'mousedown' && e.button !== 0) return;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => {
        pressTimer = null;
        if (cloudAuthed && isAdmin) { openCloudAdmin(); return; }
        $('#adminMsg').textContent = '';
        $('#adminPin').value = '';
        openSheet('adminSheet');
        setTimeout(() => $('#adminPin').focus(), 60);
      }, 700);
    };
    const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
    brand.addEventListener('mousedown', startPress);
    brand.addEventListener('touchstart', startPress, { passive: true });
    ['mouseup', 'mouseleave', 'touchend', 'touchcancel'].forEach((ev) => brand.addEventListener(ev, cancelPress));
    brand.addEventListener('contextmenu', (e) => e.preventDefault());

    const input = $('#searchInput');
    let timer;
    let inputWatch = null;
    let lastSeen = input.value;
    const scheduleRender = () => {
      $('#btnClear').hidden = !input.value;
      clearTimeout(timer);
      timer = setTimeout(() => { lastSeen = input.value; renderResults(); }, 60);
    };
    input.addEventListener('input', scheduleRender);
    // Bazı Android klavyeleri Farsça yazarken 'input' olayını geciktirir;
    // bu yüzden tuş, birleştirme (composition) ve odak sırasında da kontrol ediyoruz.
    ['keyup', 'compositionupdate', 'paste', 'cut', 'change'].forEach((ev) => input.addEventListener(ev, scheduleRender));
    input.addEventListener('focus', () => {
      clearInterval(inputWatch);
      inputWatch = setInterval(() => {
        if (input.value !== lastSeen) { lastSeen = input.value; scheduleRender(); }
      }, 120);
    });
    input.addEventListener('blur', () => { clearInterval(inputWatch); inputWatch = null; });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') addToHistory(input.value);
    });
    $('#btnClear').addEventListener('click', () => {
      input.value = '';
      lastSeen = '';
      $('#btnClear').hidden = true;
      renderResults();
      input.focus();
    })

    const refreshBtn = $('#btnRefreshWords');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => {
        if (input.value.trim()) return;
        refreshBtn.classList.remove('spinning');
        void refreshBtn.offsetWidth;
        refreshBtn.classList.add('spinning');
        refreshFeatured(true);
        lastSeen = input.value;
        renderResults();
        // bos ana ekranda yenile: buluttan da guncel kelimeleri al
        syncCloud(true);
      });
      refreshBtn.addEventListener('animationend', () => refreshBtn.classList.remove('spinning'));
    };
    const dirAutoBtn = $('#btnDirAuto');
    if (dirAutoBtn) {
      dirAutoBtn.addEventListener('click', () => {
        if (settings.dir === 'auto') return;
        settings.dir = 'auto';
        commitSettings();
        renderResults();
      });
    }
    const dirToggleBtn = $('#btnDirToggle');
    if (dirToggleBtn) {
      dirToggleBtn.addEventListener('click', () => {
        settings.dir = settings.dir === 'fa-tr' ? 'tr-fa' : 'fa-tr';
        commitSettings();
        renderResults();
      });
    }

    $('#btnSettings').addEventListener('click', () => { syncSettingsUI(); openSheet('settingsSheet'); });
    $$('[data-close]').forEach((b) => b.addEventListener('click', () => closeSheet(b.dataset.close)));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') handleBack();
    });
    document.addEventListener('click', function (e) {
      if (!storyPopover) return;
      if (e.target.closest('.story-pop') || e.target.closest('.story-token')) return;
      closeStoryPopover();
    });

    $('#setAppName').addEventListener('change', (e) => { if (!isAdmin) return; settings.appName = e.target.value; commitSettings(); });
    $('#setSubtitle').addEventListener('change', (e) => { if (!isAdmin) return; settings.subtitle = e.target.value; commitSettings(); });
    $('#setTheme').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { settings.theme = b.dataset.value; commitSettings(); } });
    $('#setFont').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { settings.font = b.dataset.value; commitSettings(); } });
    $('#setColor').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { settings.color = b.dataset.value; commitSettings(); } });
    $('#setExamples').addEventListener('change', (e) => { settings.examples = e.target.checked; commitSettings(); renderResults(); renderFavorites(); });
    $('#setOnlyCustom').addEventListener('change', (e) => {
      settings.onlyCustom = e.target.checked;
      commitSettings();
      refreshPool();
      renderResults();
      renderFavorites();
    });

    $('#btnClearCustom').addEventListener('click', () => {
      if (!confirm('Eklediğin tüm kelimeler silinecek. Favoriler ve geçmiş korunacak. Emin misin?')) return;
      custom = [];
      save(KEYS.custom, []);
      refreshPool();
      const validIds = new Set(pool.map((e) => e.id));
      const removedFavIds = favorites.filter((id) => !validIds.has(id));
      favorites = favorites.filter((id) => validIds.has(id));
      removedFavIds.forEach(function (id) { delete favReview[id]; });
      save(KEYS.favs, favorites);
      save(KEYS.favReview, favReview);
      renderResults();
      renderFavorites();
      toast('Eklenen kelimeler silindi');
    });

    $('#btnResetData').addEventListener('click', () => {
      if (!confirm('Favoriler, geçmiş, eklediğin kelimeler ve ayarlar silinecek. Emin misin?')) return;
      cancelReminderNotifications(true).then(function () {
        const clears = Object.values(KEYS).map(function (k) { return removeLocal(k); });
        clears.push(removeLocal('fatr.resolvedSuggestions.v1'));
        return Promise.all(clears);
      }).then(function () { location.reload(); });
    });

    // Bulutu da sil: sadece Firebase yöneticisi açıkken görünür.
    $('#btnWipeCloud').addEventListener('click', function () {
      if (!(isAdmin && cloudAuthed && window.AppCloud && AppCloud.isAdmin())) {
        toast('Bulut yöneticisi olarak giriş yapmalısın');
        return;
      }
      if (!confirm('DİKKAT: Buluttaki TÜM onaylı ve bekleyen kelimeler silinecek. Bu işlem tüm cihazları etkiler ve geri alınamaz. Yedek dosyası indirilecek. Devam ediyor musun?')) return;
      if (prompt('Onaylamak için "TÜMÜNÜ SİL" yazın:') !== 'TÜMÜNÜ SİL') {
        toast('İşlem iptal edildi');
        return;
      }
      const btn = $('#btnWipeCloud');
      const label = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Bulut yedekleniyor…';
      AppCloud.exportAllCloud().then(function (data) {
        // Düz bir dizi olarak yedekle: "Toplu içe aktar" ile doğrudan geri yüklenebilir.
        const backup = data.words.concat(data.pending).map(function (w) {
          return { fa: w.fa, tr: w.tr, pron: w.pron, pos: w.pos, cat: w.cat, exFa: w.exFa, exTr: w.exTr };
        });
        download('bulut-tam-yedek-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(backup, null, 2));
        btn.textContent = 'Bulut siliniyor…';
        return AppCloud.clearAllCloud();
      }).then(function (res) {
        const clears = Object.values(KEYS).map(function (k) { return removeLocal(k); });
        ['fatr.hiddenSeeds.v1', 'fatr.resolvedSuggestions.v1', 'fatr.rev.v1',
          'fatr.words.syncAt.v1', 'fatr.stories.syncAt.v1', 'fatr.bootstrap.v1',
          'fatr.tombstones.v1', 'fatr.storiesRev.v1'].forEach(function (k) { clears.push(removeLocal(k)); });
        return Promise.all(clears).then(function () { return res; });
      }).then(function (res) {
        toast('Bulut temizlendi: ' + res.words + ' onaylı, ' + res.pending + ' bekleyen kayıt silindi');
        setTimeout(function () { location.reload(); }, 700);
      }).catch(function (err) {
        btn.disabled = false;
        btn.textContent = label;
        toast('Bulut silinemedi: ' + (err && err.message ? err.message : 'bilinmeyen hata'));
      });
    });

    $('#btnCheckUpdate').addEventListener('click', function () { checkForUpdate(true); });
    $('#btnUpdateInstall').addEventListener('click', function () {
      if (latestUpdate) window.open(updateDownloadUrl(latestUpdate), '_blank', 'noopener');
    });

    // Tek kelime ekleme: herkese açık, PIN gerekmez.
    $('#btnAddOneOpen').addEventListener('click', () => {
      resetAddSheet();
      openSheet('addSheet');
      setTimeout(() => $('#newFa').focus(), 60);
    });
    // Toplu text dosyası: sadece yönetici.
    $('#btnImport').addEventListener('click', () => {
      if (!isAdmin) return;
      $('#importMsg').textContent = '';
      openSheet('importSheet');
    });
    $('#btnPasteImport').addEventListener('click', () => doImport($('#pasteArea').value));
    $('#btnAddOne').addEventListener('click', addOne);
    $('#btnAdminLogin').addEventListener('click', adminLogin);
    $('#adminPin').addEventListener('keydown', (e) => { if (e.key === 'Enter') adminLogin(); });
    $('#btnAdminLogout').addEventListener('click', adminLogout);

    // Bulut girişi ve veri yönetimi
    $('#btnCloudAdmin').addEventListener('click', function () {
      if (!cloudAuthed) {
        $('#cloudEmail').value = '';
        $('#cloudPass').value = '';
        $('#cloudLoginMsg').textContent = '';
        openSheet('cloudLoginSheet');
        setTimeout(function () { $('#cloudEmail').focus(); }, 60);
        return;
      }
      openCloudAdmin();
    });
    $('#btnCloudLogin').addEventListener('click', cloudLogin);
    $('#cloudPass').addEventListener('keydown', function (e) { if (e.key === 'Enter') cloudLogin(); });
    $('#btnCloudLogout').addEventListener('click', cloudLogout);
    $('#btnCloudApproveAll').addEventListener('click', bulkApprovePending);
    $('#btnCloudRejectAll').addEventListener('click', bulkRejectPending);
    $('#btnSuggestionApplyAll').addEventListener('click', bulkApplySuggestions);
    $('#btnSuggestionRejectAll').addEventListener('click', bulkRejectSuggestions);
    $('#btnCloudDeleteFound').addEventListener('click', function () {
      openCloudDeleteConfirm(cloudVisibleWords, 'Arama sonuçlarını sil');
    });
    $('#btnCloudDeleteSelected').addEventListener('click', function () {
      openCloudDeleteConfirm(selectedCloudWords(), 'Seçilen kelimeleri sil');
    });
    $('#btnCloudIgnoreSelected').addEventListener('click', ignoreSelectedCloudWords);
    $('#btnCloudIgnoredList').addEventListener('click', function () { toggleIgnoredDuplicatesPanel(); });
    $('#btnCloudSelectAll').addEventListener('click', function () {
      cloudRenderedWords.forEach(function (w) {
        const id = cloudWordId(w);
        if (id) cloudSelectedIds.add(id);
      });
      syncCloudSelectionUI();
    });
    $('#btnCloudClearSelection').addEventListener('click', clearCloudSelection);
    $('#btnCloudDeleteConfirm').addEventListener('click', confirmCloudDelete);
    $('#cloudDeleteConfirm').addEventListener('keydown', function (e) { if (e.key === 'Enter') confirmCloudDelete(); });
    $('#btnCloudFindDup').addEventListener('click', function () {
      clearCloudSelection();
      cloudDupMode = !cloudDupMode;
      cloudShowAll = false;
      if (cloudTab !== 'words') return;
      // 0 Firestore okuması: yalnızca yerel önbellekteki liste taranır.
      renderCloudWords();
    });

    function exportCloudRows() {
      return approvedCloud.slice()
        .sort(function (a, b) { return String(a.tr || '').localeCompare(String(b.tr || ''), 'tr'); })
        .map(function (w) { return { fa: w.fa || '', tr: w.tr || '', pron: w.pron || '', pos: w.pos || '', cat: w.cat || '', exFa: w.exFa || '', exTr: w.exTr || '', id: w.id || '' }; });
    }

        function handleCloudExportJson() {
      if (!isAdmin) { toast('Bu islem sadece yonetici icindir.'); return; }
      var list = exportCloudRows();
      if (!list.length) { toast('Indirilecek bulut kelimesi yok (bulut listesi yuklu degilse once Bulut veri yonetiminden yukleyin).'); return; }
      download('bulut-kelimeler.json', JSON.stringify(list, null, 2));
      toast(list.length + ' bulut kelimesi JSON olarak indirildi.');
    }
    function handleCloudExportCsv() {
      if (!isAdmin) { toast('Bu islem sadece yonetici icindir.'); return; }
      var list = exportCloudRows();
      if (!list.length) { toast('Indirilecek bulut kelimesi yok (bulut listesi yuklu degilse once Bulut veri yonetiminden yukleyin).'); return; }
      function esc(v) {
        var s = String(v == null ? '' : v).replace(/"/g, '""');
        return /[",\n\r;]/.test(s) ? '"' + s + '"' : s;
      }
      var cols = ['fa', 'tr', 'pron', 'pos', 'cat', 'exFa', 'exTr', 'id'];
      var lines = [cols.join(';')].concat(list.map(function (w) { return cols.map(function (c) { return esc(w[c]); }).join(';'); }));
      download('bulut-kelimeler.csv', '\uFEFF' + lines.join('\r\n'));
      toast(list.length + ' bulut kelimesi CSV (Excel) olarak indirildi.');
    }

    var btnCloudExportJson = document.getElementById('btnCloudExportJson');
    if (btnCloudExportJson) btnCloudExportJson.addEventListener('click', handleCloudExportJson);
    var btnCloudExportCsv = document.getElementById('btnCloudExportCsv');
    if (btnCloudExportCsv) btnCloudExportCsv.addEventListener('click', handleCloudExportCsv);
    var btnCloudExportJsonSettings = document.getElementById('btnCloudExportJsonSettings');
    if (btnCloudExportJsonSettings) btnCloudExportJsonSettings.addEventListener('click', handleCloudExportJson);
    var btnCloudExportCsvSettings = document.getElementById('btnCloudExportCsvSettings');
    if (btnCloudExportCsvSettings) btnCloudExportCsvSettings.addEventListener('click', handleCloudExportCsv);
    $('#cloudSearch').addEventListener('input', function () {
      clearCloudSelection();
      cloudShowAll = false;
      if (cloudTab === 'words') renderCloudWords();
    });
    $('#btnCloudSync').addEventListener('click', function () {
      toast('Senkronize ediliyor…');
      syncCloud(true); // manuel: rev+delta senkron (tam koleksiyon okuması yok)
    });
    const backfillBtn = $('#btnCloudBackfill');
    if (backfillBtn) backfillBtn.addEventListener('click', function () {
      if (!(isAdmin && cloudAuthed && window.AppCloud && AppCloud.backfillUpdatedAt)) { toast('Yönetici girişi gerekli'); return; }
      if (!confirm('Eski kayıtlara updatedAt damgası yazılacak (tek seferlik). Devam edilsin mi?')) return;
      backfillBtn.disabled = true;
      backfillBtn.textContent = 'Damgalanıyor…';
      AppCloud.backfillUpdatedAt(function (done, total) {
        backfillBtn.textContent = 'Damgalanıyor… ' + done + '/' + total;
      }).then(function (r) {
        backfillBtn.textContent = 'updatedAt damgala';
        backfillBtn.disabled = false;
        toast('Güncellendi: ' + (r && r.updated) + ' / ' + (r && r.total));
      }).catch(function (e) {
        backfillBtn.textContent = 'updatedAt damgala';
        backfillBtn.disabled = false;
        toast(friendlyCloudError(e, 'Damgalama başarısız'));
      });
    });    $('#btnCloudImport').addEventListener('click', function () {
      $('#importMsg').textContent = '';
      openSheet('importSheet');
    });
    $('#btnCloudEditSave').addEventListener('click', saveCloudEdit);
    const btnStoryNew = $('#btnStoryNew');
    if (btnStoryNew) btnStoryNew.addEventListener('click', function () { resetStoryForm(); openSheet('storyEditSheet'); });
    const btnStorySave = $('#btnStorySave');
    if (btnStorySave) btnStorySave.addEventListener('click', saveCloudStory);
    const btnStoryDelete = $('#btnStoryDelete');
    if (btnStoryDelete) btnStoryDelete.addEventListener('click', function () {
      const s = STORIES.find(function (x) { return x.id === editingStoryId; });
      if (s) deleteCloudStory(s);
    });
    ['storyFa', 'storyTr'].forEach(function (id) {
      const node = $('#' + id);
      if (node) node.addEventListener('input', updateStorySentenceWarn);
    });
    $$('[data-cloud-tab]').forEach(function (b) {
      b.addEventListener('click', function () {
        clearCloudSelection();
        cloudTab = b.dataset.cloudTab;
        $$('[data-cloud-tab]').forEach(function (x) { x.classList.toggle('active', x === b); });
        renderCloudAdmin();
      });
    });

    const fileInput = $('#fileInput');
    fileInput.addEventListener('change', () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => doImport(String(reader.result || ''));
      reader.onerror = () => { $('#importMsg').textContent = 'Dosya okunamadı'; };
      reader.readAsText(f, 'utf-8');
      fileInput.value = '';
    });

    const upload = $('.upload');
    ['dragenter', 'dragover'].forEach((ev) => upload.addEventListener(ev, (e) => { e.preventDefault(); upload.style.borderColor = 'var(--accent)'; }));
    ['dragleave', 'drop'].forEach((ev) => upload.addEventListener(ev, (e) => { e.preventDefault(); upload.style.borderColor = ''; }));
    upload.addEventListener('drop', (e) => {
      const f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => doImport(String(reader.result || ''));
      reader.readAsText(f, 'utf-8');
    });

    $('#btnExportFav').addEventListener('click', () => {
      const byId = new Map(pool.map((e) => [e.id, e]));
      const list = favorites.map((id) => byId.get(id)).filter(Boolean).map(({ id, fa, tr, pron, pos, cat, exFa, exTr }) => ({ id, fa, tr, pron, pos, cat, exFa, exTr }));
      if (!list.length) { toast('Dışa aktarılacak favori yok'); return; }
      download('favorilerim.json', JSON.stringify(list, null, 2));
    });

    $('#btnClearHistory').addEventListener('click', () => {
      if (!history.length) return;
      history = [];
      save(KEYS.history, history);
      renderHistory();
    });

    $('#btnSmartQuiz').addEventListener('click', startSmartQuiz);
    $('#btnGeneralQuiz').addEventListener('click', startDictionaryQuiz);
    $('#btnQuizBack').addEventListener('click', function () { switchTab('favorites'); });
    $$('#favFilters .chip').forEach(function (b) {
      b.addEventListener('click', function () {
        favFilter = b.dataset.favFilter === 'learned' ? 'learned' : 'due';
        renderFavorites();
      });
    });
    $('#btnReminder').addEventListener('click', openReminderSheet);
    $('#reminderEnabled').addEventListener('change', function (e) {
      setReminderEnabled(!!e.target.checked);
    });
    $('#reminderTime').addEventListener('change', function () {
      const value = String($('#reminderTime').value || '20:00');
      const parts = value.split(':');
      const h = Number(parts[0]);
      const m = Number(parts[1]);
      if (isFinite(h) && h >= 0 && h <= 23 && isFinite(m) && m >= 0 && m <= 59) {
        reminder.hour = Math.floor(h);
        reminder.minute = Math.floor(m);
        save(KEYS.reminder, reminder);
        syncReminderUI();
        scheduleReminder();
      }
    });

    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (settings.theme === 'system') applySettings();
      });
    }
  }

  /* ============================== Başlat ============================== */

  try { bind(); } catch (e) { console.warn('bind failed:', e); }
  try { bindReminderNotifications(); } catch (e) { console.warn('bindReminderNotifications failed:', e); }

  // Android geri tuşunu Capacitor App eklentisiyle yakala.
  // Dinleyici kaydedildiğinde varsayılan "hemen çık" davranışı kapanır.
  try {
    const app = getAppPlugin();
    if (app && typeof app.addListener === 'function') {
      app.addListener('backButton', function () { handleBack(); }).catch(function () {});
      app.addListener('appStateChange', function (state) {
        if (state && state.isActive) handleReminderResume();
      }).catch(function () {});
    }
  } catch (e) {}

  try { applySettings(); } catch (e) { console.warn('applySettings failed:', e); }
  try { applyAdmin(); } catch (e) { console.warn('applyAdmin failed:', e); }
  try { refreshPool(); } catch (e) { console.warn('refreshPool failed:', e); }
  // Varsayılan sekme Sözlük: gömülü sözlük + yerel önbellek hazır olduğu anda
  // listeyi çiz; kullanıcının sekme değiştirmesini bekleme.
  switchTab('search');
  try { renderActiveTab(); } catch (e) { console.warn('initial render failed:', e); }
  try { renderFavorites(); } catch (e) { console.warn('renderFavorites failed:', e); }
  try { renderHistory(); } catch (e) { console.warn('renderHistory failed:', e); }
  try { renderReading(); } catch (e) { console.warn('renderReading failed:', e); }
  if (reminder.enabled) scheduleReminder();
  const ver = $('#appVersionText'); if (ver) ver.textContent = 'v' + APP_VERSION;
  setTimeout(function () { checkForUpdate(false); }, 3500);

  // IndexedDB önbelleği açılışta asenkron yüklenir; hazır olunca listeyi tazele.
  // (Android WebView'de localStorage kotası dolduğu için büyük önbellek burada.)
  if (window.FatrStore) {
    FatrStore.onError(function () { toast('Yerel önbellek yazılamadı; bulut kaydı etkilenmedi'); });
    FatrStore.ready().then(function () {
      try {
        approvedCloud = load(KEYS.cloud, approvedCloud);
        refreshPool();
        renderResults();
        renderFavorites();
        if (cloudAuthed) renderCloudAdmin();
      } catch (e) { console.warn('IndexedDB önbelleği uygulanamadı:', e); }
    });
  }

  // Firebase başlatılınca onaylı kelimeleri çek, bekleyen kuyruğu gönder.
  // Kayıtlı yönetici oturumu varsa PIN sormadan yönetici modunu geri yükle.
  if (window.AppCloud) {
    AppCloud.init().then(function (ok) {
      if (!ok) return;
      syncCloud();
      AppCloud.restore().then(function (res) {
        if (!res || !res.admin) return;
        cloudAuthed = true;
        isAdmin = true;
        applyAdmin();
        // Yönetici oturumu açıldı: cihazdaki yazılmamış kelimeleri önce buluta gönder.
        syncCloud();
      });
    });
  }

  // Otomatik senkron: baglanti gelince / uygulama one gelince guncel sozlugu cek.
  window.addEventListener('online', function () { syncCloud(false); });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    handleReminderResume();
    // Arka plandan donuste (dosya secici, uygulama degistirme) Firestore'un
    // yazma akisi olmus olabilir. Yerel uygulamada ag katmanini tazeleyip
    // sonra senkron yap; aksi halde sonraki yazmalar "onay bekliyor" kalir.
    try {
      if (window.AppCloud && AppCloud.isNative && AppCloud.isNative() && AppCloud.reconnect) {
        AppCloud.reconnect().then(function () { syncCloud(false); }, function () { syncCloud(false); });
        return;
      }
    } catch (e) {}
    syncCloud(false);
  });
  window.addEventListener('focus', function () { syncCloud(false); });
  // Uygulama açık kalırken değişiklikleri yakala (15 sn).
  // Yalnızca meta rev okunur (1 küçük okuma); rev değişmediyse word/story okunmaz.
  setInterval(function () {
    if (autoSyncPaused) return;
    if (document.hidden) return;
    if (!window.AppCloud || !AppCloud.isReady()) return;
    syncCloud(false);
  }, 15000);

})();
