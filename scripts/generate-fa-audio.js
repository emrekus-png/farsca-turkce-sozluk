// data/dictionary.json + data/cloud-words.json -> web/audio/fa/*.ogg + web/audio-manifest.js
//
// Gömülü (offline) Farsça telaffuz seslerini üretir. Bulut kelimeleri de
// pakete dahildir; böylece internet olmadan da Ganji Adabi sesi çalar.
//
// Gereksinimler (yalnızca bu betiği çalıştıran geliştirici makinesinde):
//   - Python + piper-tts (https://github.com/rhasspy/piper)
//   - Ses modeli: fa_IR-ganji_adabi-medium (int8 yeterli)
//   - ffmpeg (libopus destekli)
//
// Kullanım:
//   set PIPER_PYTHON=C:\path\python.exe
//   set PIPER_MODEL=C:\path\fa_IR-ganji_adabi-medium.onnx
//   set FFMPEG_BIN=C:\path\ffmpeg.exe
//   node scripts/generate-fa-audio.js
//
// Uzun süren üretimde yarıda kalırsa aynı komutu tekrar çalıştır:
// var olan .ogg dosyaları atlanır (AUDIO_RESUME=0 ile kapatılabilir).
//
// Bulut kelimelerini yenilemek için data/cloud-words.json dosyasını
// uygulamanın localStorage 'fatr.cloud.v1' kaydından üret (README'ye bak).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const dictPath = path.join(root, 'data', 'dictionary.json');
const cloudPath = path.join(root, 'data', 'cloud-words.json');
const outDir = path.join(root, 'web', 'audio', 'fa');
const manifestPath = path.join(root, 'web', 'audio-manifest.js');

const piperPython = process.env.PIPER_PYTHON || 'python';
const modelPath = process.env.PIPER_MODEL || '';
const configPath = process.env.PIPER_CONFIG || (modelPath ? `${modelPath}.json` : '');
const ffmpegBin = process.env.FFMPEG_BIN || 'ffmpeg';
const bitrate = process.env.AUDIO_BITRATE || '12k';
const sampleRate = process.env.AUDIO_SAMPLE_RATE || '24000';
const workers = Math.max(1, Number(process.env.AUDIO_WORKERS || 4) || 4);
const batchSize = Math.max(1, Number(process.env.AUDIO_BATCH || 500) || 500);
const resume = process.env.AUDIO_RESUME !== '0';
const lengthScale = process.env.AUDIO_LENGTH_SCALE || '';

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

// Sözlük + bulut kelimelerini tek listede birleştir.
const keyToWord = new Map();
function addWords(list) {
  for (const entry of list) {
    const fa = String((entry && (entry.fa || entry.text || entry)) || '').trim();
    const key = faKey(fa);
    if (!key || keyToWord.has(key)) continue;
    keyToWord.set(key, key);
  }
}

addWords(JSON.parse(fs.readFileSync(dictPath, 'utf8')));
let cloudCount = 0;
if (fs.existsSync(cloudPath)) {
  const cloud = JSON.parse(fs.readFileSync(cloudPath, 'utf8'));
  const list = Array.isArray(cloud) ? cloud : (cloud.words || []);
  cloudCount = list.length;
  addWords(list);
}

const pairs = Array.from(keyToWord.entries()).sort((a, b) => a[0].localeCompare(b[0], 'fa'));
if (!pairs.length) fail('sözlükte kelime yok');

fs.mkdirSync(outDir, { recursive: true });

const allJobs = pairs.map(([key]) => {
  const hash = crypto.createHash('sha1').update(key, 'utf8').digest('hex').slice(0, 16);
  return { key, hash, file: `${hash}.ogg` };
});
const existing = resume ? allJobs.filter((j) => fs.existsSync(path.join(outDir, j.file))) : [];
const pending = resume ? allJobs.filter((j) => !fs.existsSync(path.join(outDir, j.file))) : allJobs;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-audio-'));
const wavDir = path.join(tmpDir, 'wav');
fs.mkdirSync(wavDir, { recursive: true });

const manifest = {};
for (const job of existing) manifest[job.key] = job.file;

const banner = [
  '// BU DOSYA OTOMATİK ÜRETİLMİŞTİR — düzenlemeyin.',
  '// Kaynak: data/dictionary.json + data/cloud-words.json',
  '// Yenilemek için: node scripts/generate-fa-audio.js',
  '',
].join('\n');
function writeManifest() {
  fs.writeFileSync(
    manifestPath,
    `${banner}window.FA_AUDIO = ${JSON.stringify(manifest)};\n`,
    'utf8',
  );
}
writeManifest();

console.log(
  `Toplam ${allJobs.length} kelime ` +
  `(sözlük + ${cloudCount} bulut kaydı). ` +
  `${existing.length} hazır, ${pending.length} üretilecek.`,
);

function wavSeconds(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const header = Buffer.alloc(44);
    fs.readSync(fd, header, 0, 44, 0);
    fs.closeSync(fd);
    const byteRate = header.readUInt32LE(28);
    const dataSize = fs.statSync(file).size - 44;
    return byteRate ? dataSize / byteRate : 0;
  } catch (e) {
    return 0;
  }
}

function encodeOne(job) {
  return new Promise((resolve, reject) => {
    const dest = path.join(outDir, job.file);
    const ff = spawn(ffmpegBin, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', job.wav,
      '-ac', '1', '-ar', sampleRate,
      '-c:a', 'libopus', '-b:a', bitrate, '-application', 'voip',
      '-map_metadata', '-1',
      dest,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    ff.stderr.on('data', (d) => { err += d.toString(); });
    ff.on('error', reject);
    ff.on('close', (code) => {
      if (code !== 0 || !fs.existsSync(dest)) {
        reject(new Error(`ffmpeg hata verdi (${job.key}): ${err.slice(-1000)}`));
        return;
      }
      resolve(fs.statSync(dest).size);
    });
  });
}

function encodeBatch(batch) {
  return new Promise((resolve, reject) => {
    let next = 0;
    let done = 0;
    let bytes = 0;
    let firstError = null;
    async function worker() {
      while (!firstError) {
        const i = next++;
        if (i >= batch.length) return;
        try {
          const size = await encodeOne(batch[i]);
          bytes += size;
        } catch (err) {
          firstError = err;
          return;
        }
        done += 1;
      }
    }
    Promise.all(Array.from({ length: Math.min(workers, batch.length) }, worker))
      .then(() => (firstError ? reject(firstError) : resolve({ bytes, done })))
      .catch(reject);
  });
}

async function run() {
  let totalBytes = 0;
  let totalSeconds = 0;
  let encoded = 0;

  for (let start = 0; start < pending.length; start += batchSize) {
    const batch = pending.slice(start, start + batchSize);
    const jobs = batch.map((job) => ({
      key: job.key,
      text: job.key,
      wav: path.join(wavDir, `${job.hash}.wav`),
    }));
    const jobsPath = path.join(tmpDir, `jobs-${start}.json`);
    fs.writeFileSync(jobsPath, JSON.stringify(jobs), 'utf8');

    console.log(
      `\nPiper: ${start + 1}-${start + batch.length} / ${pending.length} ` +
      `(${batch.length} kelime)`,
    );
    const pyArgs = [
      path.join(__dirname, 'piper_synth.py'),
      '--model', modelPath,
      '--input', jobsPath,
    ];
    if (configPath) pyArgs.push('--config', configPath);
    if (lengthScale) pyArgs.push('--length-scale', lengthScale);
    const piper = spawnSync(piperPython, pyArgs, { stdio: ['ignore', 'inherit', 'inherit'], encoding: 'utf8' });
    if (piper.error) fail(`Piper çalıştırılamadı: ${piper.error.message}`);
    if (piper.status !== 0) fail(`Piper hata verdi (${piper.status})`);

    for (const job of batch) job.wav = path.join(wavDir, `${job.hash}.wav`);
    const missing = batch.filter((job) => !fs.existsSync(job.wav));
    if (missing.length) {
      fail(`${missing.length} kelime için WAV üretilmedi: ${missing.slice(0, 10).map((j) => j.key).join(', ')}`);
    }
    for (const job of batch) totalSeconds += wavSeconds(job.wav);

    console.log(`Opus: ${bitrate}, ${sampleRate} Hz, mono, ${workers} paralel...`);
    const result = await encodeBatch(batch);
    totalBytes += result.bytes;
    encoded += result.done;
    for (const job of batch) manifest[job.key] = job.file;
    writeManifest();
    for (const job of batch) {
      try { fs.unlinkSync(job.wav); } catch (e) {}
    }
    console.log(`  bitti: ${encoded}/${pending.length} yeni ses`);
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
  const mb = (totalBytes / (1024 * 1024)).toFixed(2);
  console.log(
    `\nOK: ${Object.keys(manifest).length} ses eşlemesi -> ${path.relative(root, manifestPath)}` +
    `\nOK: ${encoded} yeni ses (${mb} MB, ~${Math.round(totalSeconds / 60)} dk konuşma) -> ${path.relative(root, outDir)}`,
  );
}

run().catch((err) => fail(err.message));
