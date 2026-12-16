/* Entirely offline: all network and mail are injected fakes. */
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {newsSchedulerTick: tick} = require('./Code.gs');
const MIN = 60000;

function fixture(mode = 'OBSERVE') {
  const f = {now: 1900000000000, requests: [], mails: [], logs: [], props: {
    ENABLED: 'true', MODE: mode, GH_TOKEN: 'NEVER_LOG_THIS_TOKEN', VALIDATION_ONLY: 'false',
    ALERT_EMAIL: 'owner@example.invalid', ALERTS_ENABLED: 'false'
  }};
  f.run = {id: 42, run_attempt: 1, status: 'completed', conclusion: 'success',
    event: 'schedule', head_branch: 'main', updated_at: new Date(f.now - MIN).toISOString()};
  f.jobs = {total_count: 1, jobs: [{name: 'poster', conclusion: 'success', steps: [
    {name: 'Publier les articles', conclusion: 'success', started_at: new Date(f.now - 2*MIN).toISOString(),
      completed_at: new Date(f.now - MIN).toISOString()},
    {name: "Sauvegarder l'état de la file d'attente", conclusion: 'success'}]}]};
  f.state = {metrics_history: [{run_started_epoch: (f.now - 2*MIN)/1000,
    pending_total_final: 0, published: 2}]};
  f.workflow = '# Claim scheduler request v715\nrun-name: Scheduler ${{ inputs.scheduler_request_id }}\non:\n  workflow_dispatch:\n';
  f.io = {
    now: () => f.now,
    uuid: () => 'request-12345678',
    get: k => f.props[k] || null,
    set: (k,v) => { f.props[k] = v; },
    decode: s => Buffer.from(s, 'base64').toString('utf8'),
    log: v => f.logs.push(v),
    mail: (...v) => { if(f.mailError) throw Error('private mail error'); f.mails.push(v); },
    fetch: (url, opts) => {
      f.requests.push({url, opts});
      assert.ok(url.startsWith('https://api.github.com/repos/Pince2Homard/news-telegram/'));
      assert.equal(opts.followRedirects, false);
      assert.equal(opts.validateHttpsCertificates, true);
      assert.equal(opts.timeoutSeconds, 5);
      if (f.override) { const result = f.override(url, opts); if(result) return result; }
      let data;
      if(opts.method === 'post') {
        assert.ok(f.props.JOURNAL && JSON.parse(f.props.JOURNAL).dispatch, 'intent persisted before POST');
        if(f.postError) throw Error('PRIVATE_TOKEN raw network error');
        return {status: f.postStatus || 204, headers: {}, body: f.postBody || ''};
      }
      if(url.includes('/contents/')) {
        const content = url.includes('/state.json') ? JSON.stringify(f.state) : f.workflow;
        assert.equal(opts.headers.Accept,'application/vnd.github.raw+json');
        return {status:200,headers:{},body:content};
      } else if(url.includes('/jobs?')) data = f.jobs;
      else if(url.includes('&status=')) {
        const status = new URL(url).searchParams.get('status');
        data = {total_count: f.busy && f.busy.status === status ? 1 : 0,
          workflow_runs: f.busy && f.busy.status === status ? [f.busy] : []};
      } else if(url.includes('/runs?')) data = {total_count: f.run ? 1 : 0, workflow_runs: f.run ? [f.run] : []};
      else data = {state: f.disabled ? 'disabled_manually' : 'active'};
      return {status: 200, headers: {}, body: JSON.stringify(data)};
    }
  };
  f.journal = () => JSON.parse(f.props.JOURNAL || '{}');
  f.advance = n => { f.now += n * MIN; };
  f.active = () => {
    f.props.MODE = 'ACTIVE'; f.props.PRODUCTION_APPROVED = 'YES_AFTER_REVIEW';
    f.props.ALERTS_ENABLED = 'true';
    f.props.JOURNAL = JSON.stringify({probeVerifiedAt:f.now, probeVersion:'phase7.1-5'});
  };
  return f;
}

test('default observation reads actual processing and persistence, never posts or emails', () => {
  const f = fixture(); assert.equal(tick(f.io), 'would_dispatch');
  assert.equal(f.requests.filter(r => r.opts.method === 'post').length, 0);
  assert.equal(f.journal().lastProcessingAt, f.state.metrics_history[0].run_started_epoch*1000);
  assert.equal(f.mails.length, 0);
});
test('disabled does not use network', () => {
  const f = fixture(); f.props.ENABLED = 'false'; assert.equal(tick(f.io), 'disabled'); assert.equal(f.requests.length,0);
});
for (const status of ['in_progress','queued','pending','waiting','requested']) {
  test('suppresses dispatch while ' + status, () => {
    const f=fixture('PROBE');f.busy={status,created_at:new Date(f.now-MIN).toISOString()};
    assert.equal(tick(f.io),'busy');assert.ok(!f.requests.some(r=>r.opts.method==='post'));
  });
}
test('probe dispatch uses isolated workflow and exact correlation input', () => {
  const f=fixture('PROBE');assert.equal(tick(f.io),'dispatched');
  const post=f.requests.find(r=>r.opts.method==='post');assert.match(post.url,/scheduler-validation.yml\/dispatches$/);
  assert.deepEqual(JSON.parse(post.opts.payload),{ref:'main',inputs:{scheduler_request_id:'request-12345678'}});
  assert.equal(tick(f.io),'awaiting_dispatch');assert.equal(f.requests.filter(r=>r.opts.method==='post').length,1);
});
test('lost response never repeats POST, including after 30 minutes and a new process', () => {
  const f=fixture('PROBE');f.postError=true;assert.equal(tick(f.io),'fault');
  f.advance(35);assert.equal(tick(f.io),'awaiting_dispatch');
  assert.equal(f.requests.filter(r=>r.opts.method==='post').length,1);
  assert.equal(f.journal().dispatch.id,'request-12345678');
  assert.ok(!JSON.stringify(f.logs).includes('PRIVATE_TOKEN'));
});
test('HTTP 200 dispatch response with run id is accepted and checked', () => {
  const f=fixture('PROBE');f.postStatus=200;f.postBody='{"workflow_run_id":99}';tick(f.io);
  assert.equal(f.journal().dispatch.runId,99);
  f.run={...f.run,id:100,event:'workflow_dispatch',display_title:'Scheduler request-12345678'};
  assert.equal(tick(f.io),'fault');assert.equal(f.journal().reason,'dispatch_id_mismatch');
});
test('probe must complete correlated run to record validation', () => {
  const f=fixture('PROBE');f.jobs={total_count:1,jobs:[{conclusion:'success',steps:[
    {name:'Valider le planificateur sans publication',conclusion:'success'}]}]};
  tick(f.io);assert.equal(f.journal().probeVerifiedAt,undefined);
  f.run={...f.run,event:'workflow_dispatch',display_title:'Scheduler request-12345678'};
  f.advance(1);tick(f.io);assert.equal(f.journal().probeVersion,'phase7.1-5');
});
test('a late visible in-progress dispatch is held, not retried', () => {
  const f=fixture('PROBE');tick(f.io);f.advance(25);
  f.run={...f.run,event:'workflow_dispatch',display_title:'Scheduler request-12345678',status:'in_progress'};
  assert.equal(tick(f.io),'awaiting_completion');assert.equal(f.journal().reason,'run_stuck');
});
test('duplicate correlations fail closed', () => {
  const f=fixture('PROBE');tick(f.io);f.override=(url)=>url.includes('/scheduler-validation.yml/runs?')?
    {status:200,body:JSON.stringify({workflow_runs:[1,2].map(id=>({...f.run,id,event:'workflow_dispatch',display_title:'Scheduler request-12345678'}))})}:null;
  assert.equal(tick(f.io),'fault');assert.equal(f.journal().reason,'duplicate_dispatch_detected');
});
test('active requires approval, fresh probe, alerts and removal of native cron', () => {
  const f=fixture('ACTIVE');assert.equal(tick(f.io),'fault');assert.ok(!f.requests.some(r=>r.opts.method==='post'));
  f.active();f.workflow+='  schedule:\n    - cron: "2/5 * * * *"\n';
  assert.equal(tick(f.io),'fault');assert.equal(f.journal().reason,'native_cron_still_present');
  f.workflow=f.workflow.split('  schedule:')[0];assert.equal(tick(f.io),'dispatched');
  assert.match(f.requests.find(r=>r.opts.method==='post').url,/poster.yml\/dispatches$/);
});
test('expired or different code probe cannot activate', () => {
  const f=fixture();f.active();f.advance(49*60);assert.equal(tick(f.io),'fault');
  assert.equal(f.journal().reason,'activation_not_validated');
});
test('green recovery without publication does not prove a healthy treatment', () => {
  const f=fixture();f.jobs.jobs[0].steps[0].conclusion='skipped';tick(f.io);
  assert.equal(f.journal().reason,'processing_or_persistence_missing');
});
test('failed save or missing remote metric is detected', () => {
  for(const kind of ['save','metric']) {
    const f=fixture();if(kind==='save') f.jobs.jobs[0].steps[1].conclusion='failure';else f.state.metrics_history=[];
    tick(f.io);assert.ok(f.journal().failureSince);
  }
});
test('queue pressure is not hidden by a green run', () => {
  const f=fixture();f.state.metrics_history[0].pending_total_final=600;tick(f.io);
  assert.equal(f.journal().reason,'queue_pressure');
});
test('alert after 30 minutes exactly once, recovery only after a new healthy run', () => {
  const f=fixture();f.props.ALERTS_ENABLED='true';f.run.conclusion='failure';tick(f.io);
  f.advance(29);tick(f.io);assert.equal(f.mails.length,0);
  f.advance(1);tick(f.io);assert.equal(f.mails.length,1);
  f.advance(5);tick(f.io);assert.equal(f.mails.length,1);
  f.run={...f.run,id:43,conclusion:'success',updated_at:new Date(f.now).toISOString()};
  tick(f.io);assert.equal(f.mails.length,2);assert.match(f.mails[1][1],/rétablissement/);
});
test('mail quota failure retries only after an hour', () => {
  const f=fixture();f.props.ALERTS_ENABLED='true';f.run.conclusion='failure';tick(f.io);
  f.mailError=true;f.advance(30);tick(f.io);const at=f.journal().mailAttemptAt;
  f.advance(5);f.mailError=false;tick(f.io);assert.equal(f.mails.length,0);assert.equal(f.journal().mailAttemptAt,at);
  f.advance(55);tick(f.io);assert.equal(f.mails.length,1);
});
test('rate limit honors Retry-After and reset without sleeping or POST', () => {
  const f=fixture();f.override=()=>({status:429,headers:{'Retry-After':'3600','X-RateLimit-Remaining':'0',
    'X-RateLimit-Reset':String((f.now+2*60*MIN)/1000)},body:'private'});
  tick(f.io);const count=f.requests.length;f.advance(5);assert.equal(tick(f.io),'backoff');
  assert.equal(f.requests.length,count);assert.equal(f.journal().rateFailures,1);
});
test('invalid API envelope, token expiry, redirect and network failure fail closed', () => {
  for(const status of [200,302,401,403,404,500]) {
    const f=fixture('PROBE');f.override=()=>({status,headers:{},body:'bad JSON PRIVATE_TOKEN'});
    assert.equal(tick(f.io),'fault');assert.ok(!f.requests.some(r=>r.opts.method==='post'));
    assert.ok(!JSON.stringify(f.logs).includes('PRIVATE_TOKEN'));
  }
});
test('persistent malformed journal cannot silently reset the dispatch latch', () => {
  const f=fixture();f.props.JOURNAL='{';assert.throws(()=>tick(f.io),/invalid_journal/);assert.equal(f.requests.length,0);
});
test('tick budget bounds slow calls and sends no POST', () => {
  const f=fixture('PROBE');f.override=()=>{f.now+=6000;return null;};tick(f.io);
  assert.ok(f.requests.length<=5);assert.ok(!f.requests.some(r=>r.opts.method==='post'));
});
test('Apps Script wrapper holds script lock and releases on errors', () => {
  const source=fs.readFileSync(path.join(__dirname,'Code.gs'),'utf8');let released=0,properties=0;
  const context={LockService:{getScriptLock:()=>({tryLock:()=>false,releaseLock:()=>released++})},
    PropertiesService:{getScriptProperties:()=>{properties++;throw Error('unused');}}};
  vm.createContext(context);vm.runInContext(source,context);context.schedulerTick();
  assert.equal(properties,0);assert.equal(released,0);
  context.LockService.getScriptLock=()=>({tryLock:()=>true,releaseLock:()=>released++});
  assert.throws(()=>context.schedulerTick());assert.equal(released,1);
});
test('validation workflow cannot read repository, send Telegram or persist state', () => {
  const yaml=fs.readFileSync(path.join(__dirname,'scheduler-validation.yml'),'utf8');
  assert.match(yaml,/permissions: \{\}/);assert.ok(!/secrets\.|checkout|poster\.py|state\.json/.test(yaml));
  const live=fs.readFileSync(path.join(__dirname,'poster.native.fixture'),'utf8');
  assert.match(live,/cron: "2\/5 \* \* \* \*"/);assert.ok(!live.includes('scheduler_request_id'));
});
test('candidate staging preserves cron and dispatch; cutover removes only cron from staging', () => {
  const {prepare}=require('./prepare-workflow.cjs');
  const original=fs.readFileSync(path.join(__dirname,'poster.native.fixture'),'utf8');
  const staged=prepare(original); const cutover=prepare(original,true);
  assert.match(staged,/cron: "2\/5/);assert.match(staged,/workflow_dispatch:/);
  assert.match(cutover,/workflow_dispatch:/);assert.ok(!/schedule:/.test(cutover));
  assert.equal(staged.slice(staged.indexOf('concurrency:')),original.replace(/\r\n/g,'\n').slice(original.replace(/\r\n/g,'\n').indexOf('concurrency:')));
  assert.equal(cutover.slice(cutover.indexOf('concurrency:')),staged.slice(staged.indexOf('concurrency:')));
  assert.throws(()=>prepare(staged));
});
test('completed failure starts an incident but still permits a fresh recovery passage', () => {
  const f=fixture();f.active();f.run.conclusion='failure';assert.equal(tick(f.io),'dispatched');
  assert.ok(f.journal().failureSince);assert.equal(f.requests.filter(r=>r.opts.method==='post').length,1);
});
test('mode cannot change with an unresolved dispatch and journal remains bounded', () => {
  const f=fixture('PROBE');tick(f.io);f.props.MODE='OBSERVE';tick(f.io);
  assert.equal(f.journal().reason,'pending_mode_change');assert.ok(f.props.JOURNAL.length<9000);
});
test('malformed active-run response cannot let a dispatch through', () => {
  const f=fixture('PROBE');f.override=url=>url.includes('&status=')?
    {status:200,body:JSON.stringify({total_count:1,workflow_runs:[]})}:null;
  assert.equal(tick(f.io),'fault');assert.equal(f.journal().reason,'invalid_runs');
});
test('continuous ACTIVE remains autonomous beyond 48 hours after initial approval', () => {
  const f=fixture();f.active();tick(f.io);
  const journal=f.journal();delete journal.dispatch;
  f.props.JOURNAL=JSON.stringify(journal);f.advance(49*60);
  assert.equal(tick(f.io),'dispatched');assert.equal(f.journal().activeVersion,'phase7.1-5');
});
test('Apps Script simulation entry point has no real service or network capability', () => {
  const context={console:{log:()=>{}}};vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'Code.gs'),'utf8'),context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'Simulation.gs'),'utf8'),context);
  const result=context.simulateScheduler();assert.equal(result.realNetworkCalls,0);
  assert.equal(result.realEmails,0);assert.equal(result.telegramMessages,0);
  assert.equal(result.syntheticPosts,2);
});
test('installer is idempotent and stop preserves unresolved intent', () => {
  let triggers=[];const props={JOURNAL:'{"dispatch":{"id":"unresolved"}}'};
  const context={LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock:()=>{}})},
    PropertiesService:{getScriptProperties:()=>({setProperties:v=>Object.assign(props,v),setProperty:(k,v)=>{props[k]=v;}})},
    ScriptApp:{getProjectTriggers:()=>triggers,deleteTrigger:t=>{triggers=triggers.filter(x=>x!==t);},
      newTrigger:name=>({timeBased:()=>({everyMinutes:n=>{assert.equal(n,5);return {create:()=>triggers.push({getHandlerFunction:()=>name})};}})})}};
  vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'Code.gs'),'utf8'),context);
  context.installObservation();context.installObservation();assert.equal(triggers.length,1);
  assert.equal(props.MODE,'OBSERVE');assert.equal(props.ALERTS_ENABLED,'false');
  context.stopScheduler();assert.equal(triggers.length,0);assert.equal(props.ENABLED,'false');
  assert.equal(JSON.parse(props.JOURNAL).dispatch.id,'unresolved');
});
test('reviewable workflow candidates equal the generated proposals', () => {
  const {prepare}=require('./prepare-workflow.cjs');const source=fs.readFileSync(path.join(__dirname,'poster.native.fixture'),'utf8');
  for(const mode of ['stage','cutover']) assert.equal(fs.readFileSync(path.join(__dirname,'poster.'+mode+'.yml'),'utf8'),prepare(source,mode==='cutover'));
});
test('large remote state uses raw media through official API, without base64 size limit', () => {
  const f=fixture();f.state.padding='x'.repeat(1100000);assert.equal(tick(f.io),'would_dispatch');
  assert.ok(f.props.JOURNAL.length<9000);assert.ok(!f.props.JOURNAL.includes('padding'));
});
test('validation-only is the default and blocks production before any network call', () => {
  const f=fixture();f.active();delete f.props.VALIDATION_ONLY;
  assert.equal(tick(f.io),'fault');assert.equal(f.journal().reason,'validation_only');assert.equal(f.requests.length,0);
  f.props.VALIDATION_ONLY='true';tick(f.io);assert.equal(f.requests.length,0);
});
test('interval measurements and GitHub quota counters are bounded and non-sensitive', () => {
  const f=fixture();f.override=url=>!url.includes('/runs')&&!url.includes('/contents')?
    {status:200,headers:{'X-RateLimit-Remaining':'4998','X-RateLimit-Reset':'1900001000'},body:'{"state":"active"}'}:null;
  tick(f.io);f.advance(5);tick(f.io);f.advance(6);tick(f.io);
  assert.equal(f.journal().gapSamples,2);assert.equal(f.journal().minGapMs,5*MIN);
  assert.equal(f.journal().maxGapMs,6*MIN);assert.equal(f.journal().githubRemaining,4998);
  assert.ok(!f.props.JOURNAL.includes('NEVER_LOG_THIS_TOKEN'));
});

function probeInstallerFixture() {
  const f={props:{MODE:'PROBE',VALIDATION_ONLY:'true',GH_TOKEN:'NEVER_LOG_THIS_TOKEN',JOURNAL:'{"dispatch":{"id":"unresolved"}}'},
    triggers:[],released:0,locked:true,createError:false};
  const context={LockService:{getScriptLock:()=>({tryLock:()=>f.locked,releaseLock:()=>f.released++})},
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>f.props[k],setProperty:(k,v)=>{f.props[k]=v;},
      setProperties:v=>Object.assign(f.props,v)})},
    ScriptApp:{getProjectTriggers:()=>f.triggers,deleteTrigger:t=>{f.triggers=f.triggers.filter(x=>x!==t);},
      newTrigger:name=>({timeBased:()=>({everyMinutes:n=>{assert.equal(n,5);return {create:()=>{
        if(f.createError)throw Error('trigger_limit');f.triggers.push({getHandlerFunction:()=>name});}};}})})}};
  vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'ValidationSetup.gs'),'utf8'),context);
  f.install=()=>context.installProbeValidation();return f;
}

test('probe installer creates one five-minute trigger and preserves token, journal and unrelated triggers', () => {
  const f=probeInstallerFixture();const other={getHandlerFunction:()=> 'unrelated'};f.triggers.push(other);
  const journal=f.props.JOURNAL;f.install();f.install();
  assert.equal(f.triggers.filter(t=>t.getHandlerFunction()==='schedulerTick').length,1);
  assert.ok(f.triggers.includes(other));assert.equal(f.props.JOURNAL,journal);
  assert.equal(f.props.GH_TOKEN,'NEVER_LOG_THIS_TOKEN');assert.equal(f.props.ENABLED,'true');
  assert.equal(f.props.VALIDATION_ONLY,'true');assert.equal(f.props.MODE,'PROBE');assert.equal(f.props.ALERTS_ENABLED,'false');
  f.triggers.push({getHandlerFunction:()=> 'schedulerTick'});f.install();assert.equal(f.triggers.length,2);
});

test('probe installer rejects unsafe configuration or lock contention without arming', () => {
  for(const [key,value] of [['MODE','ACTIVE'],['VALIDATION_ONLY','false'],['GH_TOKEN','']]) {
    const f=probeInstallerFixture();f.props[key]=value;assert.throws(f.install);
    assert.equal(f.triggers.length,0);assert.notEqual(f.props.ENABLED,'true');assert.equal(f.released,1);
  }
  const f=probeInstallerFixture();f.locked=false;assert.throws(f.install,/scheduler_busy/);assert.equal(f.released,0);
});

test('probe installer remains disabled on a trigger creation failure', () => {
  const f=probeInstallerFixture();f.createError=true;assert.throws(f.install,/trigger_limit/);
  assert.equal(f.props.ENABLED,'false');assert.equal(f.triggers.length,0);assert.equal(f.released,1);
});

test('a slightly early five-minute tick dispatches after confirmed completion, without weakening unresolved-intent protection', () => {
  for(const gap of [285000,296430,299999,300000,305048]) {
    const f=fixture('PROBE');tick(f.io);const first=f.now;
    f.jobs={total_count:1,jobs:[{conclusion:'success',steps:[{name:'Valider le planificateur sans publication',conclusion:'success'}]}]};
    f.run={...f.run,event:'workflow_dispatch',display_title:'Scheduler request-12345678'};
    f.now=first+gap;assert.equal(tick(f.io),'dispatched');
    assert.equal(f.requests.filter(r=>r.opts.method==='post').length,2);
  }
  const pending=fixture('PROBE');tick(pending.io);pending.advance(5);
  assert.equal(tick(pending.io),'awaiting_dispatch');assert.equal(pending.requests.filter(r=>r.opts.method==='post').length,1);
});

test('the tolerance still suppresses early duplicate requests before four minutes forty-five seconds', () => {
  const f=fixture('PROBE');f.props.JOURNAL=JSON.stringify({lastDispatchAt:f.now-284999});
  assert.equal(tick(f.io),'cooldown');assert.ok(!f.requests.some(r=>r.opts.method==='post'));
});

test('malformed run diagnostics expose schema only and cannot leak a response value', () => {
  const f=fixture('PROBE');f.override=url=>url.includes('&status=')?
    {status:200,body:JSON.stringify({total_count:'PRIVATE_TOKEN',workflow_runs:[],private:'PRIVATE_TOKEN'})}:null;
  assert.equal(tick(f.io),'fault');assert.ok(!JSON.stringify(f.logs).includes('PRIVATE_TOKEN'));
  const diagnostic=f.logs.find(x=>x.event==='invalid_runs');assert.equal(diagnostic.totalCountType,'string');
  assert.equal(diagnostic.totalCount,null);assert.equal(diagnostic.listLength,0);
});

test('timer-source diagnostics never log arbitrary event data or access properties when locked', () => {
  const logs=[];const context={console:{log:v=>logs.push(v)},
    LockService:{getScriptLock:()=>({tryLock:()=>false})}};
  vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'Code.gs'),'utf8'),context);
  context.schedulerTick({triggerUid:'1234567890123456789',private:'NEVER_LOG_THIS_TOKEN'});
  context.schedulerTick({triggerUid:'NEVER_LOG_THIS_TOKEN'});
  assert.equal(JSON.parse(logs[0]).triggerUid,'1234567890123456789');
  assert.equal(JSON.parse(logs[1]).triggerUid,'unrecognized');assert.ok(!logs.join('').includes('NEVER_LOG_THIS_TOKEN'));
});

test('trigger inventory is read-only and excludes unrelated handlers and arbitrary IDs', () => {
  const logs=[];const context={console:{log:v=>logs.push(v)},ScriptApp:{getProjectTriggers:()=>[
    {getHandlerFunction:()=> 'schedulerTick',getUniqueId:()=> '1234567890123456789'},
    {getHandlerFunction:()=> 'schedulerTick',getUniqueId:()=> 'NEVER_LOG_THIS_TOKEN'},
    {getHandlerFunction:()=> 'unrelated'}]}};
  vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'ValidationSetup.gs'),'utf8'),context);
  const result=context.validationTriggerInventory();assert.equal(result.length,2);
  assert.equal(result[0].triggerUid,'1234567890123456789');assert.equal(result[1].triggerUid,'unrecognized');
  assert.ok(!logs.join('').includes('NEVER_LOG_THIS_TOKEN'));
});

test('one bounded GET recheck recovers an inconsistent GitHub count without retrying a dispatch', () => {
  const f=fixture('PROBE');let reads=0;
  f.override=url=>url.includes('&status=in_progress&')&&++reads===1?
    {status:200,body:JSON.stringify({total_count:1,workflow_runs:[]})}:null;
  assert.equal(tick(f.io),'dispatched');assert.equal(reads,2);
  assert.equal(f.requests.filter(r=>r.opts.method==='post').length,1);
  assert.equal(f.requests.length,10);assert.equal(f.logs.filter(x=>x.event==='runs_recheck').length,1);
  const persistent=fixture('PROBE');persistent.override=url=>url.includes('&status=in_progress&')?
    {status:200,body:JSON.stringify({total_count:1,workflow_runs:[]})}:null;
  assert.equal(tick(persistent.io),'fault');assert.equal(persistent.requests.length,3);
  assert.ok(!persistent.requests.some(r=>r.opts.method==='post'));
});
test('late budget before prepare leaves no orphan',()=>{
 const f=fixture();f.active();f.override=url=>{if(url.includes('contents/.github')) f.now+=15000;};
 assert.equal(tick(f.io),'fault');assert.equal(f.journal().dispatch,undefined);
 assert.equal(f.requests.some(r=>r.opts.method==='post'),false);
});
test('late storage before transmission abandons prepared ID',()=>{
 const f=fixture();f.active();const set=f.io.set;
 f.io.set=(k,v)=>{set(k,v);if(f.journal().dispatch?.phase==='prepared')f.now+=16000;};
 tick(f.io);assert.equal(f.journal().previous.phase,'abandoned');assert.ok(!f.journal().dispatch);
});
test('restart after network loss reconciles delayed request without replay',()=>{
 const f=fixture();f.active();f.postError=true;tick(f.io);
 assert.equal(f.journal().dispatch.phase,'uncertain');f.advance(15);
 f.run={...f.run,event:'workflow_dispatch',display_title:'Scheduler request-12345678',status:'queued'};
 assert.equal(tick({...f.io}),'awaiting_completion');assert.equal(f.journal().dispatch.phase,'confirmed');
 assert.equal(f.requests.filter(r=>r.opts.method==='post').length,1);
});
test('invisible request is retried with same ID only on guarded idle main',()=>{
 const f=fixture();f.active();f.postError=true;tick(f.io);f.advance(15);f.io.uuid=()=> 'different-uuid';
 f.busy={status:'waiting'};tick(f.io);assert.equal(f.requests.filter(r=>r.opts.method==='post').length,1);
 f.busy=null;f.workflow='run-name: scheduler_request_id';tick(f.io);
 assert.equal(f.requests.filter(r=>r.opts.method==='post').length,1);
 f.workflow+=' Claim scheduler request v715';f.postError=false;f.advance(5);
 assert.equal(tick(f.io),'dispatched');assert.equal(f.journal().dispatch.id,'request-12345678');
 assert.equal(f.journal().dispatch.phase,'transmitted');
});
test('specific legacy orphan requires exact time, no run ID and verified recovery head',()=>{
 const f=fixture();f.active();f.run.id=49634703574;
 f.props.JOURNAL=JSON.stringify({activeVersion:'phase7.1-4',lastMode:'ACTIVE',dispatch:{
 workflow:'poster.yml',id:'legacy-1234',at:Date.parse('2026-12-15T20:08:02Z')}});
 f.busy={status:'queued'};assert.equal(tick(f.io),'awaiting_dispatch');f.busy=null;
 assert.equal(tick(f.io),'reconciled');assert.equal(f.journal().previous.phase,'abandoned');
 f.advance(5);assert.equal(tick(f.io),'dispatched');
});
test('independent thresholds, reminders and recovery',()=>{
 const f=fixture();f.active();f.state.metrics_history[0].pending_total_final=20;
 f.state.last_successful_send_at=f.now/1000;tick(f.io);
 f.advance(15);tick(f.io);assert.ok(f.mails.at(-1)[2].includes('dispatch_not_visible'));
 f.advance(5);tick(f.io);assert.ok(f.mails.at(-1)[2].includes('no_processing'));
 f.advance(10);tick(f.io);assert.ok(f.mails.at(-1)[2].includes('no_publication'));
 f.advance(120);tick(f.io);assert.ok(f.mails.at(-1)[2].includes('no_publication'));
 f.run={...f.run,event:'workflow_dispatch',display_title:'Scheduler request-12345678',updated_at:new Date(f.now).toISOString()};
 f.jobs.jobs[0].steps[0].started_at=f.jobs.jobs[0].steps[0].completed_at=f.run.updated_at;
 f.state.metrics_history[0].run_started_epoch=f.now/1000;f.state.last_successful_send_at=f.now/1000;
 tick(f.io);assert.match(f.mails.at(-1)[1],/rétablissement/);
});
