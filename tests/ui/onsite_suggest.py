# Onsite suggestions: on check-in, today's onsite tickets near where you are go on top; the site view
# lists other sites near here (same city / ZIP area).
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(**p.devices['iPhone 13']); pg=c.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#q=onsite'); pg.wait_for_timeout(4000)
    pg.evaluate("document.getElementById('osbCheck')?.click()"); pg.wait_for_timeout(2000)
    print('check in: suggested on top:', pg.locator('.ov-groups > *').first.inner_text().startswith('Suggested for today'), '| first is booked today:', 'today' in pg.locator('.ov-co').first.inner_text().lower())
    pg.locator('.ov-co').first.click(); pg.wait_for_timeout(500); pg.click('#sheet [data-sm="here"]'); pg.wait_for_timeout(2500)
    near=pg.locator('.ov-near-co').all_inner_texts()
    print('site view: near list:', len(near) > 0, '| all nearby:', all('Nearby' in x for x in near))
    pg.locator('#osVisitDock [data-osd=next]').click(); pg.wait_for_timeout(1500)
    h=pg.locator('.ov-sug-h').first.inner_text()
    first=pg.locator('.ov-co').first.inner_text()
    print('next site: header near a city:', 'near' in h, '| first nearby + today:', 'Nearby' in first and 'today' in first.lower())
    pg.locator('.ov-near-co, .ov-co').first.click(); pg.wait_for_timeout(500); print('suggested site opens its menu:', pg.locator('#sheet [data-sm="here"]').count()==1)
    print('errors:', errs[:3]); b.close()
