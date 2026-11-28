/* Bounded, passive frame-gap diagnostics. The host supplies its existing tick;
 * no additional animation loop, performance marks, screenshots or disk writes. */
const PCOLFrameMonitor = (() => {
  const THRESHOLD_MS=50,WORK_THRESHOLD_MS=32,PAUSE_MS=2000,SAMPLE_LIMIT=32,PHASE_LIMIT=12,LOAF_LIMIT=8;
  const IDLE_LOAD={workerBusy:false,mainWorkMs:0};
  const PHASES=['idle','ai','turn','realshot','stroke-end'];
  const phaseName=value=>PHASES.includes(value?.phase||value)?value?.phase||value:'idle';
  const finite=value=>Number.isFinite(value)?value:null;
  const text=(value,length=120)=>typeof value==='string'?value.slice(0,length):'';
  // Half the budget keeps the largest events; half samples the whole timeline.
  // Coarsening an index stride never allocates an unbounded event history.
  function sampler(limit,key) {
    let count=0,stride=1,peaks=[],timeline=[];
    return {add(row){
      const index=count++;
      if(index>=limit/2*stride){stride*=2;timeline=timeline.filter(item=>item.index%stride===0);}
      if(index%stride===0)timeline.push({index,row});
      peaks.push({index,row});peaks.sort((a,b)=>b.row[key]-a.row[key]||a.index-b.index);peaks.length=Math.min(peaks.length,limit/2);
    },rows(){return [...new Map([...timeline,...peaks].map(item=>[item.index,item])).values()].sort((a,b)=>a.index-b.index).map(item=>item.row);}};
  }
  const histogram=()=>({from50To100:0,from100To200:0,from200To500:0,from500:0});
  function countDuration(bins,ms){bins[ms<100?'from50To100':ms<200?'from100To200':ms<500?'from200To500':'from500']++;}
  function create({window:win=globalThis.window,getPhase,getLoadContext=()=>IDLE_LOAD,onReport=()=>{},onLoad=()=>{},onBrowserEntry=()=>{}}={}) {
    const doc=win?.document,now=()=>win?.performance?.now?.()??Date.now();
    let disposed=false,last=null,phase='idle',lastPhase='idle',observer=null,taskObserver=null,supported=false,visibleSince=now();
    let frames,slowFrames,totalGapMs,maxGapMs,pauses,maxPauseMs,phaseCounts,samples,loafCount,loafs,gapHistogram,loafHistogram,work,loadSummary;
    let previousWork=null,loadStart=null,loadFrames=0,loadSlow=0,loadTotal=0,loadMax=0,loadLevel=0,stableWindows=0;
    let previousWorkerBusy=false,loadBusyFrames=0,loadPressureFrames=0,loadWorkFrames=0;
    let phases=[],strokeEnds=[],strokeEndDropped=0,pendingStroke=false;
    function clear() {
      frames=slowFrames=totalGapMs=maxGapMs=pauses=maxPauseMs=loafCount=0;
      phaseCounts={idle:0,ai:0,turn:0,realshot:0,'stroke-end':0};samples=sampler(SAMPLE_LIMIT,'gapMs');loafs=sampler(LOAF_LIMIT,'durationMs');
      gapHistogram=histogram();loafHistogram=histogram();
      work={count:0,totalGameUpdateMs:0,totalScriptMs:0,maxGameUpdateMs:0,maxScriptMs:0};
      loadSummary={windows:0,slowWindows:0,peakLevel:loadLevel,workerBusyFrames:0,pressureFrames:0,mainWorkFrames:0,idleResets:0};
    }
    function setPhase(value,time=now()) {
      if(disposed)return;
      const next=phaseName(value);
      if(next===phase&&phases.length)return;
      phase=next;phases.push({at:time,phase});
      if(phases.length>PHASE_LIMIT)phases.shift();
    }
    function updatePhase(time) {
      if(typeof getPhase==='function')try{setPhase(getPhase(),time);}catch(_){}
    }
    function resetLoadWindow(time) {
      loadStart=time;loadFrames=loadSlow=loadTotal=loadMax=loadBusyFrames=loadPressureFrames=loadWorkFrames=stableWindows=0;
    }
    function reportLoad(time,reason) {
      try{onLoad({at:time,level:loadLevel,restMs:[0,2,4,6,8][loadLevel],reason,
        frames:loadFrames,slowFrames:loadSlow,meanGapMs:loadFrames?loadTotal/loadFrames:0,maxGapMs:loadMax,
        workerBusyFrames:loadBusyFrames,pressureFrames:loadPressureFrames,mainWorkFrames:loadWorkFrames});}catch(_){}
    }
    function resetBaseline() {
      last=null;previousWork=null;previousWorkerBusy=false;resetLoadWindow(null);
      if(loadLevel){loadLevel=0;reportLoad(now(),'suspended');}
      visibleSince=now();phases=[];setPhase(phase,visibleSince);
    }
    function visibilityChanged() {
      if(doc?.hidden)pauses++;
      resetBaseline();
    }
    function sampleTick(time) {
      if(disposed||!Number.isFinite(time))return;
      updatePhase(time);
      if(doc?.hidden){last=null;return;}
      // mainWorkMs describes the completed preceding frame. Busy ownership
      // comes from the preceding tick, so starting a job cannot inherit an
      // idle render gap and finishing it immediately restores base pacing.
      const loadContext=getLoadContext(),workerBusy=!!loadContext.workerBusy;
      if(last===null){last=time;loadStart=time;lastPhase=phase;previousWorkerBusy=workerBusy;return;}
      const start=last,gap=time-start,previousPhase=lastPhase,wasWorkerBusy=previousWorkerBusy;
      last=time;lastPhase=phase;previousWorkerBusy=workerBusy;
      if(gap<=0)return;
      if(gap>PAUSE_MS){pauses++;maxPauseMs=Math.max(maxPauseMs,gap);resetBaseline();last=time;lastPhase=phase;loadStart=time;return;}
      frames++;totalGapMs+=gap;maxGapMs=Math.max(maxGapMs,gap);
      if(workerBusy!==wasWorkerBusy){
        if(!workerBusy&&loadLevel){loadLevel=0;loadSummary.idleResets++;reportLoad(time,'worker-idle');}
        resetLoadWindow(time);
      }else{
        loadFrames++;loadTotal+=gap;loadMax=Math.max(loadMax,gap);if(gap>=THRESHOLD_MS)loadSlow++;
        if(wasWorkerBusy){
          loadBusyFrames++;loadSummary.workerBusyFrames++;
          const slowWork=loadContext.mainWorkMs>=WORK_THRESHOLD_MS;
          if(slowWork){loadWorkFrames++;loadSummary.mainWorkFrames++;}
          if(gap>=THRESHOLD_MS||slowWork){loadPressureFrames++;loadSummary.pressureFrames++;}
        }
      }
      if(time-loadStart>=1000){
        const meanGapMs=loadTotal/loadFrames,slowRatio=loadSlow/loadFrames;
        const slowWindow=workerBusy&&loadPressureFrames>0&&(loadMax>=150||meanGapMs>=25||loadPressureFrames/loadBusyFrames>=0.08);
        if(slowWindow){loadLevel=Math.min(4,loadLevel+1);stableWindows=0;}
        else if(loadFrames>=30&&meanGapMs<22&&slowRatio<0.02&&loadMax<THRESHOLD_MS){if(++stableWindows>=3){loadLevel=Math.max(0,loadLevel-1);stableWindows=0;}}
        else stableWindows=0;
        loadSummary.windows++;if(slowWindow)loadSummary.slowWindows++;loadSummary.peakLevel=Math.max(loadSummary.peakLevel,loadLevel);
        reportLoad(time,slowWindow?'worker-pressure':workerBusy?'stable':'worker-idle');
        loadStart=time;loadFrames=loadSlow=loadTotal=loadMax=loadBusyFrames=loadPressureFrames=loadWorkFrames=0;
      }
      if(gap<THRESHOLD_MS)return;
      slowFrames++;phaseCounts[previousPhase]++;countDuration(gapHistogram,gap);
      const sample={at:start,gapMs:gap,phase:previousPhase,phaseAtResume:phase,
        recentPhases:phases.filter(item=>item.at>=start&&item.at<=time).slice(-4)};
      if(previousWork?.at===start&&previousWork.endedAt<=time){
        sample.previousWork={gameUpdateMs:previousWork.gameUpdateMs,scriptMs:previousWork.scriptMs,totalMs:previousWork.totalMs};
        sample.betweenUpdatesMs=time-previousWork.endedAt;
      }
      samples.add(sample);
    }
    function recordWork(at,gameStartedAt,gameEndedAt,endedAt) {
      if(disposed||doc?.hidden||!Number.isFinite(at)||!Number.isFinite(gameStartedAt)||!Number.isFinite(gameEndedAt)||!Number.isFinite(endedAt)||at!==last||gameStartedAt<at||gameEndedAt<gameStartedAt||endedAt<gameEndedAt)return;
      const gameUpdateMs=gameEndedAt-gameStartedAt,totalMs=endedAt-at,scriptMs=totalMs-gameUpdateMs;
      if(!previousWork)previousWork={};
      previousWork.at=at;previousWork.endedAt=endedAt;previousWork.gameUpdateMs=gameUpdateMs;previousWork.scriptMs=scriptMs;previousWork.totalMs=totalMs;work.count++;
      work.totalGameUpdateMs+=gameUpdateMs;work.totalScriptMs+=scriptMs;
      work.maxGameUpdateMs=Math.max(work.maxGameUpdateMs,gameUpdateMs);work.maxScriptMs=Math.max(work.maxScriptMs,scriptMs);
    }
    function tick(time=now()) {
      sampleTick(time);
      // Include the complete interval across judgement, log creation and the
      // return to the game loop. No second animation loop or timer is needed.
      if(pendingStroke&&!disposed){pendingStroke=false;drain('stroke');}
    }
    function beginStrokeEnd(context={}) {
      const started=now();setPhase('stroke-end',started);
      return ()=>{
        if(disposed)return;
        const ended=now();
        if(strokeEnds.length===8){strokeEnds.shift();strokeEndDropped++;}
        strokeEnds.push({at:started,durationMs:ended-started,...context});
        updatePhase(ended);pendingStroke=true;
      };
    }
    function collect(entries) {
      if(disposed||doc?.hidden)return;
      for(const entry of entries) {
        if(!Number.isFinite(entry.startTime)||!Number.isFinite(entry.duration)||entry.duration<THRESHOLD_MS||entry.startTime<visibleSince)continue;
        loafCount++;countDuration(loafHistogram,entry.duration);
        const recent=phases.filter(item=>item.at<=entry.startTime+entry.duration).slice(-4);
        const renderStart=entry.renderStart>0?finite(entry.renderStart):null,styleStart=entry.styleAndLayoutStart>0?finite(entry.styleAndLayoutStart):null;
        const row={at:entry.startTime,durationMs:entry.duration,blockingDurationMs:finite(entry.blockingDuration),recentPhases:recent,
          renderStart,styleAndLayoutStart:styleStart,
          renderingMs:renderStart!==null?Math.max(0,entry.startTime+entry.duration-renderStart):null,
          preRenderMs:renderStart!==null?Math.max(0,renderStart-entry.startTime):null,
          styleAndLayoutMs:styleStart!==null?Math.max(0,entry.startTime+entry.duration-styleStart):null,
          scriptDurationMs:(entry.scripts||[]).reduce((sum,script)=>sum+(Number.isFinite(script.duration)?Math.max(0,script.duration):0),0),
          scripts:[...(entry.scripts||[])].sort((a,b)=>b.duration-a.duration).slice(0,8).map(script=>({
            at:finite(script.startTime),executionStart:finite(script.executionStart),sourceCharPosition:finite(script.sourceCharPosition),
            durationMs:finite(script.duration),forcedStyleAndLayoutDurationMs:finite(script.forcedStyleAndLayoutDuration),
            sourceURL:text(script.sourceURL,200).split(/[?#]/)[0],sourceFunctionName:text(script.sourceFunctionName),invoker:text(script.invoker)
          }))};
        loafs.add(row);onBrowserEntry({type:'long-animation-frame',...row});
      }
    }
    function drain(reason='stroke') {
      if(disposed)return null;
      if(observer)try{collect(observer.takeRecords());}catch(_){}
      if(!frames&&!pauses&&!loafCount&&!strokeEnds.length&&!work.count)return null;
      const frameSamples=samples.rows(),loafSamples=loafs.rows();
      const report={reason:text(reason,40),at:now(),timeOrigin:finite(win?.performance?.timeOrigin),thresholdMs:THRESHOLD_MS,pauseThresholdMs:PAUSE_MS,
        frames,slowFrames,meanGapMs:frames?totalGapMs/frames:0,maxGapMs,phaseCounts,samples:frameSamples,dropped:slowFrames-frameSamples.length,pauses,maxPauseMs,
        sampling:{strategy:'peak-and-time-stratified',frameLimit:SAMPLE_LIMIT,longAnimationFrameLimit:LOAF_LIMIT},gapHistogram,
        load:{...loadSummary,level:loadLevel,restMs:[0,2,4,6,8][loadLevel]},
        updateWork:{...work,scope:'wrapped-updateActing-only',betweenUpdatesScope:'unobserved-rendering-other-work-or-scheduling'},
        strokeEnds,strokeEndDropped,
        longAnimationFrames:{supported,scope:'document-main-thread-only',renderingScope:'renderStart-to-frame-end-not-gpu-time',count:loafCount,histogram:loafHistogram,samples:loafSamples,dropped:loafCount-loafSamples.length}};
      // A report is not a pause: retain last tick, phase history and visibility
      // cutoff, including LoAF entries delivered just after this drain.
      clear();strokeEnds=[];strokeEndDropped=0;
      try{onReport(report);}catch(_){}
      return report;
    }
    function dispose() {
      if(disposed)return;
      disposed=true;observer?.disconnect();taskObserver?.disconnect();doc?.removeEventListener?.('visibilitychange',visibilityChanged);
      last=null;previousWork=null;phases=[];strokeEnds=[];pendingStroke=false;clear();
    }
    clear();updatePhase(visibleSince);setPhase(phase,visibleSince);
    doc?.addEventListener?.('visibilitychange',visibilityChanged);
    // LoAF describes observable document main-thread work only. Absence of a
    // script entry cannot rule out workers or an isolated userscript world.
    const Observer=win?.PerformanceObserver;
    if(Observer?.supportedEntryTypes?.includes('long-animation-frame'))try{
      observer=new Observer(list=>collect(list.getEntries()));
      observer.observe({type:'long-animation-frame',buffered:false});supported=true;
    }catch(_){observer?.disconnect();observer=null;}
    if(Observer?.supportedEntryTypes?.includes('longtask'))try{
      taskObserver=new Observer(list=>{
        if(disposed||doc?.hidden)return;
        for(const entry of list.getEntries())if(entry.startTime>=visibleSince)onBrowserEntry({
          type:'longtask',at:entry.startTime,durationMs:entry.duration,name:text(entry.name),
          attribution:(entry.attribution||[]).slice(0,8).map(item=>({name:text(item.name),containerType:text(item.containerType),
            containerName:text(item.containerName),containerSrc:text(item.containerSrc,200).split(/[?#]/)[0]}))});
      });
      taskObserver.observe({type:'longtask',buffered:false});
    }catch(_){taskObserver?.disconnect();taskObserver=null;}
    return {tick,recordWork,setPhase,beginStrokeEnd,drain,dispose,
      coverage:()=>({longAnimationFrame:!!observer,longTask:!!taskObserver})};
  }
  return {create};
})();
module.exports = PCOLFrameMonitor;
