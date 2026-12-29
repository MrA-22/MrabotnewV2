import fs from "fs";
import sharp from "sharp";

export async function ownerCommand({ sock, msg, from }) {
    const caption = `
👑 *Owner & Developer*

*Mr.A Dev*
• WhatsApp — wa.me/6281344195326
• GitHub — https://github.com/MrA-22

*Tentang Developer*
Fokus pada otomasi, sistem AI lokal, dan asisten WhatsApp serbaguna. Dibangun mandiri dengan konsistensi dan perhatian pada detail.

*Tentang Stevia*
Asisten WhatsApp yang dirancang ringan, hangat, dan siap membantu aktivitas harian — dari obrolan AI & voice note, pencarian media, stiker kreatif, hingga manajemen grup.

✧ _Stevia · Mr.A Dev_
`.trim();

    const imgPath = "./bot/owner.png";

    if (!fs.existsSync(imgPath)) {
        return sock.sendMessage(from, { text: "⚠️ Gambar owner tidak ditemukan." }, { quoted: msg });
    }

    const blurredImage = await sharp(imgPath)
        .blur(2)
        .jpeg()
        .toBuffer();

    await sock.sendMessage(
        from,
        {
            image: blurredImage,
            caption
        },
        { quoted: msg }
    );
}
