#!/usr/bin/env python3
"""
F5-TTS Indonesia Persistent Worker & CLI
Model: Eempostor/F5-TTS-INDO-FINETUNE-V2 (or any compatible F5-TTS checkpoint)

Modes:
  1. Persistent worker (--server):
     Reads JSON lines from stdin:
       {"id":"1","text":"Halo apa kabar.","out":"/tmp/out.wav","ref_audio":"...","ref_text":"...","speed":1.0,"nfe_step":14}
     Replies JSON lines to stdout:
       {"id":"1","ok":true,"out":"/tmp/out.wav","sample_rate":24000,"duration":2.1}

  2. One-shot CLI:
     python moduls/tts_f5.py --model-dir ./models/f5tts --ref-audio ./models/f5tts/ref.wav \
       --ref-text "Halo ini contoh suara." --text "Halo, apa kabar?" --out /tmp/test.wav
"""

import argparse
import contextlib
import json
import os
import struct
import sys
import traceback
import wave
from pathlib import Path


def log_err(msg: str):
    sys.stderr.write(f"[F5-TTS] {msg}\n")
    sys.stderr.flush()


def find_checkpoint(model_dir: Path, explicit: str = "") -> str:
    if explicit:
        p = Path(explicit).expanduser().resolve()
        if p.is_file():
            return str(p)
    if not model_dir.is_dir():
        return ""

    candidates = []
    for ext in ("*.safetensors", "*.pt", "*.pth", "*.ckpt"):
        for f in model_dir.glob(ext):
            if f.is_file():
                name_l = f.name.lower()
                # Prefer pruned/safetensors/v2 checkpoints when multiple exist
                score = 0
                if "safetensors" in name_l:
                    score += 4
                if "prune" in name_l or "ema" in name_l:
                    score += 2
                if "indo" in name_l or "v2" in name_l or "last" in name_l:
                    score += 1
                candidates.append((score, f.stat().st_size, str(f)))
    if not candidates:
        return ""
    candidates.sort(key=lambda x: (x[0], x[1]), reverse=True)
    return candidates[0][2]


def find_vocab(model_dir: Path, explicit: str = "") -> str:
    if explicit:
        p = Path(explicit).expanduser().resolve()
        if p.is_file():
            return str(p)
    for name in ("vocab.txt", "tokenizer.txt"):
        p = model_dir / name
        if p.is_file():
            return str(p)
    # Fallback to vocab.txt shipped with the f5-tts Python package
    try:
        import f5_tts
        pkg_root = Path(f5_tts.__file__).resolve().parent
        for rel in (
            "infer/examples/vocab.txt",
            "configs/vocab.txt",
        ):
            cand = pkg_root / rel
            if cand.is_file():
                return str(cand)
    except Exception:
        pass
    return ""


def find_ref_audio(model_dir: Path, explicit: str = "") -> str:
    if explicit:
        p = Path(explicit).expanduser().resolve()
        if p.is_file():
            return str(p)
    for name in ("ref.wav", "reference.wav", "voice.wav", "stevia.wav"):
        p = model_dir / name
        if p.is_file():
            return str(p)
    if model_dir.is_dir():
        wavs = sorted(f for f in model_dir.glob("*.wav") if f.is_file() and not f.name.startswith("tmp_"))
        if wavs:
            return str(wavs[0])
    return ""


def find_ref_text(model_dir: Path, ref_audio_path: str = "", explicit: str = "") -> str:
    if explicit and explicit.strip():
        return explicit.strip()
    env_txt = os.environ.get("F5TTS_REF_TEXT", "").strip()
    if env_txt:
        return env_txt
    if ref_audio_path:
        sidecar = Path(ref_audio_path).with_suffix(".txt")
        if sidecar.is_file():
            try:
                content = sidecar.read_text(encoding="utf-8").strip()
                if content:
                    return content
            except Exception:
                pass
    for name in ("ref.txt", "reference.txt", "voice.txt"):
        p = model_dir / name
        if p.is_file():
            try:
                content = p.read_text(encoding="utf-8").strip()
                if content:
                    return content
            except Exception:
                pass
    return ""


def write_wav_file(out_path: str, samples, sample_rate: int):
    try:
        import numpy as np
        arr = np.asarray(samples, dtype=np.float32)
        arr = np.nan_to_num(arr, nan=0.0, posinf=1.0, neginf=-1.0)
        peak = float(np.max(np.abs(arr))) if arr.size else 0.0
        if peak > 0.95:
            arr = arr * (0.92 / peak)
        import soundfile as sf
        sf.write(out_path, arr, int(sample_rate), subtype="PCM_16")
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


def patch_torchaudio_load_soundfile():
    """Avoid torchaudio >=2.9 torchcodec backend requiring CUDA/libtorchcodec on CPU VPS."""
    try:
        import numpy as np
        import soundfile as sf
        import torch
        import torchaudio

        if getattr(torchaudio, "_mrabot_sf_patched", False):
            return

        orig_load = torchaudio.load

        def _soundfile_load(uri, frame_offset=0, num_frames=-1, normalize=True, channels_first=True, format=None, buffer_size=4096, backend=None):
            target = os.fspath(uri) if isinstance(uri, os.PathLike) else uri
            try:
                if hasattr(target, "seek"):
                    try:
                        target.seek(0)
                    except Exception:
                        pass
                data, sr = sf.read(target, dtype="float32", always_2d=True)
            except Exception:
                # Fallback via pydub (supports mp3/ogg/m4a/BytesIO) before ever touching orig_load
                try:
                    from pydub import AudioSegment
                    if hasattr(target, "seek"):
                        target.seek(0)
                    seg = AudioSegment.from_file(target, format=format)
                    sr = int(seg.frame_rate)
                    arr = np.array(seg.get_array_of_samples(), dtype=np.float32)
                    max_val = float(1 << (8 * seg.sample_width - 1))
                    if max_val > 0:
                        arr = arr / max_val
                    ch = max(1, int(seg.channels))
                    data = arr.reshape((-1, ch))
                except Exception:
                    return orig_load(
                        uri,
                        frame_offset=frame_offset,
                        num_frames=num_frames,
                        normalize=normalize,
                        channels_first=channels_first,
                        format=format,
                        buffer_size=buffer_size,
                        backend=backend,
                    )

            if frame_offset:
                data = data[int(frame_offset):]
            if num_frames is not None and int(num_frames) > 0:
                data = data[:int(num_frames)]

            tensor = torch.from_numpy(np.ascontiguousarray(data.T if channels_first else data))
            return tensor, int(sr)

        torchaudio.load = _soundfile_load
        if hasattr(torchaudio, "load_with_torchcodec"):
            torchaudio.load_with_torchcodec = _soundfile_load
        try:
            import torchaudio._torchcodec as _tc
            if hasattr(_tc, "load_with_torchcodec"):
                _tc.load_with_torchcodec = _soundfile_load
        except Exception:
            pass

        torchaudio._mrabot_sf_patched = True
        log_err("torchaudio.load memakai backend soundfile (aman untuk CPU tanpa CUDA)")
    except Exception as exc:
        log_err(f"Catatan patch torchaudio: {exc}")


class F5IndoEngine:
    def __init__(self, model_dir: str, ckpt_file: str = "", vocab_file: str = "", threads: int = 2, device: str = ""):
        import torch

        patch_torchaudio_load_soundfile()

        self.model_dir = Path(model_dir).expanduser().resolve()
        self.ckpt_path = find_checkpoint(self.model_dir, ckpt_file or os.environ.get("F5TTS_CKPT_FILE", ""))
        if not self.ckpt_path:
            raise FileNotFoundError(
                f"File checkpoint F5-TTS (.safetensors/.pt) tidak ditemukan di {self.model_dir}. "
                f"Jalankan: bash setup_f5tts.sh"
            )
        self.vocab_path = find_vocab(self.model_dir, vocab_file or os.environ.get("F5TTS_VOCAB_FILE", ""))
        if not self.vocab_path:
            raise FileNotFoundError(
                f"File vocab.txt tidak ditemukan di {self.model_dir} maupun paket f5_tts."
            )

        threads = max(1, int(threads))
        try:
            torch.set_num_threads(threads)
            torch.set_num_interop_threads(1)
        except Exception:
            pass
        os.environ.setdefault("OMP_NUM_THREADS", str(threads))
        os.environ.setdefault("MKL_NUM_THREADS", str(threads))

        if device:
            self.device = device
        else:
            self.device = "cuda" if torch.cuda.is_available() else "cpu"

        self.backend = ""
        self.api_model = None
        self.ema_model = None
        self.vocoder = None
        self._ref_cache = {}

        log_err(f"Memuat checkpoint: {Path(self.ckpt_path).name} (device={self.device}, threads={threads})")
        with contextlib.redirect_stdout(sys.stderr):
            self._load_weights()
        log_err(f"Siap digunakan (backend={self.backend})")

    def _load_weights(self):
        # Prefer low-level API so we control vocoder, EMA fallback, and cached ref preprocessing cleanly.
        from f5_tts.infer.utils_infer import load_model, load_vocoder
        from f5_tts.model import DiT

        # Architecture configs covering both F5TTS_v1_Base and older F5TTS_Base
        arch_candidates = [
            dict(dim=1024, depth=22, heads=16, ff_mult=2, text_dim=512, text_mask_padding=True, conv_layers=4, pe_attn_head=None, qk_norm=None),
            dict(dim=1024, depth=22, heads=16, ff_mult=2, text_dim=512, conv_layers=4, pe_attn_head=1),
            dict(dim=1024, depth=22, heads=16, ff_mult=2, text_dim=512, conv_layers=4),
        ]

        last_err = None
        for arch in arch_candidates:
            for use_ema in (True, False):
                try:
                    self.ema_model = load_model(
                        DiT,
                        arch,
                        self.ckpt_path,
                        mel_spec_type="vocos",
                        vocab_file=self.vocab_path,
                        use_ema=use_ema,
                        device=self.device,
                    )
                    self.vocoder = load_vocoder(vocoder_name="vocos", is_local=False, device=self.device)
                    self.backend = f"dit-ema={use_ema}"
                    return
                except TypeError as te:
                    # Older/newer f5-tts signature without mel_spec_type or mismatched DiT kwargs
                    last_err = te
                    try:
                        self.ema_model = load_model(
                            DiT,
                            arch,
                            self.ckpt_path,
                            vocab_file=self.vocab_path,
                            use_ema=use_ema,
                            device=self.device,
                        )
                        self.vocoder = load_vocoder(vocoder_name="vocos", is_local=False, device=self.device)
                        self.backend = f"dit-legacy-ema={use_ema}"
                        return
                    except Exception as inner_err:
                        last_err = inner_err
                except Exception as exc:
                    last_err = exc

        # Fallback to high-level F5TTS wrapper if available
        try:
            from f5_tts.api import F5TTS
            self.api_model = F5TTS(
                model="F5TTS_v1_Base",
                ckpt_file=self.ckpt_path,
                vocab_file=self.vocab_path,
                device=self.device,
            )
            self.backend = "f5tts-api"
            return
        except Exception as api_err:
            raise RuntimeError(
                f"Gagal memuat model F5-TTS ({self.ckpt_path}): {last_err} | api fallback: {api_err}"
            )

    def _get_preprocessed_ref(self, ref_audio: str, ref_text: str):
        from f5_tts.infer.utils_infer import preprocess_ref_audio_text

        st = os.stat(ref_audio)
        cache_key = (ref_audio, int(st.st_mtime), int(st.st_size), ref_text.strip())
        if cache_key in self._ref_cache:
            return self._ref_cache[cache_key]

        # Avoid unbounded cache growth
        if len(self._ref_cache) > 8:
            self._ref_cache.clear()

        with contextlib.redirect_stdout(sys.stderr):
            proc_audio, proc_text = preprocess_ref_audio_text(ref_audio, ref_text, show_info=log_err)
        self._ref_cache[cache_key] = (proc_audio, proc_text)
        return proc_audio, proc_text

    def synthesize(
        self,
        text: str,
        out_path: str,
        ref_audio: str = "",
        ref_text: str = "",
        speed: float = 1.0,
        nfe_step: int = 24,
        cfg_strength: float = 2.0,
    ):
        import torch
        text = " ".join(str(text or "").split()).strip()
        if not text:
            raise ValueError("Teks kosong.")
        if text[-1] not in ".!?":
            text = text + "."

        ref_path = find_ref_audio(self.model_dir, ref_audio or os.environ.get("F5TTS_REF_AUDIO", ""))
        if not ref_path:
            raise FileNotFoundError(
                f"Audio referensi cewek (.wav) belum ada di {self.model_dir}. "
                f"Taruh file suara 10-15 detik di {self.model_dir / 'ref.wav'}."
            )
        resolved_ref_text = find_ref_text(self.model_dir, ref_path, ref_text)

        speed = max(0.5, min(1.8, float(speed)))
        nfe_step = max(8, min(32, int(nfe_step)))
        cfg_strength = max(0.5, min(4.0, float(cfg_strength)))

        if not resolved_ref_text:
            log_err(f"PERINGATAN: ref.txt kosong untuk {Path(ref_path).name}! Kemiripan suara bisa turun — isi file {Path(ref_path).with_suffix('.txt')} persis sesuai isi rekaman.")

        with torch.inference_mode():
            if self.api_model is not None:
                with contextlib.redirect_stdout(sys.stderr):
                    wav, sr, _ = self.api_model.infer(
                        ref_file=ref_path,
                        ref_text=resolved_ref_text,
                        gen_text=text,
                        speed=speed,
                        nfe_step=nfe_step,
                        cfg_strength=cfg_strength,
                        sway_sampling_coef=-1.0,
                        target_rms=0.1,
                        cross_fade_duration=0.15,
                        remove_silence=False,
                    )
            else:
                from f5_tts.infer.utils_infer import infer_process

                proc_audio, proc_text = self._get_preprocessed_ref(ref_path, resolved_ref_text)
                with contextlib.redirect_stdout(sys.stderr):
                    infer_kwargs = dict(
                        nfe_step=nfe_step,
                        cfg_strength=cfg_strength,
                        sway_sampling_coef=-1.0,
                        target_rms=0.1,
                        cross_fade_duration=0.15,
                        speed=speed,
                        device=self.device,
                        show_info=log_err,
                    )
                    try:
                        wav, sr, _ = infer_process(
                            proc_audio,
                            proc_text,
                            text,
                            self.ema_model,
                            self.vocoder,
                            mel_spec_type="vocos",
                            **infer_kwargs,
                        )
                    except TypeError:
                        wav, sr, _ = infer_process(
                            proc_audio,
                            proc_text,
                            text,
                            self.ema_model,
                            self.vocoder,
                            **infer_kwargs,
                        )

        if wav is None or len(wav) == 0:
            raise RuntimeError("F5-TTS menghasilkan audio kosong.")

        write_wav_file(out_path, wav, int(sr))
        return {
            "ok": True,
            "out": out_path,
            "sample_rate": int(sr),
            "duration": round(len(wav) / float(sr), 3),
            "speed": speed,
            "nfe_step": nfe_step,
            "ref_audio": Path(ref_path).name,
        }


def main():
    parser = argparse.ArgumentParser(description="F5-TTS Indonesia worker for Stevia")
    parser.add_argument("--model-dir", default=os.environ.get("F5TTS_MODEL_DIR", "./models/f5tts"))
    parser.add_argument("--ckpt", default=os.environ.get("F5TTS_CKPT_FILE", ""))
    parser.add_argument("--vocab", default=os.environ.get("F5TTS_VOCAB_FILE", ""))
    parser.add_argument("--ref-audio", default=os.environ.get("F5TTS_REF_AUDIO", ""))
    parser.add_argument("--ref-text", default=os.environ.get("F5TTS_REF_TEXT", ""))
    parser.add_argument("--threads", type=int, default=int(os.environ.get("F5TTS_THREADS", "2")))
    parser.add_argument("--nfe-step", type=int, default=int(os.environ.get("F5TTS_NFE_STEP", "24")))
    parser.add_argument("--cfg-strength", type=float, default=float(os.environ.get("F5TTS_CFG_STRENGTH", "2.0")))
    parser.add_argument("--speed", type=float, default=float(os.environ.get("F5TTS_SPEED", "1.0")))
    parser.add_argument("--device", default=os.environ.get("F5TTS_DEVICE", ""))
    parser.add_argument("--server", action="store_true")
    parser.add_argument("--text", default="")
    parser.add_argument("--out", default="")
    args = parser.parse_args()

    engine = F5IndoEngine(
        model_dir=args.model_dir,
        ckpt_file=args.ckpt,
        vocab_file=args.vocab,
        threads=args.threads,
        device=args.device,
    )

    if args.server:
        if engine.api_model is None:
            try:
                ref_path = find_ref_audio(engine.model_dir, args.ref_audio or os.environ.get("F5TTS_REF_AUDIO", ""))
                if ref_path:
                    ref_txt = find_ref_text(engine.model_dir, ref_path, args.ref_text)
                    engine._get_preprocessed_ref(ref_path, ref_txt)
                    log_err(f"Cache audio referensi siap ({Path(ref_path).name})")
            except Exception as exc:
                log_err(f"Catatan pre-cache referensi: {exc}")
        sys.stdout.write(json.dumps({"ready": True, "backend": engine.backend}) + "\n")
        sys.stdout.flush()
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            req_id = None
            try:
                req = json.loads(line)
                req_id = req.get("id")
                res = engine.synthesize(
                    text=str(req.get("text", "")),
                    out_path=str(req.get("out", "")).strip(),
                    ref_audio=str(req.get("ref_audio", "") or args.ref_audio).strip(),
                    ref_text=str(req.get("ref_text", "") or args.ref_text).strip(),
                    speed=req.get("speed", args.speed),
                    nfe_step=req.get("nfe_step", args.nfe_step),
                    cfg_strength=req.get("cfg_strength", args.cfg_strength),
                )
                if req_id is not None:
                    res["id"] = req_id
                sys.stdout.write(json.dumps(res) + "\n")
                sys.stdout.flush()
            except Exception as exc:
                log_err(traceback.format_exc().strip())
                err = {"ok": False, "error": str(exc)}
                if req_id is not None:
                    err["id"] = req_id
                sys.stdout.write(json.dumps(err) + "\n")
                sys.stdout.flush()
        return

    if not args.text or not args.out:
        raise SystemExit("--text dan --out wajib diisi pada mode CLI.")

    res = engine.synthesize(
        text=args.text,
        out_path=args.out,
        ref_audio=args.ref_audio,
        ref_text=args.ref_text,
        speed=args.speed,
        nfe_step=args.nfe_step,
        cfg_strength=args.cfg_strength,
    )
    sys.stdout.write(json.dumps(res) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    main()
