# SyncWatch

Uzaktaki iki (ya da daha fazla) kişinin aynı diziyi/filmi senkron izlemesi ve yazışması için hafif bir uygulama.

Video dosyaları **her iki tarafta da yerelde** durur. İnternetten yalnızca "oynat / durdur / şu saniyeye sar" mesajları ve sohbet geçer, bu yüzden zayıf bağlantıda da çalışır.

## Nasıl çalışır

Her şey Cloudflare'de çalışır, ayrı bir sunucu yoktur.

- **Workers:** Arayüz dosyalarını (`web/`) sunar ve isteklere yön verir (`worker/index.ts`).
- **Durable Objects:** Her oda bir Durable Object'tir. Oynatma durumunu (`oynuyor mu, konum, sunucu zamanı`), sohbeti ve odadakileri tutar. Durum kalıcıdır; ertesi gün aynı odaya girince kaldığınız yer hatırlanır.
- **R2:** "Odaya yükle" ile paylaşılan video dosyaları burada durur. Yükleme 5 MB'lık parçalarla, aynı anda 4 koldan yapılır; yarıda kalırsa kalan parçalardan devam eder. İndirme de aynı anda birkaç koldan iner, kesilirse kaldığı yerden sürer. Odaya yeni dosya yüklenince eskisi silinir.
- **Cihazdan cihaza:** Dosya odaya yüklenmemişse, karşı tarafın açtığı dosya doğrudan onun tarayıcısından (WebRTC) indirilebilir. Hız için aktarım 3-4 paralel bağlantıya bölünür. Sunucu yalnızca bağlantı mesajlarını taşır.
- **Torrent kaynağı:** Link kutusuna magnet ya da `.torrent` linki yapıştırılınca link odaya eklenir ve herkes görür; herkes dosyayı aynı kaynaktan kendi cihazına indirir. Android ve Windows uygulamasında indirme uygulamanın içinde yapılır (`mobile/src-tauri/torrent`, librqbit) ve film inerken izlenir: ilk kısım inince video açılır, indirici oynatılan yere öncelik verir, bir taraf takılırsa oda birlikte bekler. Tarayıcılar torrent ağına bağlanamadığı için orada link kullanıcının kendi torrent programında açılır. TMDB kataloğundaki bir filme/diziye tıklayınca film kartında Torrentio'dan bulunan **torrent seçenekleri** de listelenir; seçilen seçenek odaya eklenir. Torrentio yanıtı cihazdan doğrudan alınır, sunucuda süzülür (Worker'ın paylaşımlı IP'si Torrentio'dan sık sık 429 alıyor). Dizilerde sezon ve bölüm, TMDB'deki bölüm adlarıyla açılır listeden seçilir; yalnızca seçilen bölüme ait dosyalar gösterilir ve seçilen dosya indiriciye ipucu olarak verilir. Uygulamada her kaynağın iki eylemi var: **İzle** torrent odaya eklenip inerken oynatır, **İndir** indirme bitince dosyayı cihazın İndirilenler klasörüne kaydeder. Ana ekranda seçince yeni bir oda açılır; oda içinde de aynı iki eylem görünür. Dizide bölüm bitmeye yakınken uygulama sıradaki bölümün hazırlanmasını önerir: kabul edilirse sıradaki bölümün torrent kaynağı ana oynatmayı bozmadan ikinci bir motorla önden indirilir ve bölüm bitince hazır kopya açılır. Uygulama yalnızca seçilen linki indirir; indirme bitince paylaşım durur.
- **Sesli sohbet:** Üstteki mikrofon butonu. WebRTC ile yalnızca ses; Opus mono, en fazla 24 kbps, sessizken veri göndermez (DTX), paket kaybına dayanıklı (FEC). Yankı ve gürültü engelleme açık. Biri konuşurken video sesi otomatik kısılır, konuşanın avatarı yanar.
- **Senkron:** İstemciler sunucu saatiyle aradaki farkı ölçer. Her 0,5 saniyede beklenen konumla karşılaştırır:
  - 1 saniyeden büyük fark: direkt o saniyeye atlar.
  - 0,15 – 1 saniye arası fark: oynatma hızını %5–10 değiştirerek fark edilmeden yakalar.
- **Dosya kontrolü:** İki tarafın dosyasının süresi farklıysa uyarı çıkar.
- **Altyazı:** `.srt`, `.vtt` ya da `.ass`/`.ssa` dosyası yerelden yüklenir. `.ass` altyazılar (anime) renk, konum, yazı tipi ve efektleriyle gerçek haliyle çizilir (JASSUB, libass). MKV'nin içindeki altyazılar (ASS ya da düz SRT) ve ekli yazı tipleri de okunur; videoda Türkçe altyazı varsa kendiliğinden açılır.
- **iPhone:** Safari kullanıcı dokunmadan video başlatmadığı için dosya seçildikten sonra bir kez "Hazırım" butonuna basılır.
- Biri odadan çıkarsa video herkeste durur. Filmi açmamış ikinci bir cihazın çıkması ya da aynı hesabın filmi başka cihazda izlemeyi sürdürmesi durdurmaz.
- **Kısa kopmalar:** Bağlantısı kendiliğinden kopan kişi 15 saniye beklenir. O sürede dönerse film hiç durmaz, sesli sohbet ve kamera da kopmaz. Dönmezse film onun kaldığı yere alınıp durur.
- **Takılma:** Birinin videosu 2,5 saniyeden uzun ilerlemezse film herkeste onun olduğu yerde bekler, toparlanınca birlikte devam eder.
- **İlk başlangıç:** Film henüz oynamadıysa ikiniz de "Hazırım" deyince 3-2-1 kendiliğinden başlar. Basış 3 dakikada eskir; biri "Hazırım" demeden film başlamaz (bekleyen isterse "Hemen başlat" der).
- **Mola:** Film 1 dakikadan uzun durduysa oynat'a basan "hazır mısın" diye sorar; karşı taraf "Hazırım" deyince 3-2-1 ile başlar.
- **Sohbet geçmişi:** Son 200 mesaj odada saklanır; sayfa yenilenince ya da bağlantı kopunca kaybolmaz.
- **İzleme listesi:** Üstteki liste butonu. Sıradakiler elle eklenir, sonuna kadar izlenen film kendiliğinden "İzlediklerimiz"e geçer.
- **Kamera:** Üstteki kamera butonu (isteğe bağlı). Küçük pencere, 320x240, en fazla ~150 kbps; izlemek için kendi kameranı açman gerekmez.
- **Altyazı görünümü:** Altyazı menüsünde boyut ve konum (cihaza özel).

## Yerelde çalıştırma

```sh
npm install
npm run dev        # http://localhost:8787 (Durable Objects ve R2 yerelde taklit edilir)
```

## Cloudflare'de yayına alma (ücretsiz)

1. **R2'yi aç:** Cloudflare panelinde **R2 Object Storage** → **Enable**. Ücretsiz kotaya (10 GB) rağmen kart bilgisi ister; kotayı aşmadıkça ücret çıkmaz.
2. **Kova oluştur:** **Create bucket** → ad: `syncwatch-files`.
3. **Eski dosyalar kendiliğinden silinsin (önerilir):** Kovanın **Settings** → **Object lifecycle rules** → **Add rule** → "7 gün sonra sil".
4. **Repoyu bağla:** **Workers & Pages** → **Create** → **Import a repository** → `syncwatch` reposunu seç. Deploy komutu `npx wrangler deploy` olarak kalabilir. **Deploy**'a bas.
5. Birkaç dakika sonra `https://syncwatch.<hesabın>.workers.dev` adresi çalışır. Sonraki her push otomatik yayına alınır.

### Sesli sohbet ve aktarım için TURN (önerilir)

Telefon interneti gibi bazı ağlar cihazların doğrudan bağlanmasına izin vermez. Bu durumda ses ve cihazdan cihaza aktarım Cloudflare'in TURN sunucusu üzerinden geçer (aylık 1000 GB ücretsiz).

1. Cloudflare panelinde **Realtime** → **TURN Server** → **Create** → bir ad ver. Çıkan **Turn Token ID** ve **API Token**'ı kopyala.
2. **Workers & Pages** → `syncwatch` → **Settings** → **Variables and Secrets** → **Add**:
   - `TURN_KEY_ID` = Turn Token ID (tür: **Secret**)
   - `TURN_KEY_API_TOKEN` = API Token (tür: **Secret**)
3. Kaydet. Ayarlı olup olmadığını `https://<adres>/api/ice` sayfasında `"turn":true` yazısından görebilirsin.

Not: R2 açmak istemezsen `wrangler.jsonc` içindeki `r2_buckets` bölümünü sil; "Odaya yükle" gizlenir, cihazdan cihaza aktarım çalışmaya devam eder.

## Dosya formatı

Tarayıcının kendi oynatıcısının açamadığı videoları uygulama yedek oynatıcılarla açar. HEVC/H.265, AVI, MPEG-TS/M2TS, FLV ve DivX/Xvid libmedia ile (`web/yedek.js`: varsa donanım çözücüsü, yoksa FFmpeg çözücüleri); WMV/ASF, RealMedia (RM/RMVB), MPG/VOB, DV, MXF, WTV, OGM/Theora, ProRes, MJPEG gibi kalanlar FFmpeg'in WASM derlemesiyle (`web/ffoynat.js`) açılır. Tarayıcının çalamadığı sesleri (AC3, DTS, TrueHD, MP2, ALAC, WMA ...) `web/sescoz.js` çözer. Senkron, altyazı ve kontroller aynı çalışır. Yazılımla çözme işlemciyi yorar: eski telefonlarda 4K HEVC ya da 1080p WMV takılabilir. DRM'li (kopya korumalı) dosyalar açılmaz. Videoya doğrudan link verildiğinde yedek, sunucu CORS izni veriyorsa çalışır.

Takılmadan izlemek için en sorunsuz format yine MP4 (H.264 + AAC). Dönüştürmek istersen:

```sh
ffmpeg -i bolum.mkv -c:v libx264 -preset veryfast -crf 22 -c:a aac -b:a 160k -movflags +faststart bolum.mp4
```

MKV'nin içindeki altyazıları çıkarmaya gerek yoktur: uygulama onları dosyadan kendisi okur (Altyazı menüsü > "Videodaki altyazılar"). MP4'e dönüştürürsen altyazı ve yazı tipleri kaybolur; anime için MKV olarak bırakmak daha iyidir.

Video zaten H.264 ise yalnızca kapsayıcıyı değiştirmek çok daha hızlıdır: `ffmpeg -i bolum.mkv -c:v copy -c:a aac bolum.mp4`

Sesi AC3, E-AC3 (Dolby Digital / DDP), DTS ya da TrueHD olan MKV ve MP4'lerde ses uygulamanın kendisi tarafından çözülüp çalınır (`web/sescoz.js`, FFmpeg çözücülerinin WASM derlemesi). Çok kanallı ses (5.1, 7.1) iki kanala indirilir. Çözülemezse uyarı çıkar.

## Mesaj protokolü (WebSocket, JSON)

Bağlantı: `/ws?room=<oda>&cid=<sekme kimliği>`

ICE/TURN: `GET /api/ice`. Dosya uçları: `POST /api/upload/start`, `PUT /api/upload/part`, `POST /api/upload/complete`, `POST /api/upload/abort`, `GET /api/files/<key>` (Range destekli). Bağlantı ölçümü: `POST /api/olcum`, `GET /api/olcum?u=<ad>` (yalnızca kendin ve arkadaşların). Davet cevabı: `POST /api/davet/cevap` `{k}` (giriş istemez; `k` davet bildirimindeki tek kullanımlık anahtar).

| İstemci → sunucu | Açıklama |
|---|---|
| `{type:"play"\|"pause"\|"seek", position, at?}` | Oynatma eylemi. `at`: eylemin anı (sunucu saatiyle, ms); sunucu son 1,5 sn içindeyse konumu o ana yazar |
| `{type:"chat", text, k?}` | Sohbet mesajı. `k`: istemcinin ürettiği kimlik (8-32 küçük harf/rakam); aynı kimlik yeniden gelirse sunucu ikinci kez yazmaz, yalnız gönderene yankılar |
| `{type:"file", file:{name,size,duration,next?}}` | Seçilen dosya bilgisi. `next`: `{name,size}`, birlikte seçilmiş sıradaki bölüm (isteğe bağlı; `presence` içinde de gelir) |
| `{type:"ping", t}` | Saat farkı ölçümü |
| `{type:"signal", to, data}` | WebRTC mesajı (dosya aktarımı; `v-` ile başlayanlar ses, `s-` ile başlayanlar arkada inen sıradaki bölüm) |
| `{type:"voice", on}` | Sesli sohbete katıl / ayrıl |
| `{type:"cam", on}` | Kamerayı aç / kapat (`c-` ile başlayan `signal`ler kamera) |
| `{type:"stall", on, position, buf?, eta?}` | Videom takıldı / toparlandı. `buf`: film inerken izleniyor ve inen kısım sonuna kadar yetmiyor; `eta` tahmini bekleme (sn). Bekleme sürerken aynı mesaj `eta`'yı günceller, sunucu odaya `{type:"holdEta", id, eta}` yollar |
| `{type:"readyAsk"\|"readyOk"}` | Mola sonrası hazır mısın sorusu / cevabı |
| `{type:"readyAsk", first:true, age}` | Film bu odada ilk kez başlayacak ve ben "Hazırım" dedim (`age`: kaç ms önce). Dosyası açık herkes son 3 dakikada deyince sunucu 3-2-1 başlatır; `readyCancel` geri çeker |
| `{type:"listAdd"\|"listDone"\|"listDel"\|"watched", ...}` | İzleme listesi |
| `{type:"intro", name, size, op?, ed?}` | Bu dosyada bulunan intro / bitiş jeneriği (`{start,end}` sn). Sunucu odaya `fromId` ekleyip yayar; aynı ad + boyuttaki dosyayı izleyen herkes kullanır (TV sesi kendisi incelemez) |
| `{type:"react", emoji, t?}` | Emoji tepkisi. `t`: tepkinin filmdeki anı (sn, kendi `video.currentTime`); eski istemciler göndermez. Sunucu odaya `{type:"react", emoji, from, fromId}` yayar ve kişi başı son tepkiyi bellekte tutar (çak için) |
| `{type:"lean", on}` | Omzuna yaslan: köşedeki kendi karakterine basılı tutuyor / bıraktı. Sunucu `fromId`, `from` ekleyip odaya yayar; açık kalırsa 20 sn sonra kendisi `on:false` yayar |

| Sunucu → istemci | Açıklama |
|---|---|
| `{type:"state", playing, position, serverTime, by, text}` | Oda durumu (`text` = eylem) |
| `{type:"chat", from, fromId, text, time, k?}` | Sohbet (`k` gönderenin kimliği, `history` içinde de gelir) |
| `{type:"history", items}` | Bağlanınca: saklanan sohbet mesajları |
| `{type:"list", items}` | İzleme listesi |
| `{type:"ready", ask}` | Hazır mısın sorusunun durumu (`ask.first`: filmin ilk başlangıcı) |
| `{type:"gelecek", items:[{name, at}], yeni?}` | Davet bildiriminde "10 dakikaya" diyenler ve beklenen varışları (sunucu saati, ms). `yeni`: az önce haber veren. Kişi odaya girince listeden düşer |
| `{type:"system", text}` | Katıldı / ayrıldı bildirimi |
| `{type:"presence", members:[{name,file}], first}` | Odadakiler ve dosyaları; `first`: açık dosyaların hiçbiri bu odada henüz oynamadı |
| `{type:"pong", t, serverTime}` | Ping cevabı |
| `{type:"welcome", id, storage, shared, resumed, alone}` | Bağlanınca: kimliğin, depolama açık mı, odadaki dosya; `resumed`: kısa kopmadan sonra aynı kimlikle dönüldü, `alone`: odada başka kimse yok |
| `{type:"shared", shared:{key,name,size,by}}` | Odaya yeni dosya yüklendi |
| `{type:"signal", fromId, from, data}` | WebRTC mesajı |
| `{type:"lean", on, from, fromId}` | Omzuna yaslan durumu (biri karakterine basılı tutuyor) |
| `{type:"cak", emoji, t}` | Çak: iki kişi filmin aynı anına (`t` farkı ≤ 3 sn) 20 sn içinde aynı tepkiyi verdi; yalnız o ikisine gider. Aynı emoji için 30 sn'de bir |

## Yol haritası

- [x] Oda + senkron oynatma + yazılı sohbet
- [x] Sade arayüz (siyah zemin, yeşil vurgu), sürükle-bırak, davet linki
- [x] Cloudflare Workers + Durable Objects + R2
- [x] Dosyayı odaya yükleme / karşıdan indirme (kaldığı yerden devam)
- [x] Sesli sohbet (WebRTC, yalnızca ses, TURN destekli)
- [ ] Gerekirse her formatı oynatan masaüstü istemci (Tauri + mpv)

## Android uygulaması

`mobile/` klasörü, Rust ile yazılmış bir Tauri 2 uygulamasıdır. Uygulama canlı
siteyi (syncwatch.01burark.workers.dev) açar; site güncellenince uygulama da
güncellenmiş olur, yeniden kurmak gerekmez. İnternet yoksa "Tekrar dene" ekranı çıkar.

- `mobile/src-tauri/src/lib.rs`: Rust tarafı. Davet linkleri (`?oda=KOD`) uygulamada açılır.
- `mobile/src-tauri/gen/android/.../MainActivity.kt`: tam ekran video, kenar boşlukları
  ve klavye. Site, tarayıcı kimliğindeki `SyncWatchApp` ekinden uygulamada olduğunu anlar.
- `mobile/**` değişince GitHub Actions APK'yı derler ve `web/indir/syncwatch.apk`
  olarak işler. Android tarayıcısında giriş ekranında "Android uygulamasını indir"
  bağlantısı çıkar.
- APK her zaman `mobile/syncwatch.keystore` ile imzalanır, böylece yeni sürüm eskisinin
  üstüne kurulur. `web/.well-known/assetlinks.json` bu anahtarla eşleşir.
- Simgeyi değiştirmek için `mobile/assets/icon-only.png`'yi güncelleyip `mobile` içinde
  `npx tauri icon assets/icon-only.png` çalıştır.

## Windows uygulaması

Aynı `mobile/` kabuğu Windows için de derlenir: canlı siteyi bir pencerede açar ve
Android'deki torrent indiriciyi kullanır, böylece odaya yapıştırılan torrent linki
bilgisayarda da uygulamanın içinde iner. Tarayıcı sürümünden başka farkı yoktur.

- Windows'a özgü ayarlar (pencere boyutu, kurulum dosyası) `mobile/src-tauri/tauri.windows.conf.json` içindedir.
- `.github/workflows/windows.yml` kurulum dosyasını derler ve `web/indir/syncwatch-kurulum.exe`
  olarak işler. Windows tarayıcısında giriş ekranında "Windows uygulamasını indir" bağlantısı çıkar.
- Kurulum dosyası imzalı değildir; Windows ilk açılışta "Windows kişisel bilgisayarınızı korudu"
  uyarısı gösterir ("Ek bilgi" → "Yine de çalıştır"). Yönetici izni istemez.
- Site, Windows uygulamasında olduğunu `window.__TAURI_INTERNALS__` köprüsünden anlar (`desktopApp`, `web/app.js`).
