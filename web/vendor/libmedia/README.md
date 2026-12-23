Dışarıdan alınmıştır, dokunma (aşağıdaki iki yama dışında).

- `1.4.0-2/*.js`: @libmedia/avplayer 1.4.0 (`dist/esm`), LGPL-3.0-or-later (`COPYING.LGPLv3`). Kaynak: https://github.com/zhaohappy/libmedia
- `1.4.0-2/decode/*-simd.wasm`, `resample/`, `stretchpitch/`: aynı deponun 1.4.0 `dist/` klasöründen (FFmpeg çözücüleri, LGPL; soundtouch LGPL). Yalnızca SIMD sürümleri ve video/ses çözücüleri alındı (resim çözücüleri, vvc, dv yok).
- Yama: `1.4.0-2/97.avplayer.js` AVI çözümleyicisinde FourCC küçük harfle de aranır (`xvid`, `divx`; FFmpeg de böyle yapar). Yükseltirken bu yamayı yeniden uygula (`c>96&&c<123` ara).
- Yama: `1.4.0-2/502.avplayer.js` (MPEG-TS) içindeki `seekInBytes` (modül 34696) yeniden yazıldı. Asıl kod hedefin 10 sn öncesinden ileri okurken anahtar kare bulamazsa (anahtar kare aralığı ~10 sn olan dosyalar) anahtar olmayan bir paketten başlıyordu: görüntü bir sonraki anahtar kareye kadar donuyor, sarma ileri kayıyor, sona yakın dosya sonuna düşüp "bitti" sayılıyordu. Yamalı hali 10 sn geriden yeniden arar (en çok 6 kez) ve sarmadan sonraki ilk paketin anahtar işaretine güvenmez. Yükseltirken `python3 scripts/libmedia-sarma-yamasi.py <dosyalar>` ile yeniden uygula (içinde `SyncWatch yaması` ara).

Yalnızca `web/yedek.js` tarayıcı bir videoyu açamayınca yükler. Sürüm yükseltirken ya da yeni bir yama yapınca klasör adını da değiştir (`_headers` bir yıl önbellekler; `-2` ikinci yamanın eki), `web/yedek.js` içindeki `LM_BASE`'i ve `_headers`'ı birlikte güncelle.
