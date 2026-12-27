#!/usr/bin/env bash
set -e

MODEL_NAME="sherpa-onnx-supertonic-3-tts-int8-2026-05-11"
MODEL_URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${MODEL_NAME}.tar.bz2"
MODELS_DIR="./models"

echo "=== Memasang dependensi Python sherpa-onnx ==="
if python3 -m pip install --upgrade sherpa-onnx; then
  echo "sherpa-onnx berhasil dipasang."
else
  python3 -m pip install --break-system-packages --upgrade sherpa-onnx
fi

mkdir -p "$MODELS_DIR"

if [ ! -d "${MODELS_DIR}/${MODEL_NAME}" ]; then
  echo "=== Mengunduh model Supertonic 3 (${MODEL_NAME}) ==="
  if command -v curl >/dev/null 2>&1; then
    curl -L --fail -o "${MODELS_DIR}/${MODEL_NAME}.tar.bz2" "$MODEL_URL"
  else
    wget -O "${MODELS_DIR}/${MODEL_NAME}.tar.bz2" "$MODEL_URL"
  fi
  echo "=== Mengekstrak model ==="
  tar -xjf "${MODELS_DIR}/${MODEL_NAME}.tar.bz2" -C "$MODELS_DIR"
  rm -f "${MODELS_DIR}/${MODEL_NAME}.tar.bz2"
else
  echo "Model sudah ada di ${MODELS_DIR}/${MODEL_NAME}"
fi

echo "=== Tes cepat Speaker ID 4 ==="
python3 moduls/tts_supertonic.py \
  --model-dir "${MODELS_DIR}/${MODEL_NAME}" \
  --sid "${SUPERTONIC_SID:-4}" \
  --speed "${SUPERTONIC_SPEED:-1.0}" \
  --lang "${SUPERTONIC_LANG:-id}" \
  --text "Halo, suara Stevia dari Supertonic tiga speaker empat sudah siap dipakai." \
  --out /tmp/supertonic_test.wav
rm -f /tmp/supertonic_test.wav

echo "✅ Selesai! Restart bot kamu dengan: pm2 restart mrabot"
