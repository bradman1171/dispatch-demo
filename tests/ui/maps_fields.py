# Hudu links, onsite Maps (iPhone → Apple Maps app, Android → Maps app via geo:; directions only, I'm here still checks in), Priority/Board dropdowns.
# Sample mode. Run `node tests/server.js`, then `python3 tests/ui/maps_fields.py`.
import json
from datetime import datetime, timezone, timedelta
from playwright.sync_api import sync_playwright
res=[]
def ok(c,m): c=bool(c); res.append(c); print('PASS' if c else 'FAIL', m)
IPHONE='Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
ANDROID='Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'
now=datetime.now(timezone.utc); since=(now-timedelta(minutes=10)).isoformat()
def enroute(co):
  up=(datetime.now(timezone.utc)+timedelta(seconds=5)).isoformat()
  return {'email':'me','name':'Della','on':True,'since':since,'updated':up,'site':None,'enRoute':{'company':co,'at':since,'ticket':None},'current':None,'tickets':[]}
with sync_playwright() as p:
  b=p.chromium.launch()
  # ---- Hudu links (API) ----
  c=b.new_context(); pg=c.new_page(); pg.goto('http://localhost:8099/'); pg.wait_for_timeout(1500)
  for co,want in [('Garrick Ravenna General Contractors','3ff1dcf495b6'),('RIVERBEND9s Communication','92f04b87bc36'),('Acme','acme-caddcd948bc2'),('Clearbreath Health Network','6d4f99d2a543'),('Brennan Holt Inc','brennan-holt-inc-e75eae03cf47')]:
    u=pg.evaluate(f"fetch('/api/site?company='+encodeURIComponent({json.dumps(co)})).then(r=>r.json()).then(d=>d.hudu&&d.hudu.url)")
    ok(bool(u) and want in u, f'Hudu link for {co}: {u}')
  c.close()
  # ---- Maps ----
  for ua,tag,host in [(IPHONE,'iphone','maps.apple.com'),(ANDROID,'android','www.google.com/maps/dir')]:
    for co,multi in [('Vale Steel',False),('Tolland Therapeutics Inc',True),('Forsythe Cafe',False)]:
      c=b.new_context(viewport={'width':402,'height':874},is_mobile=True,has_touch=True,user_agent=ua); pg=c.new_page()
      errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
      pg.add_init_script("window.__opened=[];window.open=(u,n)=>{window.__opened.push(u);return {opener:null}};const ac=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(/^(maps|geo|https):/.test(this.href)&&/maps|geo/.test(this.href)){window.__opened.push(this.href);return;}return ac.call(this)};")
      pg.goto('http://localhost:8099/'); pg.wait_for_timeout(1200)
      pg.evaluate(f"localStorage.setItem('dispatch.onsiteMe', {json.dumps(json.dumps(enroute(co)))})")
      pg.goto('http://localhost:8099/#q=onsite'); pg.reload(); pg.wait_for_timeout(2500)
      btn=pg.locator('#ovMaps'); ok(btn.is_visible() and ('Apple' if tag=='iphone' else 'Google') in btn.inner_text(), f'{tag} {co}: Maps button under Choose a different site ({btn.inner_text()!r})')
      if co=='Vale Steel' and tag=='iphone': pg.screenshot(path='/tmp/r76_maps.png')
      btn.click(); pg.wait_for_timeout(800)
      if multi:
        n=pg.locator('.maps-site').count(); ok(n==4, f'{tag} {co}: site chooser lists {n} sites')
        if tag=='iphone': pg.screenshot(path='/tmp/r76_pick.png')
        pg.locator('.maps-site', has_text='Melton').click(); pg.wait_for_timeout(1500)
      else: pg.wait_for_timeout(1000)
      op=pg.evaluate("window.__opened")
      want={'Vale Steel':'4056','Tolland Therapeutics Inc':'6560','Forsythe Cafe':'Forsythe'}[co]
      scheme = 'maps://' if tag=='iphone' else 'geo:'
      ok(len(op)==1 and op[0].startswith(scheme) and want in op[0].replace('%20',' '), f'{tag} {co}: opened the Maps app {op[0][:90] if op else None}')
      st=json.loads(pg.evaluate("localStorage.getItem('dispatch.onsiteMe')"))
      ok(st.get('enRoute',{}).get('company')==co, f'{tag} {co}: still en route after Maps (I\'m here checks in)')
      ok(not errs, f'{tag} {co}: no errors {errs[:1]}')
      c.close()
  # ---- Priority / Board dropdowns ----
  for vw,tag in [(1440,'d'),(402,'m')]:
    c=b.new_context(viewport={'width':vw,'height':900},is_mobile=vw<700,has_touch=vw<700); pg=c.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.on('dialog', lambda d: d.accept())
    tid=450768 if tag=='d' else 450859
    pg.goto(f'http://localhost:8099/#t={tid}'); pg.reload(); pg.wait_for_timeout(3000)
    if tag=='m': pg.locator('.d-tabs [data-tab=details]').click(); pg.wait_for_timeout(500)
    ps=pg.locator('#dPriority'); bs=pg.locator('#dBoard')
    ok(ps.count()==1 and bs.count()==1 and pg.locator('#dPriority option').count()>=3 and pg.locator('#dBoard option').count()>=4, f'{tag}: Priority and Board are dropdowns with ConnectWise options')
    if tag=='d':
      brief=pg.inner_text('#wsBrief'); ok('Priority' not in brief and 'Helpdesk' not in brief.split('BOARD')[1][:20] if 'BOARD' in brief else True, f'{tag}: brief strip shows only the chosen board')
      pg.screenshot(path='/tmp/r76_fields.png')
    cur=ps.input_value(); new=[o for o in pg.evaluate("[...document.querySelectorAll('#dPriority option')].map(o=>o.value)") if o!=cur][0]
    ps.select_option(new); pg.wait_for_timeout(2500)
    t=pg.evaluate(f"fetch('/api/tickets/{tid}').then(r=>r.json())")
    ok(str(t['priorityId'])==new, f'{tag}: priority saved ({t["priority"]})')
    if tag=='m': pg.locator('.d-tabs [data-tab=details]').click(); pg.wait_for_timeout(500)
    pg.locator('#dBoard').select_option(label='Onsite'); pg.wait_for_timeout(2500)
    t=pg.evaluate(f"fetch('/api/tickets/{tid}').then(r=>r.json())")
    ok(t['board']=='Onsite' and t['status'], f'{tag}: moved to Onsite, status {t["status"]}')
    if tag=='m': pg.locator('.d-tabs [data-tab=details]').click(); pg.wait_for_timeout(500)
    ok(pg.locator('#dBoard').input_value()==str(t['boardId']), f'{tag}: dropdown shows the new board after refresh')
    sw=pg.evaluate("()=>[document.documentElement.scrollWidth,innerWidth]"); ok(sw[0]<=sw[1], f'{tag}: no sideways overflow {sw}')
    if tag=='m': pg.screenshot(path='/tmp/r76_fields_m.png')
    ok(not errs, f'{tag}: no errors {errs[:1]}')
    c.close()
  b.close()
print('RESULT',sum(res),'/',len(res))
