# Onsite calendar: visits booked on tickets show under Scheduled Visits (return trips marked), Acme's own
# tickets never show.
import json, datetime
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
today=datetime.date.today()
def iso(d, h): return datetime.datetime(d.year, d.month, d.day, h).astimezone().isoformat()
def patch(route):
    r=route.fetch(); d=r.json(); ts=d['tickets']
    t=next(x for x in ts if x.get('company') and 'corvid' in x['company'].lower())
    t['pastSchedule']={'start':iso(today-datetime.timedelta(days=1),9),'end':iso(today-datetime.timedelta(days=1),10),'member':'dblackholt'}
    t['schedules']=[{'start':iso(today,14),'end':iso(today,15),'member':'dblackholt'}]; t['nextSchedule']=t['schedules'][0]
    sym=dict(ts[0]); sym.update(id=999001, company='Acme Computer Services', summary='Onsite: our own office', schedules=[{'start':iso(today,13),'end':iso(today,14),'member':'dblackholt'}]); sym['nextSchedule']=sym['schedules'][0]
    ts.append(sym); RET.append(t['id'])
    route.fulfill(status=200, body=json.dumps(d), content_type='application/json')
RET=[]
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_page(viewport={'width':1400,'height':1000}); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.route('**/api/servicedesk?queue=onsite*', patch)
    pg.goto(B+'/#q=onsite'); pg.wait_for_timeout(3000)
    pg.wait_for_selector('.osv-day.today', timeout=15000)
    pg.locator('.osv-day.today').click(); pg.wait_for_timeout(300)
    rows=pg.locator('.osv-sched .osv-stop').all_inner_texts()
    ret=[x for x in rows if f'#{RET[0]}' in x]
    print('scheduled visits listed:', len(rows) > 0, '| return trip marked:', bool(ret) and 'Return Visit' in ret[0])
    print('Acme never on the calendar:', 'acme' not in pg.locator('.osv').inner_text().lower(), '| Acme ticket still on the board:', pg.locator('text=Onsite: our own office').count() > 0)
    n=int(pg.locator('.osv-day.today em').inner_text()); print('day count includes booked visits:', n >= len(rows))
    print('errors:', errs[:3]); b.close()
