const test = require('node:test');
const assert = require('node:assert/strict');
const Opponent = require('../src/local-ai-opponent');
const tick = () => new Promise(resolve => setImmediate(resolve));
const candidate = {targetIndex:1,shot:{direction:{x:1,z:0},power:.5,side:0,vertical:0,elevation:0},stroke:[1,2,3,4,5,6,7,8]};

test('a ready choice delivers on the next allowed tick without a tempo delay or error redraw',async()=>{
  let searches=0,draws=0;
  const adapter=Opponent.create({decide:async()=>{searches++;return {candidate};},getSnapshot:()=>({serial:1}),
    canThink:()=>true,getThinkTime:()=>25000,prepareCandidate:c=>{draws++;return c;}});
  adapter.setEnabled(true);adapter.step({},()=>{},[]);await tick();
  assert.ok(adapter.step({},()=>{},[]));assert.equal(searches,1);assert.equal(draws,1);
  assert.equal(adapter.step({},()=>{},[]),null);assert.equal(draws,1);
});
test('delivers an async verified candidate route and rejects mismatched native stroke',async () => {
  let errors = 0;
  const adapter = Opponent.create({decide:async () => ({candidate,reason:'pot'}),getSnapshot:() => ({serial:1}),
    canThink:() => true,onError:() => errors++});
  const ai = {}, original = () => 'native';
  assert.equal(adapter.step(ai,original,[]),'native');
  assert.equal(adapter.verifyStroke({}),true);
  adapter.setEnabled(true);
  assert.equal(adapter.step(ai,original,[]),null);
  await tick();
  assert.deepEqual(adapter.step(ai,original,[]),{dx:1,dz:0,powerFactor:.2,fbSpin:0,ballBIndex:1});
  assert.equal(ai._currentTaskIndex,-1);
  assert.equal(adapter.verifyStroke({getStrokeVars:() => [1,2,3,4,5,6,7,8.001]}),false);
  assert.equal(errors,1);
  assert.equal(adapter.step(ai,original,[]),null);
});
test('reset invalidates a late response without clearing a newer decision',async () => {
  const resolvers = [];
  const adapter = Opponent.create({decide:() => new Promise(resolve => resolvers.push(resolve)),
    getSnapshot:() => ({serial:1}),canThink:() => true});
  adapter.setEnabled(true);
  adapter.step({},() => {},[]); await tick();
  adapter.reset(); adapter.step({},() => {},[]); await tick();
  resolvers[0]({candidate}); await tick();
  assert.equal(adapter.getStatus().busy,true);
  resolvers[1]({candidate}); await tick();
  assert.equal(adapter.getStatus().phase,'ready');
  assert.ok(adapter.step({},() => {},[]));
  assert.equal(adapter.verifyStroke({getStrokeVars:() => candidate.stroke}),true);
});
test('prepares once at delivery and verifies the prepared stroke after nomination',async () => {
  let calls=0,serial=1,nominations=0;
  const prepared={...candidate,shot:{...candidate.shot,power:.6},stroke:[8,7,6,5,4,3,2,1]};
  const adapter=Opponent.create({decide:async()=>({candidate}),getSnapshot:()=>({serial}),canThink:()=>true,
    prepareCandidate:value=>{assert.equal(value,candidate);calls++;return prepared;},
    nominate:value=>{assert.equal(value,prepared);nominations++;serial++;}});
  adapter.setEnabled(true);adapter.step({},()=>{},[]);await tick();
  assert.equal(calls,0);
  assert.equal(adapter.step({},()=>{},[]).powerFactor,.3);
  assert.equal(calls,1);assert.equal(nominations,1);
  assert.equal(adapter.verifyStroke({getStrokeVars:()=>prepared.stroke}),true);
  adapter.step({},()=>{},[]);assert.equal(calls,1);
});
test('thinks during annotation and holds the original candidate until delivery is allowed',async () => {
  let resolve,deliver=false,decisions=0,preparations=0,nominations=0;
  const prepared={...candidate,shot:{...candidate.shot,power:.6},stroke:[8,7,6,5,4,3,2,1]};
  const adapter=Opponent.create({decide:()=>{decisions++;return new Promise(done=>{resolve=done;});},
    getSnapshot:()=>({serial:1}),canThink:()=>true,canDeliver:()=>deliver,
    prepareCandidate:value=>{assert.equal(value,candidate);preparations++;return prepared;},
    nominate:value=>{assert.equal(value,prepared);nominations++;}});
  adapter.setEnabled(true);adapter.step({},()=>{},[]);await tick();
  assert.equal(adapter.getStatus().phase,'thinking');
  assert.equal(adapter.step({},()=>{},[]),null);
  resolve({candidate,reason:'pot'});await tick();
  assert.equal(adapter.getStatus().phase,'ready');
  assert.equal(adapter.step({},()=>{},[]),null);
  assert.equal(adapter.getDelivery(),null);
  assert.equal(preparations,0);assert.equal(nominations,0);assert.equal(decisions,1);
  deliver=true;
  assert.equal(adapter.step({},()=>{},[]).powerFactor,.3);
  assert.equal(adapter.verifyStroke({getStrokeVars:()=>prepared.stroke}),true);
  assert.equal(adapter.step({},()=>{},[]),null);
  assert.equal(preparations,1);assert.equal(nominations,1);assert.equal(decisions,1);
});
test('a pause keeps an in-flight decision but a changed position still invalidates it',async () => {
  for(const changed of [false,true]) {
    let resolve,thinking=true,serial=1,preparations=0;
    const adapter=Opponent.create({decide:()=>new Promise(done=>{resolve=done;}),
      getSnapshot:()=>({serial}),canThink:()=>thinking,
      prepareCandidate:value=>{preparations++;return value;}});
    adapter.setEnabled(true);adapter.step({},()=>{},[]);await tick();
    thinking=false;if(changed)serial++;
    resolve({candidate});await tick();
    assert.equal(adapter.getStatus().phase,changed?'error':'ready');
    assert.equal(adapter.step({},()=>{},[]),null);assert.equal(preparations,0);
    thinking=true;
    assert.equal(Boolean(adapter.step({},()=>{},[])),!changed);
    assert.equal(preparations,changed?0:1);
    if(changed)assert.equal(adapter.getStatus().error,'AI opponent position changed');
    else assert.equal(adapter.getStatus().error,null);
  }
});
test('stale delivery neither prepares nor nominates',async () => {
  let serial=1,calls=0;
  const adapter=Opponent.create({decide:async()=>({candidate}),getSnapshot:()=>({serial}),canThink:()=>true,
    prepareCandidate:()=>{calls++;return candidate;},nominate:()=>calls++});
  adapter.setEnabled(true);adapter.step({},()=>{},[]);await tick();serial++;
  assert.equal(adapter.step({},()=>{},[]),null);assert.equal(calls,0);
  assert.equal(adapter.getStatus().error,'AI opponent position changed');
});
test('side-spin delivery keeps the exact compiled stroke until launch and clears on reset',async()=>{
  const side={...candidate,shot:{...candidate.shot,side:.18}};
  const adapter=Opponent.create({decide:async()=>({candidate:side}),getSnapshot:()=>({serial:1}),canThink:()=>true});
  adapter.setEnabled(true);adapter.step({},()=>{},[]);await tick();adapter.step({},()=>{},[]);
  assert.equal(adapter.getDelivery().shot.side,.18);
  assert.deepEqual(adapter.getDelivery().stroke,side.stroke);
  assert.equal(adapter.verifyStroke({getStrokeVars:()=>adapter.getDelivery().stroke}),true);
  assert.deepEqual(adapter.getDelivery().stroke,side.stroke);
  adapter.reset();assert.equal(adapter.getDelivery(),null);
});
test('retains known AI failures and suppresses unexpected exception text',async () => {
  for(const [failure,expected] of [[{code:'timeout',message:'raw detail'},'AI decision deadline exceeded'],
    [{message:'AI opponent position changed'},'AI opponent position changed'],
    [{message:'unexpected exception detail'},'AI opponent decision failed']]) {
    const adapter=Opponent.create({decide:async()=>{throw Object.assign(new Error(failure.message),failure);},getSnapshot:()=>({serial:1}),canThink:()=>true});
    adapter.setEnabled(true);adapter.step({},()=>{},[]);await tick();assert.equal(adapter.getStatus().error,expected);
  }
});
