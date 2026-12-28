import json
import os
import sys

def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()

def main():
    model_name = os.environ.get("WHISPER_MODEL", "small").strip() or "small"
    compute_type = os.environ.get("WHISPER_COMPUTE_TYPE", "int8").strip() or "int8"
    download_root = os.environ.get("WHISPER_MODEL_DIR", "").strip() or None
    try:
        cpu_threads = max(1, int(os.environ.get("WHISPER_THREADS", "3")))
    except ValueError:
        cpu_threads = 3

    try:
        from faster_whisper import WhisperModel
    except Exception as exc:
        emit({"ready": False, "error": f"Import faster_whisper gagal: {exc}"})
        return 1

    try:
        kwargs = {
            "device": "cpu",
            "compute_type": compute_type,
            "cpu_threads": cpu_threads,
        }
        if download_root:
            kwargs["download_root"] = download_root
        model = WhisperModel(model_name, **kwargs)
        emit({
            "ready": True,
            "model": model_name,
            "compute_type": compute_type,
            "cpu_threads": cpu_threads,
        })
    except Exception as exc:
        emit({"ready": False, "error": f"Gagal memuat model {model_name}: {exc}"})
        return 1

    default_prompt = "Halo Stevia, apa kabar? Stevia, tolong bantu aku ya."

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            if req.get("cmd") == "ping":
                emit({"id": req_id, "ok": True, "text": "pong"})
                continue
            if req.get("cmd") == "shutdown":
                emit({"id": req_id, "ok": True, "text": ""})
                return 0

            audio_path = req.get("path", "")
            language = req.get("language", "id") or "id"
            initial_prompt = req.get("initial_prompt") or default_prompt
            if not audio_path or not os.path.exists(audio_path):
                emit({"id": req_id, "ok": False, "error": "File audio tidak ditemukan"})
                continue

            segments, _info = model.transcribe(
                audio_path,
                language=language,
                beam_size=1,
                vad_filter=True,
                vad_parameters={"min_silence_duration_ms": 400},
                initial_prompt=initial_prompt,
                condition_on_previous_text=False,
            )
            text = " ".join(seg.text.strip() for seg in segments if seg.text and seg.text.strip()).strip()
            emit({"id": req_id, "ok": True, "text": text})
        except Exception as exc:
            emit({"id": req_id, "ok": False, "error": str(exc)})

    return 0

if __name__ == "__main__":
    raise SystemExit(main())
