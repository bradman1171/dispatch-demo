# Unsaved draft protection and save safety in the ticket workspace (desktop).
# Run: node tests/server.js  (sample mode on :8099), then  python3 tests/ui/drafts.py
# Needs: pip install playwright && playwright install chromium  (or set CHROME=/path/to/chrome)
import os
from playwright.sync_api import sync_playwright

BASE = os.environ.get('BASE', 'http://localhost:8099')
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
fails = 0
def ok(c, m):
    global fails
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: fails += 1

T1, T2 = 450144, 450300
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME) if os.path.exists(CHROME) else p.chromium.launch()
    pg = b.new_page(viewport={'width': 1670, 'height': 950})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(f'{BASE}/#t={T1}'); pg.reload(); pg.wait_for_timeout(2500)
    pg.evaluate("document.getElementById('dNote')?.click()"); pg.wait_for_timeout(500)

    # Save buttons name the ticket the entry goes to
    labels = pg.evaluate("[document.getElementById('teSaveClose').textContent, document.getElementById('teSave').textContent]")
    ok(labels == ['Save and Go Back', 'Save and Stay'], f'save buttons read Save and Go Back / Save and Stay: {labels}')

    # Typing autosaves a draft in this browser
    pg.locator('#teNotes').click(); pg.keyboard.type('Rebuilt the Outlook profile')
    pg.locator('#teNext').click(); pg.keyboard.type('Call Monday')
    pg.wait_for_timeout(700)
    ok(pg.evaluate(f"!!localStorage.getItem('dispatch.draft.{T1}')"), 'draft autosaved')

    # Leaving with a draft asks first; Keep editing stays
    pg.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'}))"); pg.wait_for_timeout(400)
    ok(pg.locator('#infoModal').is_visible() and 'Unsaved entry' in pg.inner_text('#infoTitle'), 'Esc with a draft asks first')
    ok(pg.evaluate("document.getElementById('infoModal').contains(document.activeElement)"), 'focus moved into the dialog')
    pg.click('#wsKeep'); pg.wait_for_timeout(300)
    ok(pg.input_value('#teNotes') == 'Rebuilt the Outlook profile', 'Keep editing keeps the text')

    # Leave, keep the draft -> comes back when the ticket is reopened
    pg.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'}))"); pg.wait_for_timeout(400)
    pg.click('#wsLater'); pg.wait_for_timeout(800)
    ok(not pg.evaluate("document.getElementById('drawer').classList.contains('open')"), 'left the ticket')
    pg.goto(f'{BASE}/#t={T1}'); pg.reload(); pg.wait_for_timeout(2500)
    pg.wait_for_timeout(300)
    ok(pg.input_value('#teNotes') == 'Rebuilt the Outlook profile' and pg.input_value('#teNext') == 'Call Monday', 'draft restored after a reload')
    ok(pg.locator('#teRestored').count() == 1, 'says the draft was restored')

    # A failed save keeps the draft (here and stored) and shows the error by the buttons
    pg.route('**/api/tickets/*/notes', lambda r: r.fulfill(status=503, content_type='application/json', body='{"error":"ConnectWise is busy (rate limit). Try again in a minute.","code":"rate-limited"}'))
    pg.evaluate("document.getElementById('teForm').querySelector('.te-mode [data-m=\"note\"]')?.click()"); pg.wait_for_timeout(200)
    pg.evaluate("document.getElementById('teSave').click()"); pg.wait_for_timeout(800)
    ok('busy' in pg.inner_text('#teErr'), 'error shown beside the buttons: ' + pg.inner_text('#teErr'))
    ok(pg.input_value('#teNotes') == 'Rebuilt the Outlook profile' and pg.evaluate(f"!!localStorage.getItem('dispatch.draft.{T1}')"), 'draft kept after a failed save')
    pg.unroute('**/api/tickets/*/notes')

    # A retry of the same draft sends the same Idempotency-Key (can't save twice)
    keys = []
    def grab(route):
        keys.append(route.request.headers.get('idempotency-key')); route.continue_()
    pg.route('**/api/tickets/*/notes', grab)
    pg.evaluate("document.getElementById('teSave').disabled=false; document.getElementById('teSave').click()"); pg.wait_for_timeout(1500)
    ok(len(keys) >= 1 and keys[0], f'save sends an Idempotency-Key ({keys[:1]})')
    ok(not pg.evaluate(f"localStorage.getItem('dispatch.draft.{T1}')"), 'draft cleared once saved')

    # Discard
    pg.locator('#teNotes').click(); pg.keyboard.type('throwaway'); pg.wait_for_timeout(600)
    pg.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'}))"); pg.wait_for_timeout(400)
    pg.click('#wsDiscard'); pg.wait_for_timeout(500)
    ok(not pg.evaluate(f"localStorage.getItem('dispatch.draft.{T1}')"), 'Discard removes the stored draft')
    ok(not errs, f'no page errors {errs}')
    b.close()
raise SystemExit(1 if fails else 0)
