# 🌸 Stevia Bot (`Mrabotnewv2`)

Bot WhatsApp serba bisa berbasis **@whiskeysockets/baileys** dengan persona **Stevia** (cewek 21 tahun yang santai & natural), ditenagai **AI Lokal (Ollama `qwen2.5:7b`)**, **Voice Note Cloning Indonesia (`F5-TTS Indo`)**, **Speech-to-Text (`Faster-Whisper`)**, downloader media & lagu, pembuat stiker, moderasi grup, serta **Web Dashboard** di port `3000`.

---

## ✨ Fitur Lengkap

### 1. 🤖 Stevia AI & Asisten Pribadi
- **Chat Natural Tanpa Prefix**: Cukup panggil `Stevia ...` atau pakai `.stevia <pesan>`, `.steviavn <pesan>`.
- **Mode Balasan Fleksibel**:
  - `stevia mode chat` — selalu balas teks
  - `stevia mode vn` — selalu balas Voice Note
  - `stevia mode auto` — campur chat & VN otomatis (`1 VN : 4 Chat`, tersedia juga `1:2`)
- **Kepribadian & Suara**: Atur gaya bicara (`stevia gaya santai/kalem/ceria/serius/humoris`), speaker (`stevia speaker 0-9`), kecepatan suara (`stevia speed 1.0`), `stevia auto on/off`, dan `stevia nimbrung on/off`.
- **Memori, Pengingat & To-Do**:
  - `stevia inget <info>` / `stevia memori` / `stevia lupa memori`
  - `stevia ingetin 30 menit lagi <pesan>` / `stevia tiap jam 8 pagi ingetin kerja`
  - `stevia catat todo <tugas>` / `stevia todo` / `stevia selesai todo 1`
- **Auto VN & Proteksi Call**:
  - VN perkenalan otomatis saat chat pribadi pertama kali & saat Stevia baru masuk grup.
  - Balas Voice Note masuk (ketika menyebut *"Stevia"* atau di chat pribadi).
  - Tolak otomatis telepon/video call masuk + kirim VN alasan + auto-blokir jika spam call berulang.
- **Sapaan Proaktif & Promo Saluran WA**:
  - Sapaan proaktif chat pribadi pagi & malam.
  - Auto-share link Saluran WhatsApp Stevia (dengan preview *"Lihat saluran"*) ke grup-grup yang ada Stevia-nya **3x sehari** (pagi `08:15 WIB`, sore `16:00 WIB`, malam `20:30 WIB`). Owner juga bisa tes langsung via `.promosaluran` / `.promosaluran here`.

### 2. 📋 Menu & Navigasi
- `.menu` — Menu interaktif tombol *Pilih Menu* + VN sapaan
- `.allmenu` — Daftar seluruh perintah
- `.tutorial` — Panduan penggunaan singkat
- `.adminmenu` — Daftar perintah admin grup
- `.owner` — Kontak developer bot

### 3. 🎵 Media, Lagu & Pencarian
- `.play <judul>` — Cari & unduh lagu MP3 full track (balas angka `1–10`)
- `.media <link>` — Unduh video/audio TikTok, Instagram, YouTube, Facebook (support reply link)
- `.vid <kata kunci>` — Cari & unduh video YouTube
- `.gam <kata kunci>` — Cari gambar
- `.cuaca <kota>` — Info cuaca real-time
- `!lirik <judul>` — Cari lirik lagu
- `!apk <nama>` — Cari & unduh file APK
- `stevia cariin buku <judul>` / `artikel <topik>` / `film <judul>`
- `.short <link>` / `stevia short link ini` — Perpendek URL
- `.ceklink <link>` — Cek keamanan link + auto-cek link mencurigakan di grup
- `.img2pdf` / `stevia jadiin pdf` — Gabungkan beberapa foto menjadi PDF

### 4. 🎨 Stiker & Stiker Audio
- `.stkr` — Ubah gambar/foto menjadi stiker
- `.toimg` — Ubah stiker menjadi gambar PNG
- `.strss <teks>` — Stiker teks + emoji berwarna
- `.stmm <atas>|<bawah>` — Stiker meme teks atas-bawah
- `.stnim` — Stiker animasi dari video atau GIF
- `.rstkr <pack>|<author>` — Ganti nama pack & author stiker
- `.stkaudio <teks/reply>` — Stiker bersuara WhatsApp
- `.stkmusik <judul>` — Stiker musik YouTube
- `.rstaudio <sound>` — Stiker + sound meme

### 5. 🛡️ Moderasi Grup & Jadwal Otomatis
- Kontrol grup natural: `stevia nyalakan notif / antibot / antistatus / ceklink`, `stevia tutup / buka grup`
- Verifikasi member baru, Anti-Bot Shield, Anti-Status mention, tag all / hidetag, welcome & goodbye card otomatis
- Jadwal Adzan otomatis per grup aktif, Hadits harian, sapaan pagi & malam grup

### 6. 🎮 Profil, Limit & Game
- `!daftar Nama | Umur`, `.profil` (kartu profil & XP), `.lmclaim`, `!tflimit @user <jumlah>`
- `!comblang`, `!pacaran yuk @user`, `!putus yuk @user`
- `!tebaklagu`, `!tebakgambar`, `!sambungkata`, `!fam100`, `!mancing`, `!slot`, `!bom`, `!kocok`, `!truth`, `!dare`, `!mister`, `!roast`, `!ramal`

### 7. 🌐 Web Dashboard (`http://IP-VPS:3000`)
- Scan QR WhatsApp langsung dari browser
- Pantau status bot, Ollama lokal, engine suara (`F5-TTS` / `Supertonic 3` / `Edge TTS`), dan `Faster-Whisper`
- Atur mode balasan, mood, nimbrung, dan broadcast ke grup

---

## 💻 Spesifikasi VPS yang Direkomendasikan

| Kebutuhan | Minimal | Rekomendasi (AI + F5-TTS Lancar) |
|---|---|---|
| OS | Ubuntu 22.04 / 24.04 LTS | Ubuntu 24.04 LTS (`x86_64` atau `ARM64 / aarch64`) |
| CPU | 2 vCPU | 4 vCPU (contoh: Oracle Cloud `VM.Standard.A1.Flex`) |
| RAM | 4 GB (+ 4 GB Swap) | 12 – 24 GB RAM |
| Storage | 25 GB | 50 GB+ |

---

## 🚀 Panduan Install ke VPS (Step by Step)

Semua perintah di bawah dijalankan di terminal SSH VPS Ubuntu/Debian.

### Step 1: Update Sistem & Install Paket Dasar
```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y git curl wget unzip ffmpeg libsndfile1 sox build-essential python3 python3-pip python3-venv ca-certificates
```

> **Opsional (jika RAM VPS ≤ 8 GB):** Tambah Swap 4 GB supaya Ollama & F5-TTS tidak crash kena OOM:
> ```bash
> sudo fallocate -l 4G /swapfile
> sudo chmod 600 /swapfile
> sudo mkswap /swapfile
> sudo swapon /swapfile
> echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
> ```

---

### Step 2: Install Node.js 22 LTS & PM2
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm install -g pm2

# Cek versi
node -v
npm -v
pm2 -v
```

---

### Step 3: Clone Repo & Install Dependensi Bot
```bash
cd ~
git clone https://github.com/MrA-22/Mrabotnewv2.git
cd Mrabotnewv2

# Install dependensi Node.js
npm install

# Install dependensi Python (yt-dlp, playwright, dll)
python3 -m pip install --upgrade pip --break-system-packages 2>/dev/null || true
python3 -m pip install -r requirements.txt --break-system-packages || pip3 install -r requirements.txt
```

---

### Step 4: Install Ollama & Model AI Lokal (`qwen2.5:7b`)
```bash
curl -fsSL https://ollama.com/install.sh | sh

# Pastikan service Ollama jalan
sudo systemctl enable ollama
sudo systemctl start ollama

# Download model AI utama Stevia
ollama pull qwen2.5:7b

# Tes cepat
ollama run qwen2.5:7b "balas singkat halo"
```
*(Ketik `/bye` setelah selesai tes untuk keluar dari prompt Ollama.)*

---

### Step 5: Pasang F5-TTS Indo (Suara VN Stevia) & Setting Agar Tidak Gresek-Grusuk

Bot ini mendukung **F5-TTS Indonesia (`Eempostor/F5-TTS-INDO-FINETUNE-V2`)** untuk suara VN yang natural seperti manusia.

#### 5.1 Jalankan Installer Otomatis F5-TTS
```bash
cd ~/Mrabotnewv2
bash setup_f5tts.sh
```
Script ini akan otomatis membuat virtualenv terpisah di `./models/f5tts_venv`, menginstall PyTorch CPU + `f5-tts` (aman untuk `x86_64` maupun `ARM64`), dan mengunduh checkpoint + `vocab.txt` ke `./models/f5tts`.

#### 5.2 Siapkan Audio Referensi (`ref.wav`) & Transkrip (`ref.txt`) yang Bersih
**Penyebab paling sering suara F5-TTS jadi gresek-grusuk, kresek, atau berdesis** adalah file `ref.wav` yang masih ada noise/musik, clipping, terlalu panjang, atau `ref.txt` tidak cocok dengan suara di audio!

Ikuti aturan wajib ini:
1. Pilih rekaman suara cewek Indonesia yang **benar-benar bersih** (tanpa BGM/musik, tanpa gema, tanpa suara kipas/angin), durasi **8 – 12 detik**, intonasi santai & jelas.
2. Bersihkan noise, samakan sample rate ke **24.000 Hz Mono 16-bit PCM**, dan normalkan volumenya memakai `ffmpeg` agar tidak pecah/clipping:
   ```bash
   ffmpeg -y -i rekaman_asli.mp3 -vn -ac 1 -ar 24000 -c:a pcm_s16le \
     -af "highpass=f=80,lowpass=f=11000,afftdn=nf=-25,loudnorm=I=-16:TP=-2:LRA=7" \
     ./models/f5tts/ref.wav
   ```
   *(Kalau masih ada jeda hening panjang di awal/akhir rekaman, potong dulu bagian hening tersebut sebelum dipakai.)*
3. Buat `./models/f5tts/ref.txt` dan **tulis transkrip persis kata demi kata** sesuai ucapan di dalam `ref.wav` (termasuk tanda baca titik/koma):
   ```bash
   nano ./models/f5tts/ref.txt
   ```
   Contoh isi `ref.txt`:
   ```text
   Halo semuanya, kenalin nama aku Stevia. Hari ini cuacanya enak banget buat ngopi sambil santai.
   ```

#### 5.3 Setting `.env` Agar Suara Halus (Anti Gresek-Grusuk)
Tambahkan pengaturan berikut di `.env` (penjelasan lengkap `.env` ada di Step 6):
```env
TTS_ENGINE=f5
F5TTS_ENABLED=true
F5TTS_NFE_STEP=20
F5TTS_CFG_STRENGTH=1.8
F5TTS_SPEED=1.0
F5TTS_THREADS=2
```
Kenapa setting ini bikin suara jauh lebih bersih?
- **`F5TTS_NFE_STEP=20`** *(atau `24` jika CPU kencang)*: Default `16` lebih cepat, tapi menaikkan ke `20–24` membuat proses *denoising* audio jauh lebih halus dan menghilangkan artefak kresek/gresek. *(Hindari angka di bawah `14`.)*
- **`F5TTS_CFG_STRENGTH=1.8`**: Jika terlalu tinggi (`> 2.5`), suara cenderung over-compressed, tajam, dan muncul suara berpasir/gresek. Rentang terbaik ada di `1.6 – 2.0`.
- **`F5TTS_SPEED=1.0`**: Pertahankan di `0.95 – 1.05` agar artikulasi tetap natural tanpa distorsi pitch.
- **`F5TTS_THREADS=2`**: Sesuaikan dengan setengah hingga 65% jumlah core CPU VPS (misal VPS 4 vCPU -> `2` atau `3`) agar proses bot utama tidak macet.

#### 5.4 Tes Hasil Suara F5-TTS Sebelum Menjalankan Bot
```bash
cd ~/Mrabotnewv2
./models/f5tts_venv/bin/python moduls/tts_f5.py \
  --model-dir ./models/f5tts \
  --ref-audio ./models/f5tts/ref.wav \
  --nfe-step 20 \
  --cfg-strength 1.8 \
  --speed 1.0 \
  --text "Haii semuanya, suara Stevia sekarang udah jernih dan santai kan?" \
  --out /tmp/tes_stevia.wav
```
Jika keluar `{"ok": true, ...}` tanpa error, suara F5-TTS siap dipakai! *(Hapus file tes: `rm -f /tmp/tes_stevia.wav`)*

> **Catatan:**
> - Jika VPS tidak kuat menjalankan F5-TTS (RAM < 4 GB), kamu bisa pakai **Supertonic 3** (`bash setup_supertonic.sh` lalu set `TTS_ENGINE=auto` atau `SUPERTONIC_ENABLED=true`).
> - **(Opsional) Pasang Faster-Whisper agar Stevia bisa membaca VN masuk:**
>   ```bash
>   python3 -m venv ./models/whisper_venv
>   ./models/whisper_venv/bin/pip install --upgrade pip
>   ./models/whisper_venv/bin/pip install faster-whisper
>   ```

---

### Step 6: Konfigurasi File `.env`
Salin template `.env.example` menjadi `.env`:
```bash
cd ~/Mrabotnewv2
cp .env.example .env
nano .env
```

Isi konfigurasi minimal yang direkomendasikan:
```env
# === AI LOKAL (OLLAMA) ===
OLLAMA_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen2.5:7b
OLLAMA_NUM_CTX=2048
OLLAMA_KEEP_ALIVE=30m

# === VOICE NOTE (F5-TTS INDO - ANTI GRESEK) ===
TTS_ENGINE=f5
F5TTS_ENABLED=true
F5TTS_MODEL_DIR=./models/f5tts
F5TTS_REF_AUDIO=./models/f5tts/ref.wav
F5TTS_NFE_STEP=20
F5TTS_CFG_STRENGTH=1.8
F5TTS_SPEED=1.0
F5TTS_THREADS=2
F5TTS_TIMEOUT_MS=120000
F5TTS_STARTUP_TIMEOUT_MS=150000
STEVIA_PREWARM=true

# === STT (TRANSKRIP VN MASUK) ===
STT_ENGINE=auto
WHISPER_MODEL=small
WHISPER_THREADS=2

# === PROMO SALURAN WA (OPSIONAL OVERRIDE) ===
STEVIA_CHANNEL_URL=https://whatsapp.com/channel/0029VbAljhtKgsNwMt7veY3A

# === API CADANGAN / FITUR TAMBAHAN (OPSIONAL) ===
# OPENROUTER_API_KEY=
# GROQ_API_KEY=
# OPENWEATHER_API_KEY=
# GENIUS_TOKEN=
# ELEVENLABS_API_KEY=
```
Simpan file dengan `Ctrl + O`, `Enter`, lalu keluar `Ctrl + X`.

---

### Step 7: Jalankan Bot dengan PM2 & Scan QR WhatsApp

1. **Buka port Dashboard (`3000`) di firewall VPS** (jika memakai UFW):
   ```bash
   sudo ufw allow 3000/tcp
   ```
   *(Jika memakai Oracle Cloud / AWS / GCP, pastikan Ingress / Firewall Rule TCP port `3000` juga dibuka di panel cloud-nya.)*

2. **Jalankan bot via PM2**:
   ```bash
   cd ~/Mrabotnewv2
   pm2 start index.js --name mrabot
   pm2 save
   pm2 startup
   ```
   *(Jalankan perintah `sudo env PATH=...` yang muncul dari `pm2 startup` agar bot otomatis hidup lagi kalau VPS reboot.)*

3. **Pantau log & Scan QR WhatsApp**:
   ```bash
   pm2 logs mrabot
   ```
   - Buka browser di HP/laptop: `http://<IP-PUBLIC-VPS>:3000`
   - Tunggu sampai QR muncul di dashboard (atau cek log), lalu **Scan QR** lewat **WhatsApp → Perangkat Tertaut → Tautkan Perangkat**.
   - Setelah muncul `✅ WhatsApp berhasil terhubung!` dan `✅ F5-TTS Indo worker siap`, bot siap dipakai!

---

## 🔄 Cara Update Bot di VPS (Setelah Ada Update di GitHub)
```bash
cd ~/Mrabotnewv2
git pull origin main
npm install
pm2 restart mrabot
```

---

## 🛠️ Troubleshooting Singkat

- **Suara F5-TTS masih gresek / putus-putus**:
  - Pastikan `ref.wav` sudah difilter via `ffmpeg` (24kHz mono PCM, bebas noise/musik) dan isi `ref.txt` **100% sama** dengan ucapannya.
  - Naikkan `F5TTS_NFE_STEP=24` dan turunkan `F5TTS_CFG_STRENGTH=1.6` di `.env`, lalu `pm2 restart mrabot`.
  - Hapus cache VN lama agar suara baru langsung ter-generate: `rm -rf ./database/vn_cache/*` lalu `pm2 restart mrabot`.
- **VN pertama terasa lama / timeout**:
  - Model F5-TTS butuh loading awal ±15–40 detik saat pertama dipanggil (sudah dibantu oleh `STEVIA_PREWARM=true`). Jika CPU pelan, naikkan `F5TTS_TIMEOUT_MS=180000`.
- **Ollama tidak merespons / lambat**:
  - Cek service dengan `sudo systemctl status ollama` dan pastikan `ollama list` menampilkan `qwen2.5:7b`.
- **Download lagu/video error (`yt-dlp`)**:
  - Update `yt-dlp` ke versi terbaru: `python3 -m pip install -U yt-dlp --break-system-packages`.
