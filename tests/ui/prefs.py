# Preferences: five tabs, theme pairs (saved to the profile), mode, Row Density, working bar.
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#q=helpdesk'); pg.wait_for_timeout(3000)
    pg.click('#sideSettings'); pg.wait_for_timeout(600)
    print('title:', pg.locator('#setTitle').inner_text(), '| tabs:', pg.locator('#setTabs button').all_inner_texts())
    print('palettes:', pg.locator('#setPalette .pal-name').all_inner_texts())
    pg.click('[data-pal="harbor"]'); pg.wait_for_timeout(500)
    print('palette attr:', pg.evaluate("document.documentElement.dataset.palette"), '| accent:', pg.evaluate("getComputedStyle(document.querySelector('.viz-root')).getPropertyValue('--accent').trim()"))
    pg.click('#setTheme [data-v="dark"]'); pg.wait_for_timeout(300)
    print('dark accent:', pg.evaluate("getComputedStyle(document.querySelector('.viz-root')).getPropertyValue('--accent').trim()"), '| btn text:', pg.evaluate("getComputedStyle(document.querySelector('.viz-root')).getPropertyValue('--on-accent').trim()"))
    pg.screenshot(path='/tmp/prefs.png')
    pg.click('#setDensity [data-v="compact"]'); pg.wait_for_timeout(200)
    print('compact:', pg.evaluate("document.body.classList.contains('density-compact')"))
    for t in ['helpdesk','onsite','work','account']:
        pg.click(f'#setTabs [data-tab="{t}"]'); pg.wait_for_timeout(150)
        print(t, '->', [x for x in pg.locator('#setMe .set-group:not([hidden]) .set-row b').all_inner_texts()])
    # Synced to profile: a new browser gets Harbor Blue
    c2=b.new_context(viewport={'width':1440,'height':900}); p2=c2.new_page(); p2.goto(B+'/'); p2.wait_for_timeout(3000)
    print('other device palette:', p2.evaluate("document.documentElement.dataset.palette"), '| density:', p2.evaluate("document.body.classList.contains('density-compact')"))
    pg.click('#setTabs [data-tab="appearance"]'); pg.click('#setRestore'); pg.wait_for_timeout(400)
    print('restored:', pg.evaluate("document.documentElement.dataset.palette||'teal'"), pg.evaluate("document.documentElement.dataset.theme||'auto'"))
    # Working bar: work on a ticket then go back to the board
    pg.click('#setClose')
    r=pg.evaluate("fetch('/api/work',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'start',ticketId:449234})}).then(r=>r.status)")
    pg.reload(); pg.wait_for_timeout(4000)
    print('work bar:', pg.locator('#workBar').inner_text().replace('\n',' ') if pg.locator('#workBar').count() else 'NONE')
    if pg.locator('#wbStop').count():
        pg.click('#wbStop'); pg.wait_for_timeout(1500); print('after stop toast:', pg.locator('#toast').inner_text(), '| bar:', pg.locator('#workBar').count())
    print('errors:', errs[:3]); b.close()
