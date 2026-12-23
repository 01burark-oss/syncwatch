# Gemini avatar animasyon şeridini keser: magenta zemini siler, kareleri ayırır, normal kareyle aynı boy/ayak hizasına getirir.
# Sonra çıktıyı 96 renge indir: Image.quantize(colors=96, method=FASTOCTREE, dither=NONE).
# python3 kes_seq.py sheet.jpeg N ref-normal.png out.png [PT PS [govde] [ayir=X,...] [kay=DX]]
import sys, numpy as np
from collections import deque
from PIL import Image
src, N, ref, out = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
# isteğe bağlı boşluk: üstte PT, iki yanda PS (normal kare boyunun oranı); liste.json'da "pad": [PT, PS]
PT = float(sys.argv[5]) if len(sys.argv) > 5 else 0.0
PS = float(sys.argv[6]) if len(sys.argv) > 6 else 0.0
# isteğe bağlı 7. değer "govde": kareler ayak yerine gövdenin ortasına (boyun %30-50'si) hizalanır;
# yan dönmüş yürüme şeridinde adım açılıp kapanınca karakter yerinde titremesin diye.
EK = sys.argv[7:]
GOVDE = "govde" in EK
# isteğe bağlı "ayir=X,...": kaynakta bu x sütunlarından (boş sütun seç) kareler kesin ayrılır.
# Komşu karelerin arası çok darsa (ör. çak'taki patlama yıldızı yandaki kareye değecek kadar
# yakınsa) küçültülmüş ızgarada birleşmesinler; sütunun solu soldaki, sağı sağdaki kareye kalır.
AYIR = [int(v) for t in EK if t.startswith("ayir=") for v in t[5:].split(",") if v]
# isteğe bağlı "kay=DX": kareler sonuçta DX piksel sağa (eksi: sola) kayar (çiftin yürüme şeridi
# boştaki çift çizimiyle aynı yerde bitsin diye; "govde" hizası ayak ortasından biraz farklı).
KAY = sum(int(t[4:]) for t in EK if t.startswith("kay="))
R = np.array(Image.open(ref)); ra = R[...,3] > 0
rys, rxs = np.where(ra)
RW0, RH0 = ra.shape[1], ra.shape[0]
RW, RH = round(RW0 * (1 + 2 * PS)), round(RH0 * (1 + PT))
ref_h = rys.max() - rys.min(); ref_bot = rys.max()
sel = rys > ref_bot - ref_h * .25
ref_ax = (rxs[sel].min() + rxs[sel].max()) / 2 + RW0 * PS + KAY
ref_bot = ref_bot + RH0 * PT
a = np.array(Image.open(src).convert("RGB")).astype(np.int32)
r,g,b = a[...,0],a[...,1],a[...,2]
key = ((r - g > 60) & (b - g > 60) & (abs(r - b) < 90))
fg = ~key
rgb = a.copy()
spill = (np.minimum(r,b) - g) > 40
rgb[...,0] = np.where(spill, np.minimum(r, g + 40 + (r-b).clip(0)), r)
rgb[...,2] = np.where(spill, np.minimum(b, g + 40 + (b-r).clip(0)), b)
h, w = fg.shape; S = 8
small = fg[:h//S*S, :w//S*S].reshape(h//S, S, w//S, S).mean((1,3)) > 0.08
for X in AYIR: small[:, X // S] = False
sh, sw = small.shape
lab = np.zeros(small.shape, int); n = 0; sizes = {}
for y in range(sh):
    for x in range(sw):
        if small[y,x] and not lab[y,x]:
            n += 1; q = deque([(y,x)]); lab[y,x] = n; c = 0
            while q:
                cy, cx = q.popleft(); c += 1
                for dy in (-1,0,1):
                    for dx in (-1,0,1):
                        ny, nx = cy+dy, cx+dx
                        if 0<=ny<sh and 0<=nx<sw and small[ny,nx] and not lab[ny,nx]:
                            lab[ny,nx] = n; q.append((ny,nx))
            sizes[n] = c
big = sorted(sizes, key=lambda k: -sizes[k])[:N]
def bb(k):
    ys, xs = np.where(lab == k); return xs.min(), xs.max(), ys.min(), ys.max()
big.sort(key=lambda k: bb(k)[0])
cent = [(bb(k)[0]+bb(k)[1])/2 for k in big]
assign = {k: i for i, k in enumerate(big)}
for k in sizes:
    if k in assign or sizes[k] < 2: continue
    x0,x1,_,_ = bb(k); assign[k] = int(np.argmin([abs((x0+x1)/2-c) for c in cent]))
def up(m):
    f = np.repeat(np.repeat(m, S, 0), S, 1); return np.pad(f, ((0, h-f.shape[0]), (0, w-f.shape[1])))
frames = []
for i in range(N):
    mask = fg & up(np.isin(lab, [k for k,v in assign.items() if v == i]))
    for X in AYIR:  # kesilen ızgara sütunundaki pikseller: X'in hangi yanındaysa o kare
        c0 = X // S * S
        if i < N - 1 and cent[i] * S < X < cent[i + 1] * S:
            mask[:, c0:X] = fg[:, c0:X]
        if i > 0 and cent[i - 1] * S < X < cent[i] * S:
            mask[:, X:c0 + S] = fg[:, X:c0 + S]
    main = fg & up(lab == big[i])
    ys, xs = np.where(main)
    bot = ys.max(); sel = ys > bot - (bot - ys.min()) * .25
    if GOVDE: sel = (ys > ys.min() + (bot - ys.min()) * .3) & (ys < ys.min() + (bot - ys.min()) * .5)
    frames.append((mask, (xs[sel].min()+xs[sel].max())/2, ys.min(), bot))
f0 = frames[0]; sc = ref_h / (f0[3] - f0[2]); base = max(f[3] for f in frames if True)
base = f0[3]  # ayak hizası: ilk kare
strip = Image.new("RGBA", (RW * N, RH), (0,0,0,0))
for i, (mask, ax, top, bot) in enumerate(frames):
    al = np.where(mask, 255, 0).astype(np.uint8)
    im = Image.fromarray(np.dstack([rgb.clip(0,255).astype(np.uint8), al]), "RGBA")
    # kaynakta tuvale denk gelen kutu
    sx0 = ax - ref_ax / sc; sy0 = base - ref_bot / sc
    box = (int(round(sx0)), int(round(sy0)), int(round(sx0 + RW / sc)), int(round(sy0 + RH / sc)))
    fr = im.crop(box).resize((RW, RH), Image.LANCZOS)
    arr = np.array(fr); arr[...,3] = np.where(arr[...,3] > 140, 255, 0)
    strip.paste(Image.fromarray(arr), (i * RW, 0))
strip.save(out, optimize=True)
print("ok", strip.size, round(sc,3))
