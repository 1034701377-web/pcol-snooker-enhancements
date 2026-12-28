const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const Store=require('../src/player-profile-store'),Model=require('../src/opponent-model');
const {createProfileStore}=require('../scripts/player-profile-store');
const {createRecordingServer}=require('../scripts/recording-server');
const {restore}=require('../scripts/restore-player-profile');
function value(revision=7){
  const model=Model.create({playerIndex:0,guideMode:'native'}),checkpoint=model.checkpoint(),profile=model.profile();
  checkpoint.revision=checkpoint.seen=checkpoint.lastId=profile.revision=revision;
  return {checkpoint,profile,balance:.03};
}
const record=(revision=7,updatedAt=100)=>({schema:1,updatedAt,value:value(revision)});

test('a broken profile is ignored without replacing a valid checkpoint or throwing',()=>{
  const healthy=record(15);
  for(const damage of [
    v=>v.checkpoint.dimensions=null,
    v=>v.checkpoint.dimensions.escape=null,
    v=>v.checkpoint.dimensions.safety={sum:0,weight:-8,recent:0,attempts:1},
    v=>v.profile.confidence=-1,
    v=>v.profile.angle=0,
    v=>v.profile.longAngle=-1,
    v=>v.checkpoint.long.pots=1,
  ]){
    const incoming=record(16);damage(incoming.value);
    assert.equal(Store.valid(incoming),false);
    assert.equal(Store.newer(healthy,incoming),healthy);
  }
});

test('prior schema 2 estimates and overlapping foul/pot counters survive the next valid shot',async()=>{
  const saved=record(15),c=saved.value.checkpoint;
  for(const cell of [c.global,c.long])Object.assign(cell,{
    attempts:9,pots:8,fouls:2,weight:5.4,slow:[-8,-7,-5,-4,-9],recent:[-3,-2,-1,-2,-3]
  });
  c.tempo=[7000,11000];c.dimensions={position:{sum:.38,weight:1.4,recent:.14,attempts:4}};
  const geometry=require('../src/search-geometry'),skill=require('../src/shot-skill');
  const create=checkpoint=>Model.create({playerIndex:0,guideMode:'native',geometry,skill,checkpoint});
  saved.value.profile=create(c).profile();
  const f=browser({local:saved,syncEnabled:false}),loaded=await f.store.ready;
  assert.deepEqual(loaded,saved.value);
  const model=create(loaded.checkpoint);
  const table={bounds:{minX:-1.8,maxX:1.8,minZ:-.9,maxZ:.9},pockets:[{x:1.8,z:0,r:.05}]};
  const before={rules:{ballOn:2,playerIndex:0},balls:[{i:0,n:0,x:-1,z:0,r:.02625},{i:1,n:1,x:1,z:0,r:.02625}]};
  const shot={actor:0,controller:'human',guideMode:'native',before,stroke:[-1.02625,.90625,0,1,0,0,20,.005],power:.3,potted:[1],foulCode:0};
  assert.equal(model.observe({...shot,id:15},table),null);
  assert.ok(model.observe({...shot,id:16},table).used);
  const updated={...loaded,checkpoint:model.checkpoint(),profile:model.profile()};
  f.store.save(updated);
  assert.deepEqual(f.saved().value,updated);
  assert.equal(updated.checkpoint.long.attempts,10);assert.equal(updated.checkpoint.long.pots,9);
  assert.equal(updated.checkpoint.long.fouls,2);assert.equal(updated.checkpoint.revision,16);
  assert.deepEqual(updated.checkpoint.tempo,c.tempo);assert.deepEqual(updated.checkpoint.dimensions,c.dimensions);
  await f.store.dispose();
});

test('a malformed current record can still recover a valid legacy checkpoint',async()=>{
  const legacy=value(24);let restored;
  const store=Store.create({readLocal:()=>{throw new SyntaxError('damaged record');},readLegacy:()=>legacy,writeLocal:r=>{restored=r;}});
  assert.deepEqual(await store.ready,legacy);
  assert.deepEqual(restored.value,legacy);
  await store.dispose();
});
function browser({local=null,legacy=null,exchange,syncEnabled=true,journal,version}={}){
  let saved=local;const timers=new Map();let serial=0;
  const store=Store.create({readLocal:()=>saved,writeLocal:r=>saved=structuredClone(r),readLegacy:()=>legacy,exchange,syncEnabled,journal,version,
    schedule:(f,ms)=>{timers.set(++serial,{f,ms});return serial;},unschedule:id=>timers.delete(id),now:()=>200});
  return {store,timers,saved:()=>saved};
}

test('local-only profiles persist without network or retry timers; sync is opt-in',async()=>{
  let calls=0;
  const f=browser({local:record(),syncEnabled:false,exchange:async r=>{calls++;return {record:r};}});
  await f.store.ready;f.store.save(value(8));await f.store.flush();
  assert.equal(calls,0);assert.equal(f.timers.size,0);assert.equal(f.saved().value.checkpoint.revision,8);
  await f.store.setSyncEnabled(true);
  assert.equal(calls,1);assert.equal(f.store.getStatus().pending,false);
  await f.store.setSyncEnabled(false);f.store.save(value(9));await f.store.flush();
  assert.equal(calls,1);assert.equal(f.timers.size,0);assert.equal(f.saved().value.checkpoint.revision,9);
  f.store.dispose();
});
test('journal survives reopening; only learning and balance changes produce rows, followed by a recoverable checkpoint',async()=>{
  const entries=[],journal={append:async row=>{entries.push(structuredClone(row));},lines:async()=>entries.map(row=>JSON.stringify(row)+'\n')};
  const f=browser({local:record(7),syncEnabled:false,journal,version:'unit'});
  await f.store.ready;f.store.save(value(7));f.store.save(value(8));f.store.save(value(8));f.store.save({...value(8),balance:.07});
  await f.store.dispose();const next=browser({local:f.saved(),syncEnabled:false,journal,version:'unit'});
  const rows=(await (await next.store.exportLog()).text()).trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(r=>r.kind),['opponent.update','opponent.update','opponent.checkpoint']);
  assert.deepEqual(rows.slice(0,2).map(r=>[r.data.revision,r.data.balance]),[[8,.03],[8,.07]]);
  assert.equal(rows[0].version,'unit');assert.ok(rows[0].session&&Date.parse(rows[0].at));
  assert.equal(rows[0].data.checkpoint,undefined);assert.ok(Store.validValue(rows.at(-1).data));
  assert.deepEqual(rows.at(-1).data,next.saved().value);await next.store.dispose();
});
test('journal failure leaves the current profile saved and recoverable',async()=>{
  const journal={append:async()=>{throw new Error('quota');},lines:async()=>[]};
  const f=browser({syncEnabled:false,journal});await f.store.ready;f.store.save(value(9));
  const row=JSON.parse(await (await f.store.exportLog()).text());
  assert.equal(row.kind,'opponent.checkpoint');assert.equal(row.journalError,'journal_write_failed');
  assert.equal(f.store.getStatus().local,true);assert.equal(f.saved().value.checkpoint.revision,9);await f.store.dispose();
});
test('empty site storage restores the disk checkpoint before use; old browsers cannot roll it back',async()=>{
  const disk=record(930),f=browser({exchange:async r=>({record:Store.newer(disk,r)})});
  assert.deepEqual(await f.store.ready,disk.value);assert.deepEqual(f.saved(),disk);
  assert.equal(f.store.save(value(0)),false);assert.equal(f.store.getStatus().reloadRequired,true);
  assert.deepEqual(f.saved(),disk);assert.equal(f.timers.size,0);
});
test('offline saves survive site-data loss and retry only the latest small checkpoint',async()=>{
  const f=browser({legacy:value(),exchange:async()=>{throw new Error('offline');}});
  await f.store.ready;assert.equal(f.saved().value.checkpoint.revision,7);
  f.store.save(value(8));f.store.save(value(9));
  assert.equal(f.timers.size,1);assert.equal(f.store.getStatus().local,true);
  const reloaded=browser({local:f.saved(),exchange:async r=>({record:r})});
  assert.equal((await reloaded.store.ready).checkpoint.revision,9);
  assert.equal(reloaded.store.getStatus().pending,false);f.store.dispose();reloaded.store.dispose();
});
test('a late sync response cannot replace learning saved while the upload was pending',async()=>{
  let respond;const f=browser({local:record(),exchange:()=>new Promise(resolve=>respond=resolve)});
  f.store.save(value(8));respond({record:record()});await f.store.ready;
  assert.equal(f.saved().value.checkpoint.revision,8);assert.equal(f.store.getStatus().pending,true);
  f.store.dispose();
});
test('profile route works with recording disabled; atomic disk persistence and recovery are idempotent',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pcol-profile-')),file=path.join(dir,'player-profile.json'),log=path.join(dir,'frame.jsonl');
  t.after(async()=>{for(const name of await fs.readdir(dir))await fs.unlink(path.join(dir,name));await fs.rmdir(dir);});
  const disk=createProfileStore({file}),server=createRecordingServer({recording:false,profileStore:disk});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections();}));
  const url=`http://127.0.0.1:${server.address().port}/profile`;
  const request=(body,headers={})=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-PCOL-Client':'pcol-snooker',...headers},body:JSON.stringify(body)});
  const first=record(8);assert.deepEqual(await (await request({record:first})).json(),{record:first});
  assert.deepEqual(await (await request({record:record(1,999)})).json(),{record:first});
  assert.deepEqual(await createProfileStore({file}).sync(null),{record:first});
  assert.equal((await request({record:first},{Origin:'https://hostile.example'})).status,403);
  assert.equal((await request({record:first},{'X-PCOL-Client':'other'})).status,403);
  assert.equal((await request({record:{schema:1}})).status,400);
  const checkpoint=value(12),row={kind:'opponent.update',id:'frame_update',at:'2026-10-20T00:00:00.000Z',data:checkpoint};
  const text=JSON.stringify(row)+'\n'+JSON.stringify({kind:'stroke.start',at:'2026-10-20T00:01:00.000Z',data:{controller:'human'}})+'\n';
  await fs.writeFile(log,text);const restored=await restore(log,disk);assert.equal(restored.restored,true);assert.equal(restored.recovery.laterHumanStrokes,1);
  assert.equal((await restore(log,disk)).restored,false);assert.equal(await fs.readFile(log,'utf8'),text);
  assert.deepEqual((await disk.sync(null)).record.value,checkpoint);
  assert.deepEqual((await fs.readdir(dir)).sort(),['frame.jsonl','player-profile.json']);
});
