import pickle,json,re,os,sys,glob
sys.path.insert(0,'/tmp/sr'); sys.path.insert(0,'/home/user/IPODhan/scraper/scripts')
from select_pages import choose
import ocr_pages
paths=dict(l.split() for l in open('list.txt'))
held=json.load(open('/mnt/project-files/document-reading/pos-prototype/held9.json'))
for n,i in enumerate(held,1):
    pages=pickle.load(open(f'cache/{i}.pkl','rb'))
    pick=choose(pages); d=f'/tmp/sr/packets/doc{n}'; os.makedirs(d,exist_ok=True)
    pdf=glob.glob(paths[i])[0]
    texts={k:pages[k]['text'] for k in pick}
    scan=[k for k in pick if pages[k]['scan']]
    if scan:
        for idx,img,scale in ocr_pages.render_pages_scaled(pdf,scan,ocr_pages.DEFAULT_DPI,ocr_pages.MAX_EDGE_PX):
            lines=ocr_pages.ocr_image_lines(img)
            texts[idx]=ocr_pages._reading_order([(l['box'],l['text'],l['score']) for l in lines])
    for k in pick:
        os.system(f'pdftoppm -r 90 -png -f {k+1} -l {k+1} -singlefile "{pdf}" {d}/page-{k+1}')
    json.dump({str(k+1):texts[k] for k in pick},open(f'{d}/.check.json','w'))
    open(f'{d}/pages.txt','w').write(''.join(f'\n===== PAGE {k+1} =====\n{texts[k]}\n' for k in pick))
    print(f'doc{n}',i,len(pick),'scan',len(scan),os.path.getsize(f'{d}/pages.txt'),[k+1 for k in pick],flush=True)
