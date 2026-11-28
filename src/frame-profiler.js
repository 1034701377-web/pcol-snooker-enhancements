/* Passive, bounded function timing and continuous slow-frame flight records.
 * Boundaries come from the existing engine loop. No timers or stack capture. */
const PCOLFrameProfiler = (() => {
  const CALLS=0,TOTAL=1,SELF=2,MAX=3,META=10;
  const bounded=(value,fallback,min,max)=>Number.isFinite(value)?Math.max(min,Math.min(max,Math.floor(value))):fallback;
  // Only the recorder Worker expands incident buffers into the public JSON
  // schema. The game thread transfers one owned buffer instead of constructing
  // thousands of stage objects at the end of a slow frame.
  function unpackReport(report) {
    if(!report?.packedFrames)return report;
    const {values,contexts,names,width,stride,count}=report.packedFrames;
    const stages=offset=>{
      const rows=[];
      for(let id=0;id<names.length;id++){
        const base=offset+id*4;
        if(values[base+CALLS]||values[base+TOTAL])rows.push({name:names[id],calls:values[base+CALLS],
          inclusiveMs:values[base+TOTAL],selfMs:values[base+SELF],maxMs:values[base+MAX]});
      }
      return rows;
    };
    const frames=[];
    for(let i=0;i<count;i++){
      const base=i*stride;
      frames.push({sequence:values[base+9],at:values[base],endedAt:values[base+1],durationMs:values[base+1]-values[base],
        gapMs:values[base+2],betweenFramesMs:values[base+3],diagnosticMs:values[base+4],
        trigger:{gap:!!(values[base+8]&1),work:!!(values[base+8]&2)},context:contexts[i],stages:stages(base+META),
        interFrame:{at:values[base+5],durationMs:values[base+3],diagnosticMs:values[base+7],stages:stages(base+META+width)}});
    }
    const {packedFrames,...rest}=report;
    return {...rest,frames};
  }
  const transferables=report=>report?.packedFrames?[report.packedFrames.values.buffer]:[];
  function create({now=()=>globalThis.performance?.now?.()??Date.now(),getContext=()=>({}),onReport=()=>{},
    stageNames=[],maxStages=48,ringSize=180,preMs=1500,postMs=1000,chunkMs=3000,summaryMs=10000,
    chunkFrames=360,maxDepth=32,gapThresholdMs=50,workThresholdMs=32,packed=false}={}) {
    maxStages=bounded(maxStages,48,2,64);ringSize=bounded(ringSize,180,2,240);
    maxDepth=bounded(maxDepth,32,2,64);chunkFrames=bounded(chunkFrames,360,ringSize,720);
    preMs=bounded(preMs,1500,0,2000);postMs=bounded(postMs,1000,0,2000);
    chunkMs=bounded(chunkMs,3000,1,3000);summaryMs=bounded(summaryMs,10000,1000,60000);
    const width=maxStages*4,stride=META+width*2,names=[],ids=new Map();
    let ring=new Float64Array(ringSize*stride),ringContexts=new Array(ringSize);
    let incidentData=new Float64Array(chunkFrames*stride),incidentContexts=new Array(chunkFrames);
    let frameStats=new Float64Array(width),interStats=new Float64Array(width),frameInterStats=new Float64Array(width);
    let summaryStats=new Float64Array(width);
    let stackId=new Int16Array(maxDepth),stackToken=new Float64Array(maxDepth),stackStart=new Float64Array(maxDepth),
      stackRegionStart=new Float64Array(maxDepth),stackChild=new Float64Array(maxDepth),stackWholeStart=new Float64Array(maxDepth),
      stackDiagnostic=new Uint8Array(maxDepth);
    let disposed=false,active=false,depth=0,nextToken=1,write=0,count=0,sequence=0,incidentId=0,incident=null;
    let frameAt=0,frameGap=0,frameBetween=0,frameInterAt=0,frameDiagnostic=0,interDiagnostic=0,frameInterDiagnostic=0;
    let previousAt=null,previousEnd=null,previousDiagnostic=0,pendingInterAt=null,frameContext=null,recordingAt=null;
    let summaryAt=now(),summaryFrames=0,summarySlow=0,ignoredScopes=0;

    function register(name) {
      if(disposed||typeof name!=='string'||!name||name.length>100)return -1;
      if(ids.has(name))return ids.get(name);
      if(names.length===maxStages)return -1;
      const id=names.length;names.push(name);ids.set(name,id);return id;
    }
    const reportStage=register('profiler.report');
    for(const name of stageNames.slice(0,maxStages))register(name);
    function context() {
      // The integration supplies a fresh flat context with a fixed schema.
      if(packed)return getContext();
      let value;try{value=getContext();}catch(_){return {};}
      if(!value||typeof value!=='object')return {};
      const copy={};let retained=0;
      // Integration supplies flat, immutable phase/input/queue/engine counters.
      for(const key of Object.keys(value)) {
        if(retained===32)break;
        const item=value[key];
        if(typeof item==='number'&&Number.isFinite(item)||typeof item==='boolean'||item===null)copy[key.slice(0,64)]=item;
        else if(typeof item==='string')copy[key.slice(0,64)]=item.slice(0,160);
        else continue;
        retained++;
      }
      return copy;
    }
    function addSegment(index,time) {
      const elapsed=Math.max(0,time-stackStart[index]);
      const openChild=index+1<depth?Math.max(0,time-stackStart[index+1]):0;
      const self=Math.max(0,elapsed-stackChild[index]-openChild),offset=stackId[index]*4;
      const target=active?frameStats:interStats;
      target[offset+TOTAL]+=elapsed;target[offset+SELF]+=self;target[offset+MAX]=Math.max(target[offset+MAX],time-stackRegionStart[index]);
      summaryStats[offset+TOTAL]+=elapsed;summaryStats[offset+SELF]+=self;summaryStats[offset+MAX]=Math.max(summaryStats[offset+MAX],elapsed);
      if(stackDiagnostic[index]){if(active)frameDiagnostic+=self;else interDiagnostic+=self;}
    }
    function flushScopes(time) {
      // Read all original starts before resetting them, including the open child.
      for(let index=0;index<depth;index++)addSegment(index,time);
      for(let index=0;index<depth;index++){stackStart[index]=time;stackChild[index]=0;}
    }
    function enter(name,options) {
      if(disposed)return 0;
      const id=typeof name==='number'?name:ids.get(name);
      if(!Number.isInteger(id)||id<0||id>=names.length||depth===maxDepth){ignoredScopes++;return 0;}
      const time=now(),index=depth++,offset=id*4;
      if(!active&&pendingInterAt===null)pendingInterAt=time;
      stackId[index]=id;stackToken[index]=nextToken++;stackStart[index]=stackRegionStart[index]=stackWholeStart[index]=time;
      stackChild[index]=0;
      stackDiagnostic[index]=options?.diagnostic||index>0&&stackDiagnostic[index-1]?1:0;
      (active?frameStats:interStats)[offset+CALLS]++;summaryStats[offset+CALLS]++;
      return stackToken[index];
    }
    function leave(token) {
      if(disposed||!token||!depth||stackToken[depth-1]!==token)return;
      const time=now(),index=depth-1,elapsed=Math.max(0,time-stackStart[index]);
      const whole=Math.max(0,time-stackWholeStart[index]),offset=stackId[index]*4;
      addSegment(index,time);depth--;
      summaryStats[offset+MAX]=Math.max(summaryStats[offset+MAX],whole);
      if(depth)stackChild[depth-1]+=elapsed;
    }
    function wrap(name,fn,options) {
      const id=register(name);
      return function(...args){const token=enter(id,options);try{return fn.apply(this,args);}finally{leave(token);}};
    }
    function beginFrame(time=now()) {
      if(disposed||active||!Number.isFinite(time))return false;
      flushScopes(time);
      for(let index=0;index<depth;index++)stackRegionStart[index]=time;
      if(recordingAt===null)recordingAt=time;
      frameAt=time;frameGap=previousAt===null?0:Math.max(0,time-previousAt);
      frameInterAt=pendingInterAt??previousEnd??time;
      frameBetween=Math.max(0,time-frameInterAt);
      frameInterStats.set(interStats);interStats.fill(0);frameInterDiagnostic=interDiagnostic;interDiagnostic=0;
      frameStats.fill(0);frameDiagnostic=0;frameContext=context();active=true;
      return true;
    }
    function stageRows(data,offset=0) {
      const rows=[];
      for(let id=0;id<names.length;id++) {
        const base=offset+id*4;
        if(!data[base+CALLS]&&!data[base+TOTAL])continue;
        rows.push({name:names[id],calls:data[base+CALLS],inclusiveMs:data[base+TOTAL],selfMs:data[base+SELF],maxMs:data[base+MAX]});
      }
      return rows;
    }
    function frameRow(data,index,contexts) {
      const base=index*stride;
      return {sequence:data[base+9],at:data[base],endedAt:data[base+1],durationMs:data[base+1]-data[base],
        gapMs:data[base+2],betweenFramesMs:data[base+3],diagnosticMs:data[base+4],
        trigger:{gap:!!(data[base+8]&1),work:!!(data[base+8]&2)},context:contexts[index],
        stages:stageRows(data,base+META),
        interFrame:{at:data[base+5],durationMs:data[base+3],diagnosticMs:data[base+7],stages:stageRows(data,base+META+width)}};
    }
    function copyRow(source,index,contexts) {
      const target=incident.count++;
      incidentData.set(source.subarray(index*stride,(index+1)*stride),target*stride);
      incidentContexts[target]=contexts[index];
    }
    function startIncident(time) {
      incident={id:++incidentId,chunk:0,count:0,startedAt:frameAt,firstTriggerAt:frameAt,lastTriggerAt:frameAt,
        until:time+postMs,triggers:1,continuedFrom:false,preWindowTruncated:false,preWindowMissingMs:0};
      const cutoff=Math.max(recordingAt??frameAt,frameAt-preMs),oldest=(write-count+ringSize)%ringSize;
      if(count===ringSize&&sequence>ringSize&&ring[oldest*stride]>cutoff){
        incident.preWindowTruncated=true;incident.preWindowMissingMs=ring[oldest*stride]-cutoff;
      }
      for(let n=0;n<count;n++){
        const index=(oldest+n)%ringSize;
        if(ring[index*stride+1]>=cutoff)copyRow(ring,index,ringContexts);
      }
      if(incident.count)incident.startedAt=incidentData[0];
    }
    function summary(time) {
      const result={at:summaryAt,endedAt:time,frames:summaryFrames,slowFrames:summarySlow,ignoredScopes,
        scope:'instrumented-main-thread-only',stages:stageRows(summaryStats)};
      summaryStats.fill(0);summaryAt=time;summaryFrames=summarySlow=ignoredScopes=0;
      return result;
    }
    function takeIncident(reason,time,continuation) {
      let payload;
      if(packed){
        payload={packedFrames:{values:incidentData.slice(0,incident.count*stride),contexts:incidentContexts.slice(0,incident.count),
          names:names.slice(),width,stride,count:incident.count}};
      }else{
        const frames=[];
        for(let i=0;i<incident.count;i++)frames.push(frameRow(incidentData,i,incidentContexts));
        payload={frames};
      }
      const report={kind:'incident',reason,at:time,incidentId:incident.id,chunk:incident.chunk++,
        firstTriggerAt:incident.firstTriggerAt,lastTriggerAt:incident.lastTriggerAt,triggerCount:incident.triggers,
        continuedFrom:incident.continuedFrom,continuation,incompletePostWindow:time<incident.until,
        remainingPostMs:Math.max(0,incident.until-time),...payload,
        dropped:{frames:0,preWindowTruncated:incident.preWindowTruncated,preWindowMissingMs:incident.preWindowMissingMs},
        limits:{ringFrames:ringSize,chunkFrames,preMs,postMs,chunkMs},
        thresholds:{gapMs:gapThresholdMs,workMs:workThresholdMs,diagnosticTimeExcluded:true}};
      incidentContexts.fill(undefined,0,incident.count);incident.count=0;incident.continuedFrom=true;
      incident.preWindowTruncated=false;incident.preWindowMissingMs=0;incident.triggers=0;
      if(!continuation)incident=null;
      return report;
    }
    function emit(reason,time,continuation) {
      const token=enter(reportStage,{diagnostic:true});
      try {
        const report=incident?takeIncident(reason,time,continuation):{kind:'summary',reason,at:time};
        if(time-summaryAt>=summaryMs)report.summary=summary(time);
        try{onReport(report);}catch(_){}
      }finally{leave(token);}
    }
    function endFrame(time=now()) {
      if(disposed||!active||!Number.isFinite(time)||time<frameAt)return false;
      flushScopes(time);active=false;
      for(let index=0;index<depth;index++)stackRegionStart[index]=time;
      const duration=time-frameAt,gapTrigger=frameGap-previousDiagnostic-frameInterDiagnostic>=gapThresholdMs,
        workTrigger=duration-frameDiagnostic>=workThresholdMs,trigger=gapTrigger||workTrigger,base=write*stride;
      ring[base]=frameAt;ring[base+1]=time;ring[base+2]=frameGap;ring[base+3]=frameBetween;ring[base+4]=frameDiagnostic;
      ring[base+5]=frameInterAt;ring[base+6]=0;ring[base+7]=frameInterDiagnostic;ring[base+8]=(gapTrigger?1:0)|(workTrigger?2:0);
      ring[base+9]=++sequence;ring.set(frameStats,base+META);ring.set(frameInterStats,base+META+width);ringContexts[write]=frameContext;
      const written=write;write=(write+1)%ringSize;count=Math.min(ringSize,count+1);
      previousAt=frameAt;previousEnd=time;previousDiagnostic=frameDiagnostic;pendingInterAt=time;
      summaryFrames++;if(trigger)summarySlow++;
      if(incident){copyRow(ring,written,ringContexts);if(trigger){incident.until=time+postMs;incident.lastTriggerAt=frameAt;incident.triggers++;}}
      else if(trigger)startIncident(time);
      if(incident){
        if(time>=incident.until)emit('post-window',time,false);
        else if(incident.count>=chunkFrames)emit('chunk-capacity',time,true);
        else if(incident.count&&time-incidentData[0]>=chunkMs)emit('chunk-time',time,true);
      }else if(time-summaryAt>=summaryMs)emit('interval',time,false);
      return true;
    }
    function drain(reason='exit') {
      if(disposed)return null;
      const time=now();flushScopes(time);
      const hasStats=summaryFrames||ignoredScopes||summaryStats.some(value=>value!==0);
      if(!incident&&!hasStats)return null;
      const continuation=!['exit','dispose','reset'].includes(reason);
      const report=incident?takeIncident(String(reason).slice(0,40),time,continuation):{kind:'summary',reason:String(reason).slice(0,40),at:time};
      report.summary=summary(time);
      // A lifecycle drain can run inside a wrapped function. Preserve its token
      // and expose the unfinished region explicitly, without inventing a frame.
      const stats=active?frameStats:interStats;
      if(stats.some(value=>value!==0))report.tail={scope:active?'in-frame':'inter-frame',partial:true,
        sequence:active?sequence+1:null,at:active?frameAt:pendingInterAt,endedAt:time,
        durationMs:Math.max(0,time-(active?frameAt:pendingInterAt??time)),
        diagnosticMs:active?frameDiagnostic:interDiagnostic,stages:stageRows(stats)};
      return report;
    }
    function reset() {
      if(disposed)return null;
      const report=drain('reset');
      active=false;depth=write=count=sequence=0;incident=null;previousAt=previousEnd=pendingInterAt=recordingAt=null;
      previousDiagnostic=frameDiagnostic=interDiagnostic=frameInterDiagnostic=0;
      ring.fill(0);ringContexts.fill(undefined);incidentContexts.fill(undefined);frameContext=null;
      frameStats.fill(0);interStats.fill(0);frameInterStats.fill(0);summaryStats.fill(0);
      summaryAt=now();summaryFrames=summarySlow=ignoredScopes=0;
      return report;
    }
    function dispose() {
      if(disposed)return null;
      const report=drain('dispose');disposed=true;active=false;depth=0;incident=null;frameContext=null;
      ring=ringContexts=incidentData=incidentContexts=frameStats=interStats=frameInterStats=summaryStats=null;
      stackId=stackToken=stackStart=stackRegionStart=stackChild=stackWholeStart=stackDiagnostic=null;
      names.length=0;ids.clear();
      return report;
    }
    return {register,enter,leave,wrap,beginFrame,endFrame,drain,reset,dispose};
  }
  return {create,unpackReport,transferables};
})();
module.exports = PCOLFrameProfiler;
