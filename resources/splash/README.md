# Android splash kaynakları

Bu klasör GitHub Actions derlemesinde `cap sync android` sonrası `android/` projesinin üstüne kopyalanır.

- `drawable/splash_bg.xml`: Android 11 ve altı için launch arka planı (solid renk `#041026`).
- `drawable/splash_icon.png`: Android 12+ `windowSplashScreenAnimatedIcon` için 512×512 şeffaf zeminli logo (içerik %28–%30 safe zone padding).
- `values/styles.xml`: Capacitor 6 launch temasını resmi `Theme.SplashScreen` ile `#041026` arka planı ve animasyonlu ikonla özelleştirir.

Tam ekran splash görseli (JPG) kullanılmaz; resmi Android splash yaklaşımı (araka plan + merkez ikon) uygulanır.

Kaynak: `C:\Users\emrek\OneDrive\Desktop\Code_Generated_Image.png` (512×512, Bgra32, şeffaf). Tek kaynak uygulama ikonu + splash ikonu olarak kullanılır. Renk değişirse `values/styles.xml`, launcher ikonları ve `web/index.html` / `web/manifest.json` birlikte güncellenmelidir.
