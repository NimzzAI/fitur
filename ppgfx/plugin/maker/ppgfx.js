import { renderGfx, resolveColor, isCutout, colorNames } from "../../lib/ppgfx/render.js";

const running = new Set();

async function removeBackground(buffer, mime) {
  if (await isCutout(buffer)) return buffer;
  try {
    const { removeBgScrape } = await import("../../x-system/src/scrape/scrape.js");
    return await removeBgScrape(buffer);
  } catch (err) {
    console.error("[PPGFX removebg]", err?.message || err);
    const { apiPostBuffer } = await import("../../lib/api-client.js");
    const res = await apiPostBuffer("theresav", "/api/tools/removebg", {
      files: [{ field: "image", buffer, mime, filename: "image.jpg" }],
    });
    if (res.buffer) return res.buffer;
    const file = await fetch(res.url);
    if (!file.ok) throw new Error("Hapus background gagal.");
    return Buffer.from(await file.arrayBuffer());
  }
}

const handler = async (m, { lyneva, text, prefix, command, xreact }) => {
  const [word = "", main = "", second = "", size = ""] = String(text || "").split("|").map((v) => v.trim());
  const source = m.quoted || m;
  const mime = (source.msg || source).mimetype || "";
  const usage = `Kirim/reply foto dengan:\n${prefix + command} Melon\n${prefix + command} Melon|biru\n${prefix + command} Melon|#ff0055|putih\n${prefix + command} Melon|pink||80\n\nUrutan: teks|warna gfx|warna teks|ukuran karakter (50-130)\nWarna: ${colorNames().join(", ")}, atau kode hex`;

  if (!/^image\//.test(mime) || !word) return m.reply(usage);
  if (Array.from(word).length > 10) return m.reply("Teks maksimal 10 karakter.");
  const color = resolveColor(main);
  const textColor = resolveColor(second);
  if (color === undefined || textColor === undefined) return m.reply(usage);
  if (running.has(m.sender)) return m.reply("GFX kamu masih diproses.");
  running.add(m.sender);
  try {
    xreact?.();
    await m.reply("Lagi bikin GFX, tunggu sebentar.");
    const photo = await source.download();
    const character = await removeBackground(photo, mime);
    const image = await renderGfx({ text: word, character, color, textColor, size: Number(size) });
    await lyneva.sendMessage(m.chat, { image, caption: `PP GFX: ${word}` }, { quoted: m });
  } catch (err) {
    console.error("[PPGFX]", err);
    await m.reply(`Gagal membuat GFX: ${err?.message || err}`);
  } finally {
    running.delete(m.sender);
  }
};

handler.command = ["ppgfx"];
handler.help = ["ppgfx <teks|warna gfx|warna teks|ukuran> (reply foto)"];

export default handler;
