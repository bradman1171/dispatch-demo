from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch()
    for w,h in [(1440,900),(1000,800),(800,800),(980,1500),(390,844)]:
        c=b.new_context(viewport={'width':w,'height':h}); pg=c.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:200]))
        pg.goto(B+'/'); pg.wait_for_timeout(2500)
        info=pg.evaluate("""(()=>{const sn=document.querySelector('.sidenav'); const q=document.querySelector('.queue-wrap .queues');
          return {sidebar: sn && getComputedStyle(sn).display!=='none' ? Math.round(sn.getBoundingClientRect().width) : 0,
                  topTabs: q && getComputedStyle(q).display!=='none' && q.offsetParent ? 'visible':'hidden',
                  hscroll: document.documentElement.scrollWidth > innerWidth+1, current: document.querySelector('.sn-item[aria-current=page]')?.textContent.trim().slice(0,20)}})()""")
        print(w, info, errs[:2]); pg.screenshot(path=f'/tmp/shots/nav_{w}.png'); c.close()
    b.close()
