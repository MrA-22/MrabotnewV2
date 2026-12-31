#!/usr/bin/env python3
"""
Stevia Singing Voice Conversion (SVC) Runner
Pipeline:
  1. Demucs (htdemucs, 2 stems) separates the ~60s pure acoustic guitar cover clip into vocals.wav + other.wav (guitar)
  2. Seed-VC zero-shot SVC (--f0-condition True) converts vocals.wav into Stevia's voice using ref.wav
     while preserving exact melody, pitch, vibrato, and rhythm!
Outputs a single JSON line to stdout:
  {"ok": true, "vocals": "...", "instrumental": "...", "converted": "..."}
or:
  {"ok": false, "error": "..."}
"""

import argparse
import glob
import hashlib
import json
import os
import runpy
import shutil
import subprocess
import sys
import time
import traceback
from pathlib import Path


def log_err(msg: str):
    sys.stderr.write(f"[SVC] {msg}\n")
    sys.stderr.flush()


def find_demucs_stems(demucs_out_dir: Path, input_stem_name: str, prefer_other_only: bool = True):
    candidates = [
        demucs_out_dir / "htdemucs" / input_stem_name,
        demucs_out_dir / "htdemucs_ft" / input_stem_name,
        demucs_out_dir / "mdx_extra" / input_stem_name,
    ]
    inst_names = ("other.wav", "no_vocals.wav") if prefer_other_only else ("no_vocals.wav", "other.wav")
    for d in candidates:
        voc = d / "vocals.wav"
        if not voc.is_file():
            continue
        for inst_name in inst_names:
            inst = d / inst_name
            if inst.is_file():
                return str(voc), str(inst)

    # Fallback recursive search
    vocs = list(demucs_out_dir.rglob("vocals.wav"))
    if vocs:
        parent = vocs[0].parent
        for inst_name in inst_names:
            inst = parent / inst_name
            if inst.is_file():
                return str(vocs[0]), str(inst)
    raise FileNotFoundError(f"Output stem Demucs (vocals.wav / no_vocals.wav / other.wav) tidak ditemukan di {demucs_out_dir}")


TORCHAUDIO_SF_PATCH = r"""
import os, runpy, sys
from pathlib import Path

try:
    import numpy as np
    import soundfile as sf
    import torch
    import torchaudio

    _orig_load = torchaudio.load
    def _sf_load(uri, frame_offset=0, num_frames=-1, normalize=True, channels_first=True, format=None, buffer_size=4096, backend=None):
        target = os.fspath(uri) if isinstance(uri, os.PathLike) else uri
        try:
            data, sr = sf.read(target, dtype="float32", always_2d=True)
        except Exception:
            try:
                from pydub import AudioSegment
                seg = AudioSegment.from_file(target, format=format)
                sr = int(seg.frame_rate)
                arr = np.array(seg.get_array_of_samples(), dtype=np.float32)
                max_val = float(1 << (8 * seg.sample_width - 1))
                if max_val > 0:
                    arr = arr / max_val
                ch = max(1, int(seg.channels))
                data = arr.reshape((-1, ch))
            except Exception:
                return _orig_load(uri, frame_offset=frame_offset, num_frames=num_frames, normalize=normalize, channels_first=channels_first, format=format, buffer_size=buffer_size, backend=backend)
        if frame_offset:
            data = data[int(frame_offset):]
        if num_frames is not None and int(num_frames) > 0:
            data = data[:int(num_frames)]
        tensor = torch.from_numpy(np.ascontiguousarray(data.T if channels_first else data))
        return tensor, int(sr)

    _orig_save = torchaudio.save
    def _sf_save(uri, src, sample_rate, channels_first=True, compression=None, format=None, encoding=None, bits_per_sample=None, buffer_size=4096, backend=None):
        try:
            arr = src.detach().cpu().numpy() if hasattr(src, "detach") else np.asarray(src)
            if arr.ndim == 2 and channels_first:
                arr = arr.T
            arr = np.clip(arr, -1.0, 1.0)
            target = os.fspath(uri) if isinstance(uri, os.PathLike) else uri
            subtype = None
            if bits_per_sample == 16:
                subtype = "PCM_16"
            elif bits_per_sample == 24:
                subtype = "PCM_24"
            elif bits_per_sample == 32:
                subtype = "FLOAT"
            sf.write(target, arr, int(sample_rate), subtype=subtype, format=format)
        except Exception:
            return _orig_save(uri, src, sample_rate, channels_first=channels_first, compression=compression, format=format, encoding=encoding, bits_per_sample=bits_per_sample, buffer_size=buffer_size, backend=backend)

    torchaudio.load = _sf_load
    torchaudio.save = _sf_save
    if hasattr(torchaudio, "load_with_torchcodec"):
        torchaudio.load_with_torchcodec = _sf_load
    if hasattr(torchaudio, "save_with_torchcodec"):
        torchaudio.save_with_torchcodec = _sf_save
except Exception as _exc:
    sys.stderr.write(f"[SVC-AudioPatch] Note patch torchaudio: {_exc}\n")
"""


_CACHED_DEMUCS_MODELS = {}


def _apply_torch_cpu_tuning(n_threads: int):
    try:
        import torch
        torch.set_num_threads(max(1, n_threads))
        try:
            torch.set_num_interop_threads(1)
        except Exception:
            pass
        try:
            torch.set_flush_denormal(True)
        except Exception:
            pass
    except Exception:
        pass


def _has_local_hf_cache(seedvc_dir: Path) -> bool:
    candidates = [
        seedvc_dir / "checkpoints" / "hf_cache",
        Path.home() / ".cache" / "huggingface" / "hub",
    ]
    for d in candidates:
        try:
            if d.is_dir() and any(d.rglob("*.safetensors")) or (d.is_dir() and any(d.rglob("*.pth"))) or (d.is_dir() and any(d.rglob("*.bin"))):
                return True
        except Exception:
            pass
    return False


def prepare_fast_ref_audio(ref_wav: Path, out_dir: Path, max_sec: float = 4.5) -> Path:
    """Select the cleanest voiced window up to max_sec with smooth fades and cache it for stable Seed-VC timbre & articulation."""
    try:
        import numpy as np
        import soundfile as sf
        info = sf.info(str(ref_wav))
        if info.duration <= max_sec + 0.4:
            return ref_wav

        st = ref_wav.stat()
        sig = hashlib.sha1(f"v2:{ref_wav}:{st.st_size}:{int(st.st_mtime)}:{max_sec:.2f}".encode("utf-8")).hexdigest()[:12]
        cache_dir = Path("./database/sing_svc_ref_cache").resolve()
        cache_dir.mkdir(parents=True, exist_ok=True)
        cached_path = cache_dir / f"ref_fast_{sig}.wav"
        if cached_path.is_file() and cached_path.stat().st_size > 8000:
            return cached_path

        data, sr = sf.read(str(ref_wav), dtype="float32", always_2d=True)
        mono = data.mean(axis=1)
        win_len = min(len(data), int(max_sec * sr))
        if win_len < int(2.5 * sr):
            return ref_wav

        # Pick the cleanest voiced window (highest sustained RMS without clipping)
        hop = max(1, int(0.5 * sr))
        best_start = 0
        best_score = -1.0
        for s in range(0, max(1, len(data) - win_len + 1), hop):
            seg = mono[s:s + win_len]
            rms = float(np.sqrt(np.mean(seg * seg))) if seg.size else 0.0
            active_ratio = float(np.mean(np.abs(seg) > 0.015)) if seg.size else 0.0
            clip_penalty = 0.5 if float(np.max(np.abs(seg))) > 0.995 else 1.0
            score = rms * (0.4 + active_ratio) * clip_penalty
            if score > best_score:
                best_score = score
                best_start = s

        clip = data[best_start:best_start + win_len].copy()
        fade_len = min(int(0.03 * sr), len(clip) // 8)
        if fade_len > 1:
            fade_in = np.linspace(0.0, 1.0, fade_len, dtype=np.float32)[:, None]
            fade_out = np.linspace(1.0, 0.0, fade_len, dtype=np.float32)[:, None]
            clip[:fade_len] *= fade_in
            clip[-fade_len:] *= fade_out

        sf.write(str(cached_path), clip, sr, subtype="PCM_16")
        log_err(f"Ref audio dipilih & di-cache {info.duration:.1f}s -> {len(clip)/sr:.1f}s (start={best_start/sr:.1f}s) agar vokal Seed-VC lebih jernih.")
        return cached_path
    except Exception as exc:
        log_err(f"Lewati pemangkasan ref audio: {exc}")
        return ref_wav


def run_demucs_inprocess(input_wav: Path, demucs_out_dir: Path, threads: int, model_name: str = "htdemucs", overlap_override=None):
    """Fast in-process Demucs that keeps the model warm in RAM across songs in --worker mode."""
    import numpy as np
    import soundfile as sf
    import torch
    import torchaudio
    from demucs.apply import apply_model
    from demucs.pretrained import get_model

    n_threads = max(1, min(8, threads))
    _apply_torch_cpu_tuning(n_threads)
    shifts = max(0, int(os.environ.get("SVC_DEMUCS_SHIFTS", "0") or 0))
    raw_overlap = overlap_override if overlap_override is not None else os.environ.get("SVC_DEMUCS_OVERLAP", "0.08")
    overlap = max(0.05, min(0.5, float(raw_overlap or 0.08)))

    t0 = time.time()
    model = _CACHED_DEMUCS_MODELS.get(model_name)
    reused = model is not None
    if model is None:
        model = get_model(model_name)
        model.cpu()
        model.eval()
        _CACHED_DEMUCS_MODELS[model_name] = model

    data, sr = sf.read(str(input_wav), dtype="float32", always_2d=True)
    wav = torch.from_numpy(np.ascontiguousarray(data.T))
    if wav.shape[0] == 1:
        wav = wav.repeat(2, 1)
    elif wav.shape[0] > 2:
        wav = wav[:2, :]
    if sr != model.samplerate:
        wav = torchaudio.functional.resample(wav, sr, model.samplerate)

    ref = wav.mean(0)
    wav_norm = (wav - ref.mean()) / (ref.std() + 1e-8)

    log_err(f"Menjalankan Demucs in-process ({model_name}, warm={reused}, shifts={shifts}, overlap={overlap}, threads={n_threads})...")
    with torch.inference_mode():
        sources = apply_model(
            model,
            wav_norm[None],
            device="cpu",
            shifts=shifts,
            split=True,
            overlap=overlap,
            progress=False,
        )[0]
    sources = sources * (ref.std() + 1e-8) + ref.mean()

    stem_names = list(model.sources)
    voc_idx = stem_names.index("vocals")
    vocals = sources[voc_idx].clamp(-1.0, 1.0).cpu().numpy().T

    acoustic_only = str(os.environ.get("SVC_ACOUSTIC_ONLY_STEM", "true")).strip().lower() not in ("0", "false", "no", "off")
    if acoustic_only and "other" in stem_names:
        other_idx = stem_names.index("other")
        other_tensor = sources[other_idx]
        # Strip drums/cajon/percussion and bass guitar completely so backing stays pure acoustic guitar chords
        if float(other_tensor.abs().max()) >= 1e-4:
            no_vocals_tensor = other_tensor
            log_err("Stem Demucs: mode gitar akustik bersih (stem 'other' murni, drums & bass dibuang).")
        else:
            no_vocals_tensor = sources.sum(dim=0) - sources[voc_idx]
    else:
        no_vocals_tensor = sources.sum(dim=0) - sources[voc_idx]

    no_vocals = no_vocals_tensor.clamp(-1.0, 1.0).cpu().numpy().T

    stem_dir = demucs_out_dir / model_name / input_wav.stem
    stem_dir.mkdir(parents=True, exist_ok=True)
    voc_path = stem_dir / "vocals.wav"
    novoc_path = stem_dir / "no_vocals.wav"
    sf.write(str(voc_path), vocals, int(model.samplerate), subtype="PCM_16")
    sf.write(str(novoc_path), no_vocals, int(model.samplerate), subtype="PCM_16")
    log_err(f"Demucs selesai dalam {time.time() - t0:.1f} detik (warm={reused}).")
    return str(voc_path), str(novoc_path)


def run_demucs(input_wav: Path, demucs_out_dir: Path, threads: int, model: str = "htdemucs", overlap_override=None):
    demucs_out_dir.mkdir(parents=True, exist_ok=True)
    try:
        return run_demucs_inprocess(input_wav, demucs_out_dir, threads, model, overlap_override=overlap_override)
    except Exception as exc:
        log_err(f"Demucs in-process fallback ke subprocess: {exc}")

    n_threads = max(1, min(8, threads))
    acoustic_only = str(os.environ.get("SVC_ACOUSTIC_ONLY_STEM", "true")).strip().lower() not in ("0", "false", "no", "off")
    bootstrap = TORCHAUDIO_SF_PATCH + """
try:
    import torch
    _n_threads = int(os.environ.get("OMP_NUM_THREADS", "0") or 0)
    if _n_threads > 0:
        torch.set_num_threads(_n_threads)
    torch.set_num_interop_threads(1)
    torch.set_flush_denormal(True)
except Exception:
    pass
sys.argv = ["demucs"] + sys.argv[1:]
runpy.run_module("demucs", run_name="__main__")
"""
    shifts = str(max(0, int(os.environ.get("SVC_DEMUCS_SHIFTS", "0") or 0)))
    raw_overlap = overlap_override if overlap_override is not None else os.environ.get("SVC_DEMUCS_OVERLAP", "0.08")
    overlap = str(max(0.05, min(0.5, float(raw_overlap or 0.08))))
    cmd = [
        sys.executable, "-c", bootstrap,
        "-n", model,
    ]
    if not acoustic_only:
        cmd.append("--two-stems=vocals")
    cmd.extend([
        "--device", "cpu",
        "--shifts", shifts,
        "--overlap", overlap,
        "-j", "1",
        "-o", str(demucs_out_dir),
        str(input_wav),
    ])
    log_err(f"Menjalankan Demucs ({model}, shifts={shifts}, overlap={overlap}, threads={n_threads}, acoustic_only={acoustic_only})...")
    t0 = time.time()
    env = os.environ.copy()
    env["OMP_NUM_THREADS"] = str(n_threads)
    env["MKL_NUM_THREADS"] = str(n_threads)
    env["OPENBLAS_NUM_THREADS"] = str(n_threads)
    env["MKL_DYNAMIC"] = "FALSE"
    env["OMP_WAIT_POLICY"] = "PASSIVE"
    env.setdefault("CUDA_VISIBLE_DEVICES", "")
    proc = subprocess.run(cmd, stdout=sys.stderr, stderr=sys.stderr, env=env, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"Demucs gagal (kode {proc.returncode}).")
    log_err(f"Demucs selesai dalam {time.time() - t0:.1f} detik.")
    return find_demucs_stems(demucs_out_dir, input_wav.stem, prefer_other_only=acoustic_only)


def run_seedvc_subprocess(
    seedvc_dir: Path,
    source_vocals: str,
    ref_audio: str,
    vc_out_dir: Path,
    steps: int,
    auto_f0_adjust: bool,
    semitone_shift: int,
    cfg_rate: float,
    threads: int,
):
    vc_out_dir.mkdir(parents=True, exist_ok=True)
    inference_py = seedvc_dir / "inference.py"
    if not inference_py.is_file():
        raise FileNotFoundError(f"Seed-VC inference.py tidak ditemukan di {seedvc_dir}")

    n_threads = max(1, min(8, threads))
    bootstrap = TORCHAUDIO_SF_PATCH + """
try:
    import torch
    _n_threads = int(os.environ.get("OMP_NUM_THREADS", "0") or 0)
    if _n_threads > 0:
        torch.set_num_threads(_n_threads)
    torch.set_num_interop_threads(1)
    torch.set_flush_denormal(True)
except Exception:
    pass
seed_dir = Path(sys.argv[1]).resolve()
os.chdir(str(seed_dir))
sys.path.insert(0, str(seed_dir))
sys.argv = [str(seed_dir / "inference.py")] + sys.argv[2:]
runpy.run_path(str(seed_dir / "inference.py"), run_name="__main__")
"""

    inf_args = [
        "--source", str(Path(source_vocals).resolve()),
        "--target", str(Path(ref_audio).resolve()),
        "--output", str(vc_out_dir.resolve()),
        "--diffusion-steps", str(max(6, min(60, int(steps)))),
        "--length-adjust", "1.0",
        "--inference-cfg-rate", str(cfg_rate),
        "--f0-condition", "True",
        "--auto-f0-adjust", "True" if auto_f0_adjust else "False",
        "--semi-tone-shift", str(int(semitone_shift)),
        "--fp16", "False",
    ]

    def _run_once(offline: bool):
        env = os.environ.copy()
        env["OMP_NUM_THREADS"] = str(n_threads)
        env["MKL_NUM_THREADS"] = str(n_threads)
        env["OPENBLAS_NUM_THREADS"] = str(n_threads)
        env["MKL_DYNAMIC"] = "FALSE"
        env["OMP_WAIT_POLICY"] = "PASSIVE"
        env.setdefault("CUDA_VISIBLE_DEVICES", "")
        env["PYTHONUNBUFFERED"] = "1"
        if offline:
            env["HF_HUB_OFFLINE"] = "1"
            env["TRANSFORMERS_OFFLINE"] = "1"
        else:
            env.pop("HF_HUB_OFFLINE", None)
            env.pop("TRANSFORMERS_OFFLINE", None)
        return subprocess.run(
            [sys.executable, "-c", bootstrap, str(seedvc_dir)] + inf_args,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            env=env,
            check=False,
        )

    use_offline = _has_local_hf_cache(seedvc_dir)
    log_err(f"Menjalankan Seed-VC (steps={steps}, cfg={cfg_rate}, offline={use_offline}, auto_f0={auto_f0_adjust}, semi={semitone_shift}, threads={n_threads})...")
    t0 = time.time()
    proc = _run_once(use_offline)
    out_text = proc.stdout or ""
    if proc.returncode != 0 and use_offline and any(k in out_text for k in ("LocalEntryNotFoundError", "OfflineModeIsEnabled", "cannot find the requested files", "ConnectionError")):
        log_err("Cache HF belum lengkap, ulangi Seed-VC mode online...")
        proc = _run_once(False)
        out_text = proc.stdout or ""
    if out_text:
        for raw_line in out_text.replace("\r", "\n").splitlines():
            line = raw_line.strip()
            if not line or (len(line) > 20 and line.startswith("0%|") or ("it/s]" in line and "%|" in line)):
                continue
            sys.stderr.write(f"[SeedVC] {line}\n")
        sys.stderr.flush()

    if proc.returncode != 0:
        clean_lines = [
            ln.strip()
            for ln in out_text.replace("\r", "\n").splitlines()
            if ln.strip()
            and not ("%|" in ln and "it/s]" in ln)
            and "cfm loaded" not in ln.lower()
            and "length_regulator loaded" not in ln.lower()
            and "removing weight norm" not in ln.lower()
            and "estimator.res_projection" not in ln
        ]
        # Prefer lines containing actual Python errors/exceptions
        err_idx = -1
        for i, ln in enumerate(clean_lines):
            if any(k in ln for k in ("Traceback", "Error:", "Exception:", "ERROR:", "ModuleNotFoundError", "ImportError", "RuntimeError", "ValueError", "TypeError", "KeyError", "FileNotFoundError", "AssertionError")):
                err_idx = i
        if err_idx >= 0:
            snippet = " | ".join(clean_lines[max(0, err_idx - 1):err_idx + 2])
        else:
            snippet = " | ".join(clean_lines[-5:]) if clean_lines else f"exit code {proc.returncode}"
        raise RuntimeError(f"Seed-VC gagal (kode {proc.returncode}): {snippet[:400]}")

    wavs = sorted(
        (Path(p) for p in glob.glob(str(vc_out_dir / "**" / "*.wav"), recursive=True)),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not wavs:
        raise FileNotFoundError(f"Seed-VC tidak menghasilkan file WAV di {vc_out_dir}")
    log_err(f"Seed-VC selesai dalam {time.time() - t0:.1f} detik.")
    return str(wavs[0])


def process_one_job(
    input_path: str,
    ref_path: str,
    out_dir_path: str,
    seedvc_dir_path: str = "./models/seed-vc",
    demucs_model: str = "htdemucs",
    demucs_overlap=None,
    steps: int = 10,
    threads: int = 0,
    cfg: float = 0.60,
    auto_f0_adjust=False,
    semitone: int = 0,
):
    t_total = time.time()
    n_threads = int(threads) if int(threads or 0) > 0 else max(1, min(8, os.cpu_count() or 4))
    input_wav = Path(input_path).expanduser().resolve()
    ref_wav = Path(ref_path).expanduser().resolve()
    out_dir = Path(out_dir_path).expanduser().resolve()
    seedvc_dir = Path(seedvc_dir_path).expanduser().resolve()

    if not input_wav.is_file():
        raise FileNotFoundError(f"Input audio tidak ditemukan: {input_wav}")
    if not ref_wav.is_file():
        raise FileNotFoundError(f"Ref audio tidak ditemukan: {ref_wav}")

    out_dir.mkdir(parents=True, exist_ok=True)
    demucs_dir = out_dir / "demucs"
    vc_dir = out_dir / "vc"

    max_ref_sec = float(os.environ.get("SVC_MAX_REF_SEC", "4.5") or 4.5)
    fast_ref_wav = prepare_fast_ref_audio(ref_wav, out_dir, max_sec=max_ref_sec)

    vocals_path, instrumental_path = run_demucs(input_wav, demucs_dir, n_threads, demucs_model, overlap_override=demucs_overlap)
    auto_f0 = str(auto_f0_adjust).strip().lower() in ("1", "true", "yes", "ya")
    converted_path = run_seedvc_subprocess(
        seedvc_dir=seedvc_dir,
        source_vocals=vocals_path,
        ref_audio=str(fast_ref_wav),
        vc_out_dir=vc_dir,
        steps=int(steps),
        auto_f0_adjust=auto_f0,
        semitone_shift=int(semitone),
        cfg_rate=float(cfg),
        threads=n_threads,
    )
    elapsed = round(time.time() - t_total, 1)
    log_err(f"Total waktu SVC: {elapsed:.1f} detik.")

    final_voc = out_dir / "stevia_vocals.wav"
    final_inst = out_dir / "acoustic_instrumental.wav"
    shutil.copy2(converted_path, final_voc)
    shutil.copy2(instrumental_path, final_inst)

    return {
        "ok": True,
        "vocals": str(final_voc),
        "instrumental": str(final_inst),
        "source_vocals": vocals_path,
        "elapsedSec": elapsed,
    }


def run_worker_loop():
    log_err("Worker persisten SVC aktif (Demucs tetap hangat di RAM).")
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            if req.get("cmd") == "ping":
                resp = {"id": req_id, "ok": True, "pong": True}
            else:
                res = process_one_job(
                    input_path=req["input"],
                    ref_path=req["ref"],
                    out_dir_path=req["outDir"],
                    seedvc_dir_path=req.get("seedvcDir", "./models/seed-vc"),
                    demucs_model=req.get("demucsModel", "htdemucs"),
                    demucs_overlap=req.get("demucsOverlap", None),
                    steps=int(req.get("steps", 10)),
                    threads=int(req.get("threads", 0) or 0),
                    cfg=float(req.get("cfg", 0.60)),
                    auto_f0_adjust=req.get("autoF0", False),
                    semitone=int(req.get("semitone", 0)),
                )
                resp = {"id": req_id, **res}
        except Exception as exc:
            log_err(traceback.format_exc().strip())
            resp = {"id": req_id, "ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(resp) + "\n")
        sys.stdout.flush()


def main():
    parser = argparse.ArgumentParser(description="Stevia Singing Voice Conversion (Demucs + Seed-VC)")
    parser.add_argument("--worker", action="store_true", help="Jalankan mode worker persisten (JSONL stdin/stdout)")
    parser.add_argument("--input", help="Path klip lagu cover gitar akustik (~60s)")
    parser.add_argument("--ref", help="Path ref.wav suara Stevia")
    parser.add_argument("--out-dir", help="Direktori output sementara")
    parser.add_argument("--seedvc-dir", default="./models/seed-vc")
    parser.add_argument("--demucs-model", default="htdemucs")
    parser.add_argument("--demucs-overlap", type=float, default=None)
    parser.add_argument("--steps", type=int, default=10)
    parser.add_argument("--threads", type=int, default=0)
    parser.add_argument("--cfg", type=float, default=0.60)
    parser.add_argument("--auto-f0-adjust", default="false")
    parser.add_argument("--semitone", type=int, default=0)
    args = parser.parse_args()

    if args.worker:
        run_worker_loop()
        return

    if not args.input or not args.ref or not args.out_dir:
        sys.stdout.write(json.dumps({"ok": False, "error": "Argumen --input, --ref, dan --out-dir wajib diisi."}) + "\n")
        sys.stdout.flush()
        sys.exit(1)

    try:
        res = process_one_job(
            input_path=args.input,
            ref_path=args.ref,
            out_dir_path=args.out_dir,
            seedvc_dir_path=args.seedvc_dir,
            demucs_model=args.demucs_model,
            demucs_overlap=args.demucs_overlap,
            steps=args.steps,
            threads=args.threads,
            cfg=args.cfg,
            auto_f0_adjust=args.auto_f0_adjust,
            semitone=args.semitone,
        )
        sys.stdout.write(json.dumps(res) + "\n")
        sys.stdout.flush()
    except Exception as exc:
        log_err(traceback.format_exc().strip())
        sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}) + "\n")
        sys.stdout.flush()
        sys.exit(1)


if __name__ == "__main__":
    main()
