const fs=require('node:fs'), assert=require('node:assert/strict')
const src=fs.readFileSync('scheduler/google-apps-script/Code.gs','utf8')
const tick=new Function('state','started','outcome','io','mode','minute','persist','NEWS_SCHEDULER_VERSION',src.slice(src.indexOf('  const mailEnabled'),src.indexOf('    const incident = state.failureSince'))+'}}')
function scenario(opts={}) {
 const state={pending:0,reason:'network_uncertain',...opts}, sent=[]
 return (t,outcome='fault',reason=state.reason)=>{
 const now=100000000+t*60000
 state.reason=reason
 state.lastProcessingAt=now
 tick(state,now,outcome,{get:k=>k==='ALERT_EMAIL'?'test@example.org':'true',mail:(a,b,c)=>sent.push(JSON.parse(c).changes)},'ACTIVE',60000,()=>{},'test')
 return sent.length
 }
}
let run=scenario()
assert.equal(run(0),0)
assert.equal(run(5,'dispatched'),0)
assert.equal(run(10),0)
assert.equal(run(24),0)
assert.equal(run(25),1)
assert.equal(run(30),1)
assert.equal(run(35,'dispatched'),2)
assert.equal(run(40,'dispatched'),2)
assert.equal(scenario({dispatch:{phase:'uncertain',at:100000000}})(0),1)
assert.equal(scenario({pending:950})(0),1)
assert.equal(scenario({executionError:'run_failure'})(0),1)
assert.equal(scenario()(0,'fault','auth_error'),1)
run=scenario()
assert.equal(run(0),0)
assert.equal(run(5,'fault','tick_budget'),0)
assert.equal(run(15),1)
