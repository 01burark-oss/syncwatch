FFmpeg 8.0.1'in (https://github.com/FFmpeg/FFmpeg, etiket `n8.0.1`) WebAssembly derlemesi: bütün kapsayıcı okuyucuları ve çözücüler. Lisans LGPL-2.1-or-later (`COPYING.LGPLv2.1`); GPL parçalar (`--enable-gpl`) derlenmedi, FFmpeg kaynağında değişiklik yok.

- `8.0.1-1/ffoku.js`, `ffoku.wasm`: elle değiştirme, `scripts/ffmpeg-wasm/derle.sh` üretir (arayüzü `scripts/ffmpeg-wasm/ffoku.c`; emsdk 4+ gerekir):

```sh
git clone --depth 1 -b n8.0.1 https://github.com/FFmpeg/FFmpeg ffmpeg
source emsdk/emsdk_env.sh
scripts/ffmpeg-wasm/derle.sh ffmpeg /tmp/ffderle web/vendor/ffmpeg/8.0.1-2
```

Yalnızca gerektiğinde `web/ffoynat-isci.js` (Web Worker) yükler. İçerik değişirse klasör adını da değiştir (`_headers` bir yıl önbellekler): `web/ffoynat.js` içindeki `BASE` ve `_headers` birlikte güncellenir. Tek dosya 25 MB'ı geçemez (Cloudflare sınırı).
