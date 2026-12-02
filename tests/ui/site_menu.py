# Phone: Choose next site / Where are you? A company opens its menu (I'm Here / Choose a Different Site / Maps);
# a ticket opens just that ticket. Site circles bigger than ticket circles. En route bar name opens the menu too.
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); dev=p.devices['iPhone 13']
    c=b.new_context(**dev); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#q=onsite'); pg.wait_for_timeout(4000)
    pg.evaluate("document.getElementById('osbCheck')?.click() || document.getElementById('phCheck')?.click()"); pg.wait_for_timeout(1500)
    print('title:', pg.locator('.ov-pick .ov-site').inner_text(), '| footer gone:', pg.locator('#ovGo').count()==0)
    co=pg.locator('.ov-co').first; name=co.inner_text().strip()
    rc=pg.evaluate("[document.querySelector('.ov-co .ov-radio').getBoundingClientRect().width, document.querySelector('.ov-opt .ov-radio').getBoundingClientRect().width]")
    print('circle sizes site/ticket:', rc, '| site bigger:', rc[0] > rc[1])
    pg.screenshot(path='/tmp/pick.png')
    # Ticket opens the ticket only
    tid=pg.locator('.ov-opt').first.get_attribute('data-id')
    pg.locator('.ov-opt').first.click(); pg.wait_for_timeout(2500)
    print('ticket opened:', pg.evaluate("location.hash"), '| expected', tid, '| no sheet:', pg.locator('#sheet').count()==0)
    pg.click('#dClose'); pg.wait_for_timeout(1500)
    print('back to the site list after closing the ticket:', pg.locator('.ov-pick').count()==1)
    pg.locator('.ov-co').first.click(); pg.wait_for_timeout(600)
    print('menu title:', pg.locator('#sheet .sheet-title').inner_text(), '| items:', [x.strip().replace('\n',' ') for x in pg.locator('#sheet .sheet-item').all_inner_texts()])
    pg.screenshot(path='/tmp/menu.png')
    pg.click('#sheet .sheet-cancel'); pg.wait_for_timeout(500)
    print('different site -> still in list:', pg.locator('.ov-pick').count()==1, '| sheet closed:', pg.locator('#sheet.on').count()==0)
    # Maps: directions + en route (stub the maps link)
    pg.evaluate("HTMLAnchorElement.prototype.click=function(){window.__maps=this.href}")
    co=pg.locator('.ov-co').first; name=co.inner_text().strip(); co.click(); pg.wait_for_timeout(500)
    pg.click('#sheet [data-sm="maps"]'); pg.wait_for_timeout(2500)
    if pg.locator('.maps-site').count(): pg.locator('.maps-site').first.click(); pg.wait_for_timeout(300)
    print('maps link:', (pg.evaluate("window.__maps") or '')[:60])
    print('en route:', pg.locator('.ov-state').first.inner_text())
    # En route bar name -> menu -> I'm Here
    pg.click('#osVisitDock [data-osd="menu"]'); pg.wait_for_timeout(500)
    print('dock menu:', pg.locator('#sheet .sheet-title').inner_text())
    pg.click('#sheet [data-sm="here"]'); pg.wait_for_timeout(2500)
    print('after I\'m Here:', pg.locator('.ov-state').first.inner_text())
    print('errors:', errs[:3]); b.close()
