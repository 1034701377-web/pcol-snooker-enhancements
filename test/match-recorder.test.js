const test=require('node:test'),assert=require('node:assert/strict');
const Recorder=require('../src/match-recorder');
function memoryStore() {
 const rows=[],acknowledgements=[];let key=0;
 return {rows,acknowledgements,append:async batch=>{for(const {id,raw} of batch)rows.push({key:++key,id,raw,synced:0});},
  stats:async()=>({saved:rows.length,pending:rows.filter(row=>!row.synced).length}),
  pending:async limit=>rows.filter(row=>!row.synced).slice(0,limit),
  acknowledge:async ids=>{const batch=Array.isArray(ids)?ids:[ids];acknowledgements.push(batch);for(const id of batch)rows.find(row=>row.key===id).synced=1;},
  readLatestSession:async()=>{const session=rows.length?JSON.parse(rows.at(-1).raw).session:null;return {session,lines:rows.filter(row=>JSON.parse(row.raw).session===session).sort((a,b)=>JSON.parse(a.raw).seq-JSON.parse(b.raw).seq).map(row=>row.raw+'\n')};},
  readPage:async({after=0,limit=200,includeEvents=true}={})=>{const remaining=rows.filter(row=>row.key>after),page=remaining.slice(0,limit);return {
   events:includeEvents?page.map(row=>JSON.parse(row.raw)):[],jsonl:page.map(row=>row.raw+'\n').join(''),nextCursor:page.at(-1)?.key||after,done:remaining.length<=limit};}};
}

test('bounded save timings wait for commit, separate async waits, and never recursively record themselves',async()=>{
 const store=memoryStore(),append=store.append;let time=0,release,first=true;
 store.append=batch=>{
  if(!first)return append(batch);first=false;time+=3;
  return new Promise(resolve=>{release=()=>{time+=37;resolve(append(batch));};});
 };
 const recorder=Recorder.create({syncEnabled:true,store,now:()=>time,fetchImpl:()=>{
  time+=2;return Promise.resolve().then(()=>{time+=28;return {ok:true};});
 }});
 await recorder.ready;recorder.startFrame();
 for(let i=0;i<20;i++)recorder.event('mark',{toJSON(){time+=20;return {i};}});
 recorder.event('stroke.end',{toJSON(){time+=7;return {score:1};}},{strokeId:'s1'});
 const pendingReport=recorder.reportPerformance({strokeId:'s1',turnId:'1'});
 assert.equal(recorder.reportPerformance(),pendingReport);
 await new Promise(setImmediate);assert.equal(store.rows.length,0);
 release();await pendingReport;await recorder.readPage();
 let reports=store.rows.map(r=>JSON.parse(r.raw)).filter(r=>r.kind==='performance.recording');
 assert.equal(reports.length,1);assert.equal(reports[0].strokeId,'s1');
 const p=reports[0].data;assert.equal(p.timings.serialize.totalMs,407);
 assert.equal(p.timings.append.maxMs,40);assert.equal(p.timings.append.maxCallMs,3);
 assert.equal(p.samples.length,16);assert.ok(p.dropped>0);
 await recorder.reportPerformance();await recorder.readPage();
 assert.equal(store.rows.filter(r=>JSON.parse(r.raw).kind==='performance.recording').length,1);
 await recorder.flush();await recorder.reportPerformance();await recorder.readPage();
 reports=store.rows.map(r=>JSON.parse(r.raw)).filter(r=>r.kind==='performance.recording');
 assert.equal(reports.length,2);assert.equal(reports[1].data.timings.upload.maxMs,30);
 assert.equal(reports[1].data.timings.upload.maxCallMs,2);assert.equal(recorder.getStatus().failed,0);
 await recorder.dispose();
});
test('compact events omit physics serial while arena checkpoints remain replayable and plans survive',async()=>{
 const sent=[],recorder=Recorder.create({syncEnabled:true,store:memoryStore(),fetchImpl:async(_,options)=>{sent.push(JSON.parse(options.body));return {ok:true};}});
 recorder.startFrame({});
 const activePlan={intent:'snooker',cueZone:'baulk',targetIndex:4},snapshot={serial:{balls:[{x:1}]},rules:{ballOn:2}},pending={serial:{balls:[{x:2}]}};
 for(const kind of ['decision.start','stroke.end'])recorder.event(kind,{snapshot,pending,activePlan});
 recorder.event('arena.checkpoint',{snapshot,pending,activePlan});
 await recorder.flush();
 for(const kind of ['decision.start','stroke.end']){
  const entry=sent.find(e=>e.kind===kind);
  assert.equal(entry.data.snapshot.serial,undefined);assert.equal(entry.data.pending.serial,undefined);assert.deepEqual(entry.data.activePlan,activePlan);
 }
 const checkpoint=sent.find(e=>e.kind==='arena.checkpoint');
 assert.deepEqual(checkpoint.data.snapshot,snapshot);assert.deepEqual(checkpoint.data.pending,pending);assert.deepEqual(checkpoint.data.activePlan,activePlan);
 assert.equal(recorder.getStatus().failed,0);await recorder.dispose();
});
test('offline history exceeds the former limits, survives recorder recreation, exports and later synchronizes',async()=>{
 const store=memoryStore();let calls=0;
 const first=Recorder.create({syncEnabled:true,store,fetchImpl:async()=>{calls++;throw new Error('unavailable');}});
 first.startFrame();
 for(let index=0;index<250;index++)first.event('mark',{index,note:'x'.repeat(5000)});
 await first.flush();
 assert.equal(first.getStatus().localSaved,251);assert.equal(first.getStatus().pending,251);
 assert.equal(first.getStatus().error,null);assert.equal(first.getStatus().syncError,'unavailable');
 // Further recording persists locally while the unavailable service is in backoff.
 first.event('mark',{index:250});await first.readPage({limit:1});
 assert.equal(calls,1);assert.equal(store.rows.length,252);await first.dispose();
 const received=[],second=Recorder.create({syncEnabled:true,store,fetchImpl:async(_,options)=>{received.push(JSON.parse(options.body));return {ok:true};}});
 await second.ready;
 assert.equal(second.getStatus().localSaved,252);assert.equal(second.getStatus().pending,252);
 const page=await second.readPage({limit:100});assert.equal(page.events.length,100);assert.equal(page.done,false);
 const next=await second.readPage({after:page.nextCursor,limit:100});assert.equal(next.events[0].id,JSON.parse(store.rows[100].raw).id);
 const exported=(await (await second.exportJSONL()).text()).trim().split('\n').map(JSON.parse);
 assert.equal(exported.length,252);assert.equal(exported.at(-1).data.index,250);
 await second.flush();assert.equal(received.length,252);assert.equal(second.getStatus().pending,0);
 assert.equal((await second.readPage({limit:500})).events.length,252);await second.dispose();
});
test('saving is acknowledged only after durable commit and failed writes remain retryable',async()=>{
 const store=memoryStore(),append=store.append;let blocked=true;
 store.append=async raw=>{if(blocked)throw new Error('quota');return append(raw);};
 const recorder=Recorder.create({syncEnabled:true,store,fetchImpl:async()=>({ok:true})});recorder.startFrame();
 assert.equal(recorder.getStatus().localSaved,0);assert.equal(recorder.getStatus().saving,1);
 await recorder.flush();assert.equal(recorder.getStatus().localSaved,0);assert.equal(recorder.getStatus().error,'storage_failed');
 assert.equal(recorder.getStatus().saving,1);blocked=false;await recorder.flush();
 assert.equal(recorder.getStatus().localSaved,1);assert.equal(recorder.getStatus().saving,0);assert.equal(recorder.getStatus().error,null);await recorder.dispose();
});

test('sync keeps commit counters without recounting history and JSONL export requests raw pages',async()=>{
 const store=memoryStore(),stats=store.stats,readPage=store.readPage;let statsCalls=0,releaseUpload;
 const pageOptions=[];
 store.stats=()=>{statsCalls++;return stats();};
 store.readPage=options=>{pageOptions.push(options);return readPage(options);};
 const recorder=Recorder.create({syncEnabled:true,store,fetchImpl:()=>new Promise(resolve=>{releaseUpload=()=>resolve({ok:true});})});
 await recorder.ready;recorder.startFrame();
 const flushing=recorder.flush();await new Promise(setImmediate);
 recorder.event('mark',{index:1});await recorder.readPage();
 assert.equal(recorder.getStatus().localSaved,2);assert.equal(recorder.getStatus().pending,2);
 releaseUpload();await new Promise(setImmediate);releaseUpload();await flushing;
 assert.equal(statsCalls,1);assert.equal(recorder.getStatus().localSaved,2);assert.equal(recorder.getStatus().pending,0);
 pageOptions.length=0;
 const lines=(await (await recorder.exportJSONL({scope:'all'})).text()).trim().split('\n').map(JSON.parse);
 assert.equal(lines.length,2);assert.equal(lines[1].data.index,1);
 assert.deepEqual(pageOptions,[{after:0,limit:500,includeEvents:false}]);
 await recorder.dispose();
});
test('automatic sync yields between small batches, defers while busy and coalesces ordinary notices',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
 const store=memoryStore(),notices=[];let busy=true,calls=0;
 const recorder=Recorder.create({syncEnabled:true,store,isBusy:()=>busy,onChange:status=>notices.push(status),fetchImpl:async()=>{calls++;return {ok:true};}});
 recorder.startFrame();for(let i=0;i<24;i++)recorder.event('mark',{i});await recorder.readPage();
 assert.equal(recorder.getStatus().localSaved,25);assert.equal(notices.length,1);
 t.mock.timers.tick(1500);await new Promise(setImmediate);
 assert.equal(calls,0);assert.equal(notices.length,2);
 busy=false;t.mock.timers.tick(1500);await new Promise(setImmediate);
 assert.equal(calls,8);assert.deepEqual(store.acknowledgements.map(batch=>batch.length),[8]);assert.equal(recorder.getStatus().pending,17);
 recorder.setEnabled(false);assert.equal(notices.at(-1).enabled,false);
 t.mock.timers.tick(10000);await new Promise(setImmediate);assert.equal(calls,8);
 // Explicit flush still drains durable history even while normal recording/sync is paused.
 await recorder.flush();assert.equal(calls,25);assert.equal(recorder.getStatus().pending,0);
 assert.deepEqual(store.acknowledgements.map(batch=>batch.length),[8,8,8,1]);await recorder.dispose();
});
test('partial upload commits its accepted prefix and dispose stops further requests without losing local writes',async t=>{
 const store=memoryStore();let calls=0,fail=true;
 const recorder=Recorder.create({syncEnabled:true,store,fetchImpl:async()=>{calls++;if(fail&&calls===3)throw new Error('unavailable');return {ok:true};}});
 recorder.startFrame();for(let i=0;i<4;i++)recorder.event('mark',{i});await recorder.flush();
 assert.equal(recorder.getStatus().pending,3);assert.equal(recorder.getStatus().syncError,'unavailable');assert.deepEqual(store.acknowledgements.map(batch=>batch.length),[2]);
 fail=false;await recorder.flush();assert.equal(calls,6);assert.equal(recorder.getStatus().pending,0);await recorder.dispose();
 t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
 const stoppingStore=memoryStore();let resolveUpload,started=0;
 const stopping=Recorder.create({syncEnabled:true,store:stoppingStore,fetchImpl:()=>{started++;return new Promise(resolve=>{resolveUpload=resolve;});}});
 stopping.startFrame();stopping.event('mark',{index:1});await stopping.readPage();
 t.mock.timers.tick(1500);await new Promise(setImmediate);assert.equal(started,1);
 stopping.event('mark',{index:2});await stopping.dispose();assert.equal(stoppingStore.rows.length,3);
 resolveUpload({ok:true});await new Promise(setImmediate);
 t.mock.timers.tick(10000);await new Promise(setImmediate);
 assert.equal(started,1);assert.equal(stopping.getStatus().pending,2);assert.equal(stopping.getStatus().saving,0);
});

test('default local saving makes no upload attempts and sync can stop after its accepted prefix',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
 const store=memoryStore();let calls=0,resolveUpload;
 const recorder=Recorder.create({store,fetchImpl:()=>{calls++;return new Promise(resolve=>{resolveUpload=resolve;});}});
 recorder.startFrame();recorder.event('mark',{label:'local'});await recorder.flush();
 t.mock.timers.tick(60000);await new Promise(setImmediate);
 assert.equal(calls,0);assert.equal(recorder.getStatus().syncEnabled,false);assert.equal(recorder.getStatus().localSaved,2);
 assert.equal(recorder.getStatus().syncError,null);
 recorder.setSyncEnabled(true);const flushing=recorder.flush();await new Promise(setImmediate);
 assert.equal(calls,1);recorder.setSyncEnabled(false);resolveUpload({ok:true});await flushing;
 t.mock.timers.tick(60000);await new Promise(setImmediate);await recorder.flush();
 assert.equal(calls,1);assert.equal(recorder.getStatus().pending,1);assert.deepEqual(store.acknowledgements,[[1]]);
 recorder.setSyncEnabled(true);const remaining=recorder.flush();await new Promise(setImmediate);resolveUpload({ok:true});await remaining;
 assert.equal(calls,2);assert.equal(recorder.getStatus().pending,0);assert.equal(store.rows.length,2);await recorder.dispose();
});

test('recent export selects the latest recorded session while all export retains previous sessions',async()=>{
 const store=memoryStore(),first=Recorder.create({store});
 assert.equal((await first.exportJSONL()).size,0);
 first.startFrame();first.event('mark',{label:'old'});await first.dispose();
 const second=Recorder.create({store});second.startFrame();second.event('mark',{label:'new'});
 const latest=(await (await second.exportJSONL()).text()).trim().split('\n').map(JSON.parse);
 assert.equal(latest.length,2);assert.equal(latest[1].data.label,'new');
 assert.ok(latest.every(row=>row.session===second.context().session));
 assert.equal((await (await second.exportJSONL({scope:'all'})).text()).trim().split('\n').length,4);
 await second.dispose();
});

test('IndexedDB recent export uses the latest row and its bounded ID index in numeric sequence order',async t=>{
 const original=globalThis.IDBKeyRange;
 globalThis.IDBKeyRange={bound:(lower,upper)=>({lower,upper})};
 t.after(()=>{if(original===undefined)delete globalThis.IDBKeyRange;else globalThis.IDBKeyRange=original;});
 const row=(session,seq)=>({id:session+'_'+seq,raw:JSON.stringify({session,seq})});
 let rows=[row('old',1),row('latest',2),row('latest',10)],range;
 const db={transaction:()=>{
  const tx={};let pending=0;
  function cursor(values){const request={};let index=0;
   function advance(){pending++;queueMicrotask(()=>{request.result=index<values.length?{value:values[index++],continue:advance}:null;request.onsuccess();if(!--pending)tx.oncomplete();});}
   advance();return request;
  }
  tx.objectStore=()=>({openCursor:(query,direction)=>{assert.equal(query,null);assert.equal(direction,'prev');return cursor(rows.slice(-1));},
   index:name=>{assert.equal(name,'id');return {openCursor:bounds=>{range=bounds;return cursor(rows.filter(row=>row.id>=bounds.lower&&row.id<=bounds.upper).sort((a,b)=>a.id.localeCompare(b.id)));}};}});
  return tx;
 }};
 const store=Recorder.createStore({indexedDBImpl:{open:()=>{const request={result:db};queueMicrotask(()=>request.onsuccess());return request;}}});
 const recent=await store.readLatestSession();assert.equal(recent.session,'latest');
 assert.deepEqual(recent.lines.map(line=>JSON.parse(line).seq),[2,10]);
 assert.deepEqual(range,{lower:'latest_',upper:'latest_\uffff'});
 rows=[];assert.deepEqual(await store.readLatestSession(),{session:null,lines:[]});
});

test('worker staging serialization failure releases queuedBytes and does not stall later writes',async()=>{
 const staged=new Map(),appended=[];
 const worker={
  postMessage({id,method,args}){
   queueMicrotask(()=>{
    if(method==='stats')return worker.onmessage({data:{id,result:{saved:0,pending:0}}});
    if(method==='stage'){
     const [entry]=args;
     if(entry.data?.bad)return worker.onmessage({data:{id,error:'serialization'}});
     const raw=JSON.stringify(entry);staged.set(entry.id,raw);
     return worker.onmessage({data:{id,result:{id:entry.id,chars:raw.length}}});
    }
    if(method==='append'){
     const [ids]=args;appended.push(...ids);
     return worker.onmessage({data:{id,result:{count:ids.length}}});
    }
    if(method==='pending')return worker.onmessage({data:{id,result:[]}});
    if(method==='close')return worker.onmessage({data:{id,result:{closed:true}}});
   });
  },
  terminate(){}
 };
 const recorder=Recorder.create({workerFactory:()=>worker});
 recorder.startFrame();
 recorder.event('bad',{bad:true});
 recorder.event('good',{ok:true});
 await recorder.flush();
 const status=recorder.getStatus();
 assert.equal(status.queuedBytes,0);
 assert.equal(status.saving,0);
 assert.equal(status.failed,1);
 assert.equal(status.saved,2);
 assert.equal(appended.length,2);
 await recorder.dispose();
});
