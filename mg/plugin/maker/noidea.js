import { renderMotion, queueLength } from "../../lib/motion/render.js";

const sessions = new Map();
const rendering = new Set();
const WAIT = 5 * 60 * 1000;
const MAX_NAME = 20;

const PHOTOS = [
  "gambar kecil di tengah saat intro (paling bagus stiker/chibi berlatar putih, kotak 1:1)",
  "foto layar penuh pertama, ada nama karakter di atasnya (landscape 4:3)",
  "foto kotak di tengah saat teks \"That you're happy\" (kotak 1:1)",
  "foto layar penuh dengan hiasan bintang (kotak 1:1, wajah di tengah)",
  "foto lebar di bagian akhir, dekat teks \"uber ride\" (landscape 16:9)",
];

const keyOf = (m) => `${m.chat}:${m.sender}`;
const imageMime = (msg) => /^image\/(jpe?g|png)/.test((msg?.msg || msg)?.mimetype || "");
const ask = (i) => `Kirim *foto ${i + 1} dari 5*: ${PHOTOS[i]}.`;

function close(key) {
  clearTimeout(sessions.get(key)?.timer);
  sessions.delete(key);
}

function touch(m, session) {
  clearTimeout(session.timer);
  session.timer = setTimeout(() => {
    sessions.delete(keyOf(m));
    m.reply("Sesi motion graphic habis karena 5 menit tidak ada balasan.").catch(() => {});
  }, WAIT);
}

async function addPhoto(m, session, source) {
  if (session.photos.length >= 5) return;
  // slot diambil sebelum download supaya urutan tidak tertukar kalau foto dikirim beruntun
  const slot = session.photos.length;
  session.photos.push(source.download().catch(() => null));
  touch(m, session);
  const photo = await session.photos[slot];
  if (sessions.get(keyOf(m)) !== session) return;
  if (!photo?.length) {
    close(keyOf(m));
    return m.reply("Foto gagal diunduh. Sesi dibatalkan, ulangi lagi ya.");
  }
  if (slot < 4) return m.reply(`Foto ${slot + 1} masuk ✅\n${ask(slot + 1)}`);
  session.step = "creator";
  return m.reply("5 foto sudah lengkap ✅\nSekarang ketik *nama kamu* (pengganti \"NimzzAI\").");
}

async function produce(m, lyneva, session) {
  const key = keyOf(m);
  rendering.add(key);
  try {
    const photos = await Promise.all(session.photos);
    if (photos.some((p) => !p?.length)) throw new Error("ada foto yang gagal diunduh");
    const ahead = queueLength();
    await m.reply(`Motion graphic lagi dirender (1080p 60fps). Bisa beberapa menit.${ahead ? ` Antrian di depanmu: ${ahead}.` : ""}`);
    const video = await renderMotion({ photos, creator: session.creator, character: session.character });
    await lyneva.sendMessage(m.chat, { video, mimetype: "video/mp4", caption: `Motion graphic *${session.character}* sudah jadi` }, { quoted: m });
  } catch (err) {
    console.error("[NOIDEA]", err);
    await m.reply(`Gagal membuat motion graphic: ${err?.message || err}`);
  } finally {
    rendering.delete(key);
  }
}

const handler = async (m, { text, prefix, command }) => {
  const key = keyOf(m);
  if (/^(batal|cancel|stop)$/i.test(String(text || "").trim())) {
    if (!sessions.has(key)) return m.reply("Tidak ada sesi yang aktif.");
    close(key);
    return m.reply("Sesi motion graphic dibatalkan.");
  }
  if (rendering.has(key)) return m.reply("Video kamu masih dirender.");
  close(key);
  const session = { step: "photo", photos: [] };
  sessions.set(key, session);
  touch(m, session);
  const source = imageMime(m) ? m : imageMime(m.quoted) ? m.quoted : null;
  if (source) return addPhoto(m, session, source);
  return m.reply(`*Motion Graphic "No Idea"*\nButuh 5 foto, kirim satu per satu.\n\n${ask(0)}\n\nBatal: ${prefix + command} batal`);
};

handler.before = async (m, { lyneva, sock, isCmd }) => {
  const key = keyOf(m);
  const session = sessions.get(key);
  if (isCmd || !session || m.fromMe) return false;
  if (session.step === "photo") {
    if (!imageMime(m)) return false;
    addPhoto(m, session, m).catch((err) => console.error("[NOIDEA]", err));
    return true;
  }
  const name = String(m.text || m.body || "").replace(/\s+/g, " ").trim();
  if (!name || imageMime(m)) return false;
  touch(m, session);
  if ([...name].length > MAX_NAME) {
    await m.reply(`Terlalu panjang, maksimal ${MAX_NAME} karakter.`);
    return true;
  }
  if (session.step === "creator") {
    session.creator = name;
    session.step = "character";
    await m.reply("Oke. Terakhir, ketik *nama karakter/orang* yang ada di foto.");
    return true;
  }
  session.character = name;
  close(key);
  produce(m, lyneva || sock, session);
  return true;
};

handler.command = ["noidea", "mg"];
handler.help = ["noidea (motion graphic 5 foto)"];

export default handler;
