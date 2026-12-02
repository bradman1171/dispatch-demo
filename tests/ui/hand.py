# Preferences › Phone Hand: right-handed by default; left-handed mirrors the bottom bar, the ticket footer,
# the onsite bars and the chat tab (and its swipes). Desktop doesn't show the setting.
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    d=b.new_context(viewport={'width':1440,'height':900}).new_page(); d.goto(B+'/'); d.wait_for_timeout(3000)
    d.evaluate("document.getElementById('sideSettings').click()"); d.wait_for_timeout(500)
    print('desktop shows Phone Hand:', d.locator('#setHand').is_visible())
    c=b.new_context(**p.devices['iPhone 13']); pg=c.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)[:200]))
    pg.goto(B+'/'); pg.wait_for_timeout(3500)
    xs=lambda sel: [round(x.bounding_box()['x']) for x in pg.locator(sel).all() if x.is_visible()]
    def bar(): return [ (x.get_attribute('id') or x.get_attribute('class').split()[0]) for x in sorted([x for x in pg.locator('#mBarIn > *').all() if x.is_visible()], key=lambda e: e.bounding_box()['x'])]
    print('default right-handed:', 'hand-left' not in (pg.evaluate('document.body.className')), '| bottom bar L→R:', bar(), '| chat tab x:', round(pg.locator('#chatBar').bounding_box()['x']))
    pg.evaluate("document.getElementById('settingsBtn')?.click() || document.getElementById('sideSettings').click()"); pg.wait_for_timeout(600)
    print('phone shows Phone Hand:', pg.locator('#setHand').is_visible(), '| pressed:', pg.locator('#setHand [aria-pressed=true]').inner_text())
    pg.click('#setHand [data-v="left"]'); pg.wait_for_timeout(300); pg.keyboard.press('Escape'); pg.wait_for_timeout(500)
    print('left-handed bottom bar L→R:', bar(), '| chat tab x:', round(pg.locator('#chatBar').bounding_box()['x']))
    pg.screenshot(path='/tmp/hand_left.png')
    pg.goto(B+'/#t=449858'); pg.reload(); pg.wait_for_timeout(3000)
    foot=sorted([x for x in pg.locator('#dFoot > button').all() if x.is_visible()], key=lambda e: e.bounding_box()['x'])
    print('left-handed ticket footer L→R:', [x.get_attribute('aria-label') or x.inner_text().strip() for x in foot])
    pg.screenshot(path='/tmp/hand_left_ticket.png')
    print('remembered after reload:', 'hand-left' in pg.evaluate('document.body.className'))
    # chat tab swipes mirror: swipe left tucks, right opens
    pg.evaluate("document.getElementById('dClose')?.click()"); pg.wait_for_timeout(800)
    pg.evaluate("document.querySelectorAll('.chat-main').forEach(x=>x.classList.remove('flash'))")
    cdp=c.new_cdp_session(pg)
    def swipe(x0,y0,x1,y1):
        cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':x0,'y':y0}]})
        for i in range(1,9): cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x0+(x1-x0)*i/8,'y':y0+(y1-y0)*i/8}]}); pg.wait_for_timeout(16)
        cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]}); pg.wait_for_timeout(700)
    tb=pg.locator('#chatBar').bounding_box(); swipe(tb['x']+30, tb['y']+25, tb['x']+150, tb['y']+25)
    print('left-handed: swipe right opens chat:', pg.locator('.chat-main.open').count()==1)
    pg.evaluate("document.getElementById('chatClose').click()"); pg.wait_for_timeout(600)
    pg.evaluate("document.querySelectorAll('.chat-main').forEach(x=>x.classList.remove('flash'))")
    tb=pg.locator('#chatBar').bounding_box(); swipe(tb['x']+40, tb['y']+25, tb['x']-60, tb['y']+25)
    print('left-handed: swipe left tucks tab:', 'tucked' in pg.locator('.chat-main').get_attribute('class'))
    print('errors:', errs[:3]); b.close()
