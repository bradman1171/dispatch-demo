# My Time: My Scorecard with week navigation, Untracked Today with Use, holiday shading in the calendar.
from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/'); pg.wait_for_timeout(2500)
    pg.evaluate("document.getElementById('mytimeBtn').click()"); pg.wait_for_timeout(3000)
    print('view:', pg.evaluate("document.querySelector('#mytime')?.offsetParent!==null"))
    print('score:', pg.locator('#mtScore').inner_text()[:200].replace('\n',' | '))
    pg.click('[data-scw="-7"]'); pg.wait_for_timeout(1500)
    print('prev week:', pg.locator('.sc-head .hint').inner_text(), '|', pg.locator('.sc-pct b').inner_text())
    print('untracked:', pg.locator('.mt-untracked').inner_text()[:160].replace('\n',' | ') if pg.locator('.mt-untracked').count() else 'none')
    # Holidays: go to week of Thanksgiving
    
    print('holiday shading (week of Nov 23 via Earlier):', end=' ')
    pg.click('#mtPrev') if pg.locator('#mtPrev').count() else None; pg.wait_for_timeout(2500)
    print(pg.evaluate("[...document.querySelectorAll('.is-holiday,.is-halfday')].map(e=>e.title)"))
    print('errors:', errs[:3]); b.close()
