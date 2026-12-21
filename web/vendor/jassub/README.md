Dışarıdan alınmıştır, dokunma.

- JASSUB 2.5.38 (https://github.com/ThaUnknown/jassub), npm paketinden.
  - `jassub.js` ve `worker.js`: `dist/jassub.js` ile `dist/worker/worker.js`, bağımlılıklarıyla (abslink, rvfc-polyfill, lfa-ponyfill, throughput) esbuild ile tek dosyaya paketlendi (`--bundle --format=esm --minify`).
  - `jassub-worker*.js`, `jassub-worker*.wasm`: `dist/wasm/` içinden olduğu gibi (libass, FreeType, HarfBuzz, FriBiDi vb. WASM derlemesi).
  - `default.woff2`: Liberation Sans (varsayılan yazı tipi).
- Lisans: JASSUB MIT (`LICENSE`); içindeki libass ISC, FreeType FTL/GPL-2.0, HarfBuzz MIT, FriBiDi LGPL-2.1 ve diğerleri (paketin `license` alanı: LGPL-2.1-or-later AND (FTL OR GPL-2.0-or-later) AND MIT AND MIT-Modern-Variant AND ISC AND NTP AND Zlib AND BSL-1.0). Liberation Sans: SIL OFL 1.1.

Yalnızca `web/assub.js` gerektiğinde yükler. Güncellerken dosya yollarını `assub.js` içindeki `assShow` seçeneklerinde de denetle.
