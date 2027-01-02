#!/usr/bin/env bash
set -euo pipefail

# Setup 100% Free, Unlimited Local AI Photo Styling
# Engine: leejet/stable-diffusion.cpp (sd-cli) + SD 1.5 Checkpoints + LCM-LoRA (4-6 steps)
#
# Usage:
#   bash scripts/setup_local_sd.sh            # Full pack (~6.2 GB: MeinaMix v11, DreamShaper 8, Ghibli Diffusion v1 + LCM-LoRA)
#   bash scripts/setup_local_sd.sh --minimal  # Minimal pack (~2.1 GB: MeinaMix v11 + LCM-LoRA)
#   bash scripts/setup_local_sd.sh --force-build  # Rebuild sd-cli from source even if it already exists
#   bash scripts/setup_local_sd.sh --models-only  # Skip building sd-cli, download/verify models only

MINIMAL=0
FORCE_BUILD=0
MODELS_ONLY=0
SKIP_DEPS=0

for arg in "$@"; do
  case "$arg" in
    --minimal) MINIMAL=1 ;;
    --force-build) FORCE_BUILD=1 ;;
    --models-only) MODELS_ONLY=1 ;;
    --skip-deps) SKIP_DEPS=1 ;;
    -h|--help)
      sed -n '3,11p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "⚠️  Argumen tidak dikenal: $arg"
      echo "Gunakan: --minimal | --force-build | --models-only | --skip-deps"
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TOOLS_DIR="$ROOT_DIR/tools/sd-cpp"
SRC_DIR="$ROOT_DIR/tools/sd-cpp-src"
MODEL_DIR="${SD_MODEL_DIR:-$ROOT_DIR/models/sd}"
CKPT_DIR="$MODEL_DIR/checkpoints"
LORA_DIR="$MODEL_DIR/loras"

ARCH="$(uname -m)"
CORES="$(nproc 2>/dev/null || echo 4)"
BUILD_JOBS="$CORES"
if [ "$BUILD_JOBS" -gt 8 ]; then BUILD_JOBS=8; fi

echo "================================================================"
echo "  Setup Local stable-diffusion.cpp (SD 1.5 + LCM-LoRA)"
echo "  Root   : $ROOT_DIR"
echo "  Arch   : $ARCH ($CORES CPU cores)"
echo "  Mode   : $([ "$MINIMAL" -eq 1 ] && echo 'MINIMAL (~2.1 GB)' || echo 'FULL (~6.2 GB)')"
echo "  Models : $MODEL_DIR"
echo "================================================================"

install_deps() {
  if [ "$SKIP_DEPS" -eq 1 ]; then
    return 0
  fi
  local missing=()
  for bin in git cmake g++ make curl unzip; do
    if ! command -v "$bin" >/dev/null 2>&1; then
      missing+=("$bin")
    fi
  done
  if [ "${#missing[@]}" -eq 0 ]; then
    echo "✅ Dependensi build sudah lengkap."
    return 0
  fi

  echo "📦 Menginstall dependensi yang kurang: ${missing[*]}"
  if command -v apt-get >/dev/null 2>&1; then
    local SUDO=""
    if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
      SUDO="sudo"
    fi
    $SUDO apt-get update -y
    $SUDO apt-get install -y build-essential cmake git curl unzip libgomp1 ca-certificates
  else
    echo "⚠️  apt-get tidak tersedia. Install manual: build-essential cmake git curl unzip libgomp1"
    exit 1
  fi
}

build_from_source() {
  echo "🔨 Build stable-diffusion.cpp secara native untuk $ARCH ($BUILD_JOBS jobs)..."
  mkdir -p "$ROOT_DIR/tools" "$TOOLS_DIR"
  if [ ! -d "$SRC_DIR/.git" ]; then
    git clone --depth 1 --recursive https://github.com/leejet/stable-diffusion.cpp.git "$SRC_DIR"
  else
    echo "↻ Repo sudah ada, update submodule jika perlu..."
    git -C "$SRC_DIR" fetch --depth 1 origin HEAD || true
    git -C "$SRC_DIR" reset --hard FETCH_HEAD || true
    git -C "$SRC_DIR" submodule update --init --recursive --depth 1 || true
  fi

  # Bersihkan artefak libwebp lama jika build sebelumnya gagal saat linking AVX2
  rm -rf "$SRC_DIR/build/thirdparty/libwebp"

  local CMAKE_ARGS=(
    -S "$SRC_DIR"
    -B "$SRC_DIR/build"
    -DCMAKE_BUILD_TYPE=Release
    -DSD_BUILD_EXAMPLES=ON
    -DSD_BUILD_SHARED_LIBS=OFF
    -DSD_WEBP=OFF
    -DSD_WEBM=OFF
    -DWEBP_ENABLE_SIMD=OFF
    -DGGML_OPENMP=ON
  )

  # Optimasi CPU sesuai arsitektur
  if [ "$ARCH" = "aarch64" ] || [ "$ARCH" = "arm64" ]; then
    CMAKE_ARGS+=(-DGGML_NATIVE=ON)
  elif [ "$ARCH" = "x86_64" ]; then
    CMAKE_ARGS+=(-DGGML_NATIVE=ON)
  fi

  cmake "${CMAKE_ARGS[@]}"
  cmake --build "$SRC_DIR/build" --config Release -j "$BUILD_JOBS" --target sd-cli

  local BUILT_BIN=""
  for candidate in \
    "$SRC_DIR/build/bin/sd-cli" \
    "$SRC_DIR/build/bin/Release/sd-cli" \
    "$SRC_DIR/build/sd-cli" \
    "$SRC_DIR/build/bin/sd"; do
    if [ -x "$candidate" ]; then
      BUILT_BIN="$candidate"
      break
    fi
  done

  if [ -z "$BUILT_BIN" ]; then
    echo "❌ Binary sd-cli tidak ditemukan setelah build!"
    find "$SRC_DIR/build" -maxdepth 4 -type f -executable | head -n 30
    exit 1
  fi

  cp -f "$BUILT_BIN" "$TOOLS_DIR/sd-cli"
  chmod +x "$TOOLS_DIR/sd-cli"

  # Salin shared library pendamping jika ada
  find "$SRC_DIR/build" -maxdepth 3 -name "*.so*" -exec cp -f {} "$TOOLS_DIR/" \; 2>/dev/null || true

  echo "✅ sd-cli berhasil terpasang di: $TOOLS_DIR/sd-cli"
}

try_prebuilt_x86_64() {
  if [ "$ARCH" != "x86_64" ]; then
    return 1
  fi
  if ! command -v curl >/dev/null 2>&1 || ! command -v unzip >/dev/null 2>&1; then
    return 1
  fi
  echo "🔎 Mencari prebuilt binary Linux x86_64 dari leejet/stable-diffusion.cpp..."
  local RELEASE_JSON
  RELEASE_JSON="$(curl -fsSL https://api.github.com/repos/leejet/stable-diffusion.cpp/releases/latest || true)"
  local ZIP_URL
  ZIP_URL="$(echo "$RELEASE_JSON" | grep -Eo 'https://[^"]+bin-Linux-Ubuntu-[^"]+x86_64\.zip' | grep -viE 'cuda|vulkan|rocm|sycl|opencl|musa' | head -n 1 || true)"
  if [ -z "$ZIP_URL" ]; then
    echo "ℹ️  Prebuilt CPU x86_64 tidak ditemukan, lanjut build dari source."
    return 1
  fi

  echo "⬇️  Mengunduh prebuilt: $ZIP_URL"
  local TMP_ZIP="$ROOT_DIR/tools/sd-prebuilt.zip"
  local TMP_EXT="$ROOT_DIR/tools/sd-prebuilt-extract"
  mkdir -p "$ROOT_DIR/tools" "$TOOLS_DIR"
  rm -rf "$TMP_EXT" "$TMP_ZIP"
  if ! curl -fL --progress-bar -o "$TMP_ZIP" "$ZIP_URL"; then
    rm -f "$TMP_ZIP"
    return 1
  fi
  mkdir -p "$TMP_EXT"
  if ! unzip -q "$TMP_ZIP" -d "$TMP_EXT"; then
    rm -rf "$TMP_EXT" "$TMP_ZIP"
    return 1
  fi
  local FOUND_BIN
  FOUND_BIN="$(find "$TMP_EXT" -type f \( -name 'sd-cli' -o -name 'sd' \) | head -n 1 || true)"
  if [ -z "$FOUND_BIN" ]; then
    rm -rf "$TMP_EXT" "$TMP_ZIP"
    return 1
  fi
  cp -f "$FOUND_BIN" "$TOOLS_DIR/sd-cli"
  chmod +x "$TOOLS_DIR/sd-cli"
  find "$TMP_EXT" -type f -name '*.so*' -exec cp -f {} "$TOOLS_DIR/" \; 2>/dev/null || true
  rm -rf "$TMP_EXT" "$TMP_ZIP"

  # Tes kompatibilitas glibc / libgomp di VPS ini
  if "$TOOLS_DIR/sd-cli" --help >/dev/null 2>&1; then
    echo "✅ Prebuilt sd-cli kompatibel & siap dipakai!"
    return 0
  fi

  echo "⚠️  Prebuilt binary tidak cocok dengan glibc/library VPS ini, lanjut build native..."
  rm -f "$TOOLS_DIR/sd-cli"
  return 1
}

download_file() {
  local dest="$1"
  local min_bytes="$2"
  local label="$3"
  local url="$4"

  if [ -f "$dest" ]; then
    local existing_size
    existing_size="$(stat -c%s "$dest" 2>/dev/null || wc -c < "$dest")"
    if [ "$existing_size" -ge "$min_bytes" ]; then
      echo "✅ $label sudah ada ($(awk "BEGIN { printf \"%.1f MB\", $existing_size/1048576 }")) — dilewati."
      return 0
    fi
    echo "↻ Melanjutkan unduhan $label yang belum selesai..."
  fi

  echo "⬇️  Mengunduh $label..."
  curl -L -C - --fail --retry 3 --retry-delay 3 --progress-bar -o "$dest" "$url"

  local final_size
  final_size="$(stat -c%s "$dest" 2>/dev/null || wc -c < "$dest")"
  if [ "$final_size" -lt "$min_bytes" ]; then
    echo "❌ Ukuran $label terlalu kecil ($final_size bytes). Menghapus file korup."
    rm -f "$dest"
    exit 1
  fi
  echo "✅ $label siap ($(awk "BEGIN { printf \"%.1f MB\", $final_size/1048576 }"))."
}

if [ "$MODELS_ONLY" -eq 0 ]; then
  if [ "$FORCE_BUILD" -eq 0 ] && [ -x "$TOOLS_DIR/sd-cli" ] && "$TOOLS_DIR/sd-cli" --help >/dev/null 2>&1; then
    echo "✅ sd-cli sudah terpasang & berfungsi: $TOOLS_DIR/sd-cli"
  else
    install_deps
    if [ "$FORCE_BUILD" -eq 1 ] || ! try_prebuilt_x86_64; then
      build_from_source
    fi
  fi
fi

mkdir -p "$CKPT_DIR" "$LORA_DIR"

echo ""
echo "📥 Mengunduh model SD 1.5 + LCM-LoRA (verified HTTP 200)..."

# LCM-LoRA SD 1.5 (~128 MB) — wajib untuk 4-6 step cepat di CPU
download_file \
  "$LORA_DIR/lcm-lora-sdv1-5.safetensors" \
  50000000 \
  "LCM-LoRA SD 1.5 (128 MB)" \
  "https://huggingface.co/latent-consistency/lcm-lora-sdv1-5/resolve/main/pytorch_lora_weights.safetensors"

# MeinaMix V11 (~2.0 GB) — Anime, Manhwa/Webtoon, Shinkai, Manga/Sketsa
download_file \
  "$CKPT_DIR/meinamix_v11.safetensors" \
  1500000000 \
  "MeinaMix v11 (Anime/Manhwa/Manga ~2.0 GB)" \
  "https://huggingface.co/digiplay/MeinaMix_v11/resolve/main/meinamix_meinaV11.safetensors"

if [ "$MINIMAL" -eq 0 ]; then
  # DreamShaper 8 pruned (~2.0 GB) — 3D Pixar/Disney & Komik/Pop-Art
  download_file \
    "$CKPT_DIR/dreamshaper_8.safetensors" \
    1500000000 \
    "DreamShaper 8 (3D Pixar/Komik ~2.0 GB)" \
    "https://huggingface.co/Lykon/DreamShaper/resolve/main/DreamShaper_8_pruned.safetensors"

  # Ghibli-Diffusion v1 (~2.0 GB) — Authentic Studio Ghibli ('ghibli style')
  download_file \
    "$CKPT_DIR/ghibli_diffusion_v1.ckpt" \
    1500000000 \
    "Ghibli Diffusion v1 (Studio Ghibli ~2.0 GB)" \
    "https://huggingface.co/nitrosocke/Ghibli-Diffusion/resolve/main/ghibli-diffusion-v1.ckpt"
fi

echo ""
echo "🧪 Sanity check binary sd-cli..."
if [ -x "$TOOLS_DIR/sd-cli" ]; then
  "$TOOLS_DIR/sd-cli" --help | head -n 12
else
  echo "⚠️  $TOOLS_DIR/sd-cli belum ditemukan."
fi

echo ""
echo "================================================================"
echo "  SELESAI! Ringkasan file di $MODEL_DIR:"
du -sh "$CKPT_DIR"/* "$LORA_DIR"/* 2>/dev/null || true
echo ""
echo "  Langkah berikutnya:"
echo "  1) pm2 restart mrabot --update-env"
echo "  2) Kirim foto di WA dengan .toanime / .toghibli / .manhwa / .manga"
echo "  (Bot otomatis mendeteksi sd-cli & model lokal tanpa API key!)"
echo "================================================================"
