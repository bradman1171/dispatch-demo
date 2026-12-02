# S1: the 20-second Helpdesk refresh with unchanged data replaces no board elements.
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#q=helpdesk'); pg.wait_for_timeout(3500)
    pg.evaluate("""window.__n=0; new MutationObserver((l)=>{for(const m of l) window.__n+=m.removedNodes.length}).observe(document.getElementById('board')||document.body,{childList:true,subtree:true})""")
    reqs=[]; pg.on('request', lambda r: reqs.append(r.url) if '/api/servicedesk' in r.url else None)
    pg.wait_for_timeout(24000)
    print('board refreshes:', len(reqs), '| elements replaced:', pg.evaluate("window.__n"))
    print('errors:', errs[:3]); b.close()
