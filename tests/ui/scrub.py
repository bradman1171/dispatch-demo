# Slide to pick in phone pop-up menus: slide → item lights; lift → 1.2 s bar → chosen; touch elsewhere cancels;
# Long menus (Navigation): right-hand strip = plain scroll; elsewhere no hold; finger near the top/bottom edge scrolls; a quick flick throws the list.
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(**p.devices['iPhone 13']); pg=c.new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:200]))
    pg.goto(B+'/#q=helpdesk'); pg.reload(); pg.wait_for_timeout(3500)
    cdp=c.new_cdp_session(pg)
    T=lambda typ, pts: cdp.send('Input.dispatchTouchEvent',{'type':typ,'touchPoints':pts})
    def box(sel, i=0): return pg.locator(sel).nth(i).bounding_box()
    pg.evaluate("document.getElementById('mBoardBtn').click()"); pg.wait_for_timeout(700)
    print('navigation open:', pg.locator('#sheet').count()==1, '| scrolls:', pg.evaluate("(()=>{const s=document.getElementById('sheet');return s.scrollHeight>s.clientHeight})()"))
    # normal swipe scrolls, nothing lit
    a=box('#sheet .sheet-item',3); x=a['x']+100; y=a['y']+a['height']/2
    top0=pg.evaluate("document.getElementById('sheet').scrollTop")
    T('touchStart',[{'x':x,'y':y}])
    for i in range(1,8): T('touchMove',[{'x':x,'y':y-i*35}]); pg.wait_for_timeout(16)
    T('touchEnd',[]); pg.wait_for_timeout(600)
    print('quick flick: scrolled:', pg.evaluate("document.getElementById('sheet').scrollTop")>top0+40, '| nothing lit:', pg.locator('#sheet .scrub-hl').count()==0, '| still open:', pg.locator('#sheet').count()==1)
    pg.evaluate("document.getElementById('sheet').scrollTop=0"); pg.wait_for_timeout(200)
    # slow drag on the right-hand strip: a plain scroll, nothing lit
    sr=pg.evaluate("(()=>{const b=document.getElementById('sheet').getBoundingClientRect();return [b.right,b.top,b.bottom]})()")
    xs=sr[0]-30; ys=sr[2]-80
    T('touchStart',[{'x':xs,'y':ys}]); pg.wait_for_timeout(150)
    for i in range(1,15): T('touchMove',[{'x':xs,'y':ys-i*14}]); pg.wait_for_timeout(40)
    lit=pg.locator('#sheet .scrub-hl').count(); T('touchEnd',[]); pg.wait_for_timeout(600)
    print('right strip: scrolls the menu:', pg.evaluate("document.getElementById('sheet').scrollTop")>40, '| page behind stays put:', pg.evaluate('scrollY')==0, '| nothing lit:', lit==0, '| still open:', pg.locator('#sheet').count()==1)
    # at the top of the menu, pulling down on the strip must not scroll the page either
    pg.evaluate("document.getElementById('sheet').scrollTop=0; window.scrollTo(0,0)"); pg.wait_for_timeout(100)
    T('touchStart',[{'x':xs,'y':sr[1]+200}])
    for i in range(1,10): T('touchMove',[{'x':xs,'y':sr[1]+200+i*15}]); pg.wait_for_timeout(30)
    T('touchEnd',[]); pg.wait_for_timeout(400)
    print('right strip at top: page behind stays put:', pg.evaluate('scrollY')==0, '| menu still at top:', pg.evaluate("document.getElementById('sheet').scrollTop")==0)
    pg.evaluate("document.getElementById('sheet').scrollTop=0"); pg.wait_for_timeout(200)
    # finger slides down to the bottom edge and rests there: the list scrolls by itself
    r=pg.evaluate("(()=>{const b=document.getElementById('sheet').getBoundingClientRect();return [b.top,b.bottom]})()")
    a=box('#sheet .sheet-item',2); x=a['x']+100
    T('touchStart',[{'x':x,'y':a['y']+10}]); pg.wait_for_timeout(30)
    for i in range(1,9): T('touchMove',[{'x':x,'y':a['y']+10+(r[1]-12-a['y']-10)*i/8}]); pg.wait_for_timeout(30)
    pg.wait_for_timeout(700); s1=pg.evaluate("document.getElementById('sheet').scrollTop"); lit1=pg.locator('#sheet .scrub-hl').count()==1
    for i in range(1,9): T('touchMove',[{'x':x,'y':r[1]-12-(r[1]-r[0]-24)*i/8}]); pg.wait_for_timeout(30)
    pg.wait_for_timeout(900); s2=pg.evaluate("document.getElementById('sheet').scrollTop")
    print('finger at bottom scrolls down:', s1>60, '| finger at top scrolls back up:', s2<s1, '| lit while scrolling:', lit1)
    T('touchCancel',[]); pg.wait_for_timeout(200)
    pg.evaluate("document.getElementById('sheet').scrollTop=0"); pg.wait_for_timeout(200)
    # hold, then slide to Senior Help Desk
    items=pg.locator('#sheet .sheet-item'); names=[t.strip() for t in items.all_inner_texts()]
    i0=names.index(next(n for n in names if 'My Tickets' in n)); i1=names.index(next(n for n in names if 'Senior' in n))
    a=box('#sheet .sheet-item',i0); b1=box('#sheet .sheet-item',i1)
    T('touchStart',[{'x':a['x']+100,'y':a['y']+a['height']/2}]); pg.wait_for_timeout(30)
    steps=12
    for i in range(1,steps+1): T('touchMove',[{'x':a['x']+100,'y':a['y']+a['height']/2+(b1['y']-a['y'])*i/steps}]); pg.wait_for_timeout(35)
    print('slide (no hold) lights:', pg.locator('#sheet .scrub-hl').inner_text().strip())
    T('touchEnd',[]); pg.wait_for_timeout(300)
    print('after lift: still open, bar running:', pg.locator('#sheet').count()==1 and pg.locator('#sheet .scrub-go').count()==1)
    pg.wait_for_timeout(1300)
    print('after 1.2 s: chosen ->', pg.locator('#sheet').count()==0, pg.evaluate('location.hash'), pg.locator('#mBoardName').inner_text())
    # status pop on a ticket: slide, lift, then touch elsewhere cancels
    pg.goto(B+'/#t=449858'); pg.reload(); pg.wait_for_timeout(3000)
    pg.click('#dStatusPill'); pg.wait_for_timeout(900)
    a=box('#sheet .sheet-item',2); b2=box('#sheet .sheet-item',3)
    T('touchStart',[{'x':a['x']+60,'y':a['y']+10}]); pg.wait_for_timeout(400)
    for i in range(1,6): T('touchMove',[{'x':a['x']+60,'y':a['y']+10+(b2['y']-a['y'])*i/5}]); pg.wait_for_timeout(20)
    T('touchEnd',[]); pg.wait_for_timeout(300)
    lit=pg.locator('#sheet .scrub-go').inner_text().strip() if pg.locator('#sheet .scrub-go').count() else None
    h=box('#sheet .sheet-head'); T('touchStart',[{'x':h['x']+30,'y':h['y']+10}]); T('touchEnd',[]); pg.wait_for_timeout(1500)
    print('lit', lit, '| touch elsewhere cancels:', pg.locator('#sheet').count()==1 and pg.locator('#sheet .scrub-go').count()==0)
    # tap chooses straight away
    pg.locator('#sheet .sheet-item').nth(0).tap(); pg.wait_for_timeout(900)
    print('tap Close Ticket… opens it now:', pg.locator('#clForm').count()==1)
    print('errors:', errs[:3]); b.close()
