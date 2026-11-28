/* Dedicated persistence lane. The game thread sends immutable events; expanded
 * diagnostics, JSON strings and IndexedDB records stay here until committed. */
function PCOLRecordingWorker({port=globalThis,store,unpackReport=PCOLFrameProfiler.unpackReport,now=()=>performance.now()}={}) {
  const staged=new Map();let metrics={},events=0,bytes=0,ignoreTiming=false;
  function measure(name,work) {
    const at=now();try{return work();}finally{if(!ignoreTiming){const ms=now()-at;
      const row=metrics[name]||(metrics[name]={count:0,totalMs:0,maxMs:0});row.count++;row.totalMs+=ms;row.maxMs=Math.max(row.maxMs,ms);}}
  }
  store=store||PCOLMatchRecorder.createStore({measure});
  const methods={
    stage(entry){
      const diagnostic=entry.kind.startsWith('performance.');ignoreTiming=entry.kind==='performance.recording';
      try{
        const data=diagnostic?measure('decode',()=>unpackReport(entry.data)):entry.data;
        const compact=['decision.start','stroke.end'].includes(entry.kind);
        const raw=measure('serialize',()=>JSON.stringify({...entry,data},compact?(key,value)=>key==='serial'?undefined:value:undefined));
        staged.set(entry.id,{id:entry.id,raw,diagnostic,selfReport:ignoreTiming});
        if(!ignoreTiming){events++;bytes+=raw.length;}
        return {chars:raw.length};
      }catch(_){throw new Error('serialization');}finally{ignoreTiming=false;}
    },
    async append(ids){
      const rows=ids.map(id=>staged.get(id));
      await store.append(rows);
      // Ownership is released only after the strict transaction commits.
      for(const id of ids)staged.delete(id);
      return {committed:ids.length};
    },
    stats:()=>store.stats(),
    async pending(limit){
      const rows=await store.pending(limit);
      // Blob bodies are supported by GM_xmlhttpRequest. Encoding occurs here;
      // structured cloning shares the immutable Blob without a giant string.
      return rows.map(row=>({key:row.key,id:row.id,diagnostic:row.diagnostic,raw:new Blob([row.raw],{type:'application/json'})}));
    },
    acknowledge:(keys,diagnostic)=>store.acknowledge(keys,diagnostic),
    readPage:options=>store.readPage(options),
    performance(){const result={scope:'recording-worker',timeOrigin:globalThis.performance?.timeOrigin??null,
      at:now(),events,chars:bytes,queued:staged.size,timings:metrics};metrics={};events=bytes=0;return result;},
    async exportJSONL({scope='recent'}={}){
      if(scope!=='all')return new Blob((await store.readLatestSession()).lines,{type:'application/x-ndjson;charset=utf-8'});
      const parts=[];let after=0;
      while(true){const page=await store.readPage({after,limit:100,includeEvents:false});parts.push(page.jsonl);if(page.done)break;after=page.nextCursor;}
      return new Blob(parts,{type:'application/x-ndjson;charset=utf-8'});
    },
    close:()=>store.close?.()
  };
  port.onmessage=async({data:{id,method,args=[]}})=>{
    try{const result=await methods[method](...args);port.postMessage({id,result});}
    catch(error){port.postMessage({id,error:error.message});}
  };
  return {pending:()=>staged.size};
}
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLRecordingWorker;
