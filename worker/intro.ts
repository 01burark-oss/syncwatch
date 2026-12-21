// "İntroyu atla" için bölüm parmak izleri (bkz. web/intro.js).
// Tarayıcı bölümün ilk dakikalarının sesinden küçük bir parmak izi (saniyede 10
// adet 32 bitlik sayı, en fazla ~24 KB) çıkarır ve buraya bırakır. Aynı dizinin
// başka bir bölümü açılınca o izler indirilip tarayıcıda karşılaştırılır.
// Ses ya da video sunucuya gelmez; iz geri dönüştürülüp dinlenemez.
// R2 anahtarı: intro/<dizi>/<sezon>x<bölüm>   (dizi: "tv<TMDB kimliği>" ya da "n-<addan-kısa-ad>")

const MAX_PRINT = 64 * 1024;
const SHOW_RE = /^(tv\d{1,10}|n-[a-z0-9-]{1,50})$/;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

function num(v: string | null): number | null {
  if (v === null || !/^\d{1,3}$/.test(v)) return null;
  return Number(v);
}

export async function introApi(req: Request, url: URL, bucket: R2Bucket): Promise<Response> {
  const show = url.searchParams.get("show") || "";
  if (!SHOW_RE.test(show)) return json({ error: "Dizi geçersiz" }, 400);
  const prefix = `intro/${show}/`;

  if (url.searchParams.get("list") && req.method === "GET") {
    const eps: [number, number][] = [];
    const out = await bucket.list({ prefix, limit: 1000 });
    for (const o of out.objects) {
      const m = /^(\d+)x(\d+)$/.exec(o.key.slice(prefix.length));
      if (m) eps.push([Number(m[1]), Number(m[2])]);
    }
    return json({ eps });
  }

  const s = num(url.searchParams.get("s")), e = num(url.searchParams.get("e"));
  if (s === null || e === null) return json({ error: "Bölüm geçersiz" }, 400);
  const key = `${prefix}${s}x${e}`;

  if (req.method === "GET") {
    const obj = await bucket.get(key);
    if (!obj) return json({ error: "Yok" }, 404);
    return new Response(obj.body, { headers: { "content-type": "application/octet-stream", "cache-control": "private, max-age=3600" } });
  }

  if (req.method === "PUT") {
    const len = Number(req.headers.get("content-length") || 0);
    if (len > MAX_PRINT) return json({ error: "Çok büyük" }, 413);
    const buf = await req.arrayBuffer();
    // En az 1 dakikalık iz (600 değer), 4 baytın katı.
    if (buf.byteLength < 2400 || buf.byteLength > MAX_PRINT || buf.byteLength % 4) return json({ error: "İz geçersiz" }, 400);
    await bucket.put(key, buf);
    return json({ ok: true });
  }

  return json({ error: "Desteklenmiyor" }, 405);
}
