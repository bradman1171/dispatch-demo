# Ticket rail › Agreements tab and the theme-aware tab icon.
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
icon="(document.querySelector('link[rel=icon]')||{}).href||''"
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1600,'height':950}); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#t=449858'); pg.wait_for_timeout(4000)
    print('tabs:', pg.locator('.rail-tabs button').all_inner_texts())
    pg.fill('#teNotes','Typing while I look')
    pg.click('[data-rail="agreements"]'); pg.wait_for_timeout(1500)
    pane=pg.locator('.rail-pane[data-pane=agreements]')
    print('agreements head:', pane.locator('.ag-head').inner_text().replace('\n',' '))
    print('cards:', pane.locator('.ag-card').count(), '| first:', pane.locator('.ag-name').first.inner_text() if pane.locator('.ag-card').count() else pane.inner_text()[:120])
    print('note kept:', pg.input_value('#teNotes'))
    sw=pg.evaluate("[document.documentElement.scrollWidth, innerWidth]"); print('page width/viewport:', sw)
    pane.screenshot(path='/tmp/agreements.png')
    print('icon links:', pg.evaluate("document.querySelectorAll('link[rel=icon]').length"))
    i1=pg.evaluate(icon); pg.evaluate("document.getElementById('theme').click()"); pg.wait_for_timeout(200); i2=pg.evaluate(icon)  # auto -> dark
    print('dark icon:', '2BB3A3' in i2, '| changed:', i1!=i2)
    pg.evaluate("document.getElementById('theme').click()"); pg.wait_for_timeout(200); print('light icon:', '0F766E' in pg.evaluate(icon))
    pg.evaluate("document.documentElement.setAttribute('data-palette','amethyst'); dispatchIcon()"); print('amethyst light:', '6D3FC4' in pg.evaluate(icon))
    pg2=c.new_page(); pg2.goto(B+'/#t=449858'); pg2.wait_for_timeout(3500)
    print('tab remembered:', pg2.locator('.rail-tabs button[aria-selected=true]').inner_text(), '| cards:', pg2.locator('.rail-pane[data-pane=agreements] .ag-card').count())
    pg2.click('[data-rail="details"]')
    print('errors:', errs[:3]); b.close()
