#!/usr/bin/env bash
set -e

MODELS_DIR="./models"
VENV_DIR="${MODELS_DIR}/svc_venv"
SEEDVC_DIR="${MODELS_DIR}/seed-vc"

echo "=== [1/5] Menyiapkan direktori & cek ffmpeg/libsndfile ==="
mkdir -p "$MODELS_DIR"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "Memasang ffmpeg & libsndfile1..."
  if command -v sudo >/dev/null 2>&1; then
    sudo apt-get update -y && sudo apt-get install -y ffmpeg libsndfile1 git || true
  fi
fi

echo "=== [2/5] Menyiapkan environment Python 3.10 terpisah (${VENV_DIR}) ==="
if [ ! -x "${VENV_DIR}/bin/python" ]; then
  if command -v python3.11 >/dev/null 2>&1; then
    python3.11 -m venv "$VENV_DIR"
  elif command -v python3.10 >/dev/null 2>&1; then
    python3.10 -m venv "$VENV_DIR"
  else
    echo "Python 3.10/3.11 belum ada — memasang uv (tidak mengubah Python 3.8 sistem)..."
    if ! command -v uv >/dev/null 2>&1; then
      curl -LsSf https://astral.sh/uv/install.sh | sh
      export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
    fi
    uv venv --python 3.10 "$VENV_DIR"
  fi
fi

PY="${VENV_DIR}/bin/python"
echo "Menggunakan Python: $("$PY" --version)"

echo "=== [3/5] Mengunduh repo Seed-VC (Zero-Shot Singing Voice Conversion) ==="
if [ ! -d "${SEEDVC_DIR}/.git" ]; then
  git clone --depth 1 https://github.com/Plachtaa/seed-vc.git "$SEEDVC_DIR"
else
  echo "Seed-VC sudah ada di ${SEEDVC_DIR}, melewati clone."
fi

echo "=== [4/5] Memasang PyTorch CPU + Demucs + dependensi Seed-VC ==="
REQ_FILTERED="${MODELS_DIR}/seedvc_cpu_requirements.txt"
if [ -f "${SEEDVC_DIR}/requirements.txt" ]; then
  grep -vE '^\s*(#|$|torch|torchvision|torchaudio|sounddevice|--pre|--index-url|--extra-index-url)' "${SEEDVC_DIR}/requirements.txt" > "$REQ_FILTERED" || true
fi

if command -v uv >/dev/null 2>&1; then
  uv pip install --python "$PY" --upgrade pip wheel setuptools
  if ! uv pip install --python "$PY" torch torchaudio --index-url https://download.pytorch.org/whl/cpu; then
    uv pip install --python "$PY" torch torchaudio
  fi
  uv pip install --python "$PY" "numpy<2.0" "transformers==4.46.3" "huggingface-hub>=0.23.0,<1.0" demucs soundfile pydub "librosa==0.10.2" "scipy==1.13.1" einops omegaconf hydra-core munch pyyaml funasr descript-audio-codec julius python-dotenv accelerate || true
  if [ -s "$REQ_FILTERED" ]; then
    uv pip install --python "$PY" -r "$REQ_FILTERED" || true
  fi
  # Re-enforce critical version pins in case Seed-VC requirements bumped them
  uv pip install --python "$PY" "numpy<2.0" "transformers==4.46.3" "huggingface-hub>=0.23.0,<1.0" python-dotenv accelerate || true
else
  "$PY" -m pip install --upgrade pip wheel setuptools
  if ! "$PY" -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cpu; then
    "$PY" -m pip install torch torchaudio
  fi
  "$PY" -m pip install "numpy<2.0" "transformers==4.46.3" "huggingface-hub>=0.23.0,<1.0" demucs soundfile pydub "librosa==0.10.2" "scipy==1.13.1" einops omegaconf hydra-core munch pyyaml funasr descript-audio-codec julius python-dotenv accelerate || true
  if [ -s "$REQ_FILTERED" ]; then
    "$PY" -m pip install -r "$REQ_FILTERED" || true
  fi
  "$PY" -m pip install "numpy<2.0" "transformers==4.46.3" "huggingface-hub>=0.23.0,<1.0" python-dotenv accelerate || true
fi
rm -f "$REQ_FILTERED"

echo "=== [5/5] Verifikasi instalasi Demucs & Seed-VC ==="
"$PY" - "$SEEDVC_DIR" <<'PYEOF'
import sys
from pathlib import Path
import numpy
import scipy
import torch
import torchaudio
import transformers
import huggingface_hub
import demucs
import soundfile
import librosa
import munch
import yaml
import einops
import dotenv
import accelerate
import dac

seed_dir = Path(sys.argv[1]).resolve()
inf = seed_dir / "inference.py"
if not inf.is_file():
    raise SystemExit(f"inference.py tidak ditemukan di {seed_dir}")

print(f"OK torch={torch.__version__} torchaudio={torchaudio.__version__} numpy={numpy.__version__} cuda={torch.cuda.is_available()}")
print(f"OK transformers={transformers.__version__} hf_hub={huggingface_hub.__version__} demucs={getattr(demucs, '__version__', 'installed')}")
print(f"OK seed-vc={inf}")
PYEOF

echo ""
if [ -f "./models/f5tts/ref.wav" ]; then
  echo "✅ Audio referensi suara Stevia ditemukan di ./models/f5tts/ref.wav"
else
  echo "⚠️ ./models/f5tts/ref.wav belum ditemukan — isi file suara Stevia 10-15 detik di ./models/f5tts/ref.wav atau set SVC_REF_AUDIO di .env"
fi
echo "✅ Setup SVC (Seed-VC + Demucs) selesai! Restart bot dengan: pm2 restart mrabot"
echo "Catatan: Saat lagu pertama kali dinyanyikan, Seed-VC & Demucs akan otomatis mengunduh bobot model dari Hugging Face (sekitar 1.5–2.5 GB, sekali saja)."
