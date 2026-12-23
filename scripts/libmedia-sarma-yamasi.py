# libmedia 1.4.0 yaması: MPEG-TS içinde baytla sarma (seekInBytes).
# Anahtar kare aralığı uzun (~10 sn) dosyalarda sarma hedefin ilerisine ya da
# dosya sonuna düşüyordu. Kullanım (yükseltirken yeniden uygula):
#   python3 scripts/libmedia-sarma-yamasi.py web/vendor/libmedia/<sürüm>/502.avplayer.js
# Modül numaraları (34696 vb.) sürüm değişince değişebilir; denetle.
import re, sys
TPL = r'''async function FN(e,t,a,p,f,h){const u=e.ioReader.getPos(),g=await e.ioReader.fileSize(),y=(0,RS.k)(a,t.timeBase,K.i0);if(y<BigInt(1e4))return await e.ioReader.seek(p),u;const s0=(0,RS.k)(t.startTime!==K.Dh?t.startTime:t.firstDTS,t.timeBase,K.i0),P=(0,EST.d)(e.streams,BigInt(1e4),K.i0),x=g-P,b=(0,PKT._5)(),ts=()=>(0,RS.Mr)(MEM.f[17](b+8),b+72,K.i0);let m=K.Dh,fb=K.Dh;/* SyncWatch yaması: hedeften önce anahtar kare bulunamazsa 10 sn geriden yeniden ara; sarmadan sonraki ilk paketin anahtar işareti güvenilmez */for(let back=0;back<6&&m===K.Dh;back++){const goal=y-BigInt(1e4*back);if(goal<BigInt(1e4)+s0){m=p;break}let I=(0,EST.d)(e.streams,goal-s0,K.i0);if(I>x&&(I=x),I<p){m=p;break}let S=g,k=BigInt(0),key=K.Dh,r0=K.Dh;for(;;){if(S-k<P&&(I=k),await e.ioReader.seek(I),await h(e),8&e.ioReader.flags)break;let q=await f(e,b);if(q<0)break;let pos=MEM.f[17](b+56),l=ts()-goal;if(l<=BigInt(0)&&-l<BigInt(1e4)||S-k<P){r0=pos;for(let L=ts()-y,n1=0;L<=BigInt(0);n1++){if(n1&&MEM.f[15](b+32)===t.index&&1&MEM.f[15](b+36)&&(key=pos),(0,PKT.Up)(b),q=await f(e,b),q<0){if(-1048575===q)continue;break}pos=MEM.f[17](b+56),L=ts()-y}break}l>BigInt(0)?(S=I,I=k+S>>BigInt(1)):(k=I,I=k+S>>BigInt(1))}if(key!==K.Dh)m=key;else if(fb===K.Dh&&r0!==K.Dh)fb=r0}return(0,PKT.Qe)(b),m===K.Dh&&(m=fb),m!==K.Dh?(LOG.Yz(`finally seek to pos ${m}`,"seekInBytes",170),await e.ioReader.seek(m),await h(e),u):(await e.ioReader.seek(u),8&e.ioReader.flags?BigInt(ERR.LT):BigInt(ERR.E$))}'''
IDS = {'MEM': '56238', 'EST': '57430', 'ERR': '35924', 'PKT': '46564', 'RS': '98901', 'K': '29688', 'LOG': '34117'}
for path in sys.argv[1:]:
    s = open(path).read()
    i = s.find('34696:(')
    j = s.find('const ', i)
    head = s[i:j]
    names = dict(re.findall(r'([A-Za-z_$]+)=[a-z]\((\d+)\)', head))
    rev = {v: k for k, v in names.items()}
    fs = s.find('async function ', j)
    fn = re.match(r'async function ([A-Za-z_$]+)\(', s[fs:]).group(1)
    # Fonksiyonun sonu: modülün kapanışı "}},35734:"
    fe = s.find('}},35734:', fs) + 1
    assert 'SyncWatch yaması' not in s[fs:fe], 'zaten yamalı'
    body = TPL.replace('FN', fn)
    for k in ['MEM', 'EST', 'ERR', 'PKT', 'RS', 'LOG', 'K']:
        body = re.sub(r'\b' + k + r'\.', rev[IDS[k]] + '.', body)
    s = s[:fs] + body + s[fe:]
    open(path, 'w').write(s)
    print('yamalandı', path, fn, {k: rev[v] for k, v in IDS.items()})
