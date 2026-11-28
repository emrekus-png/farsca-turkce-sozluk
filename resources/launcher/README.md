# Android launcher ikon kaynakları

Bu klasöre koyduğun dosyalar GitHub Actions derlemesinde `android/` projesinin üstüne kopyalanır.
Böylece uygulama simgesi gibi Android kaynakları derleme sonrası kaybolmaz.

Örnek:
- `resources/launcher/app/src/main/res/mipmap-*/ic_launcher.png`
- `resources/launcher/app/src/main/res/mipmap-*/ic_launcher_round.png`
- `resources/launcher/app/src/main/res/drawable/ic_launcher_foreground.xml` (varsa)

Simge değişince `web/version.js` içindeki `APP_VERSION` ve `APP_VERSION_CODE` değerlerini artır, commit + push yap.
