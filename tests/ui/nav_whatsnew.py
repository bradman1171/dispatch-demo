# Phones: What's New is in Navigation (no avatar on phones); dot on the Board button until seen.
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(**p.devices['iPhone 13']); pg=c.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:200]))
    pg.goto('http://localhost:8099/'); pg.wait_for_timeout(3500)
    print('board button dot:', 'has-new' in (pg.locator('#mBoardBtn').get_attribute('class') or ''))
    pg.click('#mBoardBtn'); pg.wait_for_timeout(600)
    it=pg.locator('#sheet [data-go="whatsnew"]'); print('in Navigation:', it.count()==1, '| dot:', it.locator('.nav-new-dot').count()==1)
    it.click(); pg.wait_for_timeout(700)
    print('opens:', pg.locator('#infoModal:not([hidden])').count()==1 and 'What’s new' in pg.locator('#infoModal').inner_text())
    print('dot cleared:', 'has-new' not in (pg.locator('#mBoardBtn').get_attribute('class') or ''))
    print('errors:', errs[:3]); b.close()
