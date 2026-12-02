from playwright.sync_api import sync_playwright
B='http://localhost:8099'
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}, timezone_id='America/Boise'); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#t=449234&full'); pg.wait_for_timeout(3500)
    pg.locator('button:visible', has_text='Schedule').first.click(); pg.wait_for_timeout(1500)
    print('no hours:', pg.locator('#schNext').inner_text().replace('\n',' | ')[:120], '| button:', pg.text_content('#schSave'))
    pg.click('#schSetHours'); pg.wait_for_timeout(800)
    pg.select_option('#setTz','America/Boise')
    pg.check('.ws-day[data-d="1"] [data-on]'); pg.fill('.ws-day[data-d="1"] [data-a]','08:00'); pg.fill('.ws-day[data-d="1"] [data-b]','17:30'); pg.locator('.ws-day[data-d="1"] [data-b]').dispatch_event('change')
    pg.click('#setApplyWk'); pg.wait_for_timeout(600)
    print('work hint:', pg.text_content('#setWorkHint'), '| tue:', pg.input_value('.ws-day[data-d="2"] [data-a]'), pg.input_value('.ws-day[data-d="2"] [data-b]'))
    pg.click('#setClose'); pg.wait_for_timeout(1200)
    pg.locator('button:visible', has_text='Schedule').first.click(); pg.wait_for_timeout(1500)
    print('with hours:', pg.locator('#schNext').inner_text().replace('\n',' | '), '| button:', pg.text_content('#schSave'))
    pg.click('#schSave'); pg.wait_for_timeout(2000)
    print('after save, dialog hidden:', pg.is_hidden('#sch'))
    # Another technician
    pg.locator('button:visible', has_text='Schedule').first.click(); pg.wait_for_timeout(1200)
    pg.click('#schFor [data-for="other"]'); pg.fill('#schPick','Hayden Ralcrest'); pg.wait_for_timeout(1200)
    print('other tech:', pg.locator('#schNext').inner_text().replace('\n',' | ')[:140], '| button:', pg.text_content('#schSave'))
    pg.screenshot(path='/tmp/shots/sched.png')
    print('errors:', errs[:3]); b.close()
