import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import { renderLirikVideo, queueLength, parseYoutube } from "../../lib/lirikvid/render.js";

const BG_DIR = path.join(process.cwd(), "database", "lirikvid");
const rendering = new Set();

const mimeOf = (msg) => (msg?.msg || msg)?.mimetype || "";
const is = (msg, kind) => Boolean(msg) && mimeOf(msg).startsWith(`${kind}/`);
const bgKey = (m) => createHash("sha1").update(String(m.sender)).digest("hex").slice(0, 20);

const stamp = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

const bgFile = (m) => path.join(BG_DIR, `${bgKey(m)}.img`);

const savedBackground = (m) => (fs.existsSync(bgFile(m)) ? fs.readFileSync(bgFile(m)) : null);

async function readBackground(source) {
  const data = await source.download();
  if (!data?.length) throw new Error("Background gagal diunduh");
  return data;
}

function parseFlags(input) {
  let query = ` ${input || ""} `;
  const flags = { hd: false, noLyrics: false, offset: 0 };
  query = query.replace(/\s(?:--|—|-)(?:1080p?|hd)(?=\s)/gi, () => ((flags.hd = true), ""));
  query = query.replace(/\s(?:--|—|-)(?:nolirik|nolyrics?)(?=\s)/gi, () => ((flags.noLyrics = true), ""));
  query = query.replace(/\s(?:--|—|-)?offset[= ]\s*([+-]?\d+(?:[.,]\d+)?)(?=\s)/gi, (_, n) => ((flags.offset = Number(n.replace(",", "."))), ""));
  return { ...flags, query: query.trim() };
}

const usage = (cmd) =>
  [
    "*🎬 CARA BIKIN VIDEO LIRIK*",
    "",
    "Bot akan membuat video berisi lagu, lirik berjalan, dan animasi.",
    "",
    "*1️⃣ Pakai judul lagu (paling gampang)*",
    "Ketik seperti ini lalu kirim:",
    `${cmd} Nadin Amizah - Bertaut`,
    "",
    "*2️⃣ Pakai link YouTube*",
    "• Buka YouTube, pilih videonya",
    "• Tekan *Bagikan*, lalu *Salin link*",
    `• Balik ke chat ini, ketik ${cmd}, beri spasi, tempel link`,
    "Contoh:",
    `${cmd} https://youtu.be/KODEVIDEO`,
    `Link sudah ada di chat? Tahan pesannya, pilih *Balas*, ketik ${cmd}`,
    "",
    "*3️⃣ Lirik tidak muncul atau salah?*",
    "Tulis penyanyi dan judul setelah link:",
    `${cmd} https://youtu.be/KODEVIDEO Nadin Amizah - Bertaut`,
    "",
    "*4️⃣ Background foto sendiri*",
    "Pilih foto dari galeri, di kolom keterangan ketik:",
    `${cmd} Nadin Amizah - Bertaut`,
    "",
    "*5️⃣ Simpan foto biar dipakai terus*",
    `• Balas fotonya dengan: ${cmd} bg`,
    `• Hapus lagi: ${cmd} bg reset`,
    "",
    "*6️⃣ Pakai audio atau VN sendiri*",
    "Balas audionya, lalu ketik:",
    `${cmd} Penyanyi - Judul`,
    "",
    "*⚙️ Tambahan (taruh paling belakang)*",
    "--1080 : video lebih tajam, render lebih lama",
    "--nolirik : tanpa lirik",
    "--offset=2 : kalau lirik kecepatan",
    "--offset=-2 : kalau lirik telat",
    "Contoh:",
    `${cmd} Nadin Amizah - Bertaut --1080`,
    "",
    "*📌 Catatan*",
    "• Video dari link maksimal 12 menit",
    "• Cukup kirim sekali lalu tunggu, render bisa beberapa menit",
  ].join("\n");

const handler = async (m, { lyneva, text, prefix, command }) => {
  const cmd = prefix + command;
  const media = [m, m.quoted].find((x) => is(x, "image")) || null;
  const wrongMedia = !media && [m, m.quoted].some((x) => is(x, "video"));
  const input = String(text || "").trim();

  const bgCommand = input.match(/^bg(?:\s+(reset|hapus|off))?$/i);
  if (bgCommand) {
    if (bgCommand[1]) {
      fs.rmSync(bgFile(m), { force: true });
      return m.reply("Background tersimpan sudah dihapus.");
    }
    if (!media) return m.reply(`Reply foto dengan ${cmd} bg`);
    try {
      const bg = await readBackground(media);
      fs.mkdirSync(BG_DIR, { recursive: true });
      fs.writeFileSync(bgFile(m), bg);
      return m.reply(`Background disimpan. Sekarang tinggal ${cmd} <artis - judul>`);
    } catch (err) {
      return m.reply(`Gagal simpan background: ${err?.message || err}`);
    }
  }

  const audio = [m.quoted, m].find((x) => is(x, "audio")) || null;
  const flags = parseFlags(input);
  if (!audio && !flags.query) flags.query = parseYoutube(m.quoted?.text)?.url || "";
  if (!audio && !flags.query) return m.reply(usage(cmd));
  if (wrongMedia) return m.reply("Background harus foto, bukan video.");

  const key = `${m.chat}:${m.sender}`;
  if (rendering.has(key)) return m.reply("Video kamu masih dirender.");
  rendering.add(key);
  let result;
  try {
    const background = media ? await readBackground(media) : savedBackground(m);
    const audioData = audio ? await audio.download() : null;
    if (audio && !audioData?.length) throw new Error("Audio gagal diunduh");
    const ahead = queueLength();
    await m.reply(`Sedang disiapkan...${ahead ? ` Antrian di depanmu: ${ahead}.` : ""}`);
    let status;
    let shown = 0;
    let summary = "";
    result = await renderLirikVideo(
      { ...flags, audio: audioData, background, sender: m.pushName },
      {
        onInfo: async (info) => {
          summary = [
            `*${info.artist ? `${info.artist} - ` : ""}${info.title}*`,
            `Durasi: ${stamp(info.duration)} • ${info.height}p`,
            info.hasLyrics
              ? "Lirik: ada"
              : flags.noLyrics
                ? "Lirik: dimatikan"
                : info.lyricsBlocked
                  ? "Lirik: pakai huruf yang fontnya belum ada di server, jadi dilewati"
                  : `Lirik: tidak ketemu. Coba: ${cmd} ${parseYoutube(flags.query)?.url || "<link YouTube>"} Penyanyi - Judul`,
          ].join("\n");
          status = await m.reply(`${summary}\n\nRender dimulai, lagu panjang bisa beberapa menit.`);
        },
        onProgress: (value) => {
          const percent = Math.floor(value * 4) * 25;
          if (percent <= shown || !status?.key) return;
          shown = percent;
          lyneva.sendMessage(m.chat, { text: `${summary}\n\nRender ${percent}%`, edit: status.key }).catch(() => {});
        },
      },
    );
    const name = `${result.artist ? `${result.artist} - ` : ""}${result.title}`.replace(/[\\/:*?"<>|\n\r]+/g, " ").slice(0, 80);
    const caption =
      `*${name}*\n${stamp(result.duration)} • ${result.height}p` +
      (result.lyricsDrift > 6 ? `\nLirik mungkin kurang pas, atur pakai --offset=2 atau --offset=-2` : "");
    const file = { url: result.path };
    const message =
      result.size > 64 * 1024 * 1024
        ? { document: file, mimetype: "video/mp4", fileName: `${name}.mp4`, caption }
        : { video: file, mimetype: "video/mp4", caption };
    await lyneva.sendMessage(m.chat, message, { quoted: m });
  } catch (err) {
    console.error("[LIRIKVID]", err);
    await m.reply(`Gagal membuat video lirik: ${err?.message || err}`);
  } finally {
    result?.cleanup();
    rendering.delete(key);
  }
};

handler.command = ["lirikvid", "lyricvid", "vidlirik"];
handler.help = ["lirikvid <artis - judul / link YouTube>"];

export default handler;