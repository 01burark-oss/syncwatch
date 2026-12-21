Dışarıdan alınmıştır, dokunma (aşağıdaki tek yama dışında).

- `1.4.0/*.js`: @libmedia/avplayer 1.4.0 (`dist/esm`), LGPL-3.0-or-later (`COPYING.LGPLv3`). Kaynak: https://github.com/zhaohappy/libmedia
- `1.4.0/decode/*-simd.wasm`, `resample/`, `stretchpitch/`: aynı deponun 1.4.0 `dist/` klasöründen (FFmpeg çözücüleri, LGPL; soundtouch LGPL). Yalnızca SIMD sürümleri ve video/ses çözücüleri alındı (resim çözücüleri, vvc, dv yok).
- Yama: `1.4.0/97.avplayer.js` AVI çözümleyicisinde FourCC küçük harfle de aranır (`xvid`, `divx`; FFmpeg de böyle yapar). Yükseltirken bu yamayı yeniden uygula (`c>96&&c<123` ara).

Yalnızca `web/yedek.js` tarayıcı bir videoyu açamayınca yükler. Sürüm yükseltirken klasör adını da değiştir (`_headers` bir yıl önbellekler).
