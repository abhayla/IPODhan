# Page choice uses only the document: metric row labels, table headings. Written once, never tuned to answers.
import pickle,json,re,sys,os,subprocess
NUM=re.compile(r'\d[\d,]*\.\d+|\d{1,3}(?:,\d{2,3})+')
FAM={'roe':r'return on (average )?equity|\broe\b','ronw':r'return on (average )?net ?worth|\bronw\b',
'roce':r'return on (average )?capital employed|\broce\b','de':r'debt[ -]*(/|to|-)?[ -]*equity','nav':r'net asset value|\bnav\b',
'ta':r'total assets|total equity and liabilities','tl':r'total liabilities','tb':r'total (borrowings?|debts?)\b','res':r'other equity|reserves? (and|&) surplus'}
HEAD=re.compile(r'statements? of (restated )?(consolidated |standalone )?assets and liabilities|balance sheet|summary of (restated )?financial information',re.I)
KPI=re.compile(r'basis for (the )?(issue|offer) price|key (financial )?performance indicators',re.I)
def fams(text):
    s=set()
    for line in text.split('\n'):
        if len(NUM.findall(line))>=2:
            low=line.lower()
            s|={k for k,v in FAM.items() if re.search(v,low)}
    return s
N=18; MAX=22
def choose(pages):
    info=[]
    for p in pages:
        f=fams(p['text'])
        if not f: continue
        sc=len(f)+(2 if HEAD.search(p['text']) and 'ta' in f else 0)+(1 if KPI.search(p['text']) else 0)
        info.append((sc,p['i'],f))
    info.sort(key=lambda x:(-x[0],x[1]))
    pick={i for _,i,_ in info[:N]}
    for k in FAM:
        for i in sorted(i for _,i,f in info if k in f)[:2]:
            if len(pick)<MAX: pick.add(i)
    return sorted(pick)
