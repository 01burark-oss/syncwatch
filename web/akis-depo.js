// İnerken izleme için depo işçisi (Worker). İnen dosyayı tarayıcının kendi
// depolamasına (OPFS) yerinde yazar; createWritable'dan farkı, yazılan kısmın
// indirme bitmeden okunabilmesidir. transfer.js içindeki akisSink kullanır.
// İstek: { id, op, ... }  Yanıt: { id, ok, ... } ya da { id, error }
// Yazma isteklerine yanıt gitmez; hata olursa { writeError } gider.
let h = null;
let size = 0;
let bad = false; // yazma hatasından sonra sırada bekleyen parçalar atılır (dosyada boşluk kalmasın)

async function openFile(dirName, name, only) {
  if (h) { try { h.close(); } catch {} h = null; }
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle(dirName, { create: true });
  // Bu klasör yalnızca geçici kopya içinse eskileri sil.
  if (only) {
    for await (const n of dir.keys()) if (n !== name) await dir.removeEntry(n).catch(() => {});
  }
  const fh = await dir.getFileHandle(name, { create: true });
  h = await fh.createSyncAccessHandle();
  size = h.getSize();
  bad = false;
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.op === "write") {
      if (bad) return;
      if (!h) throw new Error("kapalı");
      const buf = m.buf instanceof ArrayBuffer ? new Uint8Array(m.buf) : m.buf;
      let off = 0;
      while (off < buf.byteLength) {
        const n = h.write(buf.subarray(off), { at: size });
        if (!(n > 0)) throw new Error("yazılamadı");
        off += n;
        size += n;
      }
      return;
    }
    if (m.op === "open") {
      await openFile(m.dir, m.name, m.only);
      if (m.max != null && size > m.max) { h.truncate(m.max); size = m.max; }
      postMessage({ id: m.id, ok: true, size });
    } else if (m.op === "read") {
      if (!h) throw new Error("kapalı");
      const len = Math.max(0, Math.min(m.len, size - m.a));
      const out = new Uint8Array(len);
      let got = 0;
      while (got < len) {
        const n = h.read(out.subarray(got), { at: m.a + got });
        if (!(n > 0)) break;
        got += n;
      }
      const buf = got === len ? out.buffer : out.buffer.slice(0, got);
      postMessage({ id: m.id, ok: true, buf }, [buf]);
    } else if (m.op === "flush") {
      if (m.resume) bad = false; // sayfa kaldığı yeri yeniden sordu, oradan devam edecek
      if (h) h.flush();
      postMessage({ id: m.id, ok: true, size });
    } else if (m.op === "close") {
      if (h) { try { h.flush(); } catch {} h.close(); h = null; }
      postMessage({ id: m.id, ok: true, size });
    } else if (m.op === "remove") {
      if (h) { try { h.close(); } catch {} h = null; }
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(m.dir, { create: true });
      await dir.removeEntry(m.name).catch(() => {});
      postMessage({ id: m.id, ok: true });
    }
  } catch (err) {
    const error = { name: (err && err.name) || "Error", message: (err && err.message) || String(err) };
    if (m.op === "write") { bad = true; postMessage({ writeError: error }); }
    else postMessage({ id: m.id, error });
  }
};
