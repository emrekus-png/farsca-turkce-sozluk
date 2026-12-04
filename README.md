# Farsça ↔ Türkçe Sözlük (APK)

Çevrimdışı çalışan, çift yönlü, kişiselleştirilebilir sözlük uygulaması. 734 kelimelik gömülü sözlükle gelir; kendi kelime listeni JSON/CSV olarak içe aktarabilirsin.

## Özellikler

- Otomatik yön algılama: Farsça yazarsan Farsça→Türkçe, Türkçe yazarsan Türkçe→Farsça. Arama kutusunun altındaki yön düğmesiyle sabit yön seçebilir, **Otomatik** ile geri dönebilirsin.
- Telaffuz: Farsça kelimenin yanında küçük, soluk Latin harfli okunuş; isteğe bağlı örnek cümleler
- Favoriler, arama geçmişi, kelime kopyalama, quiz (rastgele 10 kelime veya favori listenin tamamı)
- Kelime kartlarındaki hoparlör düğmesiyle Farsça telaffuzu dinleme: gömülü sözlük ve onaylı bulut kelimeleri için paketlenmiş Ganji Adabi sesi (çevrimdışı); yalnızca kullanıcı kelimelerinde okunuş Türkçe sesle okunur
- Tek tek kelime ekleme herkese açık; yeni kelimeler **onaya gönderilir**, yönetici onaylayınca herkes görür
- Yönetici: PIN + Firebase girişiyle **onay kuyruğu**, bulut kelime düzenleme/silme ve toplu ekleme
- İnternet olmadan da çalışır; kelimeler cihazda saklanır, bağlantı gelince bulutla senkron olur
- Fiil kartındaki **çekim ikonuna** dokununca 6 kişilik çekim ekranı: Farsça + Latin okunuş + Türkçe karşılık
- **Okuma Pratiği** bölümü: Zor → Orta → Kolay seviyelerinde hikâyelerle okuma çalışması
- Uygulama adı, alt başlık, tema, renk, yazı boyutu ayarları

## 1) Bilgisayarda önizleme (opsiyonel)

```bash
node scripts/serve.js
# tarayıcıda http://localhost:8080
```

## 2) APK üretme ve güncelleme (yöntem 1)

GitHub Actions her push'ta APK derler, artefakt yükler ve **GitHub Release** yayınlar. Uygulama açılışta son Release'i kontrol eder; yeni sürüm varsa Güncelleme penceresinde bildirir.

### İlk kurulum

1. GitHub'da repo → **Actions** → son başarılı **Build APK** → **Artifacts** içinden APK indir; ya da **Releases** sayfasından son APK'yı indir.
2. APK'yı telefona atıp kur. Android "Bilinmeyen kaynaklardan yükleme" izni isteyebilir.

### Sonraki güncellemeler

1. Değişiklik yapılır ve GitHub'a push edilir.
2. GitHub Actions yeni APK'yı derler ve X.Y.Z Release'ine koyar.
3. Kullanıcı uygulamayı açar → "Güncelleme var" görür.
4. **Güncelle**'ye basar → APK indirilir → Android kurulumunu onaylar.

> Bu sessiz güncelleme değildir; Android APK kurulumu kullanıcı onayı ister. Ama sana tekrar elle APK gönderme yükü kalmaz.

### Sürüm yükseltme (her APK değişikliğinde şart)

web/version.js içindeki değerleri artır:

`js
APP_VERSION = '1.1.0'      // görünen sürüm
APP_VERSION_CODE = 2        // Android/build numarası, her sürümde artmalı
`

package.json içindeki ersion ile aynı tutulmalı. Artırılmazsa kullanıcıda "güncelleme var" görünmeyebilir.

### Simge/görsel değişikliği

- **Uygulama içi görsel/menü:** web/ değişir, sürüm artırılır, push edilir; kullanıcı güncelleme penceresinden alır.
- **Telefon ana ekranı simgesi:** Android kaynağıdır. Derlemede kaybolmaması için ikon dosyaları esources/android/.../res/... altına konur; workflow bu klasörü ndroid/ üstüne kopyalar. Sonra sürüm artırılıp push edilir.
- Simge dosyasını bana ver; ben esources/android altına yerleştirip sürümü yükseltebilirim.
## 3) Sözlüğü kendine göre özelleştirme

### Kalıcı olarak (kaynak dosyada)

`data/dictionary.json` dosyasını düzenle:

```json
[
  { "fa": "کتاب", "tr": "kitap", "pron": "ketab", "pos": "isim", "cat": "eğitim", "exFa": "من کتاب میخوانم.", "exTr": "Ben kitap okuyorum." }
]
```

Alanlar: `fa` (Farsça), `tr` (Türkçe) zorunlu; `pron`, `pos`, `cat`, `exFa`, `exTr` isteğe bağlı. Sonra:

```bash
node scripts/embed-dictionary.js
```

GitHub'a push ettiğinde bu adım otomatik çalışır.

### Telefondan tek tek kelime ekleme (herkes)

1. Arama ekranındaki **＋ Kelime ekle** bağlantısına dokun.
2. Farsça ve Türkçe alanlarını doldur; istersen telaffuz, tür ve örnek cümleleri de yaz → **Kelimeyi kaydet**.
3. Kelime anında cihazında görünür ve üzerinde **“Onay bekliyor”** rozeti çıkar. İnternet varsa Firebase'e gönderilir; yönetici onaylayınca diğer cihazlarda da görünür. PIN gerekmez. Aynı kelime varsa senin versiyonun gömülü olanı ezer.

### Telefondan toplu text dosyası (sadece sen)

1. Kitaptan kelimeleri bir `.txt` dosyasına **her satıra bir kelime** olacak şekilde yaz. **Sıra: Farsça - Türkçe - Telaffuz** (telaffuz isteğe bağlı):
   ```
   کتاب - kitap - ketab
   دوست - arkadaş - dost
   خانه - ev - xane
   ```
   Yanlış sıra (`کتاب - ketab - kitap`) telaffuz ile anlamı yer değiştirir. Uygulama, gömülü sözlükten bildiği kelimelerde sıra hatasını otomatik düzeltmeye çalışır; yine de doğru sırayı kullan.
2. Uygulamada üstteki **başlığa basılı tut** (yaklaşık 1 saniye) → PIN gir (varsayılan: `1234`) → **Firebase e-posta/şifre** ile giriş yap.
3. Üstteki **Bulut yönetimi** bağlantısından:
   - **Onay kuyruğu**: kullanıcıların gönderdiği kelimeleri **Onayla** / **Reddet**.
   - **Bulut kelimeleri**: onaylı kelimeleri **Düzenle** / **Sil**. Düzenlemede Farsça veya Türkçe değişirse eski kayıt otomatik silinip yenisi yazılır; aynı kelime çift kayıt olarak kalmaz. Kelime satırlarındaki kutularla birden fazla kayıt seçilip **Seçilenleri sil** ile tek seferde silinebilir; **Görünenleri seç** o an listelenen kayıtları işaretler. **Tekrarları bul**, aynı Farsça yazıma sahip kayıtları—Türkçe çevirileri farklı olsa bile—tek grupta listeler; burada da çoklu seçim yapılabilir. Silme kararını admin verir.
   - **Toplu ekle**: girdiğin kelimeler doğrudan onaylı olarak buluta yazılır (tek kelime ekleme de yöneticiyken doğrudan onaylıya gider).
   - **Senkronize et**: buluttaki onaylı kelimeleri cihaza çeker.
4. “Toplu ekle” ve “Bulut yönetimi” bağlantıları giriş yapmadan görünmez.

PIN'i değiştirmek için `web/app.js` dosyasının üstündeki `const ADMIN_PIN = '1234';` satırını düzenle, commit + push et ve yeni APK'yı kur. Bu PIN yalnızca arayüz kapısıdır; asıl güvenlik Firebase Authentication ve Firestore kurallarındadır.

JSON/CSV de desteklenir; her satır yine ayrı bir kelime olur:

```
کتاب|kitap|ketab
دوست|arkadaş|dost
```

CSV örneği (ilk satır başlık):

```csv
fa,tr,pron,pos,cat,exFa,exTr
کتاب,kitap,ketab,isim,eğitim,من کتاب می‌خوانم.,Ben kitap okuyorum.
دوست,arkadaş,dost,isim,duygu,,
```

Başlık satırı esnektir; `farsça/türkçe/telaffuz` gibi Türkçe adlar da kullanılabilir. Örnek cümle sütunları için `exFa/exTr`, `örnek_fa/örnek_tr` veya `example_fa/example_tr` adları kabul edilir. Başlık satırı yoksa sıra şöyledir: `fa,tr,pron,pos,cat,exFa,exTr`; örnek cümleler son iki sütundadır.

### Fiil çekimleri

Gömülü fiillerin ve sonradan eklediğin fiillerin kartında, yıldız ve kopya ikonlarının **başında** bir çekim ikonu görünür. Bu ikona dokununca ayrı ekranda **Geçmiş / Şimdi / Gelecek / Emir** sekmeleri açılır; her sekmede ben, sen, o, biz, siz, onlar için Farsça + Latin okunuş + Türkçe karşılık gösterilir. Farsça/Latin sola, Türkçe en sağa hizalanır. Yalnızca olumlu çekimler gösterilir; Emir sekmesinde sadece **sen** ve **siz** satırları vardır. `داشتن` ve `هست/است` için Emir sekmesi gösterilmez.

Kurallar: `می` fiilden ayrı yazılır; bileşik fiillerde yardımcı fiilden önce gelir (`کار می کنم`, `کار خواهم کرد`). Şimdiki zaman ve emirde şimdiki kök (`گیرم`), geçmiş/gelecekte geçmiş kök (`گرفتم`) kullanılır. `داشتن` ve `هست/است` şimdiki zaman çekimlerinde `می` almaz: `دارم`, `هستم`. Bileşik emirde önek korunur: `ادامه بده`, `ادامه بدهید`.

Yeni eklediğin bir kelimenin fiil sayılması için **Tür: fiil** yazman yeterlidir; ya da Farsça `-ن` ile, Türkçe `mak/mek` ile bitmesi de yeterli sayılır. Düzensiz fiillerin kökleri `data/conjugations.json` dosyasındadır; bilinmeyen fiillerde okunuş ve Türkçe karşılık kural ile yaklaşık üretilir.

### Okuma pratiği hikâyeleri

Uygulamada **Geçmiş** ile **Quiz** arasında `Okuma Pratiği` sekmesi vardır. Seviye sırası **Zor → Orta → Kolay** şeklindedir. Hikâyeler `data/stories.json` içindeki gömülü içerikten gelir; admin ayrıca uygulama içinden **Bulut yönetimi > Hikayeler** sekmesinden hikaye ekleyip düzenleyebilir/silebilir. Bu hikayeler Firestore `stories` koleksiyonuna kaydedilir ve cihazlara senkronize edilir; sadece admin yazabilir. Farsça metin düz yazı olarak kalır; bir cümleye dokununca o cümle yerinde Türkçeye döner, tekrar dokununca Farsçaya geri gelir. Aynı anda tek cümle Türkçe olur; satır uzunluğu farkından doğan ufak kayma olabilir. Fiile dokununca anlam/favori penceresi çıkar; fiil olmayan kelimelerde anlam penceresi açılmaz. Penceredeki mastara dokununca Sözlük sekmesinde o mastarın kartı açılır. Çekimler sözlük kartının sağındaki çekim düğmesinden görülebilir. Telaffuz hikâyenin altında kalır. Favoriye ekleme popover’dan yapılır.

Format:

```json
[
  {
    "id": "hikaye-1",
    "level": "zor",
    "titleFa": "...",
    "titleTr": "...",
    "fa": "...",
    "tr": "...",
    "pron": "..."
  }
]
```

- `level`: `zor`, `orta` veya `kolay`
- `fa`, `tr`, `pron` alanları hikâyenin **tam metnidir**; cümle cümle veya paragraf paragraf bölünmez.
- Ekranda sırayla Farsça tam metin, Türkçe tam metin ve Latin okunuş tam metin alt alta gösterilir.
- `pron` isteğe bağlıdır; boş bırakılabilir.
- Dosyayı değiştirdikten sonra `node scripts/embed-dictionary.js` çalıştırılır; GitHub Actions derlemesi bunu otomatik yapar ve `web/stories.js` dosyasını yeniler.

## 4) Firebase bulut senkronizasyonu

Kelimeler cihazda tutulur; internet varsa Firebase Firestore ile senkron olur. Firebase SDK dosyaları `web/vendor/` altında APK'ya gömülüdür, CDN kullanılmaz.

### Firebase Console'da bir kez yapılacaklar

1. https://console.firebase.google.com → **Proje ekle** (Analytics kapalı).
2. **Firestore Database** → Veritabanı oluştur (Üretim modu, varsayılan bölge).
3. **Authentication** → E-posta/Şifre'yi etkinleştir → **Kullanıcı ekle** (senin admin hesabın).
4. Proje ayarları → Web uygulaması (`</>`) → config değerlerini `web/firebase-config.js` içine yaz.
5. Firestore → **Kurallar** sekmesine şunu yapıştır (e-postanı değiştir) ve yayınla:

```js
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function isAdmin() {
      return request.auth != null
        && request.auth.token.email == 'SENIN_ADMIN_EPOSTAN';
    }
    match /words/{wordId} {
      allow read: if true;
      allow write: if isAdmin();
    }
    match /pending/{wordId} {
      allow create: if true;
      allow read, update, delete: if isAdmin();
    }
    match /meta/{docId} {
      allow read: if true;
      allow write: if isAdmin();
    }
    match /stories/{storyId} {
      allow read: if true;
      allow write: if isAdmin();
    }
  }
}
```

> Aynı kurallar repodaki `firestore.rules` dosyasında da tutulur. Daha önce kuralları yayınladıysan `match /stories/{storyId}` bloğunu sonradan eklemen gerekir; yoksa uygulamada hikaye kaydederken **missing or insufficient permissions** hatası alırsın. Kuralı ekledikten sonra **Yayınla** düğmesine bas.

> `meta/words` dokümanındaki `rev` numarası, kelime listesi değiştiğinde artar. Uygulama açılışta sadece bu numarayı okur; değişmediyse onaylı kelimeleri yeniden indirmez. **"Senkronize et"** düğmesi her zaman tam çekiş yapar.

### Veri modeli

- `words/{fa::tr}` → onaylı kelimeler; herkes okur, sadece yönetici yazar.
- `pending/{otomatikId}` → kullanıcı gönderimleri; herkes ekleyebilir, sadece yönetici okur/onaylar/siler.
- `stories/{storyId}` → okuma pratiği hikayeleri; herkes okur, sadece yönetici yazar.
- `meta/words` → kelime listesi sürüm numarası (`rev`); herkes okur, sadece yönetici yazar.
- `meta/stories` → hikaye listesi sürüm numarası (`rev`); herkes okur, sadece yönetici yazar.
- Cihaz önbelleği: `fatr.cloud.v1` (onaylı kelimeler), `fatr.rev.v1` (kelime sürümü), `fatr.stories.v1` (hikayeler), `fatr.storiesRev.v1` (hikaye sürümü), `fatr.submitted.v1` (bekleyen rozeti), `fatr.outbox.v1` (çevrimdışı kuyruk).

### Toplu ekleme ve büyük sözlükler

- Firestore tek seferde en fazla **500 yazma** işlemine izin verir. Toplu ekleme, onay ve red işlemleri otomatik olarak 500'erli parçalara bölünür; binlerce kelime tek seferde eklenebilir.
- Misafir tek kelime eklemesinde aynı `fa::tr` zaten onaylıysa kelime kuyruğa alınmaz, "Bu kelime zaten sözlükte" mesajı gösterilir. Toplu eklemede bu kontrol yapılmaz; aynı anahtar üzerine yazılır.
- Yönetici **Bulut kelimeleri** sekmesinde arama yapabilir; liste ilk 200 kelimeyle sınırlıdır ve "Daha fazla göster" ile genişletilir. Böylece 10 bin kelimede ekran donmaz. **Görünenleri seç** yalnızca o an listelenen kayıtları seçer; sayfalama değişse de işaretli kayıtlar korunur.

## 5) Telaffuz ses paketini yenileme

`web/audio/fa/` altındaki Opus sesler hem gömülü sözlüğü hem de `data/cloud-words.json` içindeki onaylı bulut kelimelerini kapsar; APK içinde çevrimdışı çalışır. `data/dictionary.json` içine kelime ekledikten veya bulut listesi değiştikten sonra sesleri yenilemek için (yalnızca geliştirici makinesinde Python + `piper-tts` + ffmpeg gerekir):

```bash
set PIPER_PYTHON=C:\path\python.exe
set PIPER_MODEL=C:\path\fa_IR-ganji_adabi-medium.onnx
set FFMPEG_BIN=C:\path\ffmpeg.exe
npm run audio
```

Betik `web/audio/fa/*.ogg` dosyalarını ve `web/audio-manifest.js` eşlemesini üretir. Üretim uzun sürebilir; yarıda kalırsa aynı komutu tekrar çalıştırın, var olan sesler atlanır (`AUDIO_RESUME=0` ile kapatılabilir). Ses paketi depoya işlendiği için CI'da Piper/ffmpeg gerekmez.

Bulut kelimelerini yenilemek için uygulamayı bir kez çevrimiçi açıp tarayıcı konsolunda şunu çalıştırın ve çıktıyı `data/cloud-words.json` olarak kaydedin:

```js
copy(JSON.stringify({
  words: JSON.parse(localStorage.getItem('fatr.cloud.v1') || '[]').map((x) => ({ fa: x.fa }))
}))
```

Kullanıcıların kendi eklediği kelimeler paket dışındadır; okunuş (`pron`) alanı Türkçe sesle okunur, okunuş yoksa uygulama Farsça harflerden basit bir Latin okunuş üretir.

## 6) Uygulama kimliğini değiştirme

- `capacitor.config.json`: `appId` (Play Store için benzersiz paket adı) ve `appName`
- `web/manifest.json`: ad ve tema renkleri
- Ayarlar ekranından uygulama adını/alt başlığını ve vurgu rengini telefon üzerinden değiştirebilirsin.

## Dosya yapısı

```
fa-tr-sozluk/
├── data/dictionary.json        # sözlük kaynağı (734 kelime)
├── data/cloud-words.json       # onaylı bulut kelimeleri (ses paketi anlık görüntüsü)
├── data/stories.json           # okuma pratiği hikâyeleri (başlangıçta boş)
├── scripts/embed-dictionary.js # JSON -> web/dictionary.js, conjugations.js, stories.js
├── scripts/generate-fa-audio.js # Piper + ffmpeg -> web/audio/fa + audio-manifest.js
├── scripts/piper_synth.py      # Piper modelini bir kez yükleyip WAV üretir
├── scripts/serve.js            # yerel önizleme sunucusu
├── web/                        # uygulamanın kendisi (HTML/CSS/JS)
│   ├── audio/fa/               # gömülü Farsça telaffuz sesleri (Opus)
│   ├── audio-manifest.js       # kelime -> ses dosyası eşlemesi
│   ├── db.js                   # Firestore katmanı, çevrimdışı önbellek, onay kuyruğu
│   ├── firebase-config.js      # Firebase proje anahtarları (API key herkese açıktır)
│   └── vendor/                 # yerel Firebase SDK (APK içinde, CDN yok)
├── capacitor.config.json       # APK ayarları
├── package.json
└── .github/workflows/build-apk.yml
```

## Bilinen notlar

- Gömülü ve onaylı bulut kelimelerinin telaffuzu uygulamayla gelen Ganji Adabi ses paketinden çalınır; cihazda Farsça TTS sesi gerekmez. Bulut listesine sonradan eklenen kelimeler, ses paketi yenilenene kadar Türkçe TTS ile okunur. Kullanıcıların kendi eklediği kelimeler de Türkçe TTS kullanır; bu yüzden cihazda Türkçe ses paketi bulunmalıdır.
- `app-debug.apk` kurulabilir bir derlemedir; Play Store için signed release gerekir.
- Arama kutusunda telefon klavyesinin otomatik düzeltmesi açıktır. Bunun için `capacitor.config.json` içinde `android.captureInput` kapalı tutulmalı; açılırsa Android klavyesinin metin birleştirme/öneri akışı bozulabilir.
