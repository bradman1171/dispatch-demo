# Calendar slot → Add time (ticket time with required Next steps) → saved → reads back in API, Calendar and List; block → Open ticket.
# Sample mode only (writes to the in-memory sample store). Run `node tests/server.js`, then `python3 tests/ui/calendar_add.py`.
from playwright.sync_api import sync_playwright
res=[]
def ok(c,m): res.append(c); print('PASS' if c else 'FAIL', m)
with sync_playwright() as p:
  b=p.chromium.launch()
  for vw,vh,tag in [(1400,900,'d'),(402,874,'m')]:
    c=b.new_context(viewport={'width':vw,'height':vh},is_mobile=vw<700,has_touch=vw<700,timezone_id='America/Boise'); pg=c.new_page()
    errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto('http://localhost:8099/'); pg.wait_for_timeout(2500)
    pg.evaluate("()=>document.getElementById('mytimeBtn').click()"); pg.wait_for_timeout(1500)
    pg.locator('#mtSeg [data-v="1"]').click(); pg.wait_for_timeout(400)
    pg.locator('#mtLayout [data-layout=visual]').click(); pg.wait_for_timeout(1200)
    # an empty half-hour at 5:00 AM (before work hours) if shown, else first slot
    slots=pg.locator('[data-cal-add]'); slot=slots.first; ts=int(slot.get_attribute('data-cal-add'))
    pg.evaluate(f"()=>document.querySelector('[data-cal-add=\"{ts}\"]').click()"); pg.wait_for_timeout(1000)
    ok(not pg.evaluate("document.getElementById('qt').hidden"), f'{tag} slot opens Add time')
    pg.evaluate("()=>{const b=document.querySelector('#qt [data-k=ticket]'); b&&b.click()}"); pg.wait_for_timeout(1200)
    ok(pg.locator('#qtNext').is_visible(), f'{tag} Next steps shown for ticket time')
    opt=pg.evaluate("()=>[...document.getElementById('qtTicket').options].find(o=>o.value)?.value")
    pg.select_option('#qtTicket', opt)
    note=f'Slot test {tag} {ts}'
    pg.fill('#qtNotes', note)
    pg.click('#qtSave'); pg.wait_for_timeout(500)
    ok(not pg.evaluate("document.getElementById('qt').hidden") and pg.evaluate("document.activeElement.id")=='qtNext', f'{tag} save without next steps is stopped, focus on Next steps')
    pg.fill('#qtNext', 'Follow up tomorrow.')
    pg.click('#qtSave'); pg.wait_for_timeout(2500)
    ok(pg.evaluate("document.getElementById('qt').hidden"), f'{tag} saved and closed')
    d0=f"new Date({ts}).toISOString()"; d1=f"new Date({ts}+864e5).toISOString()"
    ent=pg.evaluate(f"fetch('/api/mytime?from='+new Date(new Date({ts}).setHours(0,0,0,0)).toISOString()+'&to='+new Date(new Date({ts}).setHours(24,0,0,0)).toISOString()+'&fresh=1').then(r=>r.json()).then(d=>d.entries.filter(e=>new Date(e.start).getTime()==={ts}).map(e=>[e.ticketId,e.notes,e.end]))")
    ok(any(str(x[0])==str(opt) for x in ent), f'{tag} API reads back an entry on #{opt} at the slot time: {ent[:2]}')
    pg.wait_for_timeout(800)
    summ=pg.evaluate(f"fetch('/api/tickets/{opt}').then(r=>r.json()).then(t=>t.summary)")
    blk=pg.locator('.mt5-event[data-ent]', has_text=summ)
    ok(blk.count()>=1, f'{tag} Calendar shows the new block (#{opt})')
    pg.locator('#mtLayout [data-layout=list]').click(); pg.wait_for_timeout(800)
    ok(pg.locator('.mt2-row', has_text=f'#{opt}').count()>=1, f'{tag} List shows it too')
    pg.locator('#mtLayout [data-layout=visual]').click(); pg.wait_for_timeout(800)
    blks=pg.locator('.mt5-event[data-ent]', has_text=summ)
    for i in range(blks.count()):
      blks.nth(i).click(); pg.wait_for_timeout(400)
      if f'#{opt}' in pg.inner_text('#mtPop'): break
    import re as _re
    shown=_re.search(r'#(\d{5,})', pg.inner_text('#mtPop')); pid=shown.group(1) if shown else str(opt)
    btn=pg.locator('#mtPop button, #mtPop a', has_text='Open ticket')
    ok(btn.count()>=1, f'{tag} block details offer Open ticket to edit')
    btn.first.click(); pg.wait_for_timeout(2500)
    ok(pg.evaluate("document.getElementById('drawer').classList.contains('open')") and pid in pg.inner_text('#drawer'), f'{tag} Open ticket opens the entry\'s ticket #{pid}')
    ok(not errs, f'{tag} no errors {errs[:2]}')
    c.close()
  b.close()
print('RESULT',sum(res),'/',len(res))
