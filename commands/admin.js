export async function adminMenuCommand({ sock, msg, from, mentionJid }) {
    const senderId = msg.key.participant || msg.key.remoteJid || "";
    const mentionText = `@${senderId.split("@")[0]}`;

    const badwordsList = [
        'anjing', 'kontol', 'babi', 'bangsat', 'tolol', 'goblok',
        'vcs', 'crot', 'full body', 'ngentot', 'memek', 'perek',
        'lonte', 'pepek', 'titit', 'pler', 'coli', 'bokep',
        'jembut', 'bencong', 'gay', 'lesbi', 'ngocok', 'masturbasi',
        'sange', 'sex', 'porno', 'porn', 'nudity', 'nude',
        'bdsm', 'breast', 'boobs', 'pantat', 'pussy', 'desahan',
        'mesum', 'open bo', 'openbo', 'tante',
        'jilboobs', 'toket', 'bugil', 'payudara', 'pijat plus',
        'genitals', 'cabul', 'esek', 'chat sex', 'bispak', 'bisyar',
        'cibai', 'kimak', 'pecun', 'vagina', 'penis', 'asu',
        'mmk', 'kntl', 'ajg', 'anjg', 'bbi', 'pantek', 'pntk', 'sewa',
        'followers'
    ];

    const tanggal = new Date().toLocaleDateString('id-ID', {
        timeZone: 'Asia/Jakarta',
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
    });

    const landingUrl = String(process.env.LANDING_URL || '').trim().replace(/\/+$/, '') || 'https://mrabot.mrapro.site';

    const adminMenuText = `
🛡️ *Admin Menu*
Hai, ${mentionText} · ${tanggal}

*Manajemen Admin*
> \`!admin @user\` jadikan admin
> \`!unadmin @user\` lepas admin

*Anggota & Info Grup*
> \`!tagall\` · \`!hidetag <pesan>\`
> \`!infogrup\` · \`!linkgrup\`
> \`!rules\` · \`!setrules <aturan>\`
> \`!catatan [judul]\` · \`!setcatatan <kunci>|<isi>\`
> \`!lapor [alasan]\` · \`!tagadmin\` · \`!setqc\`

*Kontrol & Keamanan*
> \`!clg\` · \`!opg\` tutup / buka grup
> \`!autoclose\` / \`!autoopen <HH:MM>\`
> \`!autoschedule on/off\`
> \`!antispam on/off\` · \`!antiforward on/off\`
> \`!warn @user\` · \`!unwarn @user\` · \`!cekwarn\`
> \`!verifikasi on/off\` · \`!shield on/off\`
> \`!setverif <menit>\` · \`!lolos @user\`
> \`!antibot\` · \`!antistatus\` · \`!antilink\` · \`!badword\`
> \`!addbadword\` · \`!delbadword\` · \`!listbadword\` · \`!resetbadword\`
> \`!antidelete on/off\` · \`!rvo\` buka media sekali lihat
> \`!kick @user\` · \`!notif on/off\` · \`!del\` · \`!invt\`

*Filter Kata (${badwordsList.length})*
> _${badwordsList.join(', ')}_

*Kontrol Natural via Stevia*
> \`stevia nyalakan notif\` · \`stevia matikan notif\`
> \`stevia tutup grup\` · \`stevia buka grup\`
> \`stevia nyalakan antibot\` · \`stevia nyalakan antistatus\`
> \`stevia nyalakan antilink\` · \`stevia nyalakan badword\`
> \`stevia nyalakan/matikan ceklink\` auto-cek link grup
> \`stevia kick @user\` · \`stevia warn @user\` · \`stevia tag all\`
> Multi-perintah: \`stevia nyalain badword, antilink, antispam\`
> Campur & preset: \`stevia nyalain antilink, matiin badword\` · \`stevia nyalain semua proteksi\`
> Semua perintah admin juga bisa dipanggil langsung lewat \`stevia ...\`

> 🌐 Website · ${landingUrl}
> Khusus admin grup · Perintah bot: \`.menu\`
`.trim();

    await sock.sendMessage(from, {
        react: {
            text: '🛡️',
            key: msg.key
        }
    }).catch(() => {});

    await sock.sendMessage(from, {
        text: adminMenuText,
        contextInfo: {
            mentionedJid: [mentionJid]
        }
    }, { quoted: msg });
}
