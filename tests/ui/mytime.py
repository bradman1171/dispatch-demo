# My Time (Day / 3 days / Week, List + Calendar): run `node tests/server.js`, then `python3 tests/ui/mytime.py`.
# Mocks /api/mytime with a fixed week: long titles, empty days, after-hours, past-midnight, 5 overlapping entries (4+ lanes).
import json, sys, re
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright
TZ=ZoneInfo('America/Boise')
def t(d, hm):  # local Nov d 2026, "HH:MM" -> ISO UTC
  h,m=map(int,hm.split(':')); return datetime(2026,11,d,h,m,tzinfo=TZ).astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
E=[]
def add(d,a,b,summ,co='Irving CPA',bill=True,tid=None,internal=False,d2=None):
  E.append({'id':f'x{len(E)}','start':t(d,a),'end':t(d2 or d,b),'ticketId':tid if tid is not None else (None if internal else 449000+len(E)),'summary':summ,'company':'' if internal else co,'workType':'Remote Support','notes':'','billable':bill and not internal,'internal':internal,'code':summ if internal else None})
add(23,'08:00','10:00','Workstation setup',co='Abernathy')
add(23,'10:00','11:00','VPN troubleshooting',co='Abernathy')
add(24,'08:00','09:30','Mailbox migration',bill=False)
add(24,'09:30','10:00','Team handoff',internal=True)
add(24,'23:00','01:00','Overnight server patching for Clearbreath Health Network',co='Clearbreath Health Network',d2=25)
add(25,'08:00','08:30','MFA reset')
add(25,'08:30','09:30','Printer troubleshooting',co='Abernathy')
add(25,'09:45','11:15','Shared mailbox access')
add(25,'11:15','11:45','Team handoff',internal=True)
add(25,'13:00','13:05','Quick password reset',co='Abernathy')
add(25,'13:00','14:00','Firewall firmware update and VPN tunnel rebuild for the Boise and Meridian offices after the ISP change',co='Fairmont Larkspur')
add(25,'13:30','14:15','Laptop replacement',co='Jasperton Snacks')
add(25,'13:10','13:40','Printer toner swap',co='Abernathy')
add(25,'13:35','13:50','Badge reader reset',co='Jasperton Snacks')
add(25,'19:00','20:30','After-hours exchange migration cutover',co='Irving CPA')
def mock(route):
  u=route.request.url
  from urllib.parse import urlparse, parse_qs
  q=parse_qs(urlparse(u).query); f=q['from'][0]; to=q['to'][0]
  ents=[e for e in E if f<=e['start']<to]
  route.fulfill(status=200, content_type='application/json', body=json.dumps({'me':{'identifier':'dblackholt','name':'Della Blackholt'},'entries':ents,'schedule':[],'workday':{'start':'08:00','end':'17:00','days':[1,2,3,4,5]}}))
res=[]
def ok(c,msg): res.append(c); print(('PASS' if c else 'FAIL'),msg)
with sync_playwright() as p:
  b=p.chromium.launch()
  for vw,vh,tag in [(1400,900,'d'),(390,844,'m')]:
    c=b.new_context(viewport={'width':vw,'height':vh},is_mobile=vw<700,has_touch=vw<700,timezone_id='America/Boise',color_scheme='dark')
    c.add_init_script("localStorage.setItem('gauges.theme','dark')")
    pg=c.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.clock.install(time=datetime(2026,11,25,10,30,tzinfo=TZ))  # the mocked week: today is Wed Nov 25
    pg.route('**/api/mytime?*',mock)
    pg.goto('http://localhost:8099/#q=helpdesk'); pg.reload(); pg.wait_for_timeout(2500)
    pg.evaluate("()=>{const b=document.getElementById('mytimeBtn'); b.click()}"); pg.wait_for_timeout(1500)
    ok(pg.evaluate("()=>document.querySelector('#mtSeg [aria-pressed=true]').dataset.v")=='1', f'{tag} opens on Day')
    head=pg.inner_text('.mt2-dhead h3'); ok('Wednesday' in head, f'{tag} today selected: {head}')
    pg.screenshot(path=f'/tmp/mytime_{tag}_day.png', full_page=True)
    # totals: day sidebar/picker vs Day main
    day_tot=pg.inner_text('.mt3-total strong')+' logged'
    # review row
    rv=pg.locator('.mt2-review')
    ok(rv.count()==1 and 'Overlap' in rv.inner_text() and 'gap' in rv.inner_text(), f'{tag} review row: {rv.inner_text()[:90] if rv.count() else None}')
    # gap -> Add time prefilled
    pg.locator('.mt2-review [data-gap]').first.click(); pg.wait_for_timeout(900)
    qt=pg.evaluate("()=>{const q=document.getElementById('qt');return q&&!q.hidden?(document.getElementById('qtStart')?.value+'-'+document.getElementById('qtEnd')?.value):null}")
    ok(qt is not None, f'{tag} gap opens Add time prefilled {qt}')
    pg.keyboard.press('Escape'); pg.wait_for_timeout(500)
    if pg.evaluate("()=>{const q=document.getElementById('qt');return q&&!q.hidden}"): pg.evaluate("()=>document.getElementById('qtCancel')?.click()"); pg.wait_for_timeout(400)
    # overlap -> picker with 3 entries
    pg.locator('.mt2-review [data-ov]').first.click(); pg.wait_for_timeout(400)
    n=pg.locator('#mtPop [data-ovent]').count(); ok(n==5, f'{tag} overlap shows {n} entries together')
    pg.screenshot(path=f'/tmp/mytime_{tag}_ov.png')
    pg.locator('#mtPop [data-ovent]', has_text='Firewall').click(); pg.wait_for_timeout(300)
    ok('Firewall' in pg.inner_text('#mtPop'), f'{tag} pick opens that entry')
    pg.locator('#mtPopX').click()
    # after hours visible
    ok(pg.locator('.mt2-row .mt2-after').count()>=1, f'{tag} after-hours entry tagged in Day')
    # Week
    pg.locator('#mtSeg [data-v="7"]').click(); pg.wait_for_timeout(800)
    pg.screenshot(path=f'/tmp/mytime_{tag}_week.png', full_page=True)
    rows=pg.evaluate("()=>[...document.querySelectorAll('.mt2-wrow')].map(r=>({sel:r.classList.contains('sel'),log:r.querySelector('.c-log b')?.textContent||'',rev:r.querySelector('.c-rev em')?.textContent||''}))")
    ok(len(rows)==7, f'{tag} week has 7 rows'); ok(rows[2]['sel'], f'{tag} Wed highlighted')
    ok(rows[2]['log']==day_tot.replace(' logged',''), f'{tag} week Wed {rows[2]["log"]} == day {day_tot}')
    wk=pg.inner_text('.mt2-wtot'); print('  week tot:',wk.replace('\n',' '))
    # 3 days from Week (anchor Wed) -> Mon–Wed
    pg.locator('#mtSeg [data-v="3"]').click(); pg.wait_for_timeout(800)
    lbl=pg.inner_text('#mtRangeLbl'); ok('23' in lbl and '25' in lbl, f'{tag} 3 days includes Wed: {lbl}')
    cols=pg.evaluate("()=>[...document.querySelectorAll('.mt2-colh span')].map(s=>s.textContent)")
    ok(cols[0].startswith(rows[0]['log']) and cols[1].startswith(rows[1]['log']) and cols[2].startswith(rows[2]['log']), f'{tag} 3-day totals match week {cols}')
    ok(pg.locator('.mt2-col').nth(2).locator('.mt2-flag').count()>=2, f'{tag} gap/overlap rows in Wed column')
    pg.screenshot(path=f'/tmp/mytime_{tag}_3d.png', full_page=True)
    # Week -> click Tuesday opens Day Tue
    pg.locator('#mtSeg [data-v="7"]').click(); pg.wait_for_timeout(600)
    pg.locator('.mt2-wrow').nth(1).click(); pg.wait_for_timeout(700)
    ok(pg.evaluate("()=>document.querySelector('#mtSeg [aria-pressed=true]').dataset.v")=='1' and 'Tuesday' in pg.inner_text('.mt2-dhead h3'), f'{tag} week row opens Day')
    ok(not pg.locator('#mtToday').is_hidden(), f'{tag} Today shown on another date')
    # empty day (Thu)
    pg.locator('#mtNext').click(); pg.wait_for_timeout(300); pg.locator('#mtNext').click(); pg.wait_for_timeout(700)
    ok('No time logged' in pg.inner_text('.mt2-main'), f'{tag} empty day message')
    pg.locator('#mtToday').click(); pg.wait_for_timeout(600)
    # company filter
    pg.locator('#mtFilterBtn').click(); pg.wait_for_timeout(300)
    pg.locator('#mtFilterPop [data-co="Abernathy"]').click(); pg.wait_for_timeout(700)
    ok('Abernathy' in pg.inner_text('#mtFilterLbl') and pg.locator('.mt2-cochip').count()==1, f'{tag} company filter shows name')
    ok(all('Abernathy' in x for x in pg.evaluate("()=>[...document.querySelectorAll('.mt2-row .c-co')].map(x=>x.textContent)")), f'{tag} only Abernathy rows')
    pg.locator('[data-clearco]').click(); pg.wait_for_timeout(500)
    sw=pg.evaluate("()=>[document.documentElement.scrollWidth,innerWidth]"); ok(sw[0]<=sw[1], f'{tag} no sideways scroll {sw}')
    # ---- Calendar layout ----
    pg.locator('#mtSeg [data-v="1"]').click(); pg.wait_for_timeout(500)
    pg.locator('#mtLayout [data-layout=visual]').click(); pg.wait_for_timeout(800)
    ok(pg.locator('.mt5-calendar').count()==1 and pg.locator('.mt3-summary.compact').count()==1 and pg.locator('.mt3-where').count()==0, f'{tag} Calendar: grid + compact summary (no breakdown)')
    ok(pg.inner_text('.mt3-total strong')+' logged'==day_tot, f'{tag} Calendar Day total matches List ({day_tot})')
    blocks=pg.locator('.mt5-event[data-ent]').count(); groups=pg.evaluate("()=>[...document.querySelectorAll('[data-cal-overlap]')].map(b=>b.getAttribute('aria-label'))")
    print('  blocks',blocks,'groups',groups)
    ok(len(groups)==1 and '5' in groups[0], f'{tag} dense overlap (4+ lanes) shown as one group of 5')
    pg.locator('[data-cal-overlap]').first.click(); pg.wait_for_timeout(400)
    ok(pg.locator('#mtPop [data-ovent]').count()==5, f'{tag} group opens the picker with all 5 entries')
    pg.locator('#mtPop [data-ovent]', has_text='Badge reader').click(); pg.wait_for_timeout(300)
    ok('Badge reader' in pg.inner_text('#mtPop') and 'Open Ticket' in pg.inner_text('#mtPop'), f'{tag} picking one opens its details with Open ticket')
    pg.locator('#mtPopX').click()
    ok(pg.locator('.mt5-event[data-ent]', has_text='Overnight server patching').count()==1 and 'across midnight' in pg.locator('.mt5-event[data-ent]', has_text='Overnight').inner_text(), f'{tag} carry-over from Tuesday shown on Wednesday, marked')
    ok(pg.locator('.mt5-event.nonbill').count()>=1, f'{tag} non-billable blocks styled')
    ev=pg.locator('.mt5-event[data-ent]', has_text='After-hours exchange'); ok(ev.count()==1, f'{tag} after-hours 7 PM entry inside the grid (range expanded)')
    ev.click(); pg.wait_for_timeout(300); ok('After-hours exchange' in pg.inner_text('#mtPop'), f'{tag} block opens entry details'); pg.locator('#mtPopX').click()
    slot=pg.locator('[data-cal-add]').nth(6); lab=slot.get_attribute('aria-label'); slot.click(); pg.wait_for_timeout(800)
    qv=pg.evaluate("()=>[document.getElementById('qtDate')?.value,document.getElementById('qtStart').value,document.getElementById('qtEnd').value,!document.getElementById('qt').hidden,document.getElementById('qtNext').value]")
    sh,sm=map(int,qv[1].split(':')); eh,em=map(int,qv[2].split(':'))
    ok(qv[3] and (eh*60+em)-(sh*60+sm)==30 and qv[0]=='2026-11-25' and qv[4]=='', f'{tag} slot "{lab}" opens Add time {qv[:3]} (30 min, Next steps empty)')
    pg.evaluate("()=>document.getElementById('qtCancel')?.click()"); pg.wait_for_timeout(400)
    if pg.evaluate("()=>!document.getElementById('qt').hidden"): pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
    for v,nm in [('3','3 days'),('7','Week')]:
      pg.locator(f'#mtSeg [data-v="{v}"]').click(); pg.wait_for_timeout(700)
      heads=pg.evaluate("()=>[...document.querySelectorAll('.mt5-dayhead span')].map(s=>s.textContent.replace(' logged',''))")
      want=[r['log'] or '0m' for r in rows][:7] if v=='7' else [r['log'] or '0m' for r in rows][0:3]
      ok(len(heads)==int(v) and [h if h!='0m' else '0m' for h in heads]==[w if w else '0m' for w in want], f'{tag} Calendar {nm} column totals match List week {heads}')
      sw=pg.evaluate("()=>[document.documentElement.scrollWidth,innerWidth]"); ok(sw[0]<=sw[1], f'{tag} Calendar {nm}: no page-wide sideways scroll {sw}')
    pg.screenshot(path=f'/tmp/mytime_{tag}_cal_week.png', full_page=True)
    pg.locator('.mt5-dayhead').nth(1).click(); pg.wait_for_timeout(600)
    ok(pg.evaluate("()=>document.querySelector('#mtSeg [aria-pressed=true]').dataset.v")=='1' and 'Tuesday' in pg.inner_text('.mt2-dhead h3'), f'{tag} Calendar day header opens Day')
    pg.screenshot(path=f'/tmp/mytime_{tag}_cal_day.png', full_page=True)
    pg.reload(); pg.wait_for_timeout(2500); pg.evaluate("()=>document.getElementById('mytimeBtn').click()"); pg.wait_for_timeout(1500)
    ok(pg.locator('.mt5-calendar').count()==1 and pg.evaluate("()=>document.getElementById('mytime').dataset.layout")=='visual', f'{tag} Calendar layout restored after reload (saved preference)')
    pg.locator('#mtLayout [data-layout=list]').click(); pg.wait_for_timeout(500)
    if tag=='m':
      ok(pg.inner_text('#newBtn').strip()=='Add Time', f'm bottom bar says Add Time: {pg.inner_text("#newBtn")!r}')
    ok(not errs, f'{tag} no page errors {errs[:2]}')
    c.close()
  b.close()
print('RESULT', sum(res), '/', len(res))
