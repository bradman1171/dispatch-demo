# Untracked Today: a gap suggests the ticket you were working, and Use picks it in Add Time.
from playwright.sync_api import sync_playwright
from datetime import datetime, timedelta, timezone
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}, timezone_id='America/Boise'); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    # Fake "now" three hours ahead so today has an untracked gap after the work began.
    pg.clock.install(time=datetime.now(timezone.utc)+timedelta(hours=3))
    pg.goto(B+'/'); pg.wait_for_timeout(3000)
    print('start work:', pg.evaluate("fetch('/api/work',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'start',ticketId:449169})}).then(r=>r.status)"))
    pg.evaluate("document.getElementById('mytimeBtn').click()"); pg.wait_for_timeout(3500)
    ut=pg.locator('.mt-untracked')
    print('untracked:', ut.inner_text()[:200].replace('\n',' | ') if ut.count() else 'none (outside work hours)')
    if pg.locator('[data-ut]').count():
        pg.locator('[data-ut]').last.click(); pg.wait_for_timeout(2500)
        print('Add Time ticket picked:', pg.input_value('#qtTicket'))
    print('errors:', errs[:3]); b.close()
