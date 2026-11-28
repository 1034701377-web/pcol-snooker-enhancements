'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const Core=require('../src/rules-core');
const ShotTrace=require('../src/shot-trace');
const Scheduler=require('../src/compute-scheduler');

// Deterministic contact notifications, not a second physics implementation.
// The solver applies only the supplied velocity changes, so capture and rule
// evidence can be checked independently of native collision integration.
function runWorker(source,fixture={},trace=true,embedded=false) {
  const modules={
    39:function(module){module.exports=class World {
      constructor(){allocations.world++;this.balls=[];this.evolution=0;}
      addBall(b){this.balls.push(b);}setMeshBody(mesh){this.meshBody=mesh;}reset(){}deserialize(){}
      serialize(){return {balls:this.balls.map(b=>({active:b.active,position:{...b.position}}))};}
      internalStep(){
        fixture.now=(fixture.now||0)+(fixture.stepMs||0);
        const event=fixture.events[this.evolution++];
        if(event){
          for(const move of event.moves||[])Object.assign(this.balls[move.i].position,move.position);
          if(event.bi!=null){
            const bi=this.balls[event.bi],bj=event.bj==null?{normal:event.normal||{x:1,y:0,z:0}}:this.balls[event.bj];
            this.solver.solveContact({bi,bj,isSS:event.bj!=null,normal:bj.normal,event,
              getCloseSpeed(){calls.push('speed:'+event.id);return event.speed===undefined?-1:event.speed;}});
          }
        }
        if(this.evolution>=fixture.events.length)for(const b of this.balls)b.asleep=true;
      }
    };},
    49:function(module){module.exports=class Ball {
      constructor(number,radius,mass,x,y,z,index){Object.assign(this,{number,radius,mass,index,active:true,asleep:true,
        position:{x,y,z},spot:{x,y,z},v:{x:0,y:0,z:0},rfDir:{x:0,y:0,z:0},peneOffset:{x:0,y:0,z:0}});}
    };},
    50:function(module){module.exports=class Simulator {
      constructor(_,world){this.world=world;this._syncList={};this.ground={centerPosition:{x:0,y:0,z:0}};
        this.result={pottedIndices:[],outOfBoundsIndices:[]};}
      get ballRadius(){return this._syncList.ballRadius;}
      stroke(){for(const b of this.world.balls)b.asleep=false;}
      step(dt){this.world.internalStep();return dt;}
    };},
    21:function(module){module.exports=class Solver {
      solveContact(contact){calls.push('solve:'+contact.event.id);
        for(const [ball,delta] of [[contact.bi,contact.event.di],[contact.bj,contact.event.dj]])
          if(delta)for(const axis of ['x','y','z'])ball.v[axis]+=delta[axis]||0;
        return 17;
      }
    };},
    84:function(module){module.exports=class MeshBody {constructor(){allocations.mesh++;this.groups=[];}};},
    54:function(module){module.exports=class Ref {syncAreaWithSimulator(){}_liveRespot(){}_liveRespotColorBalls(){}};}
  };
  fixture={events:[],...fixture};
  const calls=[],messages=[],allocations={world:0,mesh:0},context={module:{exports:{}},PCOLCore:Core,PCOLShotTrace:ShotTrace,fixture,calls,allocations,
    performance:{now:()=>fixture.now||0},PCOLComputeScheduler:{create:()=>Scheduler.create({now:()=>fixture.now||0,
      setTimer:(callback,ms)=>setTimeout(()=>{fixture.now=(fixture.now||0)+ms;callback();},0),clearTimer:clearTimeout})},setTimeout,clearTimeout,
    self:{postMessage:message=>messages.push(message)}};
  vm.runInNewContext(source+'\nvar runner=PCOLTrialWorker({listen:'+!embedded+'});',context);
  if(embedded)assert.equal(context.self.onmessage,undefined);
  const send=message=>message.type==='init'?context.runner.init(message):context.runner.simulate(message);
  send({id:1,type:'init',modules:Object.fromEntries(Object.entries(modules).map(([id,fn])=>[id,fn.toString()])),
    geometry:{id:'fixture',data:{}},stepSize:.01,maxIter:1});
  const balls=[{i:0,n:0,x:0},{i:1,n:1,x:fixture.touching===false?.8:.2},{i:2,n:1,x:1.2}]
    .map(b=>({...b,y:.1,z:0,r:.1,mass:1,active:true,spot:{x:b.x,y:.1,z:0}}));
  const message={id:2,type:'simulate',snapshot:{sceneId:'fixture',serial:{balls:[]},balls,
    rules:{ballOn:2,playerIndex:0,scores:[0,0],nRounds:0}},stroke:[0,.1,0,1,0,0,1,.006],options:{trace}};
  const run=next=>{if(next)fixture.events=next.events;return structuredClone(send(message));};
  return {result:run(),calls,allocations,run,runner:context.runner,context,message};
}

const cases=[
  {name:'cue is bi',events:[{id:'hit',bi:0,bj:1,dj:{x:.5}}],pushed:[1],contacts:1},
  {name:'cue is bj',events:[{id:'hit',bi:1,bj:0,di:{x:.5}}],pushed:[1],contacts:1},
  {name:'indirect bi releases touching',events:[{id:'release',bi:1,bj:2,di:{x:.5}},{id:'hit',bi:0,bj:1,dj:{x:.5}}],pushed:[],contacts:1},
  {name:'indirect bj releases touching',events:[{id:'release',bi:2,bj:1,dj:{x:.5}},{id:'hit',bi:0,bj:1,dj:{x:.5}}],pushed:[],contacts:1},
  {name:'cushion releases touching',events:[{id:'rail',bi:0,di:{x:.5}},{id:'hit',bi:0,bj:1,dj:{x:.5}}],pushed:[],contacts:2},
  {name:'invalid speeds do not release touching',events:[{id:'zero',bi:1,bj:2,di:{x:.5},speed:0},
    {id:'nan',bi:2,bj:1,dj:{x:.5},speed:NaN},{id:'hit',bi:0,bj:1,dj:{x:.5}}],pushed:[1],contacts:1},
  {name:'no touching watches',touching:false,events:[{id:'objects',bi:1,bj:2,di:{x:.5},dj:{x:.5}},
    {id:'hit',bi:0,bj:1,dj:{x:.5}}],pushed:[],contacts:1},
  {name:'history remains independent',events:[{id:'hit',bi:0,bj:1,dj:{x:.5}},
    {moves:[{i:1,position:{x:.5}}]}],pushed:[1],contacts:1}
];

test('worker contact evidence retains pre-solve velocities, touching releases and complete history',()=>{
  const source=fs.readFileSync(require.resolve('../src/trial-worker'),'utf8');
  for(const fixture of cases){
    const {result,calls}=runWorker(source,fixture);
    assert.deepEqual(calls,fixture.events.filter(e=>e.bi!=null).flatMap(e=>['speed:'+e.id,'solve:'+e.id]),fixture.name);
    assert.deepEqual(result.adjudication.touching.pushedIndices,fixture.pushed,fixture.name);
    assert.equal(result.contacts.length,fixture.contacts,fixture.name);
    assert.deepEqual(result.firstHits,[1],fixture.name);
    assert.equal(result.trace[0].balls[1].x,fixture.touching===false?.8:.2,fixture.name);
    if(fixture.name==='history remains independent'){
      assert.equal(result.trace.at(-1).balls[1].x,.5);
      result.balls[1].x=9;
      assert.equal(result.trace.at(-1).balls[1].x,.5);
    }
  }
  const full=runWorker(source,cases[7]).result;
  for(const mode of ['cue',false]){
    const result=runWorker(source,cases[7],mode).result;
    assert.deepEqual(result.adjudication,full.adjudication);
    assert.deepEqual(result.jump,full.jump);
    assert.deepEqual(result.contacts,full.contacts);
    if(mode==='cue')assert.deepEqual(result.trace,full.trace.map(({t,x,z})=>({t,x,z})));
    else assert.equal('trace' in result,false);
  }
});

test('embedded runner reuses only geometry and preserves A/B/A outcomes',()=>{
  const source=fs.readFileSync(require.resolve('../src/trial-worker'),'utf8');
  const expected=runWorker(source,cases[0]).result;
  const runner=runWorker(source,cases[0],true,true);
  assert.deepEqual(runner.result,expected);
  runner.run(cases[4]);
  assert.deepEqual(runner.run(cases[0]),expected);
  assert.deepEqual(runner.allocations,{mesh:1,world:3});
});

test('paced and synchronous complete steps preserve identical evidence and cancellation releases ownership',async()=>{
  const source=fs.readFileSync(require.resolve('../src/trial-worker'),'utf8');
  const harness=runWorker(source,{...cases[7],stepMs:2},true,true);
  harness.message.options.cooperativeYield={sliceMs:0,delayMs:0};
  const expected=harness.run(),before=ShotTrace.poolStats().activeChunks;
  const paced=structuredClone(await harness.runner.simulateAsync(harness.message));
  // elapsedMs includes deliberate wall rests; this fixture's deterministic
  // physical clock advances only inside native steps, so all fields match.
  assert.deepEqual(paced,expected);
  const pending=harness.runner.simulateAsync(harness.message);
  assert.throws(()=>harness.runner.init({}),{code:'busy'});
  await assert.rejects(harness.runner.simulateAsync(harness.message),{code:'busy'});
  harness.runner.cancel();
  await assert.rejects(pending,{code:'cancelled'});
  assert.equal(ShotTrace.poolStats().activeChunks,before);
  assert.deepEqual(structuredClone(await harness.runner.simulateAsync(harness.message)),expected);
});

test('standalone listener uses cooperative trial control and replies only after completion',async()=>{
  const source=fs.readFileSync(require.resolve('../src/trial-worker'),'utf8');
  const harness=runWorker(source,cases[0]);
  harness.message.options.cooperativeYield={sliceMs:0,delayMs:0};
  const pending=harness.context.self.onmessage({data:harness.message});
  await harness.context.self.onmessage({data:{type:'control',method:'cancel'}});
  await pending;
  const messages=[];harness.context.self.postMessage=message=>messages.push(message);
  await harness.context.self.onmessage({data:harness.message});
  assert.deepEqual(structuredClone(messages[0].result),harness.result);
});

test('trial active limits exclude deliberate rests while the independent wall limit remains bounded',async()=>{
  const source=fs.readFileSync(require.resolve('../src/trial-worker'),'utf8');
  const harness=runWorker(source,{events:[{},{},{}],stepMs:2},false,true);
  harness.message.options={maxWallMs:5,wallTimeoutMs:1000,cooperativeYield:{sliceMs:0,delayMs:16}};
  const complete=await harness.runner.simulateAsync(harness.message);
  assert.equal(complete.status,'complete');assert.equal(complete.steps,3);assert.ok(complete.elapsedMs>5);
  harness.message.options.maxWallMs=3;
  const compute=await harness.runner.simulateAsync(harness.message);
  assert.equal(compute.status,'incomplete');assert.equal(compute.limitKind,'compute');assert.equal(compute.steps,2);
  harness.message.options.maxWallMs=100;harness.message.options.wallTimeoutMs=20;
  const wall=await harness.runner.simulateAsync(harness.message);
  assert.equal(wall.status,'incomplete');assert.equal(wall.limitKind,'wall');assert.equal(wall.steps,1);
});

module.exports={runWorker,cases};
