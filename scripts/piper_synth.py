#!/usr/bin/env python3
"""Piper ile toplu WAV üretimi (geliştirici makinesi için).

Node betiği bu yardımcıyı çağırır; model bir kez yüklenir ve her kelime
kendi dosyasına yazılır. Dosya adları hash olduğu için Farsça karakterler,
eğik çizgi vb. sorun çıkarmaz.

Girdi JSON: [{"key": "...", "text": "...", "wav": "C:/.../abc.wav"}, ...]
"""
import argparse
import json
import sys
import wave
from pathlib import Path

try:
    from piper_tts import PiperVoice, SynthesisConfig
except ImportError:  # eski piper sürümleri
    from piper import PiperVoice, SynthesisConfig


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--config", default=None)
    ap.add_argument("--input", required=True)
    ap.add_argument("--length-scale", type=float, default=None)
    args = ap.parse_args()

    items = json.loads(Path(args.input).read_text(encoding="utf-8"))
    if not items:
        print("HATA: girdi boş", file=sys.stderr)
        return 1

    config_path = args.config or (args.model + ".json")
    voice = PiperVoice.load(args.model, config_path=config_path)
    syn = SynthesisConfig(length_scale=args.length_scale) if args.length_scale else None

    total = len(items)
    total_seconds = 0.0
    for i, item in enumerate(items, 1):
        out = Path(item["wav"])
        out.parent.mkdir(parents=True, exist_ok=True)
        with wave.open(str(out), "wb") as wav_file:
            voice.synthesize_wav(item["text"], wav_file, syn_config=syn)
        try:
            with wave.open(str(out), "rb") as w:
                total_seconds += w.getnframes() / float(w.getframerate() or 1)
        except Exception:
            pass
        if i % 200 == 0 or i == total:
            print(f"  {i}/{total}", file=sys.stderr, flush=True)

    print(json.dumps({"count": total, "seconds": round(total_seconds, 2)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
