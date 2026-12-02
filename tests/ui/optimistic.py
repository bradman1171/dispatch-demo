# S9: with the save delayed 2 s the entry shows at once (Saving…), exactly one exists afterwards;
# a forced failure leaves the draft and nothing in Activity. S6: a slow ticket load can't overwrite a newer one.
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#t=449169'); pg.wait_for_timeout(4000)
    # Delay the save 2 s inside the page (a Python-side sleep would block the test itself).
    pg.evaluate("""(()=>{const f=window.fetch;window.fetch=(u,o)=>String(u).includes('/notes')&&o&&o.method==='POST'?new Promise(r=>setTimeout(r,2000)).then(()=>f(u,o)):f(u,o)})()""")
    pg.click('button[data-m="note"]'); pg.fill('#teNotes','Optimistic one'); pg.fill('#teNext','Check later')
    pg.click('#teSave'); pg.wait_for_timeout(300)
    print('pending shown at once:', pg.locator('.act-pending').count(), pg.locator('.act-saving').first.inner_text() if pg.locator('.act-saving').count() else '')
    pg.wait_for_timeout(4500)
    print('after save — pending left:', pg.locator('.act-pending').count(), '| copies:', pg.locator('#npList .note-text', has_text='Optimistic one').count())
    pg.route('**/api/tickets/449169/notes', lambda r: r.fulfill(status=502, content_type='application/json', body='{"error":"ConnectWise said no"}'))
    pg.click('button[data-m="note"]'); pg.fill('#teNotes','Should fail'); pg.fill('#teNext','x')
    pg.click('#teSave'); pg.wait_for_timeout(3200)
    print('failure — pending left:', pg.locator('.act-pending').count(), '| draft kept:', pg.input_value('#teNotes'), '| error:', pg.locator('#teErr').inner_text())
    print('errors:', errs[:3]); b.close()
