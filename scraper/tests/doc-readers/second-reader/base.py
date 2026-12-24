import sys,pickle,json
sys.path.insert(0,'/home/user/IPODhan/scraper/scripts')
P='/home/user/IPODhan/scraper/tests/doc-readers/period-figures'
sys.path.insert(0,P)
import score as S, types, kpi_table_layout as L, collections
U=S.kpi_table.UNIT_CRORE
res={}; tot=collections.Counter()
for i in json.load(open('/mnt/project-files/document-reading/pos-prototype/held9.json')):
    pages=pickle.load(open(f'/tmp/sr/cache/{i}.pkl','rb'))
    S.kpi_table=types.SimpleNamespace(UNIT_CRORE=U,period_rows=lambda _t,pages=pages:L.period_rows(pages,text_reader=True))
    out=S.score(json.load(open(f'{P}/answers/{i}.json')),[(x['i'],x['text']) for x in pages])
    res[i]=[list(o) for o in out]
    c=collections.Counter(o[0] for o in out); tot+=c; print(i[:20],dict(c),flush=True)
print(dict(tot))
json.dump(res,open('base.json','w'),default=str)
