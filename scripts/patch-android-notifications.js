'use strict';

// CI'da üretilen Android projesine yerel bildirim izinlerini ekler.
// android/ klasörü commit edilmediği için bu adım her derlemede çalışır.

const fs = require('fs');

const manifestPath = 'android/app/src/main/AndroidManifest.xml';

if (!fs.existsSync(manifestPath)) {
  console.error('AndroidManifest.xml bulunamadı: ' + manifestPath);
  process.exit(1);
}

let source = fs.readFileSync(manifestPath, 'utf8');
const permissions = [
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.SCHEDULE_EXACT_ALARM',
];

const missing = permissions.filter(function (name) {
  return source.indexOf('android:name="' + name + '"') === -1;
});

if (missing.length) {
  const block = missing.map(function (name) {
    return '    <uses-permission android:name="' + name + '" />';
  }).join('\n');
  source = source.replace(/<application/, block + '\n    <application');
  fs.writeFileSync(manifestPath, source);
  console.log('Bildirim izinleri eklendi: ' + missing.join(', '));
} else {
  console.log('Bildirim izinleri zaten mevcut.');
}
