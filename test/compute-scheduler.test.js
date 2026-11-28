const test=require('node:test'),assert=require('node:assert/strict');
const Scheduler=require('../src/compute-scheduler');
function clock() {
  let time=0,serial=0;const timers=new Map();
  return {now:()=>time,setTimer:(callback,ms)=>{const id=++serial;timers.set(id,{callback,at:time+ms});return id;},
    clearTimer:id=>timers.delete(id),advance(ms){const target=time+ms;
      for(;;){const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];if(!next||next[1].at>target)break;
        time=next[1].at;timers.delete(next[0]);next[1].callback();}
      time=target;
    },pending:()=>timers.size};
}
test('one paused clock preserves parent and child compute deadlines and wakes on cancellation',async()=>{
  const timer=clock(),session=Scheduler.create(timer).start({cooperativeYield:{sliceMs:0,delayMs:16}}),expired=[];
  session.setDeadline(10,()=>expired.push('child'));session.setDeadline(20,()=>expired.push('parent'));
  timer.advance(3);const pause=session.checkpoint();timer.advance(16);assert.equal(await pause,true);
  assert.equal(session.now(),3);assert.equal(session.stats().waitMs,16);
  timer.advance(7);assert.deepEqual(expired,['child']);timer.advance(10);assert.deepEqual(expired,['child','parent']);
  const cancelled=session.checkpoint();session.cancel();assert.equal(await cancelled,false);
  assert.equal(await session.checkpoint(),false);session.close();assert.equal(timer.pending(),0);
});
test('synchronous simulation fills the slice while an external await does not',async()=>{
  const timer=clock(),session=Scheduler.create(timer).start();
  let resolve;const external=new Promise(done=>resolve=done),waiting=session.wait(external);
  timer.advance(30);resolve();await waiting;
  assert.equal(await session.checkpoint(),true);assert.equal(session.stats().yields,0);
  timer.advance(8);await session.wait(Promise.resolve());
  const pause=session.checkpoint();assert.equal(session.stats().yields,1);
  timer.advance(2);await pause;assert.equal(session.now(),38);session.close();
});

test('base pacing cuts cooperative waits while preserving parent and child compute budgets',async()=>{
  async function run(pacing){
    const timer=clock(),scheduler=Scheduler.create(timer);if(pacing)scheduler.setPacing(pacing);
    const parent=scheduler.start(),child=scheduler.start({cooperativeYield:true}),expired=[];
    parent.setDeadline(40,()=>expired.push('parent'));child.setDeadline(40,()=>expired.push('child'));
    for(let i=0;i<40;i++){
      timer.advance(1);const yields=child.stats().yields,pending=child.checkpoint();
      if(child.stats().yields!==yields)timer.advance(pacing?.delayMs??2);
      await pending;
    }
    const result={wall:timer.now(),active:parent.now(),parent:parent.stats(),child:child.stats(),expired};
    parent.close();child.close();assert.equal(timer.pending(),0);return result;
  }
  const previous=await run({sliceMs:4,delayMs:4}),current=await run();
  assert.equal(previous.wall,80);assert.equal(current.wall,50);
  assert.equal(previous.active,40);assert.equal(current.active,40);
  assert.equal(previous.child.waitMs,40);assert.equal(current.child.waitMs,10);
  assert.equal(current.parent.waitMs,current.child.waitMs);
  assert.deepEqual(previous.expired,['parent','child']);assert.deepEqual(current.expired,previous.expired);
});

test('child pacing pauses every ancestor effective clock once and adapts without shrinking deadlines',async()=>{
  const timer=clock(),scheduler=Scheduler.create(timer),parent=scheduler.start(),child=scheduler.start(),expired=[];
  parent.setDeadline(10,()=>expired.push('parent'));child.setDeadline(10,()=>expired.push('child'));
  timer.advance(4);scheduler.setPacing({sliceMs:4,delayMs:32});
  const pending=child.checkpoint();timer.advance(32);assert.equal(await pending,true);
  assert.equal(parent.now(),4);assert.equal(child.now(),4);
  assert.equal(parent.stats().waitMs,32);assert.equal(parent.stats().yields,1);
  timer.advance(6);assert.deepEqual(expired,['parent','child']);
  const next=child.checkpoint();parent.cancel();assert.equal(await next,true);
  parent.close();child.close();assert.equal(timer.pending(),0);
});

test('shared progress outlives old wall multipliers while a genuine stall fails',async()=>{
  const timer=clock(),scheduler=Scheduler.create(timer),parent=scheduler.start(),child=scheduler.start({cooperativeYield:{sliceMs:0,delayMs:64}}),events=[];
  let reason=null;const unsubscribe=scheduler.onProgress(stats=>events.push(stats));
  const clearCompute=parent.setDeadline(100,()=>{reason='compute';});
  parent.setWatchdog(1000,()=>{reason='wall';parent.cancel();});
  for(let i=0;i<30;i++){
    timer.advance(1);const pause=child.checkpoint();timer.advance(64);assert.equal(await pause,true);
  }
  assert.ok(timer.now()>100*4+1000);assert.equal(parent.now(),30);assert.equal(reason,null);
  assert.ok(events.length>=2);assert.ok(events.every((event,i)=>!i||event.wallElapsedMs-events[i-1].wallElapsedMs>=1000));
  clearCompute();const notifications=events.length;timer.advance(1000);
  assert.equal(reason,'wall');assert.equal(events.length,notifications);
  parent.close();child.close();unsubscribe();assert.equal(timer.pending(),0);
});

test('watchdog cannot be revived by a checkpoint after its wall deadline',async()=>{
  const timer=clock(),session=Scheduler.create(timer).start({cooperativeYield:false});let failed=false;
  session.setWatchdog(60,()=>{failed=true;session.cancel();});
  timer.advance(60);assert.equal(failed,true);assert.equal(await session.checkpoint(),false);
  session.close();assert.equal(timer.pending(),0);
});
