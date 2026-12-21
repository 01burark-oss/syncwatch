# AGENTS.md

Bu dosya, depoyu ilk kez açan bir kodlama aracı (Codex, DeepSeek tabanlı araçlar, Cursor, Claude Code vb.) içindir. Kullanıcıya dönük anlatım ve WebSocket mesaj tablosu `README.md` içindedir; önce onu da oku.

## Proje nedir

SyncWatch, uzaktaki iki (ya da birkaç) kişinin aynı filmi senkron izlemesi için hafif bir uygulamadır. Video dosyası her iki tarafta da yerelde durur; ağdan yalnızca oynat / durdur / sar mesajları, sohbet, ses ve kamera geçer. Kullanıcı kitlesi çok küçüktür (bir çift), bu yüzden sadelik ölçeklenmeden önce gelir.

Proje sahibi Türkçe yazar. Arayüz metinleri, kod yorumları, commit ve PR başlıkları Türkçedir; öyle devam et.

## Klasör yapısı

| Yol | İçerik |
|---|---|
| `worker/` | Cloudflare Worker (TypeScript). Tek giriş noktası `worker/index.ts`. |
| `web/` | Tarayıcı istemcisi. Derleme adımı yok; düz HTML, CSS ve JS. Cloudflare bu klasörü olduğu gibi sunar. |
| `mobile/` | Android ve Windows uygulaması (Tauri 2, Rust). Canlı siteyi açan ince bir kabuk. |
| `wrangler.jsonc` | Cloudflare ayarı: Durable Objects, R2, Workers AI bağlamaları. |
| `worker-configuration.d.ts` | `wrangler types` çıktısı. Elle düzenleme. |
| `.github/workflows/android.yml` | APK derlemesi. |
| `.github/workflows/windows.yml` | Windows kurulum dosyası derlemesi. |

### worker/

- `index.ts`: HTTP yönlendirme (`/api/...`, `/ws`), R2 yükleme/indirme uçları, `Env` tipi ve her odanın durumunu tutan `Room` Durable Object'i (oynatma, sohbet, odadakiler, izleme listesi, sinyal mesajları).
- `auth.ts`: `Accounts` Durable Object'i (tek nesne): hesaplar, oturumlar, çerez. Şifremi unuttum, tek kullanımlık kurtarma koduyla çalışır (e-posta yok): `/api/auth/reset` ve `/api/auth/recovery`.
- `friends.ts`: arkadaşlık, oda daveti, kim hangi odada. Veri `Accounts` içinde durur.
- `push.ts`: Web Push (saf WebCrypto, VAPID). `fcm.ts`: Android uygulamasına Firebase üzerinden bildirim.
- `tmdb.ts`: film kataloğu, profil listeleri, öneriler. `ai.ts`: "Ne izlesek?" (Workers AI, sonuçlar TMDB ile doğrulanır).
- `omdb.ts`: IMDb / Rotten Tomatoes / Metacritic puanları (OMDb, `OMDB_API_KEY`). Ücretsiz anahtar günde ~1000 sorgu verir; her yapımın puanı R2'de `omdb/<movie|tv>-<TMDB kimliği>.json` olarak 2-14 gün saklanır (workers.dev'de `caches.default` çalışmaz), hak dolunca bir saat sorulmaz (`omdb/_limit`). `/api/tmdb/info` yanıtına `scores: {imdb, votes, rt, mc}`, öneri listelerine (`/api/tmdb/recs`, `/api/ai/recs`) yapım başına `imdb` ekler. Önerilerde yeterince oy almış (≥1000) ve IMDb puanı düşük olanlar (öneri 6, yapay zekâ 5,5 altı) atılır, sıralamada TMDB puanı yerine IMDb puanı kullanılır. İstemcide `catalog.js` `renderScores` (film kartındaki haplar) ve afişin köşesindeki `.imdbBadge`. Anahtar yoksa hiçbiri görünmez.
- `anilist.ts`: anime bilgileri (AniList GraphQL, anahtarsız; ticari olmayan kullanım serbest, dakikada 90 istek, zaman zaman 30, aşılınca 429 ve bekleme). TMDB'deki Japon yapımı animasyon (`original_language` ja + tür 16) AniList'te orijinal adıyla (bulunmazsa TMDB adıyla), yıl ve biçim süzgeciyle aranır; takma adlarla 10 arama tek istekte gider, bir istekte en fazla 30 yeni yapım sorulur. Özet (`ani: {id, s puan 0-100, e bölüm, st durum, n sıradaki bölüm {ep, at}, u}`) R2'de `anilist/<movie|tv>-<TMDB kimliği>.json` (yayındakiler 12 saat, bitenler 14 gün), film kartı için sezon zinciri (SEQUEL bağları) `anilist/full-…`'da saklanır. Anime sekmesinin sıralarına ve `lang=ja` kategori sayfalarına `ani` eklenir; Anime sekmesinin başındaki "Bu sezon yayında" sırası AniList'in sezon listesinden TMDB aramasıyla kurulur (`anilist/_season-<yıl>-<sezon>.json`, 12 saat). `/api/tmdb/info` animede `anime: {…, studio, seasons: [...]}` verir. 429 gelince birkaç dakika sorulmaz, puanlar yalnızca görünmez. Yerel testte `ANILIST_BASE` sahte sunucuya yönlendirir.
- `fanart.ts`: başlık logoları ve geniş arka plan görselleri için asıl kaynak fanart.tv (`FANART_API_KEY`, v3 API). Filmler TMDB kimliğiyle, diziler TheTVDB kimliğiyle (TMDB `external_ids`) sorulur; logo dili tr > en > dilsiz, arka planda dilsiz önce, en çok beğenilen seçilir. Yalnızca `https://assets.fanart.tv/fanart/...` tam adresleri kabul edilir. Sonuç R2'de `fanart/<movie|tv>-<kimlik>.json` (bulunduysa 7, bulunmadıysa 3 gün); anahtar geçersiz ya da hak dolmuşsa bir saat sorulmaz. `/api/tmdb/art` (açılış ekranı) ve `/api/tmdb/hero` (ana sayfa tanıtımı) önce bunu, yoksa TMDB görselini verir; fanart.tv'den gelen değer tam adres, TMDB'den gelen yalnızca yoldur (istemcide `acSrc`, `heroSrc`). Anahtar yoksa her şey TMDB'den gelir. Ayarlar'daki atıf yazısı kalmalı.
- `trakt.ts`: önerilere Trakt (`TRAKT_CLIENT_ID`, yalnızca okuma, kimse Trakt hesabıyla girmez; başlıklar `trakt-api-version: 2`, `trakt-api-key`, `user-agent`). `/api/tmdb/recs` kişi başına sırayla en fazla 6 beğeniden Trakt "related" listesini (IMDb kimliğiyle) TMDB önerileriyle aynı ağırlıkta katar; iki kaynakta da çıkan öne geçer, yalnızca Trakt'ta çıkanların afişi TMDB'den tamamlanır (istek başına en fazla 14). Beğeni yokken ve dolguda Trakt'ın o an çok izlenenleri TMDB'nin haftalık listesiyle sırayla karışır (en fazla 12 tamamlama). "Ne izlesek?" (`ai.ts` `fanPicks`) en yeni 4 beğeninin Trakt benzerlerinden 24 adı modele ipucu olarak verir. R2: `trakt/rel-<movie|tv>-<TMDB kimliği>.json` (3 gün), `trakt/trend.json` (6 saat); 429'da `Retry-After` kadar, 401/403'te bir saat sorulmaz (`trakt/_limit`). Anahtar yoksa hiçbiri çalışmaz, öneriler yalnızca TMDB'den gelir. Yerel testte `TRAKT_BASE` sahte sunucuya yönlendirir. Ayarlar'daki atıf yazısı kalmalı.
- `tvmaze.ts`: dizilerin yeni bölüm tarihleri ve "yeni bölüm çıktı" bildirimi. TVmaze'in herkese açık API'si anahtarsızdır (sınır IP başına 10 sn'de 20 istek, veriler CC BY-SA: film kartındaki "TVmaze" atfı kalmalı). TMDB dizisi TheTVDB, yoksa IMDb kimliğiyle TVmaze'e bağlanır; sonuç R2'de `tvmaze/<TMDB kimliği>.json` (en çok 6 saat, sıradaki bölüm yayınlanınca hemen yenilenir). `/api/tv/air?ids=` ve `/api/follow` (takip listesi `Accounts` içinde `fol:<kimlik>`; bölüm izlenince dizi kendiliğinden takibe girer, kartta bırakılırsa `off` olur ve yeniden eklenmez). `wrangler.jsonc` içindeki saatlik `triggers.crons` görevi (`index.ts` `scheduled`) takip edilen dizilere bakar; son 2 günde yayınlanmış ve henüz bildirilmemiş bölüm (`airn:<dizi>`) için takip edenlere bildirim gider (`/?dizi=<kimlik>` kartı açar) ve "İzlemeye devam et"e o bölüm eklenir. Yerel testte `TVMAZE_BASE` sahte sunucuya yönlendirir, görev `--test-scheduled` ve `/__scheduled` ile tetiklenir.
- `intro.ts`: "İntroyu atla" için bölüm ses parmak izleri (`/api/intro`, R2 `intro/<dizi>/<sezon>x<bölüm>`; dizi `tv<TMDB kimliği>` ya da dosya adından `n-<ad>`). Yalnızca küçük iz saklanır, ses değil.
- `aniskip.ts`: animelerde intro ve bitiş jeneriği zamanları (`/api/aniskip`), AniSkip'in anahtarsız API'sinden. AniSkip MyAnimeList kimliğiyle çalışır: TMDB dizi + sezon + bölüm `anime-map.json` ile MAL kaydına ve o kayıttaki bölüme çevrilir (Fribb/anime-lists'ten `node scripts/anime-map.mjs` üretir; yeni sezonlar için ara sıra yeniden üret, elle düzenleme). Katalogla eşleşmeyen "[Grup] Ad - 05" adlı dosyalarda ad AniList'te aranır (yalnızca romaji/İngilizce adı birebir tutan kayıt). AniSkip'e videonun süresi (`episodeLength`) gönderilir; farklı sürümlerin zamanları farklıdır. Yanıtlar R2'de `aniskip/` altında (bulunan 14 gün, bulunmayan 1 gün).
- `subfind.ts`, `subta.ts`, `subadb.ts`, `subextra.ts`: "Altyazı bul" (OpenSubtitles eklentisi, turkcealtyazi.org, AltyazıDB Stremio eklentisi; anahtar eklenmişse SubDL ve SubSource).

### web/

`index.html` tüm ekranları içerir ve betikleri sırayla, modül olmadan yükler; hepsi aynı genel kapsamı paylaşır. Sıra önemlidir: `app.js` önce gelir ve `$`, `video`, `send`, `ws` gibi ortak şeyleri tanımlar.

- `app.js`: giriş, oda, senkron mantığı, sohbet.
- `transfer.js`: R2'ye yükleme/indirme ve cihazdan cihaza (WebRTC) aktarım.
- `voice.js`, `cam.js`: sesli sohbet ve kamera. `web/vendor/rnnoise/`: gürültü engelleme (dışarıdan alınmış, dokunma).
- `player.js`, `subs.js`: oynatıcı düğmeleri, altyazı. Otomatik Türkçe altyazı `subs.js` sonundadır: video açılınca arama yapılır, odaya `subAuto` (film: `tt…` ya da `tt…:sezon:bölüm`) sorulur; sunucu bu filmin altyazısı yoksa ve başkası aramıyorsa yalnızca soran kişiye `ok: true` döner. O kişi altyazıyı `film` alanıyla paylaşır ve ses dinleyerek eşitler. Elle eklenmiş (filmi bilinmeyen) altyazıya dokunulmaz. Aç/kapa menüde, tercih `sw-sub-auto`. Otomatik eşitleme ses izini `mediabunny` ile çalmadan okur (dosyada filmin 6 yerinden, akışta baştaki 15 dakikadan 75'er sn). Önce cihazda, yapay zekâsız eşitlenir (`subvad.js`, ffsubsync yöntemi): `subvad-isci.js` işçileri RNNoise'un konuşma olasılığıyla 10 ms'lik konuşma izini çıkarır (`web/vendor/rnnoise/*.wasm` doğrudan yüklenir, dosyalara dokunulmaz), bu iz altyazı iziyle FFT ile çapraz ilişkilendirilir, bütün parçaların skoru toplanır ve kare hızı ölçekleri (25 / 23,976 vb.) denenir. Tepe yeterince belirgin değilse (`vadConfident`) parçaların ilk 40 sn'si Whisper'a gönderilir (eski yol, `solveSync`). Ölçek değişirse altyazı ölçeklenip `quiet` ile yeniden paylaşılır. Ses izi okunamazsa eski gerçek zamanlı dinleme yoluna döner (orada da önce cihazda denenir).
- `assub.js`, `mkvsub.js`: `.ass`/`.ssa` altyazıların gerçek haliyle çizimi ve MKV'nin içindeki altyazılar. `assub.js`, `web/vendor/jassub/` (JASSUB 2.5.38, libass'ın WASM derlemesi, dokunma) kitaplığını yalnızca ASS altyazı açılınca yükler, videonun üstüne bir tuval (`.assLayer`) koyar; açıkken `html.assOn` düz yazı katmanını (`#subLayer`) görünmez yapar ama içini doldurmaya devam eder (küçük pencere onu okur). Kaydırma `timeOffset` ile uygulanır. `mkvsub.js` MKV'yi kendisi okur (EBML): `mkvProbe` izleri, ekli yazı tiplerini ve dizini bulur; `mkvScan` kümeleri okuyup seçilen izin satırlarını verir (cihazdaki dosyada baştan sona hızla, inerken izlenen akışta oynatılan yerin en fazla ~75 sn ilerisine kadar, ileri sarılınca dizinle atlar). Odaya giden `subtitle` mesajında `.ass` metni `assz` (gzip + base64) olarak, videonun içindeki iz ise yalnızca `embed: {n, kind, lang, name}` olarak gider; herkes kendi videosundan okur. Videoda Türkçe altyazı izi varsa otomatik altyazı internetten aramaz, onu açar.
- `ambi.js`, `ambi.css`: ambiyans ışığı. Video küçük bir tuvale (32×18) saniyede birkaç kez çizilir, CSS ile bulanıklaştırılıp çerçevedeki siyah bantlara (`#ambiIn`) ve bilgisayarda tam ekran değilken oynatıcının çevresine (`#ambiOut`) yansıtılır. Bant yoksa çizmez. Aç/kapa oynatıcıdaki Görüntü menüsündedir (`#cSet`, `#setMenu`), tercih `sw-ambi` anahtarında. Yalnızca `.ambiIn`'in büyütmesini değiştirirsen `ambi.js` içindeki `SCALE`'i de değiştir.
- `list.js`, `catalog.js`, `home.js`, `ai.js`: izleme listesi, katalog, ana sayfa (Tümü / Filmler / Diziler / Belgeseller / Animasyon / Anime ve kategoriler, `/api/tmdb/discover`); Filmler ve Diziler sonsuz kayar (`homeEndless`: aşağı inince kalan kategoriler üçer sıra, sonra `genre=0` ile "Tüm filmler/diziler" ızgarası sayfa sayfa, en fazla 99 sayfa), yapay zekâ önerisi. Katalog okumaları `catGet` ile birkaç dakika bellekte tutulur (aynı istek aynı anda iki kez gitmez, sekme/sıralama değişince beklemeden çizilir); profil değişince öneriler `catForget("/api/tmdb/recs")` ile silinir. Yüklenirken "Yükleniyor…" yazısı yerine `catSkelTiles` / `catSkelGrid` afiş iskeleti kullanılır.
- `anime.js`, `anime.css`: film kartındaki AniList bölümü (`#filmAnime`: yeni bölüm günü/saati, sezonlar, stüdyo, AniList bağlantısı; `renderAnime`). Afiş köşesindeki AniList puanı (`.imdbBadge.aniBadge`, IMDb yoksa) ve afiş altındaki "7. bölüm Cuma" yazısı `catalog.js` içindeki `filmTile` / `tmLine`'dadır.
- `hero.js`, `hero.css`: ana sayfanın üstündeki büyük tanıtım alanı. `/api/tmdb/hero[?type=tür]` seçili türün ilk sırasından geniş görseli olan en fazla 6 yapımı arka plan görseli, yazı logosu (önce fanart.tv, yoksa TMDB `images.logos`, tr ya da en), türler ve özetle verir. Görsel sayfanın üstünden tanıtımın altına kadar ekranın iki kenarına uzanır (`.heroArt`, yüksekliği JS ölçer). 9 sn'de bir kendiliğinden döner; fare üstündeyken, kumanda/klavye odağı içindeyken, sekme gizliyken ve `html.calm`'da durur. Telefonda kaydırarak geçilir. `home.js` `loadHome` içinden `heroLoad(kind)` çağırır; kategori sayfasında gizlidir.
- `recover.js`: kurtarma kodu penceresi (kayıttan ve şifre yenilemeden sonra kodu gösterir; Ayarlar > Hesap > "Kurtarma kodu" satırı Profil'deki gizli `#pgRecovery` düğmesine basar). "Şifreni mi unuttun?" formu ve şifreyi göster/gizle düğmesi (`#authEye`) `app.js` içindeki `showAuth`'tadır.
- `endask.js`: film bitince uygulamanın indirdiği kopyanın silinip silinmeyeceğini sorar (kullanıcının kendi seçtiği dosyaya dokunmaz).
- `indirilenler.js`: Ayarlar > "İndirilenler" penceresi (`openDownloads`, özet için `listDownloads`). Cihazdaki indirilmiş videoları (tarayıcı deposu "indirilenler" ve uygulamanın torrent klasörü, `torrent_saved` / `torrent_delete_saved`) boyutlarıyla listeler; kullanıcı tek tek ya da hepsini siler. Hiçbir şey kendiliğinden silinmez.
- `devam.js`: izlemeye devam et. Dosya katalogla eşleşmişse kaldığın yer hesaba yazılır (`/api/continue`, `Accounts` içinde `cont:<kimlik>`; dizide yapım başına tek kayıt). Ana sayfadaki "İzlemeye devam et" sırası, film kartındaki "Kaldığın bölüm", odada "Kaldığın yerden devam et" önerisi ve bölüm bitince sıradaki bölüme geçiş buradadır. Sıradaki bölüm yalnızca eldeki kaynaktan açılır: birlikte seçilmiş dosyalar ya da odadaki torrentin içindeki başka bir dosya (`torrent.js` içinde `startTorrent({ name, pick, onNone })`). Yoksa bölüm yalnızca gösterilir. Kayıt son kaynağı da tutar (`src`: torrent, link ya da dosya adı/boyutu); film kartındaki "Devam et" aynı kaynağı açıp kaldığın yere sarar.
- `bolum.js`, `bolum.css`: film kartında dizinin sıradaki bölüm tarihi, "Takip et" düğmesi ve TVmaze atfı (`#filmAir`); `devam.js` için `airFor(id)` / `airWhen(zaman, saatli)` (devam sırasındaki "Yeni bölüm Cuma 04:00" / "Yeni bölüm çıktı"). Bölüm bitince sıradaki bölüm henüz yayınlanmadıysa sunucu kaydı `up` + `air` (TMDB yayın günü) ile tutar; oynatıcıdaki kart geri saymaz, yalnızca tarihi gösterir. Bildirimden gelen `?dizi=<TMDB kimliği>` adresi kartı açar.
- `intro.js`, `intro.css`: "İntroyu atla". Dizi bölümü oynamaya başlayınca (katalog eşleşmesi ya da dosya adında `S01E02`) ses izinin ilk 10 dakikası (en fazla %40'ı) `mediabunny` ile çalmadan okunur, 5512 Hz'e indirilip saniyede 10 adet 32 bitlik parmak izine çevrilir (33 bantlı enerji farkı) ve sunucuya bırakılır. Aynı dizinin başka bölümlerinin izleri indirilir; iki izde uzun süre (15 sn - 2,5 dk) tutan ortak parça introdur. Intro Skipper'ın yöntemi, kodu alınmadı (GPL). Düğme intro sırasında videonun sağ altında görünür; basınca normal bir sarma olur, oda zaten birlikte sarar. Sonuç tarayıcıda `sw-intro:<dosya>` anahtarında saklanır. Bir dizinin ilk açılan bölümünde düğme çıkmaz (karşılaştıracak iz yoktur). Önce `/api/aniskip` sorulur (katalog eşleşmesi ya da "[Grup] Ad - 05" adı): AniSkip'te intro varsa ses incelenmez, ilk bölümde de çalışır; bitiş jeneriği varsa aynı düğme jenerik sırasında "Jeneriği atla" olur. Önbellek biçimi `{op, ed}` (eskiler `{start, end}`). TV'de düğme görünürken Tamam atlar.
- `buffer.js`: takılmadan izleme eşiği. Film inerken izleniyorsa (torrent ya da odadan indirme) ölçülen ortalama hız, dosya boyutu ve film süresine göre "şimdi başlarsak sonuna kadar yeter mi" hesabını yapar; yetmiyorsa `app.js` içindeki takılma döngüsü odayı bekletir ve tahmini süreyi gösterir.
- `dlstream.js`, `akis-depo.js`: odadaki dosya (buluttan ya da karşı cihazdan) inerken izleme. İnen veri OPFS'e okunabilir biçimde yazılır (`akis-depo.js` işçisi, `transfer.js` içinde `akisSink`; masaüstünde seçilen dosyanın yanında geçici kopya, `teeSink`). Video `/akis/v` adresinden okur; `sw.js` her isteği sayfaya sorar. İndirme bitince oynatma kaldığı yerden asıl dosyaya geçer. Service worker sayfayı yönetmiyorsa ya da video açılamazsa eski yol: bitince açılır.
- `sescoz.js`: tarayıcının çalamadığı AC3 / E-AC3 / DTS / TrueHD sesi kendisi çözer. Video sessiz oynar (tarayıcı o sesi zaten çözemez); ses izi dosyadan ya da akış adresinden ayrıca okunur, `web/vendor/mediabunny/` (MPL-2.0, `@mediabunny/ac3`, `/dts`, `/truehd` eklentileri; içlerinde FFmpeg çözücüsü, dokunma) ile çözülür ve Web Audio ile videonun saatine bağlı çalınır (sarma, durma, hız ayarı, ses düzeyi izlenir). Kitaplık yalnızca böyle bir dosya açılınca, yalnızca gereken çözücü yüklenir. TrueHD 40 örneklik parçalar verir; bunlar `SC_CHUNK` uzunluğunda birleştirilip çalınır. 3, 5, 7, 8 kanallı ses 5.1'e katlanır (`scFold`), yoksa Web Audio orta kanalı (konuşma) atar. Cihazdaki dosyada `app.js` içindeki `watchAudio` çağırır; inerken izlenen akışta (torrent, odadan indirme) birkaç saniye oynayıp hiç ses çözülmediyse kendisi dener, çözemediği bir sesse uyarır.
- `link.js`, `torrent.js`: link ve torrent kaynağı. `friends.js`: arkadaşlar ve bildirim aboneliği.
- `tv.js`, `tv.css`: televizyon (Android TV / Google TV). Yalnızca tarayıcı kimliğinde `SyncWatchTV` varsa (uygulama TV'de ekler) ya da adrese `?tv=1` eklenince açılır (`?tv=0` kapatır); `html.tv` sınıfı koyar. Kumandanın yön tuşlarıyla en yakın öğeye geçer, açık pencere ya da menü varsa gezinme onun içinde kalır. Video açıkken odak boştaysa sağ/sol sarar, yukarı/aşağı kontrolleri açar, Tamam oynatır; oynatma başlayınca sayfa içi tam ekrana geçer. Uygulama Geri tuşunda `window.swTvBack()` çağırır (pencere/menü/tam ekran kapatır, odadan çıkar); `false` dönerse uygulama arka plana geçer. Yeni bir pencere eklersen `role="dialog"` ver ve Esc ile kapanmasını sağla, TV'de Geri tuşu böyle çalışır. Sarma (video modunda sağ/sol, ilerleme çubuğu, ileri/geri sar tuşları) tuşları biriktirir, bırakınca tek bir `currentTime` atar (karşıya tek sarma gider); basılı tutulan yön tuşu ~110 ms'de bir adım atar. Liste yeniden çizilip odaklı öğe silinirse odak aynı afişe ya da aynı sıradaki yere döner (`recover`). Geri: içerikten önce raya, raydan ana sekmeye, ana sekmenin rayından uygulamadan çıkar.
- `tvgiris.js`, `tvgiris.css`: TV'ye telefonla giriş. TV giriş ekranında `/api/auth/tv/start` ile 6 karakterlik kod + gizli anahtar alınır, kod ve QR (`web/vendor/qrcode/`, qrcode-generator, MIT) gösterilir, `/api/auth/tv/poll` ile beklenir. Telefonda QR `/?tvgiris=KOD` açar ya da Ayarlar › Hesap › "TV'ye giriş yap"; `/api/auth/tv/approve` o hesaba yeni oturum açtırır. Bekleyen kodlar `Accounts` nesnesinin belleğinde durur (10 dk).
- `pip.js`, `pip.css`: küçük pencere (resim içinde resim). Oynatıcıya tam ekranın yanına düğme ekler. Tarayıcıda videoyu tarayıcının küçük penceresine alır (oradaki oynat/durdur normal `play`/`pause` olaylarıyla senkrona gider; altyazı, pencere açıkken videonun kendi altyazı izine de yazılır). Android uygulamasında `SyncWatchPip` köprüsüne video durumunu bildirir (`state(active, playing, w, h)`, `enter()`); uygulama `window.swPipMode(on, closed)` ve küçük penceredeki düğme için `window.swPipToggle()` çağırır. `html.pipMode` küçük pencerede videodan başka her şeyi gizler. Televizyonda kapalıdır.
- `settings.js`, `settings.css`: Ayarlar sayfası (`#pgSettings`, Profil'deki "Ayarlar" düğmesi; `showTab("settings")`). Kendi mantığı yoktur: her satır asıl özelliğin düğmesine basar ya da onun işlevini çağırır (ambiyans `#smAmbi`, otomatik altyazı `#smAutoFind`, bas-konuş `#vmPtt`, bildirim `#notifBtn` vb.), böylece odadaki menüler aynı durumu gösterir. Yeni tercih eklerken satırı buraya ekle. Ayarlar'a özgü tercihler: `sw-remain` (kalan süre, süreye dokununca da değişir, `player.js`), `sw-bubbles` (videoda sohbet balonları, `app.js` `popBubble`), `sw-autorot` (yatay videoda ekranı çevir, `app.js`), `sw-calm` (az hareket, `html.calm`, `motion.js`).
- `motion.js`, `motion.css`: hareket katmanı (en son yüklenir). Sekme geçişi, afişlerin sırayla belirmesi, menü/pencerenin açılıp kapanması, alt çubuk göstergesi, düğme basma hissi, sohbet mesajı girişi. Ayrıca `toast()`'u sarar: oda kapalıyken (ana sayfa, Ayarlar, pencereler) yazı odanın içindeki `#toast` yerine sayfanın üstünde sabit bir kopyada (`.gToast`) çıkar. Yalnızca transform/opacity; gizli başlangıç sınıfları (`.mxPre`) JS çalışınca eklenir. TV'de hafif, `prefers-reduced-motion` ve `html.calm` ile kapalı.
- `ekran.css`: ekran boyuna göre gezinme yerleşimi (en son yüklenir). Dik telefon ve dik tablette alttaki yüzen çubuk; bilgisayar, yatay tablet (genişlik ≥ 1000 px) ve yan çevrilmiş telefonda (yükseklik ≤ 560 px) aynı çubuk solda dikey durur, "Beraber izle" en üstte. TV'ye dokunmaz (`html:not(.tv)`); TV'nin rayı `tv.css` içindedir.
- `room-polish.css`: oda ve oynatıcı ince ayarları (telefon/yatay/masaüstü yerleşimi, araç ipuçları) ve "Davet et" menüsü (`#inviteMenu`: link, oda kodu, arkadaşı çağır; `app.js` + `friends.js` `renderRoomFriends(kutu, boşNot)`). Oynatıcıda `?` kısayol penceresini açar (`player.js`).
- `kaynak.css`: videoyu odaya getirme göstergeleri (indirme kartı, video altındaki mini çubuk `#dlMini`/`#tMini`, yükleme çubuğu `#upProgress`, torrent satırı). Çubuklar genişlikle değil `transform` ile dolar: JS `transfer.js` içindeki `setBar(el, yüzde)` ile yazar, `style.width` kullanma. Hız ve kalan süre `hizOlcer()` ile birkaç saniyenin ortalamasından ölçülür, `fmtKalan` kaba adımlarla yazar (rakam zıplamasın); ilerleme satırı `setStatLine` (solda yüzde/boyut, sağda hız/kalan), mini çubuk yazısı `miniText` (üstte yüzde/kalan, altta not).
- `geri.js`: telefonda Geri (Android uygulaması ve ana ekrana eklenmiş PWA). Sayfa geçmişine tek bir bekçi kaydı (`{swBack:1}`) koyar; uygulama Geri'de WebView geçmişinde geri gidince `popstate` ile sırayla pencere/menü/tam ekranı kapatır, kategori sayfasından ve Ayarlar'dan geri döner, başka sekmeden Ana sayfaya geçer; odada ve ana sayfada ikinci Geri ister ("tekrar geri" yazısı). Ana sayfada bekçi 2 sn geri konmaz, o sürede gelen Geri uygulamayı arka plana alır (`MainActivity.onBackPressed` → `moveTaskToBack`). `history.replaceState` bekçi işaretini korumak için sarılır. Yeni pencere eklersen kapat düğmesine `[data-close]` ya da `aria-label="Kapat"` ver. TV'de devre dışıdır (orada `swTvBack`).
- `sw.js`: service worker. Bilerek önbellekleme yapmaz; bildirim, ana ekrana ekleme ve inerken izlemenin `/akis/` adresi içindir.
- `fonts/`: Poppins (400/500/600/700, latin + latin-ext, woff2, OFL lisansı `fonts/OFL.txt`). Google Fonts kullanılmaz; `@font-face` kuralları `index.html` başında satır içidir ve en çok kullanılan üç dosya önden istenir (`preload`). Başka bir sitenin CSS'i sayfayı ve betikleri bekletmesin diye böyledir.
- `_headers`: Cloudflare'in statik dosya başlıkları. `fonts/*` bir yıl değişmez sayılır (içerik değişirse dosya adını değiştir), simgeler bir gün. JS, CSS ve `index.html` bilerek varsayılanda (her açılışta 304 ile denetlenir): dosya adlarında sürüm yok, uzun önbellek eski ve yeni betikleri karıştırırdı.
- `indir/syncwatch.apk` ve `indir/syncwatch-kurulum.exe`: CI'ın işlediği Android APK'sı ve Windows kurulum dosyası. Yanlarındaki `indir/android.json` ve `indir/windows.json` o derlemenin numarasıdır (`{"build":N}`), `indir/notlar.json` sürüm notlarıdır. Elle değiştirme.
- `notlar.js`: sürüm notları. `indir/notlar.json`'ı okur (CI üretir: `scripts/surum-notlari.mjs` git geçmişinden her PR başlığını bir not yapar, `android`/`windows` o notu ilk içeren derleme, `app` mobil kabuğa dokunanlar). Ayarlar > Uygulama > "Neler yeni" penceresi (`openReleaseNotes`, görülmemişler `sw-notlar-gordum`) ve güncelleme kartındaki "Bu sürümde" listesi (`rnForUpdate`). Notlar PR başlığından gelir: başlığı kullanıcının anlayacağı kısa Türkçe yaz. `notlar.json`'ı elle değiştirme; `Sürüm notları` iş akışı main'e her girişte, APK/Windows iş akışları derleme commit'inde yeniden üretir.
- `guncelle.js`: uygulama içi güncelleme kartı. Uygulamanın derleme numarasını (Android: `SyncWatchUpdate.build()`, Windows: `app_build` komutu; ikisi de yoksa eski sürüm, 0) yukarıdaki json ile karşılaştırır. "Güncelle": Android'de `UpdateBridge.kt` APK'yı indirip kurulum ekranını açar; Windows'ta sayfa kurulum dosyasını indirip `update_begin/update_write/update_run` ile uygulamaya verir, kurulum `/UPDATE /P /R` ile sessiz çalışıp uygulamayı yeniden açar. CI derleme numarasını `SYNCWATCH_BUILD` ile gömer.

### mobile/

- `www/index.html`: ağı denetler, sonra canlı siteyi yükler. Bu yüzden web değişiklikleri uygulamaya yeniden kurulum olmadan ulaşır.
- `src-tauri/src/lib.rs`: Rust tarafı, davet linkleri (`?oda=KOD`).
- `src-tauri/torrent/`: gömülü torrent indirici (librqbit), kendi testleriyle. İnerken izleme için `stream_read` verir; `src/lib.rs` bunu `swstream` özel protokolüyle sayfaya sunar (Android ve Windows'ta `http://swstream.localhost/v`, Range ile en fazla 1 MB'lık parçalar; `/ping` desteği bildirir). `web/torrent.js` desteği `/ping` ile yoklar; yoksa (eski uygulama) ya da video açılamazsa indirme bitince OPFS'e kopyalayan eski yola döner.
- Torrent hızı (`src-tauri/torrent/src/lib.rs`, `session()`): gelen bağlantılar TCP + uTP ile dinlenir (UPnP ile port açma denenir), her torrente herkese açık UDP izleyiciler eklenir (`PUBLIC_TRACKERS`), DHT düğümleri klasördeki `.dht.json`'a yazılır, eş sınırı 80, bağlanma zaman aşımı 5 sn. Ev modemini korumak için (NAT tablosu dolunca evdeki bütün internet kilitlenir) bağlantı denemeleri sınırlı: aynı anda en çok 24 yarı açık deneme, saniyede 5 yeni deneme (başta 20), DHT saniyede 25 sorgu (`MAX_HALF_OPEN`, `CONNECTS_PER_SEC`, `CONNECT_BURST`, `DHT_QUERIES_PER_SECOND`; sınır librqbit yamasında, `vendor/README.md`). Bunları yükseltme; `tests/gentle.rs` denetler. HTTPS izleyiciler yalnızca Windows'ta çalışır (`rust-tls`); Android TLS'siz derlenir. Testte (DHT kapalı) izleyici eklenmez, UPnP denenmez.
- Önbellekle izleme (`src-tauri/torrent/src/cache.rs`): az yerli cihazda film diske tam yazılmaz; parçalar en çok ~500 MB'lık tek bir önbellek dosyasında (`syncwatch-onbellek.bin`, torrentin klasöründe) tutulur. Oynatılan yerin biraz gerisi, ilerisi ve dosyanın başı/sonu durur; geride kalanlar unutulur, geri sarılınca yeniden iner. TV'de web `torrent_start`'a `cache` verir; diğer cihazlarda uygulama boş alan filme yetmezse kendisi açar. Bunun için librqbit `src-tauri/vendor/librqbit` altında küçük bir yamayla tutulur (`[patch.crates-io]`, ayrıntı `vendor/README.md`); librqbit sürümünü yükseltirken yamayı yeniden uygula. Önbellek durdurunca silinir, dosya hiç "bitti" olmaz.
- İleri sarma (`stream_read_as`): filmin ortasından yapılan her oynatıcı okuması kendini duyurur; 2 MB'tan uzakta hâlâ ilk baytını bekleyen eski okuma hemen 503 ile bırakılır (öncelik bölünmesin, Android'de sıradaki istek beklemesin). Dosyanın baş 4 MB'ı ve son kısmı (dizin okumaları) bundan muaf. Yan okumalar `aux=1` ile zaten muaf. Oynatıcıda `#vLoad` yükleniyor göstergesi (player.js) 0,45 sn'den uzun beklemelerde çıkar.
- `src-tauri/gen/android/app/src/main/java/dev/syncwatch/app/`: Kotlin tarafı. `gen/` adına rağmen bu dosyalar elle yazılmıştır ve depoya işlenir: `MainActivity.kt`, `SaveBridge.kt`, `BackgroundBridge.kt`, `TransferService.kt`, `PushBridge.kt`, `PushService.kt`, `ScreenBridge.kt`, `PipBridge.kt`, `UpdateBridge.kt`. Küçük pencere `MainActivity.kt` içindedir (manifestte `supportsPictureInPicture`; Android 12+ `setAutoEnterEnabled`, daha eskide `onUserLeaveHint`).
- Televizyon: aynı APK Android TV / Google TV'ye kurulur (`LEANBACK_LAUNCHER`, `android:banner` = `res/drawable-xhdpi/tv_banner.png`, dokunmatik ekran zorunlu değil). `MainActivity.kt` TV'de tarayıcı kimliğine `SyncWatchTV` ekler ve Geri tuşunu `swTvBack()`'e sorar.
- `src-tauri/tauri.windows.conf.json`: yalnızca Windows derlemesine eklenen ayarlar (pencere boyutu, NSIS kurulum dosyası). Windows uygulaması aynı Rust kodudur; Kotlin köprüleri orada yoktur, yalnızca torrent komutları vardır. Web, Windows uygulamasında olduğunu `desktopApp` (`web/app.js`, `window.__TAURI_INTERNALS__` var ve `SyncWatchApp` eki yok) ile anlar. Masaüstünde ikinci kopya açılmaz (`tauri-plugin-single-instance`).
- Web, uygulamada olduğunu tarayıcı kimliğindeki `SyncWatchApp` ekinden anlar ve `SyncWatchNative`, `SyncWatchBg`, `SyncWatchPush`, `SyncWatchScreen`, `SyncWatchPip` JS köprülerini kullanır. Bir köprüyü değiştirirsen hem Kotlin hem `web/` tarafını birlikte güncelle ve eski APK'ların yeni siteyle çalışmaya devam ettiğinden emin ol.

## Yerelde çalıştırma

```sh
npm install
npm run dev      # wrangler dev, http://localhost:8787
```

Durable Objects ve R2 yerelde taklit edilir. Workers AI bağlaması uzaktan çalışır ve Cloudflare girişi ister. Giriş yoksa (CI, bulut kapsayıcı) `wrangler.jsonc` dosyasını `"ai"` bloğu olmadan `wrangler.local.jsonc` adıyla kopyala, depoya işleme ve şunu çalıştır:

```sh
npx wrangler dev -c wrangler.local.jsonc --port 8787 --ip 127.0.0.1
```

Yerel gizli değerler `.dev.vars` dosyasına yazılır (git'e girmez). TMDB'yi sahte bir sunucuya yönlendirmek için `TMDB_BASE` değişkeni vardır.

## Denetim ve test

Otomatik bir test paketi yoktur. Bir değişiklikten sonra şunları çalıştır:

```sh
npm run check                     # tsc --noEmit, yalnızca worker/ için
npx wrangler deploy --dry-run     # paketin derlendiğini gösterir, yayınlamaz
cd mobile/src-tauri && cargo test -p syncwatch-torrent   # yalnızca torrent indiriciye dokunduysan
```

`web/` için tip denetimi ya da lint yoktur; değişikliği tarayıcıda dene. Oda davranışı iki kişiyle anlam kazandığından iki ayrı tarayıcı oturumu aç (Playwright ile iki bağlam iyi çalışır):

- Test videosu olarak VP8/Opus `.webm` kullan; başsız Chromium H.264 oynatmayabilir.
- Başsız Chromium'da `showSaveFilePicker` sonsuza dek bekler; indirme testinde `window.showSaveFilePicker = undefined` yap.
- Ses ve kamera için `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` bayraklarını kullan.
- Başsız Chromium Web Push'a abone olamaz; bildirim teslimi yalnızca gerçek cihazda görülür.
- Gerçek yapay zekâ çıktısı ve gerçek TMDB yanıtı yerelde giriş/anahtar olmadan denenemez; canlıda denetlenir.

Android APK yerelde ancak Android SDK ve NDK kuruluysa derlenir (`cd mobile && npm ci && npx tauri android build --apk`). Aksi halde CI'a bırak.

## Yayın akışı

- **Site:** Cloudflare, GitHub deposuna bağlıdır. `main` dalına giren her commit bir iki dakika içinde `syncwatch.01burark.workers.dev` adresinde yayına girer. Ayrı bir hazırlık ortamı yoktur; `main` canlıdır.
- **Çalışma biçimi:** Değişikliği bir dalda yap, PR aç, denetimler geçince `main`'e birleştir. PR'lar tek commit olarak (squash) birleştirilir, başlık Türkçe ve kısa olur.
- **"Workers Builds" denetimi** `main` dışındaki her dalda başarısız görünür (önizleme derlemesi). Bu, değişikliğin bozuk olduğunu göstermez; yerine `npx wrangler deploy --dry-run` sonucuna bak.
- **APK:** `mobile/**` ya da iş akışı dosyası değişince GitHub Actions (`Android APK`) torrent testini çalıştırır, APK'yı derler ve `main` üzerinde `web/indir/syncwatch.apk` dosyasını "Android APK güncellendi (derleme N)" commit'iyle işler. Mobil bir değişiklikten sonra bu commit'in gerçekten `main`'e düştüğünü denetle. Derleme bazen Maven 429 hatasıyla düşer; bir kez yeniden çalıştırmak yeter.
- **Windows:** `mobile/**` (Android'e özgü `gen/android` dışında) ya da `windows.yml` değişince GitHub Actions (`Windows uygulaması`) kurulum dosyasını derler ve `main` üzerinde `web/indir/syncwatch-kurulum.exe` dosyasını "Windows uygulaması güncellendi (derleme N)" commit'iyle işler. Dosya imzasızdır (SmartScreen uyarısı beklenir).
- Bu bot commit'i yüzünden `main` sen çalışırken ilerleyebilir; PR açmadan önce `git fetch origin main` yap.
- Yeni bir Durable Object sınıfı eklersen `wrangler.jsonc` içindeki `migrations` listesine yeni bir etiket ekle; eski etiketleri değiştirme.

## Gizli değerler

Depoya anahtar, parola ya da belirteç yazma; sohbet çıktısına da dökme. Hepsi Cloudflare panelinde durur: **Workers & Pages → syncwatch → Settings → Variables and Secrets**. `wrangler.jsonc` içindeki `keep_vars: true` bunların yayında silinmesini önler.

| Ad | Ne için | Yoksa |
|---|---|---|
| `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` | Cloudflare TURN (ses, kamera, cihazdan cihaza aktarım) | Yalnızca doğrudan bağlantı denenir |
| `TMDB_API_KEY` | Film kataloğu ve öneriler | Katalog uçları hata döner |
| `OMDB_API_KEY` | IMDb, Rotten Tomatoes, Metacritic puanları (omdbapi.com, ücretsiz) | Yalnızca TMDB puanı görünür |
| `TRAKT_CLIENT_ID` | Önerilerde Trakt "bunu sevenler" ve çok izlenenler (trakt.tv API uygulaması, yalnızca Client ID) | Öneriler yalnızca TMDB'den gelir |
| `FANART_API_KEY` | Başlık logoları ve geniş görseller (fanart.tv, ücretsiz proje anahtarı) | Görseller yalnızca TMDB'den gelir |
| `SUBDL_API_KEY` | SubDL altyazı kaynağı (subdl.com hesabı, ücretsiz) | Bu kaynak atlanır |
| `SUBSOURCE_API_KEY` | SubSource altyazı kaynağı (subsource.net hesabı, ücretsiz) | Bu kaynak atlanır |
| `FCM_SERVICE_ACCOUNT` | Android uygulamasına bildirim | Android bildirimi gitmez |
| `SIGNUP_CODE` | İsteğe bağlı kayıt kodu | Kayıt herkese açık olur |

Web Push için VAPID anahtarı ilk kullanımda üretilir ve `Accounts` Durable Object'inde saklanır; panelde bir karşılığı yoktur. Bağlamalar (`ROOMS`, `ACCOUNTS`, `FILES`, `AI`) gizli değer değildir, `wrangler.jsonc` içinde tanımlıdır.

APK, depodaki `mobile/syncwatch.keystore` ile imzalanır (ayar `mobile/src-tauri/gen/android/app/build.gradle.kts` içinde). Bu anahtarı değiştirme: değişirse yeni sürüm eskisinin üstüne kurulmaz ve `web/.well-known/assetlinks.json` ile eşleşme bozulur.

## Tasarım kuralları

- Koyu tema: siyah zemin, parlak yeşil vurgu. Renkleri elle yazma, `web/style.css` başındaki değişkenleri kullan (`--bg`, `--surface`, `--surface-2`, `--accent`, `--accent-ink`, `--muted`, `--radius`).
- Yumuşak, yuvarlak köşeler; hap biçimli düğmeler. Keskin köşe ve belirgin kenarlık yok; ayrım için yüzey rengi ya da çok soluk `--line` kullan.
- Sade ve ferah. Yeni bir özellik ekranı kalabalıklaştırıyorsa bir menünün ya da pencerenin içine koy.
- Yazı tipi Poppins. Simgeler satır içi SVG'dir (çizgi, dolgusuz); simge kütüphanesi ekleme.
- Her ekran hem telefonda hem masaüstünde denenmelidir; kullanım çoğunlukla telefondadır.
- Arayüz metni Türkçe, kısa ve gündelik dilde olur.
- `web/polish.css` ve `web/polish.js` dosyaları varsa, tek bir özelliğe ait olmayan genel görsel düzeltmeler oraya yazılır. `polish.css` içinde ortak ölçüler vardır (`--sp-1..6` boşluk, `--r-sm/md/lg` köşe, `--fs-xs..lg` yazı boyu, `--shadow-pop`); yeni kurallarda elle sayı yerine bunları kullan. Animasyonlar `motion.css`/`motion.js`'e (en son yüklenen) yazılır; süre ve eğri için oradaki `--ease-out`, `--dur-1/2/3` değişkenlerini kullan.
- Ekran türleri: telefon (dik/yatay), tablet (dik/yatay), bilgisayar ve TV. Yeni bir sayfayı en az 390×844, 844×390, 820×1180, 1180×820, 1440×900 ve TV (960×540, `?tv=1`) boyutlarında dene.
- Televizyonda gezinme sol kenardaki raydır (`tv.css`, alt çubuk TV'de ray olur); yeni bir sayfa eklersen kumandayla ulaşılabildiğini dene.

## Ürün kararları (değiştirme)

- Her şey Cloudflare'de çalışır (Workers, Durable Objects, R2 kovası `syncwatch-files`). Başka bir sunucu ya da barındırma ekleme.
- Sesli sohbet odaya girince kendiliğinden bağlanmaz; kullanıcı mikrofon düğmesiyle katılır. Katıldıktan sonra bas-konuş varsayılan olarak açıktır.
- Odalar yalnızca açıkça oluşturulur; davet linki doğrudan odaya sokar.
- Katalog ve film kartlarındaki TMDB ve JustWatch atıf yazıları kalır (kullanım koşulu).
- Bir dizi bölümünün bitmesi diziyi "izlendi" yapmaz; yalnızca filmler kendiliğinden "İzlediklerim"e eklenir.

## Bilinen tuzaklar

- `web/` altında derleme ve modül yok. `import`/`export` ya da npm paketi kullanma; yeni bir dosya eklersen `index.html` sonundaki betik listesine doğru sırayla ekle.
- Betikler aynı genel kapsamı paylaşır; üst düzeyde `const`/`let` ile tanımlanan bir ad başka dosyada yeniden tanımlanırsa sayfa hiç açılmaz. Yeni adları dosyaya özgü seç.
- `style.css` içindeki `input:not([type=file])` seçicisi tek bir sınıftan daha özgüldür; giriş kutularına yalnızca sınıfla yazılan kurallar (genişlik vb.) sessizce kaybeder.
- Tarayıcılar MKV, HEVC ve gömülü altyazıların çoğunu oynatmaz (MKV içindeki ASS/SRT altyazıları `mkvsub.js` kendisi okur). Oynatıcı tarafında "her formatı oynat" sözü verme; ayrıntı `README.md` içindeki "Dosya formatı" bölümünde.
- iPhone Safari kullanıcı dokunmadan video başlatmaz ("Hazırım" düğmesi bunun içindir) ve Web Push yalnızca "Ana Ekrana Ekle"den sonra çalışır.
- Android WebView'da Web Push yoktur; uygulama bildirimleri Firebase ile alır. Android 12 ve sonrası arka plandan ön plan hizmeti başlatamaz; arka plandaki aktarımlar bu yüzden uygulama açıkken başlatılmalıdır.
- Daha önce dosyayı indirmiş bir kullanıcı sonraki odada kayıtlı kopyayı kendiliğinden açar; ikinci bir indirmeyi denerken yeni bir kullanıcı kullan.
- Oda Durable Object'i WebSocket mesajlarını `README.md` içindeki tabloya göre işler. Yeni bir mesaj türü eklersen hem `worker/index.ts` hem istemciyi, hem de o tabloyu güncelle.
- Sunucudaki bir değişiklik, sayfasını yenilememiş eski istemcilerle ve eski APK'larla da çalışmalıdır; mesaj alanlarını kaldırmak yerine isteğe bağlı bırak.
- Workers AI ve TMDB'nin ücretsiz kotaları vardır. Yeni bir yapay zekâ ya da dış servis çağrısı eklerken mevcut önbellek ve günlük sınır düzenini (`caches.default`) izle.
- `worker-configuration.d.ts` çok büyüktür; okumaya çalışma, bağlamalar değişince `npx wrangler types` ile yeniden üret.
