import { renderTypography, queueLength } from "../../lib/typography/render.js";

const waiting = new Map();
const rendering = new Set();
const WAIT = 5 * 60 * 1000;
const HD = { size: 1080, fps: 60 };
const LIGHT = { size: 720, fps: 30 };

const keyOf = (m) => `${m.chat}:${m.sender}`;
const imageMime = (msg) => /^image\//.test((msg?.msg || msg)?.mimetype || "");

function close(key) {
  clearTimeout(waiting.get(key)?.timer);
  waiting.delete(key);
}

async function produce(m, lyneva, source, quality) {
  const key = keyOf(m);
  if (rendering.has(key)) return m.reply("Video kamu masih dirender.");
  rendering.add(key);
  try {
    const photo = await source.download();
    if (!photo?.length) throw new Error("foto kosong");
    const ahead = queueLength();
    await m.reply(`Foto masuk, video typography lagi dirender. Bisa beberapa menit.${ahead ? ` Antrian di depanmu: ${ahead}.` : ""}`);
    const video = await renderTypography(photo, quality);
    await lyneva.sendMessage(m.chat, { video, mimetype: "video/mp4", caption: "Typography kamu udah jadi" }, { quoted: m });
  } catch (err) {
    console.error("[TYPOGRAPHY]", err);
    await m.reply(`Gagal membuat typography: ${err?.message || err}`);
  } finally {
    rendering.delete(key);
  }
}

const handler = async (m, { lyneva, text, prefix, command }) => {
  const key = keyOf(m);
  const arg = String(text || "").trim().toLowerCase();
  if (/^(batal|cancel|stop)$/.test(arg)) {
    if (!waiting.has(key)) return m.reply("Nggak ada sesi typography yang aktif.");
    close(key);
    return m.reply("Sesi typography dibatalkan.");
  }
  if (rendering.has(key)) return m.reply("Video kamu masih dirender.");
  close(key);
  const quality = arg === "ringan" ? LIGHT : HD;
  const source = imageMime(m) ? m : imageMime(m.quoted) ? m.quoted : null;
  if (source) return produce(m, lyneva, source, quality);
  const timer = setTimeout(() => {
    waiting.delete(key);
    m.reply("Sesi typography habis karena nggak ada foto selama 5 menit.").catch(() => {});
  }, WAIT);
  waiting.set(key, { quality, timer });
  return m.reply(`Kirim 1 foto ya.\n\n${prefix + command} ringan = 720p 30fps (lebih cepat)\nBatal: ${prefix + command} batal`);
};

handler.before = async (m, { lyneva, sock, isCmd }) => {
  const session = waiting.get(keyOf(m));
  if (isCmd || !session || !imageMime(m)) return false;
  close(keyOf(m));
  produce(m, lyneva || sock, m, session.quality);
  return true;
};

handler.command = ["typography", "typo"];
handler.help = ["typography (kirim 1 foto)"];

export default handler;
