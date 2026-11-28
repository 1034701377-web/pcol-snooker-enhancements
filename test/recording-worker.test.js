const test=require('node:test'),assert=require('node:assert/strict');
const Recorder=require('../src/match-recorder'),RecordingWorker=require('../src/recording-worker');
function setup({failAppend=false}={}) {
  const rows=[],posted=[];let key=0,terminated=false,blocked=failAppend;
  const store={
    stats:async()=>({saved:rows.length,pending:rows.filter(row=>!row.synced).length}),
    append:async batch=>{if(blocked)throw new Error('quota');for(const row of batch)rows.push({...row,key:++key,synced:0});},
    pending:async limit=>rows.filter(row=>!row.synced).slice(0,limit),
    acknowledge:async keys=>{for(const row of rows)if(keys.includes(row.key))row.synced=1;},
    readLatestSession:async()=>{const session=rows.length?JSON.parse(rows.at(-1).raw).session:null;return {session,lines:rows.filter(row=>JSON.parse(row.raw).session===session).sort((a,b)=>JSON.parse(a.raw).seq-JSON.parse(b.raw).seq).map(row=>row.raw+'\n')};},
    readPage:async({after=0,limit=200,includeEvents=true}={})=>{const remaining=rows.filter(row=>row.key>after),page=remaining.slice(0,limit);return {
      events:includeEvents?page.map(row=>JSON.parse(row.raw)):[],jsonl:page.map(row=>row.raw+'\n').join(''),nextCursor:page.at(-1)?.key||after,done:remaining.length<=limit};},
    close:async()=>{}
  };
  let worker,port={postMessage(message){const copy=structuredClone(message);queueMicrotask(()=>worker.onmessage({data:copy}));}};
  worker={postMessage(message,transfer=[]){const copy=structuredClone(message,{transfer});posted.push(copy);queueMicrotask(()=>port.onmessage({data:copy}));},terminate(){terminated=true;}};
  const runtime=RecordingWorker({port,store,unpackReport:data=>data.packedFrames?{frames:Array.from(data.packedFrames.values)}:data});
  return {rows,posted,runtime,store,workerFactory:()=>worker,unblock(){blocked=false;},terminated:()=>terminated};
}

test('worker records event-time snapshots, transfers diagnostics, sends Blob bodies and drains before close',async t=>{
  const old=globalThis.PCOLFrameProfiler;
  globalThis.PCOLFrameProfiler={transferables:data=>data.packedFrames?[data.packedFrames.values.buffer]:[]};
  t.after(()=>{if(old===undefined)delete globalThis.PCOLFrameProfiler;else globalThis.PCOLFrameProfiler=old;});
  const h=setup(),scopes=[],sent=[];
  const recorder=Recorder.create({syncEnabled:true,workerFactory:h.workerFactory,measure:(name,work)=>{scopes.push(name);return work();},fetchImpl:async(_,options)=>{
    assert.ok(options.body instanceof Blob);sent.push(JSON.parse(await options.body.text()));return {ok:true};
  }});
  const mutable={players:[{score:3}]};recorder.startFrame();recorder.event('frame.end',mutable);mutable.players[0].score=99;
  const values=new Float64Array([1.25,2.75]);recorder.event('performance.functions',{packedFrames:{values}});
  assert.equal(values.byteLength,0);assert.equal(recorder.getStatus().saved,0);
  await recorder.flush();
  assert.equal(sent.find(row=>row.kind==='frame.end').data.players[0].score,3);
  assert.deepEqual(sent.find(row=>row.kind==='performance.functions').data,{frames:[1.25,2.75]});
  assert.ok(scopes.includes('recording.worker.enqueue'));assert.equal(scopes.includes('recording.serialize'),false);
  await recorder.reportPerformance();await recorder.readPage();
  const timing=h.rows.map(row=>JSON.parse(row.raw)).find(row=>row.kind==='performance.recording').data.worker;
  assert.equal(timing.events,3);assert.equal(timing.timings.serialize.count,3);
  recorder.event('mark',{label:'last'});await recorder.dispose();
  assert.equal(h.terminated(),true);assert.equal(h.runtime.pending(),0);
  assert.equal(JSON.parse(h.rows.at(-1).raw).data.label,'last');
});

test('failed durable append keeps worker-owned data for retry and new frames retain their IDs',async()=>{
  const h=setup({failAppend:true});const recorder=Recorder.create({syncEnabled:true,workerFactory:h.workerFactory,fetchImpl:async()=>({ok:true})});
  const first=recorder.startFrame();recorder.event('mark',{label:'before'});const second=recorder.startFrame();
  await recorder.flush();assert.equal(recorder.getStatus().error,'storage_failed');assert.equal(recorder.getStatus().saving,3);
  assert.equal(h.runtime.pending(),3);h.unblock();await recorder.flush();
  assert.deepEqual(h.rows.map(row=>JSON.parse(row.raw).frameId),[first,first,second]);
  assert.equal(h.runtime.pending(),0);assert.equal(recorder.getStatus().pending,0);
  const blob=await recorder.exportJSONL();assert.equal((await blob.text()).trim().split('\n').length,3);
  await recorder.dispose();assert.equal(h.terminated(),true);
});

test('worker pending byte budget rejects before transfer and releases only after durable recovery',async t=>{
  const old=globalThis.PCOLFrameProfiler;
  globalThis.PCOLFrameProfiler={transferables:data=>data.packedFrames?[data.packedFrames.values.buffer]:[]};
  t.after(()=>{if(old===undefined)delete globalThis.PCOLFrameProfiler;else globalThis.PCOLFrameProfiler=old;});
  const h=setup({failAppend:true}),recorder=Recorder.create({syncEnabled:true,workerFactory:h.workerFactory,fetchImpl:async()=>({ok:true})});
  const first=recorder.startFrame();const accepted=recorder.event('mark',{note:'x'.repeat(3*1024*1024)});
  assert.ok(accepted);const values=new Float64Array(400000),sent=h.posted.length;
  assert.equal(recorder.event('performance.functions',{packedFrames:{values}}),null);
  assert.equal(h.posted.length,sent);assert.equal(values.byteLength,3200000);
  assert.equal(recorder.getStatus().error,'storage_busy');
  const second=recorder.startFrame();await recorder.flush();
  assert.equal(recorder.getStatus().saving,3);assert.equal(h.runtime.pending(),3);
  assert.ok(recorder.getStatus().queuedBytes>6*1024*1024);assert.ok(recorder.getStatus().queuedBytes<8*1024*1024);
  h.unblock();await recorder.flush();assert.equal(recorder.getStatus().queuedBytes,0);
  assert.deepEqual(h.rows.map(row=>JSON.parse(row.raw).frameId),[first,first,second]);
  assert.equal(JSON.parse(h.rows[1].raw).data.note.length,3*1024*1024);
  await recorder.dispose();
});

test('worker exports a recent-session Blob by default and preserves all-history export',async()=>{
  const h=setup(),recorder=Recorder.create({workerFactory:h.workerFactory,fetchImpl:()=>{throw new Error('unexpected_upload');}});
  assert.equal((await recorder.exportJSONL()).size,0);
  await h.store.append([{id:'previous_1',raw:JSON.stringify({session:'previous',seq:1})}]);
  recorder.startFrame();for(let index=0;index<10;index++)recorder.event('mark',{index});
  await recorder.flush();const recent=await recorder.exportJSONL();assert.ok(recent instanceof Blob);
  const lines=(await recent.text()).trim().split('\n').map(JSON.parse);
  assert.equal(lines.length,11);assert.ok(lines.every(row=>row.session===recorder.context().session));
  assert.deepEqual(lines.map(row=>row.seq),Array.from({length:11},(_,index)=>index+2));
  assert.equal((await (await recorder.exportJSONL({scope:'all'})).text()).trim().split('\n').length,12);
  assert.deepEqual(h.posted.filter(row=>row.method==='exportJSONL').map(row=>row.args[0].scope),['recent','recent','all']);
  await recorder.dispose();
});
