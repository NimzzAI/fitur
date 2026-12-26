import { renderJJ, queueLength } from "../../lib/jj/render.js";

const sessions = new Map();
const rendering = new Set();
const TOTAL = 3;
const WAIT = 5 * 60 * 1000;

const keyOf = (m) => `${m.chat}:${m.sender}`;
const imageMime = (msg) => /^image\//.test((msg?.msg || msg)?.mimetype || "");

function close(key) {
  clearTimeout(sessions.get(key)?.timer);
  sessions.delete(key);
}

function touch(key, m) {
  const session = sessions.get(key);
  clearTimeout(session.timer);
  session.timer = setTimeout(() => {
    sessions.delete(key);
    m.reply("Sesi JJ habis karena nggak ada foto selama 5 menit.").catch(() => {});
  }, WAIT);
}

async function produce(m, lyneva, photos) {
  const key = keyOf(m);
  rendering.add(key);
  try {
    const ahead = queueLength();
    await m.reply(
      `3 foto lengkap. Video lagi dirender, bisa beberapa menit.${ahead ? ` Antrian di depanmu: ${ahead}.` : ""}`,
    );
    const video = await renderJJ(photos);
    await lyneva.sendMessage(m.chat, { video, mimetype: "video/mp4", caption: "JJ kamu udah jadi" }, { quoted: m });
  } catch (err) {
    console.error("[JJ]", err);
    await m.reply(`Gagal membuat JJ: ${err?.message || err}`);
  } finally {
    rendering.delete(key);
  }
}

async function addPhoto(m, lyneva, source) {
  const key = keyOf(m);
  const session = sessions.get(key);
  if (!session || session.count >= TOTAL) return;
  const slot = session.count++;
  touch(key, m);
  try {
    session.photos[slot] = await source.download();
    if (!session.photos[slot]?.length) throw new Error("foto kosong");
  } catch (err) {
    console.error("[JJ download]", err?.message || err);
    close(key);
    await m.reply("Foto gagal diunduh, ulangi lagi dari .jj ya.");
    return;
  }
  if (sessions.get(key) !== session) return;
  const received = session.photos.filter(Boolean).length;
  if (received === TOTAL) {
    close(key);
    produce(m, lyneva, session.photos);
  } else if (received === session.count) {
    await m.reply(`Foto ${received} masuk. Silakan kirim foto ${received + 1}.`);
  }
}

const handler = async (m, { lyneva, text, prefix, command }) => {
  const key = keyOf(m);
  if (/^(batal|cancel|stop)$/i.test(String(text || "").trim())) {
    if (!sessions.has(key)) return m.reply("Nggak ada sesi JJ yang aktif.");
    close(key);
    return m.reply("Sesi JJ dibatalkan.");
  }
  if (rendering.has(key)) return m.reply("Video kamu masih dirender.");
  close(key);
  sessions.set(key, { photos: [], count: 0, timer: null });
  touch(key, m);
  const source = imageMime(m) ? m : imageMime(m.quoted) ? m.quoted : null;
  if (source) return addPhoto(m, lyneva, source);
  return m.reply(
    `Silakan kirim foto 1.\n\nBisa satu-satu atau langsung 3 foto sekaligus.\nBatal: ${prefix + command} batal`,
  );
};

handler.before = async (m, { lyneva, sock, isCmd }) => {
  if (isCmd || !sessions.has(keyOf(m)) || !imageMime(m)) return false;
  await addPhoto(m, lyneva || sock, m);
  return true;
};

handler.command = ["jj", "jedagjedug"];
handler.help = ["jj (lalu kirim 3 foto)"];

export default handler;
