# Back / swipe back closes an open ticket and returns to the screen it was opened from (site list, board).
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
pick="document.getElementById('osbCheck')?.click() || document.getElementById('phCheck')?.click()"
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(**p.devices['iPhone 13']); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/'); pg.wait_for_timeout(1500); pg.goto(B+'/#q=onsite'); pg.reload(); pg.wait_for_timeout(4000)
    pg.evaluate(pick); pg.wait_for_timeout(1200)
    pg.locator('.ov-opt').first.click(); pg.wait_for_timeout(2500)
    print('ticket open:', pg.evaluate("location.hash"))
    pg.go_back(); pg.wait_for_timeout(1500)
    print('after back -> site list:', pg.locator('.ov-pick').count()==1, '| drawer closed:', 'open' not in pg.evaluate("document.getElementById('drawer').className"), '| hash:', pg.evaluate('location.hash'))
    # Unsaved typing: back asks; Keep Editing stays; Leave closes.
    pg.locator('.ov-opt').nth(1).click(); pg.wait_for_timeout(2500)
    pg.click('#dNote'); pg.wait_for_timeout(600); pg.locator('#teNotes').click(); pg.keyboard.type('half typed'); pg.wait_for_timeout(300)
    pg.go_back(); pg.wait_for_timeout(800)
    print('draft prompt:', pg.locator('#wsKeep').count()==1)
    pg.click('#wsKeep'); pg.wait_for_timeout(500)
    print('kept on ticket:', 'open' in pg.evaluate("document.getElementById('drawer').className"), pg.evaluate('location.hash'))
    pg.go_back(); pg.wait_for_timeout(800); pg.click('#wsLater'); pg.wait_for_timeout(1200)
    print('left with draft -> site list:', pg.locator('.ov-pick').count()==1)
    # Close with the Tickets button, then Back must not reopen it.
    pg.locator('.ov-opt').first.click(); pg.wait_for_timeout(2500); pg.click('#dClose'); pg.wait_for_timeout(1200)
    n=pg.evaluate('history.length'); print('closed with button; hash:', pg.evaluate('location.hash'))
    pg.go_back(); pg.wait_for_timeout(1500)
    print('back after closing does not reopen a ticket:', 'open' not in pg.evaluate("document.getElementById('drawer').className"))
    # Desktop board: open, back -> board
    d=b.new_page(viewport={'width':1440,'height':900}); d.goto(B+'/'); d.wait_for_timeout(3500)
    d.locator('[data-open], .tickets tr[data-id]').first.click(); d.wait_for_timeout(2000)
    print('desktop open:', d.evaluate('location.hash')); d.go_back(); d.wait_for_timeout(1200)
    print('desktop back -> board:', 'open' not in d.evaluate("document.getElementById('drawer').className"), d.evaluate('location.hash'))
    print('errors:', errs[:3]); b.close()
