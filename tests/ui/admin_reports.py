import time
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#admin'); pg.wait_for_timeout(3000)
    print('title:', pg.text_content('#admTitle')); print('sub:', pg.text_content('#admSub'))
    print('chart rows:', pg.locator('#admChart .bc-row').count(), '| no-time rows:', pg.locator('#admChart .bc-row:has-text("No time logged")').count())
    print('trend bars:', pg.locator('#admTrend .tr-col').count(), [x for x in pg.locator('#admTrend .tr-v').all_inner_texts()])
    pg.click('#admPrev'); pg.wait_for_timeout(1500)
    print('last week:', pg.text_content('#admTitle'), '| techs:', pg.locator('#admTable tbody tr[data-m]').count())
    # B3: slow first response, then a quick second click.
    state={'n':0}
    def slow(route):
        state['n']+=1
        if state['n']==1: time.sleep(2.5)
        route.continue_()
    pg.route('**/api/manage/time?week=*', slow)
    pg.click('#admPrev'); pg.wait_for_timeout(200); pg.click('#admPrev'); pg.wait_for_timeout(4500)
    want=pg.evaluate("(()=>{const d=new Date(); return null})()")
    print('after rapid clicks:', pg.text_content('#admTitle'))
    pg.unroute('**/api/manage/time?week=*')
    # Error state with Retry
    pg.route('**/api/manage/time?week=*', lambda r: r.fulfill(status=503, body='{"error":"ConnectWise timed out"}', headers={'content-type':'application/json'}))
    pg.click('#admPrev'); pg.wait_for_timeout(1500)
    print('error cards:', pg.locator('.adm-err').count(), '|', pg.locator('.adm-err').first.inner_text()[:80])
    pg.unroute('**/api/manage/time?week=*')
    pg.locator('[data-adm-retry]').first.click(); pg.wait_for_timeout(1500)
    print('after retry, errors left:', pg.locator('.adm-err').count())
    pg.screenshot(path='/tmp/shots/admin.png', full_page=True)
    print('errors:', errs[:3]); b.close()
