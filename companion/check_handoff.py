"""Optional local Playwright regression for the offline handoff page."""
from playwright.sync_api import sync_playwright,expect
from pathlib import Path
import json,uuid
repo=Path(__file__).resolve().parents[1]
root=repo/'.build/companion'
root.mkdir(exist_ok=True,parents=True)
item={'format':'ucli-handoff','version':1,'id':str(uuid.uuid4()),'project':'Synthetic','created':'2026-12-19T12:14:10Z','text':'Original <img src=x onerror="alert(1)">'}
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True,args=['--disable-background-networking','--disable-sync','--no-first-run'])
    try:
        for width,scheme in [(360,'dark'),(1024,'light')]:
            tab=browser.new_page(viewport={'width':width,'height':832},color_scheme=scheme,offline=True,accept_downloads=True)
            tab.goto((repo/'companion/index.html').as_uri())
            tab.locator('#file').set_input_files({'name':'draft.json','mimeType':'application/json','buffer':json.dumps(item).encode()})
            text=tab.locator('#draft')
            expect(text).to_be_visible()
            assert not tab.locator('img').count()
            assert tab.evaluate('document.body.scrollWidth<=innerWidth')
            text.fill('Reply only')
            tab.locator('#revise').click()
            expect(text).to_have_value(item['text'])
            text.fill('Revision only')
            for action,expected in [('reply','Reply only'),('revise','Revision only')]:
                tab.locator('#'+action).click()
                expect(text).to_have_value(expected)
                with tab.expect_download(timeout=4000) as d:tab.locator('#export').click()
                reply=json.loads(d.value.path().read_text(encoding='utf8'))
                assert reply['mode']==action and reply['parentId']==item['id'] and reply['id']!=item['id'] and reply['text']==expected
            tab.locator('#file').set_input_files({'name':'bad.json','mimeType':'application/json','buffer':b'{}'})
            expect(tab.locator('#status')).to_contain_text('valid UCLI')
            expect(text).to_have_value('Revision only')
            assert tab.evaluate('document.body.scrollWidth<=innerWidth')
            tab.screenshot(path=str(root/('offline-'+scheme+'.png')),full_page=True)
            print(scheme,width,'passed',flush=True)
            tab.close()
    finally:browser.close()
