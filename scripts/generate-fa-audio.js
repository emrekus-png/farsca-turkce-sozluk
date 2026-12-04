// data/dictionary.json -> web/audio/fa/*.ogg + web/audio-manifest.js
//
// Gömülü (offline) Farsça telaffuz seslerini üretir.
// Gereksinimler (yalnızca bu betiği çalıştıran geliştirici makinesinde):
//   - Piper: https://github.com/rhasspy/piper
//   - Ses modeli: fa_IR-ganji_adabi-medium (int8 yeterli)
//   - ffmpeg (libopus destekli)
//
// Kullanım:
//   set PIPER_BIN=C:\path\piper.exe
//   set PIPER_MODEL=C:\path\fa_IR-ganji_adabi-medium.onnx
//   node scripts/generate-fa-audio.js
//
// Sonuç: 729 benzersiz kelime için ~1-2 MB Opus paketi.
// Ses paketi depoya işlendiği için CI'da Piper/ffmpeg gerekmez.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const dictPath = path.join(root, 'data', 'dictionary.json');
const outDir = path.join(root, 'web', 'audio', 'fa');
const manifestPath = path.join(root, 'web', 'audio-manifest.js');

const piperBin = process.env.PIPER_BIN || 'piper';
const modelPath = process.env.PIPER_MODEL || '';
const configPath = process.env.PIPER_CONFIG || (modelPath ? `${modelPath}.json` : '');
const ffmpegBin = process.env.FFMPEG_BIN || 'ffmpeg';
const bitrate = process.env.AUDIO_BITRATE || '24k';

function fail(msg) {
  console.error(`HATA: ${msg}`);
  process.exit(1);
}

if (!fs.existsSync(dictPath)) fail(`sözlük bulunamadı: ${dictPath}`);
if (!modelPath || !fs.existsSync(modelPath)) {
  fail('PIPER_MODEL ortam değişkeni geçerli bir .onnx dosyasını göstermeli');
}
if (configPath && !fs.existsSync(configPath)) {
  fail(`Piper config bulunamadı: ${configPath}`);
}

// Uygulamadaki faAudioKey() ile aynı normalizasyon.
function faKey(text) {
  return String(text || '')
    .trim()
    .replace(/\u064A/g, '\u06CC')
    .replace(/\u0643/g, '\u06A9')
    .replace(/\s+/g, ' ');
}

const data = JSON.parse(fs.readFileSync(dictPath, 'utf8'));
const keyToWord = new Map();
for (const entry of data) {
  const fa = String((entry && entry.fa) || '').trim();
  const key = faKey(fa);
  if (!key || keyToWord.has(key)) continue;
  keyToWord.set(key, fa);
}
const pairs = Array.from(keyToWord.entries()).sort((a, b) => a[0].localeCompare(b[0], 'fa'));
const words = pairs.map((p) => p[1]);
if (!words.length) fail('sözlükte kelime yok');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-audio-'));
const wavDir = path.join(tmpDir, 'wav');
const inputPath = path.join(tmpDir, 'words.txt');
fs.mkdirSync(wavDir, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

// UTF-8 BOM olmadan yaz: aksi halde ilk kelimenin dosya adı bozulur.
fs.writeFileSync(inputPath, words.join('\n') + '\n', 'utf8');

console.log(`Piper ile ${words.length} kelime üretiliyor...`);
const piperArgs = ['-m', modelPath];
if (configPath) piperArgs.push('-c', configPath);
piperArgs.push('-d', wavDir, '--output-dir-naming', 'text', '-i', inputPath);
const piper = spawnSync(piperBin, piperArgs, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
if (piper.error) fail(`Piper çalıştırılamadı: ${piper.error.message}`);
if (piper.status !== 0) {
  fail(`Piper hata verdi (${piper.status})\n${(piper.stderr || '').slice(-2000)}`);
}

const missing = [];
for (const word of words) {
  if (!fs.existsSync(path.join(wavDir, `${word}.wav`))) missing.push(word);
}
if (missing.length) {
  fail(`${missing.length} kelime için WAV üretilmedi: ${missing.slice(0, 10).join(', ')}`);
}

console.log(`Opus'a çevriliyor (${bitrate}, mono)...`);
const manifest = {};
let totalBytes = 0;
let encoded = 0;
for (const [key, word] of pairs) {
  const wav = path.join(wavDir, `${word}.wav`);
  const hash = crypto.createHash('sha1').update(key, 'utf8').digest('hex').slice(0, 16);
  const file = `${hash}.ogg`;
  const dest = path.join(outDir, file);
  const ff = spawnSync(ffmpegBin, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', wav,
    '-ac', '1', '-ar', '24000',
    '-c:a', 'libopus', '-b:a', bitrate, '-application', 'voip',
    '-map_metadata', '-1',
    dest,
  ], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  if (ff.error) fail(`ffmpeg çalıştırılamadı: ${ff.error.message}`);
  if (ff.status !== 0 || !fs.existsSync(dest)) {
    fail(`ffmpeg hata verdi (${word})\n${(ff.stderr || '').slice(-2000)}`);
  }
  const size = fs.statSync(dest).size;
  totalBytes += size;
  encoded += 1;
  manifest[key] = file;
  if (encoded % 100 === 0) console.log(`  ${encoded}/${words.length}`);
}

const banner = [
  '// BU DOSYA OTOMATİK ÜRETİLMİŞTİR — düzenlemeyin.',
  '// Kaynak: data/dictionary.json  (sonra: node scripts/generate-fa-audio.js)',
  '',
].join('\n');
fs.writeFileSync(
  manifestPath,
  `${banner}window.FA_AUDIO = ${JSON.stringify(manifest)};\n`,
  'utf8',
);

fs.rmSync(tmpDir, { recursive: true, force: true });

const mb = (totalBytes / (1024 * 1024)).toFixed(2);
console.log(`OK: ${encoded} ses -> ${path.relative(root, outDir)} (${mb} MB)`);
console.log(`OK: manifest -> ${path.relative(root, manifestPath)}`);
