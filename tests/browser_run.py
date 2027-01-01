"""Local-only fixture rehearsal; never opens an external app/profile or contacts a provider."""
import base64, json, os, shutil, subprocess, time
from pathlib import Path
from playwright.sync_api import sync_playwright
from navigation_capture import capture_offline_navigation
ROOT=Path(__file__).resolve().parents[1]
# Inject the real ES modules into the new offline document, not a cached copy of the test code.
def module_uri(source):
    return 'data:text/javascript;base64,'+base64.b64encode(source.encode()).decode('ascii')
schema_url=module_uri((ROOT/'schema.mjs').read_text())
module_url=module_uri((ROOT/'browser.mjs').read_text().replace("'./schema.mjs'",repr(schema_url)))
PROBE="async ([m,canary,trace])=>{const guard=await import("+json.dumps(module_url)+");const snapshot=await guard.inspect(m);return {snapshot,report:guard.assess(m,snapshot,canary,trace)}}"
def require(cond, msg):
    if not cond: raise AssertionError(msg)
def until(page, expression):
    end=time.monotonic()+10
    while time.monotonic()<end:
        if page.evaluate(expression):return
        time.sleep(0.08)
    raise AssertionError('timed out: '+str(page.evaluate("async()=>{let r=await navigator.serviceWorker.getRegistration();return {w:r.waiting?.state,a:r.active?.state,c:navigator.serviceWorker.controller?.state,history:window.transitions}}")))
def scenario(browser, mode):
    server=subprocess.Popen(['node',str(ROOT/'example/server.mjs'),mode],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
    ctx=None
    try:
        boot=json.loads(server.stdout.readline()); u=boot['origin']; a,b=boot['a'],boot['b']
        ctx=browser.new_context(service_workers='allow',ignore_https_errors=False)
        p=ctx.new_page(); p.set_default_timeout(10000); p.goto(u+'/index.html')
        p.evaluate("async()=>{await navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'});await navigator.serviceWorker.ready}")
        until(p,"!!navigator.serviceWorker.controller")
        init=p.evaluate(PROBE,[a,{}])['snapshot']
        require(init['controller']['release']=='A' and init['document']=='A','old release not controlled')
        p.evaluate("""async()=>{const r=await navigator.serviceWorker.getRegistration();window.transitions=[];
        r.addEventListener('updatefound',()=>{let w=r.installing;if(!w)return;window.transitions.push(w.state);
          w.addEventListener('statechange',()=>window.transitions.push(w.state));});}""")
        server.stdin.write('B\n');server.stdin.flush();require(server.stdout.readline().strip()=='B','B not switched')
        # Independent check of un-intercepted origin bytes through the real public CLI.
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            mf=Path(d)/'B.json';mf.write_text(json.dumps(b))
            r=subprocess.run(['node',str(ROOT/'cli.mjs'),'verify',str(mf),'--origin',u],capture_output=True,text=True,timeout=12)
        upstream=json.loads(r.stdout)
        require(r.returncode==(1 if mode in ['pin','install-fail'] else 0),'origin gate status')
        p.evaluate("async()=>{let r=await navigator.serviceWorker.getRegistration();await r.update()}")
        waiting=None
        if mode not in ['pin','install-fail']:
            until(p,"async()=>!!(await navigator.serviceWorker.getRegistration()).waiting")
            waiting=p.evaluate(PROBE,[b,{}])['snapshot']
            require((waiting['waiting'] or {}).get('state')=='installed' and waiting['waiting']['release']=='B' and waiting['controller']['release']=='A' and waiting['active']['release']=='A','waiting/controlling distinction: '+str(waiting)+str(p.evaluate('window.transitions')))
            # Normal update policy: B waits until the last old client leaves. Do not send skipWaiting.
            transitions=p.evaluate('window.transitions');pre=waiting
            p.close();p=ctx.new_page();p.set_default_timeout(10000);p.goto(u+'/index.html')
            until(p,"""async()=>{let c=navigator.serviceWorker.controller;if(!c||c.state!=='activated')return false;
              const m=new MessageChannel();return await new Promise(r=>{let t=setTimeout(()=>r(false),500);m.port1.onmessage=e=>{clearTimeout(t);m.port1.close();r(e.data.release==='B')};c.postMessage({type:'PWA_GUARD_IDENTIFY'},[m.port2])})}""")
        elif mode=='install-fail':
            until(p,"window.transitions.includes('redundant')")
        if mode in ['pin','install-fail']:
            pre=p.evaluate(PROBE,[b,{}])['snapshot'];transitions=p.evaluate('window.transitions')
        else:
            require('installing' in transitions and 'installed' in transitions,'transition evidence missing')
        require(p.evaluate("async()=> (await fetch('/schema.mjs',{cache:'no-store'})).ok"),'online canary not available')
        ctx.set_offline(True)
        trace=capture_offline_navigation(p,u,b)
        actual_app=p.locator('#app').text_content()
        canary=p.evaluate("async()=>{try{await fetch('/schema.mjs',{cache:'no-store'});return true}catch{return false}}")
        require(canary is False,'network still available')
        final=p.evaluate(PROBE,[b,{"onlineOK":True,"offlineBlocked":not canary},trace]); result=final['report']; snap=final['snapshot']
        require(result['ok']==(mode=='good'),'unexpected offline guard outcome '+str(result)+' trace '+str(trace))
        expected={'pin':'CONTROLLER_NOT_EXPECTED','install-fail':'CONTROLLER_NOT_EXPECTED','mixed':'CACHED_BYTES_MISMATCH /app.js','cache-hole':'CACHE_COHORT_MISMATCH','destination-split':'ACTUAL_BYTES_MISMATCH /app.js','not-requested':'ACTUAL_RESOURCE_MISSING_OR_AMBIGUOUS /app.js'}
        if mode!='good':require(expected[mode] in result['errors'],'missing diagnostic')
        if mode=='good':
            require(actual_app=='app B','offline shell did not execute')
            require(p.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--pwa-release').trim()")=='B','offline CSS did not apply')
        if mode=='not-requested':
            require(actual_app=='loading' and upstream['ok'],'missing-load fixture not established')
            require(result['errors']==['ACTUAL_RESOURCE_MISSING_OR_AMBIGUOUS /app.js'],'missing-load fixture obscured by other failures')
        if mode=='destination-split':
            require(upstream['ok'] and snap['cacheKeysExact'] and snap['cacheDigests']==snap['probeDigests'],'split control not demonstrated')
            require(actual_app=='app A','destination split did not execute stale code')
            require([r['sha256'] for r in trace['responses'] if r['url']==u+'/app.js']==[next(a0['sha256'] for a0 in a['assets'] if a0['path']=='/app.js')],'actual stale script hash not captured')
            require(result['errors']==['ACTUAL_BYTES_MISMATCH /app.js'],'destination split obscured by other failures')
        # Preserve evidence without retaining raw resource bodies or host credentials.
        for rec in trace['responses']:
            if rec['url'].startswith(u):rec['url']=rec['url'][len(u):]
        if trace['entryURL'].startswith(u):trace['entryURL']=trace['entryURL'][len(u):]
        return dict(scenario=mode,browser=browser.version,origin_ok=upstream['ok'],origin_errors=upstream['errors'],
                    initial=init['controller']['release'],transitions=transitions,waiting=None if not waiting else {'active':waiting['active'],'waiting':waiting['waiting'],'controller':waiting['controller']},
                    before_reload={'document':pre['document'],'controller':pre['controller']},offline_canary_reachable=canary,actual_app=actual_app,navigation=trace,cache_digests=snap['cacheDigests'],probe_digests=snap['probeDigests'],
                    offline={'document':snap['document'],'controller':snap['controller'],'cache_exact':snap['cacheKeysExact']},verdict=result)
    finally:
        if ctx:ctx.close()
        server.stdin.close()
        try:server.wait(3)
        except subprocess.TimeoutExpired:server.terminate();server.wait(3)
if __name__=='__main__':
    with sync_playwright() as pw:
        exe=os.environ.get('PWA_TEST_CHROMIUM') or shutil.which('chromium') or shutil.which('google-chrome')
        browser=pw.chromium.launch(headless=True,**({'executable_path':exe} if exe else {}),args=['--disable-background-networking','--disable-component-update','--disable-sync'])
        try:
            for mode in ['good','pin','mixed','cache-hole','install-fail','destination-split','not-requested']:
                print(json.dumps(scenario(browser,mode),sort_keys=True),flush=True)
        finally:browser.close()
