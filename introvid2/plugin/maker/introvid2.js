import { renderIntro2 } from "../../lib/introvid2/render.js";

const running = new Set();

const handler = async (m, { lyneva, text, prefix, command, xreact }) => {
  const [name = "", subtitle = "", role = "", speed = ""] = String(text || "")
    .split("|")
    .map((v) => v.replace(/\s+/g, " ").trim());
  const length = Array.from(name).length;
  if (!length) {
    return m.reply(`Contoh:\n${prefix + command} Nimzz\n${prefix + command} Nimzz|Nimzz Store\n${prefix + command} Nimzz|Nimzz Store||0.6\n\nUrutan: nama|tulisan kecil|jabatan|kecepatan (0.4-1.5)`);
  }
  if (length > 14) return m.reply("Nama maksimal 14 karakter.");
  if (Array.from(subtitle).length > 18 || Array.from(role).length > 18) return m.reply("Tulisan kecil maksimal 18 karakter.");
  if (running.has(m.sender)) return m.reply("Video kamu masih diproses.");
  running.add(m.sender);
  try {
    xreact?.();
    await m.reply("Lagi render intro v2, tunggu sebentar.");
    const video = await renderIntro2({
      name,
      subtitle: subtitle || "Catalyst",
      role: role || "CREATOR",
      speed: Number(speed.replace(",", ".")),
    });
    await lyneva.sendMessage(m.chat, { video, mimetype: "video/mp4", caption: `Intro v2: ${name}` }, { quoted: m });
  } catch (err) {
    console.error("[INTROVID2]", err);
    await m.reply(`Gagal membuat intro: ${err?.message || err}`);
  } finally {
    running.delete(m.sender);
  }
};

handler.command = ["introvid2"];
handler.help = ["introvid2 <nama|tulisan kecil|jabatan|kecepatan>"];

export default handler;
