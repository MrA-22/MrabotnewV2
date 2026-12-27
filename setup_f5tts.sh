#!/usr/bin/env bash
set -e

REPO_ID="${F5TTS_HF_REPO:-Eempostor/F5-TTS-INDO-FINETUNE-V2}"
MODELS_DIR="./models"
F5_DIR="${MODELS_DIR}/f5tts"
VENV_DIR="${MODELS_DIR}/f5tts_venv"

echo "=== [1/5] Menyiapkan direktori & cek libsndfile/ffmpeg ==="
mkdir -p "$F5_DIR"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "⚠️ ffmpeg belum terpasang. Install dengan: sudo apt update && sudo apt install -y ffmpeg libsndfile1"
fi

if ! ldconfig -p 2>/dev/null | grep -q libsndfile; then
  if command -v sudo >/dev/null 2>&1; then
    echo "Memasang libsndfile1..."
    sudo apt-get update -y && sudo apt-get install -y libsndfile1 || true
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

echo "=== [3/5] Memasang PyTorch CPU + F5-TTS (aman untuk x86_64 & ARM64) ==="
ARCH="$(uname -m)"
if command -v uv >/dev/null 2>&1; then
  uv pip install --python "$PY" --upgrade pip wheel setuptools
  if ! uv pip install --python "$PY" torch torchaudio --index-url https://download.pytorch.org/whl/cpu; then
    echo "Fallback instalasi torch/torchaudio dari PyPI (${ARCH})..."
    uv pip install --python "$PY" torch torchaudio
  fi
  uv pip install --python "$PY" f5-tts soundfile pydub huggingface_hub numpy
else
  "$PY" -m pip install --upgrade pip wheel setuptools
  if ! "$PY" -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cpu; then
    echo "Fallback instalasi torch/torchaudio dari PyPI (${ARCH})..."
    "$PY" -m pip install torch torchaudio
  fi
  "$PY" -m pip install f5-tts soundfile pydub huggingface_hub numpy
fi

echo "=== [4/5] Mengunduh model ${REPO_ID} dari Hugging Face ==="
"$PY" - "$REPO_ID" "$F5_DIR" <<'PYEOF'
import os
import sys
from pathlib import Path
from huggingface_hub import HfApi, hf_hub_download

repo_id = sys.argv[1]
target_dir = Path(sys.argv[2]).resolve()
target_dir.mkdir(parents=True, exist_ok=True)

api = HfApi()
files = api.list_repo_files(repo_id=repo_id)
print(f"Daftar file di {repo_id}:")
for f in files:
    print(" -", f)

# Cari file checkpoint (.safetensors / .pt / .pth / .ckpt)
ckpt_candidates = [
    f for f in files
    if f.lower().endswith((".safetensors", ".pt", ".pth", ".ckpt"))
    and "optimizer" not in f.lower()
]
if not ckpt_candidates:
    raise SystemExit(f"Tidak menemukan file checkpoint di {repo_id}!")

def ckpt_rank(name: str):
    nl = name.lower()
    score = 0
    if nl.endswith(".safetensors"):
        score += 4
    if "prune" in nl or "ema" in nl:
        score += 2
    if "v2" in nl or "indo" in nl or "last" in nl:
        score += 1
    return score

ckpt_candidates.sort(key=ckpt_rank, reverse=True)
chosen_ckpt = ckpt_candidates[0]
print(f"\nMengunduh checkpoint: {chosen_ckpt} ...")
local_ckpt = hf_hub_download(
    repo_id=repo_id,
    filename=chosen_ckpt,
    local_dir=str(target_dir),
)
print("Tersimpan di:", local_ckpt)

# Cari vocab.txt di repo; kalau tidak ada, unduh dari SWivid/F5-TTS
vocab_candidates = [f for f in files if os.path.basename(f).lower() == "vocab.txt"]
vocab_dest = target_dir / "vocab.txt"
if vocab_candidates:
    print(f"Mengunduh vocab: {vocab_candidates[0]} ...")
    dl_vocab = hf_hub_download(
        repo_id=repo_id,
        filename=vocab_candidates[0],
        local_dir=str(target_dir),
    )
    if Path(dl_vocab).resolve() != vocab_dest.resolve():
        vocab_dest.write_bytes(Path(dl_vocab).read_bytes())
elif not vocab_dest.is_file():
    print("vocab.txt tidak ada di repo, mengunduh vocab standar dari SWivid/F5-TTS...")
    try:
        dl_vocab = hf_hub_download(
            repo_id="SWivid/F5-TTS",
            filename="F5TTS_v1_Base/vocab.txt",
            local_dir=str(target_dir),
        )
        if Path(dl_vocab).resolve() != vocab_dest.resolve():
            vocab_dest.write_bytes(Path(dl_vocab).read_bytes())
    except Exception as exc:
        print(f"Catatan: gagal mengunduh vocab cadangan ({exc}), worker akan memakai vocab bawaan paket f5-tts.")

print("\n✅ Download model F5-TTS Indonesia selesai!")
PYEOF

echo "=== [5/5] Membuat file panduan audio referensi ==="
if [ ! -f "${F5_DIR}/ref.wav" ]; then
  echo ""
  echo "📌 LANGKAH TERAKHIR (WAJIB):"
  echo "   1. Taruh rekaman suara cewek Indonesia jernih (10-15 detik, tanpa musik/noise) di:"
  echo "      ${F5_DIR}/ref.wav"
  echo "   2. Taruh teks transkrip persis sesuai isi audio tersebut di:"
  echo "      ${F5_DIR}/ref.txt"
  echo "      (atau isi F5TTS_REF_TEXT=\"...\" di file .env)"
  echo "   3. Restart bot:"
  echo "      pm2 restart mrabot"
  echo ""
else
  echo "Menemukan ${F5_DIR}/ref.wav — menjalankan tes cepat..."
  "$PY" moduls/tts_f5.py \
    --model-dir "$F5_DIR" \
    --ref-audio "${F5_DIR}/ref.wav" \
    --threads "${F5TTS_THREADS:-2}" \
    --nfe-step "${F5TTS_NFE_STEP:-14}" \
    --text "Halo, suara Stevia dari F5 TTS Indonesia sudah siap dipakai." \
    --out /tmp/f5_test.wav
  rm -f /tmp/f5_test.wav
  echo "✅ Tes selesai! Restart bot kamu dengan: pm2 restart mrabot"
fi
