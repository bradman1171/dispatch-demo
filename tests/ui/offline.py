# Offline send queue: a note saved with no connection waits, shows "1 waiting to send", and sends once
# (same Idempotency-Key) when the connection comes back.
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#t=449169'); pg.wait_for_timeout(4000)
    before=pg.evaluate("fetch('/api/tickets/449169').then(r=>r.json()).then(d=>d.notes.length)")
    pg.click('button[data-m="note"]')
    pg.fill('#teNotes','Swapped the switch, lights green.'); pg.fill('#teNext','Check in with Chris tomorrow.')
    c.set_offline(True)
    pg.click('#teSave'); pg.wait_for_timeout(800)
    print('toast:', pg.locator('#toast').inner_text())
    print('pill:', pg.locator('#outbox').inner_text() if pg.locator('#outbox').count() else 'NONE')
    print('queued items:', pg.evaluate("JSON.parse(localStorage.getItem('dispatch.outbox')||'[]').length"))
    c.set_offline(False); pg.wait_for_timeout(2500)
    after=pg.evaluate("fetch('/api/tickets/449169').then(r=>r.json()).then(d=>d.notes.length)")
    print('notes before/after:', before, after)
    print('queue empty:', pg.evaluate("JSON.parse(localStorage.getItem('dispatch.outbox')||'[]').length")==0, '| pill gone:', pg.locator('#outbox').count()==0)
    # flush twice (simulated retry) must not duplicate: re-post same key
    print('errors:', errs[:3]); b.close()

# Photos: one taken offline waits in the queue (IndexedDB) and uploads once when back online.
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#t=449169'); pg.wait_for_timeout(4000)
    before=pg.evaluate("fetch('/api/tickets/449169/files').then(r=>r.json()).then(d=>(d.files||d).length)")
    import base64
    png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==')
    c.set_offline(True)
    inp=pg.locator('input[type=file]').first
    inp.set_input_files(files=[{'name':'switch.png','mimeType':'image/png','buffer':png}]); pg.wait_for_timeout(1500)
    print('photo toast:', pg.locator('#toast').inner_text(), '| pill:', pg.locator('#outbox').inner_text() if pg.locator('#outbox').count() else 'NONE')
    c.set_offline(False); pg.wait_for_timeout(3000)
    after=pg.evaluate("fetch('/api/tickets/449169/files').then(r=>r.json()).then(d=>(d.files||d).length)")
    print('files before/after:', before, after, '| queue empty:', pg.evaluate("JSON.parse(localStorage.getItem('dispatch.outbox')||'[]').length")==0)
    print('errors:', errs[:3]); b.close()
