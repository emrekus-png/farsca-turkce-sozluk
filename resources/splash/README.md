# Android splash kaynakları

Bu klasör GitHub Actions derlemesinde `cap sync android` sonrası `android/` projesinin üstüne kopyalanır.

- `drawable/splash.png` ve `drawable-port-*/splash.png`, `drawable-land-*/splash.png`: Android 11 ve altı için tam ekran splash görseli (arka plan `#010A31`, ortada yüksek çözünürlüklü logo).
- `drawable/splash_icon.png`: Android 12+ `windowSplashScreenAnimatedIcon` için 512×512 şeffaf zeminli logo.
- `values/styles.xml`: Capacitor 6 launch temasını `#010A31` arka planı ve özel ikonla özelleştirir.

Kaynak: `logo-master.png` (1536×1536, şeffaf, altın yaldızlı çerçeve dahil). Yeniden üretimde master üzerinden yoğunluk varyantları (cover + ortadan kırpma) oluşturulur. Renk değişirse `values/styles.xml`, splash PNG'leri ve `web/index.html` / `web/manifest.json` birlikte güncellenmelidir.
