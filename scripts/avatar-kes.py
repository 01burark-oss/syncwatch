# Gemini avatar kare sayfasını (6 kare, #FF00FF zemin) keser: python3 scripts/avatar-kes.py sayfa.jpeg web/avatarlar/<ad>
import sys, json, numpy as np
from collections import deque
from PIL import Image
src, out = sys.argv[1], sys.argv[2]
H = 220
a = np.array(Image.open(src).convert("RGB")).astype(np.int32)
r,g,b = a[...,0],a[...,1],a[...,2]
key = ((r - g > 60) & (b - g > 60) & (abs(r - b) < 90))
alpha = np.where(key, 0, 255).astype(np.uint8)
spill = (np.minimum(r,b) - g) > 40
rgb = a.copy()
rgb[...,0] = np.where(spill, np.minimum(r, g + 40 + (r-b).clip(0)), r)
rgb[...,2] = np.where(spill, np.minimum(b, g + 40 + (b-r).clip(0)), b)
fg = alpha > 0
h, w = fg.shape
S = 8
small = fg[:h//S*S, :w//S*S].reshape(h//S, S, w//S, S).mean((1,3)) > 0.08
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
big = sorted(sizes, key=lambda k: -sizes[k])[:6]
def bbox(k):
    ys, xs = np.where(lab == k); return xs.min(), xs.max(), ys.min(), ys.max()
big.sort(key=lambda k: bbox(k)[0])
assign = {k: i for i, k in enumerate(big)}
cent = [ (bbox(k)[0]+bbox(k)[1])/2 for k in big ]
for k in sizes:
    if k in assign or sizes[k] < 2: continue
    x0,x1,_,_ = bbox(k); cx = (x0+x1)/2
    assign[k] = int(np.argmin([abs(cx-c) for c in cent]))
names = ["normal","mutlu","gulme","sasirma","uzgun","kizgin"]
frames = []
for i in range(6):
    m = np.isin(lab, [k for k,v in assign.items() if v == i])
    full = np.repeat(np.repeat(m, S, 0), S, 1)
    full = np.pad(full, ((0, h - full.shape[0]), (0, w - full.shape[1])))
    mask = fg & full
    ys, xs = np.where(mask)
    main = np.repeat(np.repeat(lab == big[i], S, 0), S, 1)
    main = np.pad(main, ((0, h - main.shape[0]), (0, w - main.shape[1]))) & fg
    mys, mxs = np.where(main)
    bot = mys.max(); sel = mys > bot - (bot - mys.min()) * 0.25
    anchor = (mxs[sel].min() + mxs[sel].max()) / 2   # ayak hizası ortası
    frames.append(dict(mask=mask, x0=xs.min(), x1=xs.max(), y0=ys.min(), y1=ys.max(), ax=anchor))
Y0 = min(f["y0"] for f in frames) - 4; Y1 = max(f["y1"] for f in frames) + 4
half = int(max(max(f["ax"] - f["x0"], f["x1"] - f["ax"]) for f in frames)) + 4
meta = {}
for nm, f in zip(names, frames):
    al = np.where(f["mask"], 255, 0).astype(np.uint8)
    im = Image.fromarray(np.dstack([rgb.clip(0,255).astype(np.uint8), al]), "RGBA")
    ax = int(f["ax"])
    fr = im.crop((ax - half, Y0, ax + half, Y1))
    sc = H / fr.height
    fr = fr.resize((round(fr.width * sc), H), Image.LANCZOS)
    arr = np.array(fr); arr[...,3] = np.where(arr[...,3] > 140, 255, 0)
    Image.fromarray(arr).save(f"{out}-{nm}.png", optimize=True)
    if nm == "normal":
        meta["el"] = round((f["x1"] - (ax - half)) / (2*half), 3)   # uzanan elin ucu, genişliğe oranla
        meta["oran"] = round((2*half) / (Y1 - Y0), 3)
print(json.dumps(meta))
