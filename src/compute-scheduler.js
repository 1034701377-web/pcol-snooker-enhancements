/* All nested jobs share one effective clock. Only explicit cooperative rests
 * stop that clock; independent wall guards continue to use performance.now(). */
const PCOLComputeScheduler=(()=>{
  const bounded=(value,fallback,max)=>Number.isFinite(value)?Math.max(0,Math.min(max,value)):fallback;
  function create({now=()=>performance.now(),setTimer=setTimeout,clearTimer=clearTimeout}={}) {
    let pacing={sliceMs:8,delayMs:2},waitMs=0,pause=null,yieldCount=0;
    const sessions=new Set(),listeners=new Set();
    const wallStarted=now();let lastNotification=-Infinity;
    const pausedMs=()=>waitMs+(pause?now()-pause.started:0);
    const clock=()=>now()-pausedMs();
    function progress() {
      const wallNow=now();
      for(const session of sessions)session.checkWatchdogs(wallNow);
      for(const session of sessions)session.progress(wallNow);
      if(wallNow-lastNotification>=1000){
        lastNotification=wallNow;
        const stats={wallElapsedMs:wallNow-wallStarted,budgetElapsedMs:clock()-wallStarted,waitMs:pausedMs(),yields:yieldCount};
        for(const listener of listeners)try{listener(stats);}catch(_){}
      }
    }
    function setPacing(settings={}) {
      pacing={sliceMs:bounded(settings.sliceMs,pacing.sliceMs,16),delayMs:bounded(settings.delayMs,pacing.delayMs,64)};
    }
    function resume() {
      if(!pause)return;
      const current=pause;pause=null;clearTimer(current.timer);
      waitMs+=now()-current.started;
      for(const session of sessions)session.resume();
      current.resolve();
    }
    function rest(delayMs) {
      if(pause)return pause.promise;
      yieldCount++;
      for(const session of sessions)session.suspend();
      const current={started:now()};pause=current;
      current.promise=new Promise(resolve=>{current.resolve=resolve;current.timer=setTimer(resume,delayMs);});
      return current.promise;
    }
    function start({cooperativeYield}={}) {
      const enabled=cooperativeYield!==false,settings=cooperativeYield||{},started=clock(),waitStarted=pausedMs(),yieldStarted=yieldCount;
      let sliceStarted=now(),cancelled=false,closed=false;
      const deadlines=new Set(),watchdogs=new Set();
      function checkWatchdogs(wallNow=now()) {
        for(const entry of watchdogs)if(wallNow-entry.progressAt>=entry.timeoutMs){
          watchdogs.delete(entry);clearTimer(entry.timer);entry.callback();
        }
      }
      function armWatchdog(entry) {
        entry.timer=setTimer(()=>{
          checkWatchdogs();
          if(watchdogs.has(entry))armWatchdog(entry);
        },Math.max(0,entry.progressAt+entry.timeoutMs-now()));
      }
      function setWatchdog(timeoutMs,callback) {
        const entry={timeoutMs,callback,progressAt:now()};watchdogs.add(entry);armWatchdog(entry);
        return ()=>{clearTimer(entry.timer);watchdogs.delete(entry);};
      }
      function arm(entry) {
        clearTimer(entry.timer);
        if(!pause&&!closed&&!cancelled)entry.timer=setTimer(()=>{
          if(!deadlines.delete(entry))return;
          entry.callback();
        },Math.max(0,entry.deadline-clock()));
      }
      const session={
        checkWatchdogs,
        progress(wallNow){if(!closed&&!cancelled)for(const entry of watchdogs)entry.progressAt=wallNow;},
        suspend(){for(const entry of deadlines)clearTimer(entry.timer);},
        resume(){sliceStarted=now();for(const entry of deadlines)arm(entry);}
      };
      sessions.add(session);
      function setDeadline(deadline,callback) {
        const entry={deadline,callback};deadlines.add(entry);arm(entry);
        return ()=>{clearTimer(entry.timer);deadlines.delete(entry);};
      }
      async function checkpoint() {
        if(cancelled||closed)return false;
        progress();if(cancelled||closed)return false;
        const sliceMs=bounded(settings.sliceMs,pacing.sliceMs,16),delayMs=bounded(settings.delayMs,pacing.delayMs,64);
        if(!enabled||!pause&&now()-sliceStarted<sliceMs)return true;
        await rest(delayMs);
        if(!cancelled&&!closed)progress();
        return !cancelled&&!closed;
      }
      // External waits do not fill this session's CPU slice. They still count
      // as work time unless a child explicitly rests on this shared scheduler.
      async function wait(promise) {
        const waiting=now();try{return await promise;}finally{sliceStarted=Math.min(now(),sliceStarted+now()-waiting);}
      }
      function cancel() {cancelled=true;session.suspend();for(const entry of watchdogs)clearTimer(entry.timer);watchdogs.clear();resume();}
      function close() {closed=true;session.suspend();deadlines.clear();for(const entry of watchdogs)clearTimer(entry.timer);watchdogs.clear();sessions.delete(session);resume();}
      return {now:clock,checkpoint,wait,setDeadline,setWatchdog,checkWatchdogs,cancel,close,
        stats:()=>({enabled,yields:yieldCount-yieldStarted,waitMs:pausedMs()-waitStarted,budgetElapsedMs:clock()-started})};
    }
    return {start,setPacing,onProgress(listener){listeners.add(listener);return ()=>listeners.delete(listener);}};
  }
  return {create};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLComputeScheduler;
