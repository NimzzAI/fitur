import { renderIntro3 } from "../../lib/introvid3/render.js";

const running = new Set();

const handler = async (m, { lyneva, text, prefix, command, xreact }) => {
  const name = String(text || "").replace(/\s+/g, " ").trim();
  const length = Array.from(name).length;
  if (!length) return m.reply(`Contoh: ${prefix + command} Zestiria`);
  if (length > 14) return m.reply("Nama maksimal 14 karakter.");
  if (running.has(m.sender)) return m.reply("Video kamu masih diproses.");
  running.add(m.sender);
  try {
    xreact?.();
    await m.reply("Lagi render intro v3, tunggu sebentar.");
    const video = await renderIntro3(name);
    await lyneva.sendMessage(m.chat, { video, mimetype: "video/mp4", caption: `Intro v3: ${name}` }, { quoted: m });
  } catch (err) {
    console.error("[INTROVID3]", err);
    await m.reply(`Gagal membuat intro: ${err?.message || err}`);
  } finally {
    running.delete(m.sender);
  }
};

handler.command = ["introvid3"];
handler.help = ["introvid3 <nama>"];

export default handler;
