# Onsite board: This Week's Visits (state, days, week nav, Find Company), floaters, grouped tickets,
# Add to Next Visit in the ticket detail, Admin › Company Matching.
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#q=onsite'); pg.wait_for_timeout(3500)
    print('heading:', pg.locator('.osv-head h2').inner_text())
    print('state:', pg.locator('#osvState').input_value())
    pg.select_option('#osvState','Idaho'); pg.wait_for_timeout(1200)
    print('range:', pg.locator('.osv-range').inner_text())
    print('days:', [x.replace('\n',' ') for x in pg.locator('.osv-day').all_inner_texts()])
    pg.locator('.osv-day').first.click(); pg.wait_for_timeout(300)
    print('monday stops:', pg.locator('.osv-stop .osv-co b').all_inner_texts())
    print('week text has Week 1/2:', 'Week 1' in pg.inner_text('.osv') or 'Week 2' in pg.inner_text('.osv'))
    pg.click('[data-wk="7"]'); pg.wait_for_timeout(1200)
    pg.locator('.osv-day').first.click(); pg.wait_for_timeout(300)
    print('next monday:', pg.locator('.osv-range').inner_text(), pg.locator('.osv-stop .osv-co b').all_inner_texts())
    print('this week link:', pg.locator('#osvThis').count())
    pg.click('#osvThis'); pg.wait_for_timeout(1200)
    pg.fill('#osvFind','glen'); pg.wait_for_timeout(1200)
    print('find glen:', [x.replace('\n',' | ') for x in pg.locator('.osv-res').all_inner_texts()])
    print('focus kept:', pg.evaluate("document.activeElement.id"))
    pg.fill('#osvFind',''); pg.wait_for_timeout(1200)
    pg.click('.osv-float summary'); pg.wait_for_timeout(200)
    print('floaters:', pg.locator('.osv-float li').count())
    print('groups:', [x.split('\n')[0]+' '+x.split('\n')[1] for x in pg.locator('.osb-group > summary').all_inner_texts()])
    print('SLA column gone:', 'SLA' not in pg.inner_text('.osb-tix'))
    # Utah has no week of Idaho stops; a state without a schedule
    pg.select_option('#osvState','Florida'); pg.wait_for_timeout(1200)
    print('florida:', pg.locator('.osv-none').inner_text() if pg.locator('.osv-none').count() else pg.inner_text('.osv')[:120])
    # Add to Next Visit on a ticket for a routine-visit company
    tid=pg.evaluate("fetch('/api/servicedesk?queue=onsite').then(r=>r.json()).then(d=>d.tickets.map(t=>[t.id,t.company]))")
    print('onsite companies sample:', tid[:4])
    print('errors:', errs[:3]); b.close()
