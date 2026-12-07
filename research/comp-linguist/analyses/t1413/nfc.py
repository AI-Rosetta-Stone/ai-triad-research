import glob,unicodedata,os
bad=[]
for f in sorted(glob.glob('C:/tmp/r5-pilot2/claims-v2/*/runs/20261207T020000Z-c1a413/canonical.txt')):
    t=open(f,encoding='utf-8',newline='').read();d=os.path.normpath(f).split(os.sep)[-4]
    nfc=unicodedata.normalize('NFC',t)
    print(d[:46],'NFC' if t==nfc else 'NOT-NFC len %d -> %d'%(len(t),len(nfc)))
    if t!=nfc: bad.append(d)
print(len(bad),'not NFC')
open('C:/tmp/r5-pilot2/not-nfc.txt','w').write('\n'.join(bad))
