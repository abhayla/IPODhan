import json,re,collections,sys
A='/home/user/IPODhan/scraper/tests/doc-readers/period-figures/answers/'
held=json.load(open('/mnt/project-files/document-reading/pos-prototype/held9.json'))
U={'millions':0.1,'lakhs':0.01,'crores':1.0,'thousands':0.0001}
MONEY=('totalAssets','totalLiabilities','totalBorrowing','reserves')
base=json.load(open('base.json'))
ws=lambda s:re.sub(r'\s+',' ',s).strip()
def check(f,pages):
    q=f.get('quote') or ''; p=str(f.get('page'))
    if p not in pages: return 'page'
    if not q or ws(q) not in ws(pages[p]): return 'quote'
    v=abs(float(f['value']))
    nums=[float(x.replace(',','')) for x in re.findall(r'\d[\d,]*(?:\.\d+)?|\.\d+',q) if x.replace(',','').strip('.')]
    if not any(abs(n-v)<1e-9 for n in nums): return 'value'
    if f['metric'] in MONEY and f.get('unit') not in U: return 'unit'
    return None
def run(path,n):
    i=held[n-1]; ans=json.load(open(A+i+'.json')); pages=json.load(open(f'packets/doc{n}/.check.json'))
    out=json.load(open(path))['figures']
    got={}; failed=[]; dup=0
    for f in out:
        if f.get('value') is None: continue
        r=check(f,pages)
        if r: failed.append((r,f)); continue
        v=float(f['value'])*(U[f['unit']] if f['metric'] in MONEY else 1)
        got[(f['metric'],f['periodEnd'])]=(v,f)
    cells={}
    for c in ans['cells']:
        k=(c['metric'],c['periodEnd']); want=c['value']*(U[c['unit']] if c['metric'] in MONEY else 1)
        if k not in got: cells[k]=('blank',want,None,c)
        else:
            v,f=got[k]; ok=abs(v-want)<=max(0.011,abs(want)*0.0005)
            cells[k]=('right' if ok else 'wrong',want,f,c)
    left={(c['metric'],c['periodEnd']):c['why'] for c in ans['leftOut']}
    extra=[(k,f,left.get(k)) for k,(v,f) in got.items() if k not in cells]
    return i,cells,extra,failed
def report(files,label,verbose=False):
    tot={'all':collections.Counter(),'missed':collections.Counter(),'read':collections.Counter()}
    ex=[];fl=[];wr=[];comb=collections.Counter()
    for n,path in files:
        i,cells,extra,failed=run(path,n)
        bm={(o[1][0],o[1][1]):o[0] for o in base[i]}
        for k,(v,want,f,c) in cells.items():
            g='missed' if bm[k]=='MISSED' else 'read'
            tot[g][v]+=1; tot['all'][v]+=1
            if v=='wrong': wr.append((n,g,k,c['value'],c['unit'],c['page'],f['value'],f.get('unit'),f['page'],f['quote'],f.get('note')))
            # combined: rule reader wins; Claude fills only its blanks
            comb['right' if g=='read' else v]+=1
        for k,f,why in extra: ex.append((n,k,f['value'],f.get('unit'),f['page'],why,f['quote']))
        for r,f in failed: fl.append((n,r,f['metric'],f['periodEnd'],f['value'],f.get('page'),f.get('quote')))
    print('=====',label); 
    for g,c in tot.items(): print(' ',g,dict(c),sum(c.values()))
    print('  combined',dict(comb),'| extra',len(ex),'(conflict cells',sum(1 for e in ex if e[5]),') | failed code check',len(fl))
    if verbose:
        for w in wr: print(' WRONG',w)
        for e in ex: print(' EXTRA',e)
        for f in fl: print(' FAIL',f)
report([(n,f'out/s1_doc{n}.json') for n in range(1,10)],'sonnet',True)
report([(n,f'h/doc{n}.json') for n in range(1,10)],'haiku')

def vals(path,n):
    pages=json.load(open(f'packets/doc{n}/.check.json'))
    raw={(f['metric'],f['periodEnd']):(None if f.get('value') is None else float(f['value'])) for f in json.load(open(path))['figures']}
    chk={(f['metric'],f['periodEnd']):float(f['value']) for f in json.load(open(path))['figures'] if f.get('value') is not None and not check(f,pages)}
    return raw,chk
print('--- stability')
for n in (3,5,9):
    a,ac=vals(f'out/s1_doc{n}.json',n); b,bc=vals(f'out/s2_doc{n}.json',n)
    keys=set(a)|set(b)
    d=[(k,ac.get(k),bc.get(k)) for k in sorted(keys) if ac.get(k)!=bc.get(k)]
    print(n,'asked',len(keys),'with value',len(ac),len(bc),'differ',len(d),d)
report([(n,f'out/s2_doc{n}.json') for n in (3,5,9)],'sonnet repeat')
report([(n,f'out/s1_doc{n}.json') for n in (3,5,9)],'sonnet first, same 3')
print('--- decoys / invented, and post-hoc: blank when note=differs')
for label,pat in (('sonnet','out/s1_doc%d.json'),('haiku','h/doc%d.json')):
    dec=0; asked=0; t=collections.Counter(); asked_all=0; nv=0
    for n in range(1,10):
        fs=json.load(open(pat%n))['figures']; asked_all+=len(fs)
        for f in fs:
            if f['metric'] in('netRevenueRetention','economicValueAdded') or f['periodEnd'].startswith('2019'):
                asked+=1; dec+=f.get('value') is not None
        i,cells,extra,failed=run(pat%n,n)
        diff={(f['metric'],f['periodEnd']) for f in fs if f.get('note')=='differs'}
        for k,(v,w,f,c) in cells.items():
            t['blank' if k in diff else v]+=1
    print(label,'asked',asked_all,'decoy asked',asked,'decoy answered',dec,'| differs-blanked',dict(t))

print('--- extra')
t=collections.Counter(); split=0; blanks=0
for n in range(1,10):
    fs=json.load(open(f'out/s1_doc{n}.json'))['figures']
    i,cells,extra,failed=run(f'out/s1_doc{n}.json',n)
    diff={(f['metric'],f['periodEnd']) for f in fs if f.get('note')=='differs'}
    fk={(f['metric'],f['periodEnd']) for r,f in failed}
    bm={(o[1][0],o[1][1]):o[0] for o in base[i]}
    for k,(v,w,f,c) in cells.items():
        if v=='blank': blanks+=1; split+=k in fk
        if bm[k]=='MISSED': t['blank' if k in diff else v]+=1
print('missed, differs blanked',dict(t),'blanks',blanks,'from digit split',split)
a=b=0
for n in range(1,10):
    fs=json.load(open(f'out/s1_doc{n}.json'))['figures']; i,cells,extra,failed=run(f'out/s1_doc{n}.json',n)
    diff={(f['metric'],f['periodEnd']) for f in fs if f.get('note')=='differs'}
    for k,f,why in extra:
        if why: a+=1; b+=k in diff
print('conflict cells',a,'flagged differs',b)
