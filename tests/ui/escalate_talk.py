# Escalate dialog: Talk on Issue, Work Performed and Next Steps; words land in the box tapped and the draft keeps them.
from playwright.sync_api import sync_playwright
import sys; sys.path.insert(0, 'tests/ui')
B='http://localhost:8099'
FAKE = """
window.__starts = 0;
class FakeRec { constructor(){ this.lang=''; } start(){ window.__starts++; window.__last = this; setTimeout(()=>this.onstart&&this.onstart(),10); }
  stop(){ setTimeout(()=>this.onend&&this.onend(),20); } abort(){ setTimeout(()=>this.onend&&this.onend(),5); } }
window.SpeechRecognition = FakeRec;
window.say = (t)=>{ const r=window.__last; r.onresult({results:[Object.assign([{transcript:t}],{isFinal:true})]}); };
"""
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}); c.add_init_script(FAKE); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#t=449260&full'); pg.wait_for_timeout(3500)
    pg.click('#dEscalate'); pg.wait_for_timeout(1500)
    print('mics:', [i for i in ['escIssue','escWork','escNext'] if pg.locator(f'.mic-wrap:has(#{i}) .mic-btn').count()])
    for fid, words in [('escIssue','firewall firmware is out of date'), ('escWork','checked the vpn tunnel'), ('escNext','senior to schedule the update')]:
        m=pg.locator(f'.mic-wrap:has(#{fid}) .mic-btn'); m.click(); pg.wait_for_timeout(300)
        pg.evaluate(f"say('{words}')"); m.click(); pg.wait_for_timeout(700)
        print(fid, '->', repr(pg.input_value(f'#{fid}')))
    w=pg.evaluate("document.querySelector('.mic-wrap:has(#escIssue)').getBoundingClientRect().width"); f=pg.evaluate("document.getElementById('escIssue').getBoundingClientRect().width")
    print('box keeps full width:', abs(w-f) < 2, '| dialog scrolls sideways:', pg.evaluate("(()=>{const m=document.querySelector('.info-modal');return m.scrollWidth>m.clientWidth})()"))
    pg.locator('#infoModal').screenshot(path='/tmp/esc_talk.png')
    print('draft kept:', 'out of date' in (pg.evaluate("localStorage.getItem('dispatch.escalate.449260')") or ''))
    print('errors:', errs[:3]); b.close()
