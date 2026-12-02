# Hudu opens in one named tab: first click opens it, later clicks reuse it with the new company's page.
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1500,'height':900})
    c.route('https://hudu.acme.example/**', lambda r: r.fulfill(status=200, content_type='text/html', body='<title>Hudu</title>hudu'))
    pg=c.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#t=449104'); pg.wait_for_timeout(4000)
    with c.expect_page() as np: pg.click('#dHudu')
    h=np.value; h.wait_for_load_state(); u1=h.url
    print('first click: pages', len(c.pages), '| hudu url:', u1[:80])
    pg.goto(B+'/#t=449169'); pg.reload(); pg.wait_for_timeout(4000)
    pg.click('#dHudu'); pg.wait_for_timeout(1500)
    print('second click: pages', len(c.pages), '| same tab moved:', h.url != u1, '|', h.url[:80])
    pg.click('#dHudu'); pg.wait_for_timeout(1000)
    print('third click (same company): pages', len(c.pages))
    print('menu has no Full Tab item:', pg.locator('#dHuduTab').count() == 0)
    print('errors:', errs[:3]); b.close()
