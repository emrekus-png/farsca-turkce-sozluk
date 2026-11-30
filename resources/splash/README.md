# Android splash kaynakları

Bu klasör GitHub Actions derlemesinde `cap sync android` sonrası `android/` projesinin üstüne kopyalanır.

- `drawable/splash.png` ve `drawable-port-*/splash.png`, `drawable-land-*/splash.png`: Android 11 ve altı için tam ekran splash görseli (arka plan `#121B4D`, ortada temiz logo).
- `drawable/splash_icon.png`: Android 12+ `windowSplashScreenAnimatedIcon` için şeffaf zeminli temiz logo.
- `values/styles.xml`: Capacitor 6 launch temasını `#121B4D` arka planı ve özel ikonla özelleştirir.

Kaynak logo: `web/icons/icon-512.png`. Renk değişirse `values/styles.xml`, splash PNG'leri ve `web/index.html` / `web/manifest.json` birlikte güncellenmelidir.
