from playwright.sync_api import sync_playwright
B='http://localhost:8099'
FAKE = """
window.__starts = 0; window.__mode = "firstuse";
class FakeRec { constructor(){ this.lang=''; } start(){ window.__starts++; const n = window.__starts; window.__last = this;
  if (window.__mode==='silent') return; // iPhone case: the browser never starts and never reports back
  setTimeout(()=>this.onstart&&this.onstart(),10);
  if (window.__mode==='denied') { setTimeout(()=>{ this.onerror&&this.onerror({error:'not-allowed'}); this.onend&&this.onend(); },30); return; }
  if (n===1 && window.__mode==='firstuse') { setTimeout(()=>this.onend&&this.onend(),40); return; } }
  stop(){ setTimeout(()=>this.onend&&this.onend(),20); } abort(){ setTimeout(()=>this.onend&&this.onend(),5); } }
window.SpeechRecognition = FakeRec;
window.say = (t)=>{ const r=window.__last; r.onresult({results:[Object.assign([{transcript:t}],{isFinal:true})]}); };
"""
with sync_playwright() as p:
    b=p.chromium.launch(); c=b.new_context(viewport={'width':1440,'height':900}); c.add_init_script(FAKE); pg=c.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.goto(B+'/#t=449559&full'); pg.wait_for_timeout(3500)
    notes = pg.locator('#teNotes'); notes.fill('Existing text.')
    mic = pg.locator('.mic-wrap:has(#teNotes) .mic-btn')
    mic.click(); pg.wait_for_timeout(400)
    print('first use: starts =', pg.evaluate('__starts'), '| label:', pg.locator('.mic-wrap:has(#teNotes) .mic-lbl').inner_text())
    pg.evaluate("say('checked the mailbox')"); pg.wait_for_timeout(100)
    mic.click(); pg.wait_for_timeout(800)
    print('notes:', repr(pg.input_value('#teNotes')))
    # Switch fields: Next Step
    nmic = pg.locator('.mic-wrap:has(#teNext) .mic-btn'); nmic.click(); pg.wait_for_timeout(300)
    pg.evaluate("say('call dana tomorrow')"); nmic.click(); pg.wait_for_timeout(800)
    print('next:', repr(pg.input_value('#teNext')), '| notes unchanged:', repr(pg.input_value('#teNotes')))
    pg.evaluate("window.__mode='denied'"); nmic.click(); pg.wait_for_timeout(500)
    print('denied help:', pg.locator('.mic-wrap:has(#teNext) .mic-help').inner_text())
    # Never starts (what iPhone did): a tap while "Starting…" cancels; left alone it gives up with help.
    pg.evaluate("window.__mode='silent'"); nmic.click(); pg.wait_for_timeout(300)
    lbl = pg.locator('.mic-wrap:has(#teNext) .mic-lbl')
    print('stuck shows Starting:', lbl.inner_text()=='Starting…'); nmic.click(); pg.wait_for_timeout(300)
    print('tap cancels it:', lbl.inner_text()=='' and pg.locator('.mic-wrap.listening').count()==0)
    nmic.click(); pg.wait_for_timeout(6600)
    print('gives up with help:', pg.locator('.mic-wrap.listening').count()==0, '|', pg.locator('.mic-wrap:has(#teNext) .mic-help').inner_text()[:40])
    pg.evaluate("window.__mode='normal'"); nmic.click(); pg.wait_for_timeout(300)
    print('works again after:', lbl.inner_text().startswith('Listening'))
    print('errors:', errs[:3]); b.close()
