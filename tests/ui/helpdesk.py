from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/?q=helpdesk#q=helpdesk'); pg.wait_for_timeout(3000)
    print('default pod:', pg.locator('.nh-pods button[aria-pressed=true]').inner_text())
    top=pg.get_attribute('#nhStart','data-id'); print('up next:', top)
    # Another technician works the shown ticket today
    r=c.new_page(); c2=b.new_context(); c2.add_cookies([{'name':'as','value':'dwexwick@acme.example','url':B}]); rp=c2.new_page(); rp.goto(B+'/'); rp.wait_for_timeout(1500)
    print('kai note:', rp.evaluate(f"fetch('/api/tickets/{top}/notes',{{method:'POST',headers:{{'content-type':'application/json'}},body:JSON.stringify({{text:'Looked at it',nextSteps:'Call Dana'}})}}).then(r=>r.status)"))
    pg.reload(); pg.wait_for_timeout(3000)
    print('worked on today:', pg.locator('#nhToday').inner_text().replace('\n',' '))
    # Skip replaces the preview in place
    pg.click('#nhSkip'); pg.wait_for_timeout(600)
    top2=pg.get_attribute('#nhStart','data-id'); print('after skip:', top2, '(changed)' if top2!=top else '(SAME)')
    # Temporary Blue, saved Green
    pg.click('.nh-pods button:has-text("Blue")'); pg.wait_for_timeout(400)
    print('temp pod:', pg.locator('.nh-pods button[aria-pressed=true]').inner_text())
    pg.evaluate("fetch('/api/prefs',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({changes:{podDefault:'Green'}})})")
    pg.wait_for_timeout(500); pg.reload(); pg.wait_for_timeout(3000)
    print('fresh visit with saved Green:', pg.locator('.nh-pods button[aria-pressed=true]').inner_text())
    # Start opens the displayed ticket
    shown=pg.get_attribute('#nhStart','data-id'); pg.click('#nhStart'); pg.wait_for_timeout(2500)
    print('start opened:', pg.evaluate("location.hash"), 'shown was', shown)
    # Client Engineers tabs
    ce=c.new_page(); ce.goto(B+'/#q=tier2'); ce.wait_for_timeout(3000)
    print('CE tabs:', [x.replace('\n',' ') for x in ce.locator('#views button').all_inner_texts()], '| selected:', ce.locator('#views button[aria-pressed=true]').inner_text().replace('\n',' '))
    print('errors:', errs[:3]); b.close()
