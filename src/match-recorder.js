const PCOLMatchRecorder = (() => {
  const ERROR_CODES=new Set(['log_limit','invalid_event','record_failed','recording_disabled','body_too_large','forbidden']);
  const WRITE_BYTES=8*1024*1024;
  function entryBytes(entry) {
    const seen=new Set();let bytes=0;
    function visit(value){
      if(bytes>WRITE_BYTES)return;
      if(typeof value==='string'){bytes+=value.length*2+8;return;}
      if(!value||typeof value!=='object'){bytes+=48;return;}
      if(seen.has(value))return;seen.add(value);
      if(ArrayBuffer.isView(value)||value instanceof ArrayBuffer){bytes+=value.byteLength+64;return;}
      bytes+=64;
      for(const key of Object.keys(value)){bytes+=key.length*2+8;visit(value[key]);if(bytes>WRITE_BYTES)break;}
    }
    visit(entry);return bytes;
  }
  function localFetch(url,options) {
    if (typeof GM_xmlhttpRequest !== 'function') return fetch(url,options);
    return new Promise((resolve,reject)=>GM_xmlhttpRequest({url,method:'POST',headers:options.headers,data:options.body,anonymous:true,timeout:5000,
      onload:r=>resolve({ok:r.status>=200&&r.status<300,json:async()=>JSON.parse(r.responseText)}),onerror:()=>reject(new Error('unavailable')),ontimeout:()=>reject(new Error('timeout'))}));
  }
  function createStore({name='pcol-match-recordings',indexedDBImpl=globalThis.indexedDB,measure=(_name,work)=>work()}={}) {
    let opening=null;
    function database() {
      if(opening)return opening;
      opening=new Promise((resolve,reject)=>{
        if(!indexedDBImpl)return reject(new Error('storage_unavailable'));
        const request=indexedDBImpl.open(name,1);
        request.onupgradeneeded=()=>{
          const events=request.result.createObjectStore('events',{keyPath:'key',autoIncrement:true});
          events.createIndex('id','id',{unique:true});events.createIndex('synced','synced');
        };
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error||new Error('storage_unavailable'));
      }).catch(error=>{opening=null;throw error;});
      return opening;
    }
    async function transaction(mode,work,diagnostic=false) {
      const db=await database();
      return new Promise((resolve,reject)=>{
        const tx=db.transaction('events',mode,mode==='readwrite'?{durability:'strict'}:undefined);let result;
        tx.oncomplete=()=>resolve(result);
        tx.onerror=tx.onabort=()=>reject(tx.error||new Error('storage_failed'));
        measure('recording.indexedDB.enqueue',()=>work(tx.objectStore('events'),value=>{result=value;}),diagnostic);
      });
    }
    return {
      close:async()=>{if(opening)(await opening).close();opening=null;},
      append:batch=>transaction('readwrite',events=>{for(const {id,raw,diagnostic} of batch)events.add({id,raw,diagnostic:!!diagnostic,synced:0});},batch.every(row=>row.diagnostic)),
      stats:()=>transaction('readonly',(events,done)=>{let saved,pending;const total=events.count(),waiting=events.index('synced').count(0);
        total.onsuccess=()=>{saved=total.result;if(pending!==undefined)done({saved,pending});};
        waiting.onsuccess=()=>{pending=waiting.result;if(saved!==undefined)done({saved,pending});};}),
      pending:limit=>transaction('readonly',(events,done)=>{const rows=[],request=events.index('synced').openCursor(0);request.onsuccess=()=>{
        const cursor=request.result;if(!cursor||rows.length>=limit)return done(rows);rows.push(cursor.value);if(rows.length>=limit)return done(rows);cursor.continue();};}),
      acknowledge:(keys,diagnostic=false)=>transaction('readwrite',(events)=>{for(const key of Array.isArray(keys)?keys:[keys]){
        const request=events.get(key);request.onsuccess=()=>{if(request.result)measure('recording.indexedDB.ack',()=>events.put({...request.result,synced:1}),diagnostic);};}},diagnostic),
      readLatestSession:()=>transaction('readonly',(events,done)=>{
        const latest=events.openCursor(null,'prev');
        latest.onsuccess=()=>{
          if(!latest.result)return done({session:null,lines:[]});
          const session=JSON.parse(latest.result.value.raw).session,prefix=session+'_',rows=[];
          const request=events.index('id').openCursor(IDBKeyRange.bound(prefix,prefix+'\uffff'));
          request.onsuccess=()=>{const cursor=request.result;
            if(!cursor){rows.sort((a,b)=>a.seq-b.seq);return done({session,lines:rows.map(row=>row.raw+'\n')});}
            // Event IDs end in their numeric seq; avoid parsing every large diagnostic again.
            rows.push({seq:Number(cursor.value.id.slice(prefix.length)),raw:cursor.value.raw});cursor.continue();};
        };
      }),
      readPage:({after=0,limit=200,includeEvents=true}={})=>transaction('readonly',(events,done)=>{
        const rows=[],size=Math.max(1,Math.min(500,Number(limit)||200)),request=events.openCursor(IDBKeyRange.lowerBound(Number(after)||0,true));
        request.onsuccess=()=>{const cursor=request.result;
          if(cursor)rows.push(cursor.value);
          if(!cursor||rows.length>size){const page=rows.slice(0,size);return done({events:includeEvents?page.map(row=>JSON.parse(row.raw)):[],jsonl:page.map(row=>row.raw+'\n').join(''),nextCursor:page.at(-1)?.key||Number(after)||0,done:rows.length<=size});}
          cursor.continue();};
      })
    };
  }
  // Events cross the worker boundary immediately, preserving the snapshot at
  // event() time. Only IDs and completion promises remain on the game thread.
  function createWorkerStore({workerFactory,measure=(_name,work)=>work()}={}) {
    const worker=workerFactory?workerFactory():(()=>{const url=URL.createObjectURL(new Blob([PCOLRecordingWorkerSource],{type:'text/javascript'}));
      try{return new Worker(url);}finally{URL.revokeObjectURL(url);}})();
    const requests=new Map();let sequence=0,closed=false;
    function request(method,args=[],transfer=[],diagnostic=false) {
      if(closed)return Promise.reject(new Error('storage_unavailable'));
      return new Promise((resolve,reject)=>{
        const id=++sequence;requests.set(id,{resolve,reject});
        try{measure('recording.worker.enqueue',()=>worker.postMessage({id,method,args},transfer),diagnostic);}
        catch(error){requests.delete(id);reject(error);}
      });
    }
    worker.onmessage=({data})=>{const pending=requests.get(data.id);if(!pending)return;requests.delete(data.id);
      if(data.error)pending.reject(new Error(data.error));else pending.resolve(data.result);};
    worker.onerror=()=>{closed=true;for(const pending of requests.values())pending.reject(new Error('storage_unavailable'));requests.clear();};
    return {
      stage(entry){
        const transfer=typeof PCOLFrameProfiler==='undefined'?[]:PCOLFrameProfiler.transferables(entry.data);
        const staged=request('stage',[entry],transfer,entry.kind.startsWith('performance.'));
        // append() observes the error; this prevents a rejected stage from
        // becoming an unhandled promise while an older transaction commits.
        staged.catch(()=>{});
        return {id:entry.id,diagnostic:entry.kind.startsWith('performance.'),staged};
      },
      async append(batch){await Promise.all(batch.map(row=>row.staged));return request('append',[batch.map(row=>row.id)],[],batch.every(row=>row.diagnostic));},
      stats:()=>request('stats'),pending:limit=>request('pending',[limit]),
      acknowledge:(keys,diagnostic)=>request('acknowledge',[keys,diagnostic],[],diagnostic),
      readPage:options=>request('readPage',[options]),performance:()=>request('performance'),
      exportJSONL:options=>request('exportJSONL',[options]),
      async close(){await request('close');closed=true;worker.terminate();}
    };
  }
  function create({version='',source='browser',syncEnabled=false,onChange=()=>{},isBusy=()=>false,fetchImpl=localFetch,store,workerFactory,now=()=>performance.now(),measure=(_name,work)=>work()}={}) {
    const workerStore=!store&&(workerFactory||typeof PCOLRecordingWorkerSource!=='undefined')?createWorkerStore({workerFactory,measure}):null;
    store=store||workerStore||createStore({measure});
    let enabled=true,frameId=null,sequence=0,lastStroke=null,disposed=false,writing=null,syncing=null,error=null,syncError=null,saved=0,pending=0,failed=0;
    let queuedBytes=0,retryTimer=null,retryAt=0,retryDelay=5000,notifyTimer=null,lastNotice=null,lastNoticeAt=0;
    const SYNC_BATCH=8,SYNC_INTERVAL=1500,NOTICE_INTERVAL=250;
    const writes=[],session=Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,10);
    let timings={},slowSamples=[],timingDropped=0,performanceReport=null;
    function timing(stage,at,durationMs,detail={}) {
      const total=timings[stage]||(timings[stage]={count:0,totalMs:0,maxMs:0,failed:0,totalCallMs:0,maxCallMs:0});
      total.count++;total.totalMs+=durationMs;total.maxMs=Math.max(total.maxMs,durationMs);
      total.failed+=detail.ok===false?1:0;
      if(detail.callMs!=null){total.totalCallMs+=detail.callMs;total.maxCallMs=Math.max(total.maxCallMs,detail.callMs);}
      if(durationMs<16)return;
      if(slowSamples.length===16){slowSamples.shift();timingDropped++;}
      slowSamples.push({stage,at,durationMs,...detail});
    }
    async function timed(stage,work,detail) {
      const at=now();let callMs=0,ok=false;
      try{const result=measure('recording.'+stage+'.submit',work,detail?.diagnostic===true);callMs=now()-at;const value=await result;ok=true;return value;}
      finally{timing(stage,at,now()-at,{...detail,callMs,ok});}
    }
    const getStatus=()=>({enabled,syncEnabled,frameId,session,saved,localSaved:saved,pending,saving:writes.length,queuedBytes,failed,error,syncError,status:error?'error':writes.length?'saving':'saved'});
    function sendNotice() {
      notifyTimer=null;if(disposed)return;
      const status=getStatus();
      if(lastNotice&&Object.keys(status).every(key=>status[key]===lastNotice[key]))return;
      lastNotice=status;lastNoticeAt=Date.now();try {onChange(status);}catch(_) {}
    }
    function notify(immediate=false) {
      if(disposed)return;
      if(immediate||!lastNotice||error!==lastNotice.error||syncError!==lastNotice.syncError||enabled!==lastNotice.enabled){
        if(notifyTimer)clearTimeout(notifyTimer);sendNotice();return;
      }
      if(!notifyTimer){notifyTimer=setTimeout(sendNotice,Math.max(0,NOTICE_INTERVAL-(Date.now()-lastNoticeAt)));notifyTimer.unref?.();}
    }
    const entryFor=(kind,data,correlation={},targetFrame=frameId)=>({schema:1,id:session+'_'+(++sequence),session,seq:sequence,source,frameId:targetFrame,at:new Date().toISOString(),kind,data,
      ...Object.fromEntries(['turnId','decisionId','requestId','strokeId'].filter(key=>correlation[key]!=null).map(key=>[key,String(correlation[key])]))});
    const ready=store.stats().then(stats=>{saved=stats.saved;pending=stats.pending;notify();scheduleSync();return getStatus();},()=>{error='storage_unavailable';notify();return getStatus();});
    function scheduleSync() {
      if(disposed||!enabled||!syncEnabled||!pending||retryTimer||syncing)return;
      retryTimer=setTimeout(()=>{retryTimer=null;if(isBusy()){scheduleSync();return;}void sync(false);},Math.max(SYNC_INTERVAL,retryAt-Date.now()));
      retryTimer.unref?.();
    }
    function dropStaged(row,reason) {
      if(row.dropped)return;
      row.dropped=true;
      const index=writes.indexOf(row);
      if(index>=0)writes.splice(index,1);
      queuedBytes=Math.max(0,queuedBytes-(row.bytes||0));
      row.bytes=0;failed++;
      error=reason==='serialization'?'serialization':'storage_failed';
      notify();
    }
    function persist() {
      if(writing)return writing;
      writing=(async()=>{
        await ready;
        while(writes.length){
          const batch=writes.slice(0,40);
          const measured=batch.find(row=>!row.diagnostic),detail={firstId:batch[0].id,lastId:batch.at(-1).id,events:batch.length};
          if(measured)timing('queue-oldest',measured.queuedAt,now()-measured.queuedAt,detail);
          try{
            if(measured)await timed('append',()=>store.append(batch),detail);else await store.append(batch);
            for(const row of batch){const idx=writes.indexOf(row);if(idx>=0)writes.splice(idx,1);queuedBytes=Math.max(0,queuedBytes-(row.bytes??row.raw?.length??0));row.bytes=0;}
            saved+=batch.length;pending+=batch.length;error=failed?'record_failed':null;notify();scheduleSync();}
          catch(failure){
            if(workerStore){
              const settled=await Promise.allSettled(batch.map(row=>row.staged));
              let dropped=0;
              settled.forEach((outcome,i)=>{if(outcome.status==='rejected'){dropped++;dropStaged(batch[i],outcome.reason?.message);}});
              if(dropped)continue;
            }
            error=failure.message==='serialization'?'serialization':'storage_failed';notify();break;
          }
        }
        return getStatus();
      })().finally(()=>{writing=null;});
      return writing;
    }
    function sync(force=false) {
      if(syncing||disposed||!syncEnabled||(!force&&(!enabled||isBusy()||Date.now()<retryAt)))return syncing||Promise.resolve(getStatus());
      if(retryTimer){clearTimeout(retryTimer);retryTimer=null;}
      syncing=(async()=>{
        await ready;
        try{
          while(!disposed&&syncEnabled){
            const batch=await store.pending(SYNC_BATCH);if(!batch.length)break;
            const accepted=[];
            try{
              for(const row of batch){
                if(disposed||!syncEnabled||(!force&&(!enabled||isBusy())))break;
                const response=await timed('upload',async()=>{
                  const response=await fetchImpl('http://127.0.0.1:18763/record',{method:'POST',headers:{'Content-Type':'application/json','X-PCOL-Client':'pcol-snooker'},body:row.raw});
                  if(!response.ok){let code='record_failed';try{const body=await response.json();if(ERROR_CODES.has(body.error))code=body.error;}catch(_){}throw new Error(code);}
                  return response;
                },{firstId:row.id,lastId:row.id,events:1,diagnostic:row.diagnostic===true});
                accepted.push(row.key);
              }
            }finally{
              // A failed upload leaves only its unsent suffix pending. A failed acknowledgement
              // safely retries uploaded IDs; the recording server deduplicates those IDs.
              if(accepted.length){await store.acknowledge(accepted,batch.slice(0,accepted.length).every(row=>row.diagnostic));pending=Math.max(0,pending-accepted.length);syncError=null;retryAt=0;retryDelay=5000;}
            }
            if(!force)break;
          }
          // Commit/acknowledge already update the counters. Recounting here scans
          // the durable history and can overwrite a concurrently committed append.
        }catch(failure){if(syncEnabled){syncError=ERROR_CODES.has(failure.message)?failure.message:failure.message==='timeout'?'timeout':'unavailable';retryAt=Date.now()+retryDelay;retryDelay=Math.min(60000,retryDelay*2);}}
        notify();return getStatus();
      })().finally(()=>{syncing=null;scheduleSync();});
      return syncing;
    }
    function event(kind,data={},correlation={},targetFrame=frameId) {
      if(!enabled||!targetFrame||disposed)return null;
      const entry=entryFor(kind,data,correlation,targetFrame),compact=['decision.start','stroke.end'].includes(kind),diagnostic=kind.startsWith('performance.'),at=now();
      if(workerStore){
        const bytes=entryBytes(entry);
        if(writes.length>=4096||queuedBytes+bytes>WRITE_BYTES){failed++;error='storage_busy';notify();return null;}
        queuedBytes+=bytes;
        const row={...workerStore.stage(entry),bytes,queuedAt:at};writes.push(row);
        // Reserve the transferred snapshot before posting. Once serialized,
        // account the worker-owned UTF-16 string until its durable commit.
        row.staged.then(({chars})=>{if(row.dropped)return;const actual=chars*2;queuedBytes+=actual-row.bytes;row.bytes=actual;},failure=>dropStaged(row,failure?.message));
        if(kind==='stroke.end')lastStroke=entry.id;
        notify();if(!['storage_failed','storage_unavailable'].includes(error)||writing)void persist();return entry.id;
      }
      let raw,serialized=false;
      try{raw=measure('recording.serialize',()=>JSON.stringify(entry,compact?(key,value)=>key==='serial'?undefined:value:undefined),kind.startsWith('performance.'));serialized=true;}
      catch(_){failed++;error='serialization';notify();return null;}
      finally{if(!diagnostic)timing('serialize',at,now()-at,{firstId:entry.id,lastId:entry.id,kind,ok:serialized});}
      // Bound only writes not yet committed, never the durable event history.
      if(writes.length>=4096||queuedBytes+raw.length>WRITE_BYTES){failed++;error='storage_busy';notify();return null;}
      writes.push({id:entry.id,raw,diagnostic,queuedAt:now()});queuedBytes+=raw.length;if(kind==='stroke.end')lastStroke=entry.id;
      notify();if(!['storage_failed','storage_unavailable'].includes(error)||writing)void persist();return entry.id;
    }
    function reportPerformance(correlation={}) {
      if(disposed||!enabled||!frameId)return Promise.resolve();
      if(performanceReport)return performanceReport;
      const targetFrame=frameId;
      performanceReport=(async()=>{
        // Wait off the game loop for the current durable writes, including the
        // last stroke. The diagnostic row never schedules another report.
        await persist();
        if(disposed)return;
        const worker=workerStore?await workerStore.performance():null;
        if(disposed||(!Object.keys(timings).length&&!worker?.events))return;
        const data={at:now(),timeOrigin:globalThis.performance?.timeOrigin??null,
          scope:'since-previous-report',asyncStages:['append','upload'],slowThresholdMs:16,
          timings,samples:slowSamples,dropped:timingDropped,...(worker?{worker}:null)};
        timings={};slowSamples=[];timingDropped=0;
        event('performance.recording',data,correlation,targetFrame);
      })().finally(()=>{performanceReport=null;});
      return performanceReport;
    }
    async function readPage(options){await persist();return store.readPage(options);}
    async function exportJSONL({scope='recent'}={}) {
      await persist();
      if(workerStore)return workerStore.exportJSONL({scope});
      if(scope!=='all')return new Blob((await store.readLatestSession()).lines,{type:'application/x-ndjson;charset=utf-8'});
      const parts=[];let after=0;
      while(true){const page=await readPage({after,limit:500,includeEvents:false});parts.push(page.jsonl);if(page.done)break;after=page.nextCursor;}
      return new Blob(parts,{type:'application/x-ndjson;charset=utf-8'});
    }
    async function download({scope='recent'}={}) {
      const blob=await exportJSONL({scope}),url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;link.download='pcol-matches-'+(scope==='all'?'all':'recent')+'-'+new Date().toISOString().slice(0,10)+'.jsonl';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      return {saved,bytes:blob.size};
    }
    return {startFrame(meta={}){frameId=session+'_'+(++sequence);lastStroke=null;event('frame.start',{version,...meta});return frameId;},
      event,reportPerformance,endFrame(summary={}){return event('frame.end',summary);},mark(label,extra={}){return event('mark',{label,strokeId:lastStroke,...extra},{strokeId:lastStroke});},
      context:()=>({frameId,session,enabled}),setEnabled(value){enabled=!!value;notify(true);if(!enabled&&retryTimer){clearTimeout(retryTimer);retryTimer=null;}else scheduleSync();},getStatus,ready,readPage,exportJSONL,download,
      setSyncEnabled(value){syncEnabled=!!value;syncError=null;retryAt=0;retryDelay=5000;
        if(!syncEnabled&&retryTimer){clearTimeout(retryTimer);retryTimer=null;}notify(true);scheduleSync();},
      async flush(){await persist();if(syncing)await syncing;return sync(true);},
      async dispose(){disposed=true;if(retryTimer){clearTimeout(retryTimer);retryTimer=null;}if(notifyTimer){clearTimeout(notifyTimer);notifyTimer=null;}
        await persist();if(workerStore&&!writes.length){if(syncing)await syncing;await workerStore.close();}return getStatus();}};
  }
  return {create,createStore,createWorkerStore};
})();
module.exports = PCOLMatchRecorder;
