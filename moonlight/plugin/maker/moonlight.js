import { renderMoonlight, queueLength } from "../../lib/moonlight/render.js";

const TIMEOUT = 5 * 60 * 1000;
const MARK = "*MOONLIGHT*";
const MAX_WM = 24;
const sessions = new Map();
const rendering = new Set();

const keyOf = (m) => `${m.chat}:${m.sender}`;
const mimeOf = (msg) => (msg?.msg || msg)?.mimetype || "";
const isPhoto = (msg) => Boolean(msg) && /^image\/(jpe?g|png|webp)$/.test(mimeOf(msg)) && !/sticker/i.test(msg.mtype || "");
const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();

function close(key) {
  clearTimeout(sessions.get(key)?.timer);
  sessions.delete(key);
}

function keep(m, key, session) {
  clearTimeout(session.timer);
  session.timer = setTimeout(() => {
    sessions.delete(key);
    m.reply("Sesi moonlight habis waktunya, ulangi dari .moonlight ya.").catch?.(() => {});
  }, TIMEOUT);
  session.timer.unref?.();
  sessions.set(key, session);
}

function prompt(session, note) {
  const lines = [MARK];
  if (note) lines.push(note, "");
  if (!session.wm) lines.push(`Ketik *nama* buat watermark (maksimal ${MAX_WM} karakter).`);
  else lines.push(`Watermark: ${session.wm}`, "", session.photos.length ? "Sekarang kirim *foto ke-2* buat outro." : "Sekarang kirim *foto ke-1*.");
  lines.push("", "Ketik *batal* buat membatalkan.");
  return lines.join("\n");
}

async function advance(m, lyneva, key, session, note) {
  if (session.wm && session.photos.length >= 2) {
    close(key);
    return build(m, lyneva, key, session);
  }
  keep(m, key, session);
  return m.reply(prompt(session, note));
}

function addPhoto(m, lyneva, source, key, session) {
  if (session.photos.length >= 2) return advance(m, lyneva, key, session, "Dua foto udah masuk.");
  const download = source.download();
  download.catch(() => {});
  session.photos.push(download);
  return advance(m, lyneva, key, session, `Foto ${session.photos.length} masuk.`);
}

async function build(m, lyneva, key, session) {
  rendering.add(key);
  let result;
  try {
    const photos = await Promise.all(session.photos);
    if (photos.some((p) => !p?.length)) throw new Error("Foto gagal diunduh");
    const ahead = queueLength();
    const status = await m.reply(`Lagi render video moonlight (durasi 61 detik) dengan wm *${session.wm}*, tunggu ya.${ahead ? ` Antrian di depanmu: ${ahead}.` : ""}`);
    let shown = 0;
    result = await renderMoonlight({ photos, wm: session.wm }, (value) => {
      const percent = Math.floor(value * 4) * 25;
      if (percent <= shown || !status?.key) return;
      shown = percent;
      lyneva.sendMessage(m.chat, { text: `Render moonlight ${percent}%`, edit: status.key }).catch(() => {});
    });
    const file = { url: result.path };
    const caption = `${MARK}\nwm: ${session.wm}`;
    const message =
      result.size > 64 * 1024 * 1024
        ? { document: file, mimetype: "video/mp4", fileName: "moonlight.mp4", caption }
        : { video: file, mimetype: "video/mp4", caption };
    await lyneva.sendMessage(m.chat, message, { quoted: m });
  } catch (err) {
    console.error("[MOONLIGHT]", err);
    await m.reply(`Gagal membuat video moonlight: ${err?.message || err}`);
  } finally {
    result?.cleanup();
    rendering.delete(key);
  }
}

const handler = async (m, { lyneva, text }) => {
  const key = keyOf(m);
  const input = clean(text);
  if (/^(batal|cancel|stop)$/i.test(input)) {
    const had = sessions.has(key);
    close(key);
    return m.reply(had ? "Sesi moonlight dibatalkan." : "Tidak ada sesi yang aktif.");
  }
  if (rendering.has(key)) return m.reply("Video kamu masih dirender.");
  if (Array.from(input).length > MAX_WM) return m.reply(`Watermark maksimal ${MAX_WM} karakter.`);
  close(key);
  const session = { wm: input, photos: [], timer: null };
  const source = [m, m.quoted].find(isPhoto);
  if (source) return addPhoto(m, lyneva, source, key, session);
  return advance(m, lyneva, key, session);
};

handler.before = async (m, { lyneva, isCmd }) => {
  const key = keyOf(m);
  const session = sessions.get(key);
  if (!session || isCmd) return false;
  const text = clean(m.text || m.body);
  const report = (err) => console.error("[MOONLIGHT]", err);
  if (/^(batal|cancel)$/i.test(text)) {
    close(key);
    await m.reply("Sesi moonlight dibatalkan.");
    return true;
  }
  if (isPhoto(m)) {
    addPhoto(m, lyneva, m, key, session).catch(report);
    return true;
  }
  if (session.wm || mimeOf(m) || !text || text.startsWith(MARK)) return false;
  if (Array.from(text).length > MAX_WM) {
    advance(m, lyneva, key, session, `Kepanjangan, maksimal ${MAX_WM} karakter.`).catch(report);
    return true;
  }
  session.wm = text;
  advance(m, lyneva, key, session).catch(report);
  return true;
};

handler.command = ["moonlight"];
handler.help = ["moonlight <watermark>"];

export default handler;
