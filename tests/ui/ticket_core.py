# New Ticket defaults, entry footer, Working on This (sections 3-5): run with tests/server.js on :8099.
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/'); pg.wait_for_timeout(2500)
    # New Ticket defaults
    pg.click('#newBtn'); pg.wait_for_timeout(1200)
    st=pg.evaluate("({board: document.getElementById('qkBoard').selectedOptions[0]?.textContent, assign: qkAssign.checked, open: qkOpenAfter.checked, working: qkWorking.checked})")
    print('fresh form:', st)
    pg.check('#qkAssign'); pg.check('#qkWorking'); print('working selects both:', pg.evaluate("[qkAssign.checked,qkOpenAfter.checked]"))
    pg.uncheck('#qkWorking'); print('cleared restores:', pg.evaluate("[qkAssign.checked,qkOpenAfter.checked]"))
    # Create with working on
    pg.fill('#qkCompany','Ives Stillwater Dental Care'); pg.wait_for_timeout(1200)
    pg.fill('#qkSummary','Test printer offline'); pg.fill('#qkDescNext','Call the user back')
    pg.check('#qkWorking')
    pg.click('#qkCreate'); pg.wait_for_timeout(3500)
    w=pg.evaluate("fetch('/api/work').then(r=>r.json())")
    print('working after create:', w['working'] and (w['working']['ticketId'], w['working']['summary']))
    print('drawer open full:', pg.evaluate("document.getElementById('drawer').classList.contains('open') && location.hash"))
    print('button:', pg.text_content('#dOnsite'))
    print('footer:', pg.text_content('#teSaveClose'), '|', pg.text_content('#teSave'), '|', pg.text_content('#teReleaseWrap').strip())
    print('footer status selector gone:', pg.evaluate("!document.getElementById('teStatus')"), '| header status:', pg.is_visible('#dStatus') or pg.is_visible('#dStatusPill'))
    pg.screenshot(path='/tmp/shots/ticket.png')
    # Re-open the form: fresh defaults again
    pg.keyboard.press('Escape'); pg.wait_for_timeout(500)
    pg.click('#newBtn'); pg.wait_for_timeout(800)
    print('next fresh form:', pg.evaluate("[qkAssign.checked,qkOpenAfter.checked,qkWorking.checked, document.getElementById('qkBoard').selectedOptions[0]?.textContent]"))
    print('errors:', errs[:5]); b.close()
