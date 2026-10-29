"""Production guest lifecycle regressions over the disposable HTTPS/socket fixture.
Requires Python Playwright (see README). Set ADMIN_URL and GUEST_URL from
the fixture's readiness output. Each run creates its own disposable collection.
Never point this at production.
"""
import os
import re
import time
from playwright.sync_api import expect, sync_playwright

ADMIN, GUEST = os.environ['ADMIN_URL'], os.environ['GUEST_URL']
TOKEN, KEY, COLLECTION_ID = '', '', ''
MODIFIED = 1700000000000
EVIDENCE = os.environ.get('EVIDENCE_DIR')


def capture(page, name, selector=None):
    if EVIDENCE:
        os.makedirs(EVIDENCE,exist_ok=True)
        target=page.locator(selector) if selector else page
        target.screenshot(path=os.path.join(EVIDENCE,name+'.png'),**({} if selector else {'full_page':True}))


def config(page, **values):
    page.evaluate("""async values => {
      const r=await fetch('/__fixture/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});
      if(!r.ok) throw new Error('fixture control failed');
    }""", values)


def state(page):
    result=page.evaluate("async()=>await(await fetch('/__fixture/state')).json()")
    if COLLECTION_ID:
        result['inventory']=[u for u in result['inventory'] if u['collection_id']==COLLECTION_ID]
        ids={u['id'] for u in result['inventory']}
        result['operations']=[op for op in result['operations'] if op['id'] in ids]
    return result


def until(run, accept, label, seconds=15):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = run()
        if accept(value):
            return value
        time.sleep(.1)
    raise AssertionError(label)


def choose(page, name, size, byte=65, count=1, selector='input[type=file]'):
    page.evaluate("""({name,size,byte,count,selector,modified})=>{
      const dt=new DataTransfer();
      for(let i=0;i<count;i++) dt.items.add(new File([new Uint8Array(size).fill(byte)],name,{type:'application/octet-stream',lastModified:modified}));
      const input=document.querySelector(selector); input.files=dt.files;
      input.dispatchEvent(new Event('change',{bubbles:true}));
    }""", dict(name=name,size=size,byte=byte,count=count,selector=selector,modified=MODIFIED))


def row(page, name):
    return page.locator('.queue > li').filter(has=page.locator('.file-main > strong',has_text=re.compile('^'+re.escape(name)+'$')))


def terminal(page, name, value='Completed', count=1):
    expect(row(page,name)).to_have_count(count,timeout=15000)
    expect(row(page,name).locator('.state-word')).to_have_text([value]*count,timeout=15000)


def unlock(page):
    page.goto(GUEST+'/c/'+TOKEN)
    page.locator('#collection-key, .upload-zone').first.wait_for(state='visible',timeout=15000)
    if page.locator('#collection-key').count():
        page.locator('#collection-key').fill(KEY)
        page.locator('#display-name').fill('Lifecycle browser')
        page.get_by_role('button',name='Unlock collection').click()
    expect(page.get_by_role('button',name='Choose files or photos')).to_be_visible(timeout=15000)


def owner_call(page,path,method='GET',body=None):
    return page.evaluate("""async({path,method,body})=>{
      const session=await(await fetch('/api/admin/session')).json();
      const r=await fetch(path,{method,headers:{'Content-Type':'application/json','X-CSRF-Token':session.csrfToken,'X-Action-Id':crypto.randomUUID().replaceAll('-','')},body:body===null?undefined:JSON.stringify(body)});
      if(!r.ok) throw new Error('owner request failed '+r.status);
      return await r.json();
    }""",dict(path=path,method=method,body=body))


def original_file(page,name,size):
    row(page,name).get_by_role('button',name='Reselect to resume').click()
    choose(page,name,size,selector='input[aria-label="Reselect original file"]')
    page.get_by_role('dialog').get_by_role('button',name='Confirm').click()
    terminal(page,name)


def main():
    global TOKEN, KEY, COLLECTION_ID
    with sync_playwright() as p:
        browser=p.chromium.launch(headless=True)
        context=browser.new_context(ignore_https_errors=True,viewport={'width':1280,'height':900})
        guest=context.new_page(); owner=context.new_page(); errors=[]
        guest.on('pageerror',lambda e:errors.append(str(e)))
        owner.goto(ADMIN+'/'); owner.locator('.health-panel').wait_for(state='visible',timeout=15000)
        collection=owner_call(owner,'/api/admin/collections','POST',{'title':'Guest lifecycle '+str(time.time_ns())})
        TOKEN, KEY, COLLECTION_ID = collection['token'], collection['key'], collection['id']
        owner_call(owner,'/api/admin/intake','PUT',{'closesAt':'2030-01-01T12:00:00.000Z'})
        unlock(guest)
        path='/api/admin/collections/'+collection['id']
        lengths=[]
        guest.on('request',lambda r:lengths.append(int(r.headers.get('content-length','0'))) if r.method=='PATCH' else None)
        choose(guest,'small-a.bin',196608); choose(guest,'small-b.bin',196608,66)
        terminal(guest,'small-a.bin'); terminal(guest,'small-b.bin')
        assert lengths and max(lengths)<=65536, 'client exceeded negotiated smaller ceiling'
        assert len(lengths)>=6, 'multi-chunk paths were not exercised'
        owner_call(owner,path,'PATCH',{'allowance':393216+16})

        # A genuinely lost successful response may be retried by Chromium itself;
        # the stable attempt identity must still return exactly the existing row.
        config(guest,loseUploadCreateReply=True)
        choose(guest,'lost.bin',8); terminal(guest,'lost.bin')
        assert len([u for u in state(owner)['inventory'] if u['original_name']=='lost.bin'])==1

        # Reload while a successful creation reply is still withheld, at exact
        # remaining allowance. Recover identity before asking for the original file.
        config(guest,delayUploadCreateMs=10000)
        choose(guest,'reload.bin',8)
        until(lambda:state(owner),lambda s:any(u['original_name']=='reload.bin' for u in s['inventory']),'creation did not reach server')
        config(guest,delayUploadCreateMs=0); guest.reload()
        expect(row(guest,'reload.bin').get_by_role('button',name='Reselect to resume')).to_be_visible(timeout=15000)
        original_file(guest,'reload.bin',8)
        assert len([u for u in state(owner)['inventory'] if u['original_name']=='reload.bin'])==1
        owner_call(owner,path,'PATCH',{'allowance':10000000})

        # Error after durable sidecar creation, then reload/reselection: one row.
        config(guest,createAfterCommitFailure=True)
        choose(guest,'server-error.bin',8)
        expect(row(guest,'server-error.bin').locator('.state-word')).to_have_text('Interrupted',timeout=15000)
        guest.reload()
        expect(row(guest,'server-error.bin').get_by_role('button',name='Reselect to resume')).to_be_visible(timeout=15000)
        original_file(guest,'server-error.bin',8)
        assert len([u for u in state(owner)['inventory'] if u['original_name']=='server-error.bin'])==1

        # An attempt never admitted to the server must remain recoverable in
        # this page after its one automatic reload replay also fails.
        recovery_attempts=[]
        def fail_creation(route):
            if route.request.method=='POST':
                recovery_attempts.append(route.request.headers['x-attempt-id'])
                route.fulfill(status=503,content_type='application/json',body='{"error":{"code":"STORAGE_UNAVAILABLE"}}')
            else:
                route.continue_()
        creation_url=GUEST+'/uploads/'+TOKEN
        guest.route(creation_url,fail_creation)
        choose(guest,'never-admitted.bin',8)
        expect(row(guest,'never-admitted.bin').locator('.state-word')).to_have_text('Interrupted')
        guest.reload()
        expect(row(guest,'never-admitted.bin').locator('.field-error')).to_contain_text('could not be matched',timeout=15000)
        assert len(recovery_attempts)==2 and len(set(recovery_attempts))==1
        assert not any(u['original_name']=='never-admitted.bin' for u in state(owner)['inventory'])
        guest.unroute(creation_url,fail_creation)
        row(guest,'never-admitted.bin').get_by_role('button',name='Retry recovery',exact=True).click()
        expect(row(guest,'never-admitted.bin').get_by_role('button',name='Reselect to resume')).to_be_visible()
        original_file(guest,'never-admitted.bin',8)
        recovered=[u for u in state(owner)['inventory'] if u['original_name']=='never-admitted.bin']
        assert len(recovered)==1 and recovered[0]['attempt_id']==recovery_attempts[0]

        # Identical deliberate selections remain different attempts.
        choose(guest,'same-name.bin',16,count=2); terminal(guest,'same-name.bin',count=2)
        identical=[u for u in state(owner)['inventory'] if u['original_name']=='same-name.bin']
        assert len(identical)==2 and identical[0]['id']!=identical[1]['id']

        # Cancel before creation identity returns, then reload with cancellation
        # intent persisted. A reservation cannot appear after a Cancelled claim.
        config(guest,delayUploadCreateMs=10000)
        choose(guest,'cancel-pending.bin',8)
        until(lambda:state(owner),lambda s:any(u['original_name']=='cancel-pending.bin' for u in s['inventory']),'pending creation missing')
        row(guest,'cancel-pending.bin').get_by_role('button',name='Cancel',exact=True).click()
        config(guest,delayUploadCreateMs=0); guest.reload()
        terminal(guest,'cancel-pending.bin','Cancelled')
        assert [u['status'] for u in state(owner)['inventory'] if u['original_name']=='cancel-pending.bin']==['cancelled']

        # DELETE is authoritative even if every subsequent receipt read fails.
        # Keep the original create response in flight to exercise its late callback.
        receipts_url=GUEST+'/api/c/'+TOKEN+'/uploads*'
        def fail_receipts(route):
            route.fulfill(status=503,content_type='application/json',body='{"error":{"code":"STORAGE_UNAVAILABLE"}}')
        guest.route(receipts_url,fail_receipts)
        # Drain any older successful poll before admitting the upload, so it
        # cannot mask a broken DELETE transition with a late Cancelled receipt.
        with guest.expect_response(lambda r:'/api/c/'+TOKEN+'/uploads' in r.url and r.status==503):
            guest.get_by_role('button',name='Refresh status',exact=True).click()
        config(guest,delayUploadCreateMs=3000)
        choose(guest,'cancel-no-poll.bin',8)
        until(lambda:state(owner),lambda s:any(u['original_name']=='cancel-no-poll.bin' for u in s['inventory']),'cancellation fixture missing')
        config(guest,delayUploadCreateMs=0)
        row(guest,'cancel-no-poll.bin').get_by_role('button',name='Cancel',exact=True).click()
        terminal(guest,'cancel-no-poll.bin','Cancelled')
        guest.wait_for_timeout(3500)
        terminal(guest,'cancel-no-poll.bin','Cancelled')
        expect(row(guest,'cancel-no-poll.bin').get_by_role('button')).to_have_count(0)
        cancelled=[u for u in state(owner)['inventory'] if u['original_name']=='cancel-no-poll.bin']
        assert len(cancelled)==1 and cancelled[0]['status']=='cancelled'
        assert guest.evaluate("""name=>!Object.entries(localStorage).some(([k,v])=>
          k.startsWith('beng-drive.attempt.v1.')&&JSON.parse(v).name===name)""",'cancel-no-poll.bin')
        guest.unroute(receipts_url,fail_receipts)
        guest.get_by_role('button',name='Refresh status',exact=True).click()

        # Cancellation cannot cross the durable finalization cutoff, even when
        # the final PATCH response is still withheld from the guest.
        config(guest,finalizeFailure=True,delayAckMs=4500)
        choose(guest,'cutoff.bin',32)
        until(lambda:state(owner),lambda s:any(u['original_name']=='cutoff.bin' and u['status']=='finalizing' for u in s['inventory']),'finalization cutoff missing')
        row(guest,'cutoff.bin').get_by_role('button',name='Cancel',exact=True).click()
        expect(row(guest,'cutoff.bin').locator('.state-word')).to_have_text(re.compile('^Finalizing'),timeout=15000)
        config(guest,finalizeFailure=False,delayAckMs=0)
        guest.get_by_role('button',name='Refresh status',exact=True).click()
        terminal(guest,'cutoff.bin')

        # Receipt polling beats the delayed tus callback. Completed and saved
        # totals must survive both late success and late error/automatic retry.
        config(guest,completionCleanupFailure=True,delayAckMs=4500)
        choose(guest,'late-success.bin',32); terminal(guest,'late-success.bin')
        guest.wait_for_timeout(5000); terminal(guest,'late-success.bin')
        config(guest,denyPatchAfterCommit=True)
        choose(guest,'late-error.bin',32); terminal(guest,'late-error.bin')
        guest.wait_for_timeout(6000); terminal(guest,'late-error.bin')
        debt=owner_call(owner,'/api/admin/health')
        assert debt['recovery']['completionCleanup']==2
        capture(guest,'guest-completed-desktop')
        owner.get_by_role('button',name='Refresh storage and collections',exact=True).click()
        expect(owner.locator('.health-panel')).to_contain_text(re.compile(r'\b2\b'),timeout=15000)
        capture(owner,'owner-completion-debt','.health-panel')
        restored_at=time.time()*1000
        config(guest,delayAckMs=0,completionCleanupFailure=False)
        owner_call(owner,'/api/admin/intake','PUT',{'closesAt':None})
        # The policy bounds retry initiation, not complete backlog drainage.
        until(lambda:owner_call(owner,'/api/admin/health'),lambda h:h['recovery']['completionCleanup']==0,'background cleanup did not recover',seconds=65)
        recovery_attempts=[op['at'] for op in state(owner)['operations'] if op['op']=='cleanupCompletion' and op['at']>=restored_at]
        assert recovery_attempts and min(recovery_attempts)-restored_at<=60000
        inventory=state(owner)['inventory']
        assert all(u['status']=='completed' for u in inventory if u['original_name'].startswith('late-'))
        owner_call(owner,'/api/admin/intake','PUT',{'closesAt':'2030-01-01T12:00:00.000Z'})
        guest.reload();terminal(guest,'late-success.bin');terminal(guest,'late-error.bin')
        guest.set_viewport_size({'width':390,'height':844})
        assert guest.evaluate('document.documentElement.scrollWidth<=innerWidth')
        capture(guest,'guest-completed-mobile')
        guest.set_viewport_size({'width':1280,'height':900})

        # Clearing authorization but retaining local storage cannot replay old
        # attempt identities under a new grant or expose the old browser's rows.
        config(guest,delayUploadCreateMs=10000)
        choose(guest,'old-scope.bin',8)
        old=until(lambda:state(owner),lambda s:any(u['original_name']=='old-scope.bin' for u in s['inventory']),'scope fixture missing')
        old_id=next(u['id'] for u in old['inventory'] if u['original_name']=='old-scope.bin')
        config(guest,delayUploadCreateMs=0); context.clear_cookies();guest.reload()
        expect(guest.locator('#collection-key')).to_be_visible(timeout=15000)
        assert guest.evaluate("() => Object.keys(localStorage).filter(k=>k.startsWith('beng-drive.attempt-scope.v1.')).length")==0
        unlock(guest)
        expect(guest.locator('.queue > li')).to_have_count(0)
        assert guest.evaluate("() => Object.keys(localStorage).filter(k=>k.startsWith('beng-drive.attempt.v1.')).length")==0
        foreign=guest.evaluate("async url=>(await fetch(url,{method:'HEAD',headers:{'Tus-Resumable':'1.0.0'}})).status",'/uploads/'+TOKEN+'/'+old_id)
        assert foreign==404

        # Unavailable storage remains explicit, not an authorization substitute.
        limited=browser.new_context(ignore_https_errors=True)
        limited.add_init_script("Object.defineProperty(window,'localStorage',{get(){throw new DOMException('blocked','SecurityError')}})")
        restricted=limited.new_page();unlock(restricted)
        expect(restricted.locator('.upload-zone + .notice')).to_be_visible()

        # Accelerate only watchdog/backoff timers in a separate browser context.
        # Hold XHR at the transport seam (no sending progress), then verify the
        # actual guest UI exhausts bounded retries and resumes the same upload.
        timed=browser.new_context(ignore_https_errors=True)
        timed.add_init_script("""(() => {
          const timeout=window.setTimeout.bind(window);
          window.setTimeout=(fn,ms,...args)=>timeout(fn,({60000:600,30000:300,120000:1200,2000:20,5000:50,10000:100})[ms]??ms,...args);
          window.__stallUpload=true;window.__blockedSends=0;
          const open=XMLHttpRequest.prototype.open,send=XMLHttpRequest.prototype.send;
          XMLHttpRequest.prototype.open=function(method,...args){this.__method=method;return open.call(this,method,...args);};
          XMLHttpRequest.prototype.send=function(body){if(this.__method==='PATCH'&&window.__stallUpload){window.__blockedSends++;return;}return send.call(this,body);};
        })()""")
        stalled=timed.new_page();unlock(stalled)
        choose(stalled,'watchdog.bin',8)
        expect(row(stalled,'watchdog.bin').locator('.state-word')).to_have_text('Interrupted',timeout=15000)
        assert stalled.evaluate('window.__blockedSends')==5
        assert [u['status'] for u in state(owner)['inventory'] if u['original_name']=='watchdog.bin']==['uploading']
        stalled.evaluate('window.__stallUpload=false')
        row(stalled,'watchdog.bin').get_by_role('button',name='Retry / resume').click()
        terminal(stalled,'watchdog.bin')
        assert len([u for u in state(owner)['inventory'] if u['original_name']=='watchdog.bin'])==1
        timed.close()
        assert not errors, errors
        limited.close();context.close();browser.close()
    print('GUEST_BROWSER_PASS smaller-chunks=true lost-response=true exact-allowance=true reload=true same-name=true cancellation-intent=true monotonic=true background-recovery=true scope-isolation=true storage-limitation=true bounded-watchdog-resume=true')


if __name__=='__main__':
    main()
