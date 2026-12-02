# The ticket's ⋯ menu is gone: Escalate is in the header beside Hudu, Close Ticket is on the status
# list, Schedule in the footer (icon on phones), copy / ConnectWise / Assign Me in Details, photos in Files.
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    for name,kw in [('desk',{'viewport':{'width':1440,'height':900}}),('phone',p.devices['iPhone 13'])]:
        c=b.new_context(**kw); pg=c.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)[:200]))
        pg.goto(B+'/#t=449858'); pg.reload(); pg.wait_for_timeout(3500)
        print(name,'| no ⋯ menu:', pg.locator('#dMoreBtn').count()==0, '| Escalate beside Hudu:', pg.locator('#dEscalate').is_visible() and pg.locator('#dHudu').is_visible())
        if name=='phone': print(name,'| footer:', [x.get_attribute('aria-label') or x.inner_text().strip() for x in pg.locator('#dFoot > button:visible').all()])
        else: print(name,'| header actions:', [x.inner_text().strip()[:12] for x in pg.locator('#wsActions > button:visible').all()])
        pg.click('#dEscalate'); pg.wait_for_timeout(1200); print(name,'| Escalate opens:', pg.locator('#escForm').count()==1); pg.keyboard.press('Escape'); pg.wait_for_timeout(400)
        if pg.locator('#escForm').count(): pg.evaluate("document.querySelector('.info-modal [data-close], #infoClose')?.click()"); pg.wait_for_timeout(300)
        sel = '#dStatusPill' if pg.locator('#dStatusPill').is_visible() else '#wsStatusSlot select, #dStatus'
        if pg.locator('#dStatusPill').count() and pg.locator('#dStatusPill').is_visible():
            pg.click('#dStatusPill'); pg.wait_for_timeout(900); print(name,'| status list starts with:', pg.locator('#sheet .sheet-item').first.inner_text().strip())
            pg.click('#sheet [data-close-t]'); pg.wait_for_timeout(900); print(name,'| Close Ticket asks what fixed it:', pg.locator('#clForm').count()==1); pg.keyboard.press('Escape'); pg.wait_for_timeout(400)
        pg.evaluate("document.querySelector('[data-tab=\"details\"]')?.click()"); pg.wait_for_timeout(300)
        print(name,'| Details: Copy', pg.locator('#dCopy').count()==1, '· Assign/Remove Me:', pg.locator('#dAssign').inner_text() if pg.locator('#dAssign').count() else None)
        pg.evaluate("document.querySelector('[data-tab=\"files\"]')?.click()"); pg.wait_for_timeout(300)
        print(name,'| Files has Add photo + Attach file:', pg.locator('#phInput').count()==1 and pg.locator('#fileInput').count()==1)
        pg.screenshot(path=f'/tmp/ticket_{name}.png'); c.close()
    print('errors:', errs[:3]); b.close()
