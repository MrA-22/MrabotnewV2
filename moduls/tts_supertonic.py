#!/usr/bin/env python3
"""
Supertonic 3 Offline TTS worker powered by sherpa-onnx (Next-gen Kaldi).
Supports:
  1. One-shot CLI:
     python3 moduls/tts_supertonic.py --model-dir ./models/sherpa-onnx-supertonic-3-tts-int8-2026-05-11 \
       --out /tmp/out.wav --sid 4 --speed 1.0 --lang id --text "Halo apa kabar"
  2. Persistent worker (--server):
     Reads JSON lines from stdin: {"text":"...","out":"/tmp/out.wav","sid":4,"speed":1.0,"lang":"id","num_steps":8}
     Replies JSON lines to stdout: {"ok":true,"out":"/tmp/out.wav","sample_rate":44100,"duration":2.1}
"""

import argparse
import json
import os
import struct
import sys
import wave
from pathlib import Path


def pick_file(model_dir: Path, *candidates: str) -> str:
    for name in candidates:
        p = model_dir / name
        if p.is_file():
            return str(p)
    return ""


def write_wav_pcm16(out_path: str, samples, sample_rate: int):
    # Try sherpa_onnx's helper first if available, else stdlib wave
    try:
        import sherpa_onnx
        if hasattr(sherpa_onnx, "write_wave"):
            sherpa_onnx.write_wave(out_path, samples, sample_rate)
            return
    except Exception:
        pass

    frames = bytearray()
    for s in samples:
        val = max(-1.0, min(1.0, float(s)))
        frames += struct.pack("<h", int(val * 32767.0))

    with wave.open(out_path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(sample_rate))
        wf.writeframes(bytes(frames))


def build_tts(model_dir_str: str, num_threads: int = 2):
    import sherpa_onnx

    model_dir = Path(model_dir_str).expanduser().resolve()
    if not model_dir.is_dir():
        raise FileNotFoundError(f"Folder model Supertonic tidak ditemukan: {model_dir}")

    duration_predictor = pick_file(model_dir, "duration_predictor.int8.onnx", "duration_predictor.onnx")
    text_encoder = pick_file(model_dir, "text_encoder.int8.onnx", "text_encoder.onnx")
    vector_estimator = pick_file(model_dir, "vector_estimator.int8.onnx", "vector_estimator.onnx")
    vocoder = pick_file(model_dir, "vocoder.int8.onnx", "vocoder.onnx")
    tts_json = pick_file(model_dir, "tts.json")
    unicode_indexer = pick_file(model_dir, "unicode_indexer.bin")
    voice_style = pick_file(model_dir, "voice.bin", "voice_styles.bin")

    missing = [
        name for name, path in [
            ("duration_predictor", duration_predictor),
            ("text_encoder", text_encoder),
            ("vector_estimator", vector_estimator),
            ("vocoder", vocoder),
            ("tts.json", tts_json),
            ("unicode_indexer.bin", unicode_indexer),
        ] if not path
    ]
    if missing:
        raise FileNotFoundError(f"File model Supertonic kurang: {', '.join(missing)} di {model_dir}")

    st_kwargs = dict(
        duration_predictor=duration_predictor,
        text_encoder=text_encoder,
        vector_estimator=vector_estimator,
        vocoder=vocoder,
        tts_json=tts_json,
        unicode_indexer=unicode_indexer,
    )
    if voice_style:
        st_kwargs["voice_style"] = voice_style

    supertonic_cfg = sherpa_onnx.OfflineTtsSupertonicModelConfig(**st_kwargs)
    model_cfg = sherpa_onnx.OfflineTtsModelConfig(
        supertonic=supertonic_cfg,
        num_threads=max(1, int(num_threads)),
        debug=False,
        provider="cpu",
    )
    tts_cfg = sherpa_onnx.OfflineTtsConfig(model=model_cfg)
    return sherpa_onnx.OfflineTts(tts_cfg)


def synthesize_one(tts, text: str, out_path: str, sid: int = 4, speed: float = 1.05, lang: str = "id", num_steps: int = 12):
    import sherpa_onnx

    sid = max(0, min(9, int(sid)))
    speed = max(0.5, min(2.0, float(speed)))
    num_steps = max(2, min(32, int(num_steps)))
    text = str(text or "").strip()
    if text and text[-1] not in ".!?":
        text = text + "."

    if hasattr(sherpa_onnx, "GenerationConfig"):
        gen_cfg = sherpa_onnx.GenerationConfig()
        gen_cfg.sid = sid
        gen_cfg.speed = speed
        if hasattr(gen_cfg, "num_steps"):
            gen_cfg.num_steps = num_steps
        if hasattr(gen_cfg, "extra") and lang:
            try:
                extra = dict(gen_cfg.extra) if gen_cfg.extra else {}
                extra["lang"] = lang
                gen_cfg.extra = extra
            except Exception:
                gen_cfg.extra["lang"] = lang
        audio = tts.generate(text, config=gen_cfg)
    else:
        audio = tts.generate(text, sid=sid, speed=speed)

    samples = audio.samples
    sr = int(audio.sample_rate)
    if len(samples) == 0:
        raise RuntimeError("Supertonic menghasilkan audio kosong.")

    write_wav_pcm16(out_path, samples, sr)
    return {
        "ok": True,
        "out": out_path,
        "sample_rate": sr,
        "duration": round(len(samples) / float(sr), 3),
        "sid": sid,
        "speed": speed,
        "lang": lang,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--threads", type=int, default=int(os.environ.get("SUPERTONIC_THREADS", "2")))
    parser.add_argument("--server", action="store_true")
    parser.add_argument("--text", default="")
    parser.add_argument("--out", default="")
    parser.add_argument("--sid", type=int, default=int(os.environ.get("SUPERTONIC_SID", "4")))
    parser.add_argument("--speed", type=float, default=float(os.environ.get("SUPERTONIC_SPEED", "1.05")))
    parser.add_argument("--lang", default=os.environ.get("SUPERTONIC_LANG", "id"))
    parser.add_argument("--num-steps", type=int, default=int(os.environ.get("SUPERTONIC_STEPS", "12")))
    args = parser.parse_args()

    tts = build_tts(args.model_dir, num_threads=args.threads)

    if args.server:
        sys.stdout.write(json.dumps({"ready": True}) + "\n")
        sys.stdout.flush()
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            req_id = None
            try:
                req = json.loads(line)
                req_id = req.get("id")
                res = synthesize_one(
                    tts,
                    text=str(req.get("text", "")).strip(),
                    out_path=str(req.get("out", "")).strip(),
                    sid=req.get("sid", args.sid),
                    speed=req.get("speed", args.speed),
                    lang=req.get("lang", args.lang),
                    num_steps=req.get("num_steps", args.num_steps),
                )
                if req_id is not None:
                    res["id"] = req_id
                sys.stdout.write(json.dumps(res) + "\n")
                sys.stdout.flush()
            except Exception as exc:
                err = {"ok": False, "error": str(exc)}
                if req_id is not None:
                    err["id"] = req_id
                sys.stdout.write(json.dumps(err) + "\n")
                sys.stdout.flush()
        return

    if not args.text or not args.out:
        raise SystemExit("--text dan --out wajib diisi pada mode CLI.")

    res = synthesize_one(
        tts,
        text=args.text,
        out_path=args.out,
        sid=args.sid,
        speed=args.speed,
        lang=args.lang,
        num_steps=args.num_steps,
    )
    sys.stdout.write(json.dumps(res) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    main()
