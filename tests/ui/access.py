# Access and invitations (sections 1, 2): run with tests/server.js on :8099. python3 tests/ui/access.py
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
def ctx_as(b, who, w=1440, h=900):
    c=b.new_context(viewport={'width':w,'height':h}); c.add_cookies([{'name':'as','value':who,'url':B}]); return c
with sync_playwright() as p:
    b=p.chromium.launch()
    errs=[]
    # 1. Approved user sees the board.
    c=ctx_as(b,'dblackholt@acme.example'); pg=c.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(B+'/'); pg.wait_for_timeout(2500)
    print('della gate hidden:', not pg.is_visible('#accessGate'), '| board visible:', pg.is_visible('main'))
    # 2. Admin screen loads (B1) and User Access lists two active users.
    pg.close(); pg=c.new_page(); pg.goto(B+'/#admin'); pg.wait_for_timeout(2500)
    print('admin title:', pg.text_content('#admTitle'), '| sub:', (pg.text_content('#admSub') or '')[:60])
    pg.click('#admTabs [data-pane="users"]'); pg.wait_for_timeout(1200)
    print('user groups:', [x.strip()[:40] for x in pg.locator('.user-group h4').all_inner_texts()])
    # Add a user (mailto navigation is intercepted).
    pg.route('mailto:*', lambda r: r.abort())
    pg.evaluate("window.__mail=null; const o=Object.getOwnPropertyDescriptor(Location.prototype,'href');")
    pg.fill('#invEmail','new.tech@acme.example'); 
    with pg.expect_request(lambda r: '/api/manage/users' in r.url and r.method=='POST') as rq: pg.click('#invSave')
    pg.wait_for_timeout(800)
    link=pg.text_content('#invDone code'); print('invite link:', link)
    print('pending group:', pg.locator('.user-group').nth(1).inner_text()[:120].replace('\n',' | '))
    pg.screenshot(path='/tmp/shots/users.png')
    c.close()
    # 3. Unlisted user: Access Denied with Sign Out, no board.
    c=ctx_as(b,'stranger@acme.example'); pg=c.new_page(); pg.goto(B+'/'); pg.wait_for_timeout(2500)
    print('stranger:', pg.text_content('#agTitle'), '|', pg.text_content('#agText'), '| signout:', pg.is_visible('#agActions a'), '| main hidden:', pg.evaluate("getComputedStyle(document.querySelector('main')).visibility"))
    pg.screenshot(path='/tmp/shots/denied.png'); c.close()
    # 4. Invitee: signed out -> sign in prompt; wrong account; right account -> pending app blocked -> confirm -> board.
    tok=link.rsplit('/',1)[1]
    c=ctx_as(b,'none'); pg=c.new_page(); pg.goto(B+'/invite/'+tok); pg.wait_for_timeout(1200)
    print('signed out invite:', pg.text_content('h1'))
    c.close()
    c=ctx_as(b,'dwexwick@acme.example'); pg=c.new_page(); pg.goto(B+'/invite/'+tok); pg.wait_for_timeout(1200)
    print('wrong account:', pg.text_content('h1'), '|', pg.text_content('main p')); c.close()
    c=ctx_as(b,'new.tech@acme.example'); pg=c.new_page()
    pg.goto(B+'/'); pg.wait_for_timeout(2000); print('pending app:', pg.text_content('#agTitle'))
    pg.goto(B+'/invite/'+tok); pg.wait_for_timeout(1200); print('right account:', pg.text_content('h1'))
    pg.goto(B+'/invite/'+tok); pg.wait_for_timeout(800); print('preview twice, still:', pg.text_content('h1'))
    pg.click('#confirm'); pg.wait_for_timeout(1200); print('after confirm:', pg.text_content('h1'))
    pg.goto(B+'/'); pg.wait_for_timeout(2500); print('now in app, gate hidden:', not pg.is_visible('#accessGate'))
    pg.goto(B+'/invite/'+tok); pg.wait_for_timeout(1000); print('reuse link:', pg.text_content('h1'))
    c.close()
    # 5. Revocation during an active session.
    c=ctx_as(b,'new.tech@acme.example'); pg=c.new_page(); pg.goto(B+'/'); pg.wait_for_timeout(2000)
    a=ctx_as(b,'dblackholt@acme.example'); ap=a.new_page(); ap.goto(B+'/'); ap.wait_for_timeout(1500)
    r=ap.evaluate("fetch('/api/manage/users/new.tech%40acme.com',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({status:'inactive'})}).then(r=>r.status)")
    print('deactivate:', r)
    pg.evaluate("document.getElementById('refresh')?.click()"); pg.wait_for_timeout(2000)
    print('after deactivation, open session:', pg.text_content('#agTitle'), '|', pg.is_visible('#accessGate'))
    print('page errors:', errs[:5])
    b.close()
