/* The main-thread boundary: one immutable input per decision, stale checks at
 * completion, ordered log forwarding, and no decision-time physics on the UI thread. */
const PCOLDecisionClient=(()=>{
  const failure=(code,message)=>Object.assign(new Error(message),{code});
  function create({getTrial,getState,getContext,onEvent,onChange=()=>{},savedProfile=null,loadProfile=null,onProfile=()=>{},measure=(_name,work)=>work(),onMessageTiming,
    workerFactory=()=>{const url=URL.createObjectURL(new Blob([PCOLDecisionWorkerSource],{type:'text/javascript'}));
      try{return new Worker(url);}finally{URL.revokeObjectURL(url);}}}) {
    let worker=null,runtime=null,ready=null,pending=null,active=null,sequence=0,running=null,closed=false,pacing=null;
    const queue=[];
    let opponentCheckpoint=savedProfile?.checkpoint||null,observationId=opponentCheckpoint?.lastId||0,discardedObservations=0;
    let opponentProfile=savedProfile?.profile||null,frameProfile=null,balance=savedProfile?.balance||0;
    const humanObservations=[];
    let lastMessageMs=0,lastTransferMs=null,lastProgress=null;
    let state={busy:false,phase:'idle',lastDecision:null},turnState={busy:false,failed:false,phase:'idle',lastResult:null};
    let turnChanged=()=>{};
    const changed=()=>onChange({...state});
    // Restore before observations or decisions reach the worker. Queued shots
    // receive IDs after the restored watermark, never duplicate old samples.
    const profileReady=loadProfile?Promise.resolve().then(loadProfile).then(saved=>{
      if(!saved)return;
      opponentCheckpoint=saved.checkpoint;opponentProfile=saved.profile;balance=saved.balance;
      observationId=opponentCheckpoint.lastId;
      for(const observation of humanObservations)observation.id=++observationId;
      frameProfile=opponentProfile;changed();
    }):null;
    function stopWorker(error=failure('cancelled','AI decision cancelled')){
      worker?.terminate();worker=null;runtime=null;ready=null;
      if(pending){clearRequest(pending);const old=pending;pending=null;old.reject(error);}
    }
    function clearRequest(job){clearTimeout(job.timer);clearTimeout(job.wallTimer);}
    function progressTimer(job){
      clearTimeout(job.timer);
      job.timer=setTimeout(()=>stopWorker(Object.assign(failure('timeout','AI worker stopped making progress'),{limitKind:'no-progress',stopReason:'no-progress'})),60000);
    }
    function request(type,data){
      if(pending)return Promise.reject(failure('busy','An AI decision is already running'));
      return new Promise((resolve,reject)=>{
        const id=++sequence;
        pending={id,type,resolve,reject,wallTimer:setTimeout(()=>stopWorker(Object.assign(failure('timeout','AI decision wall deadline exceeded'),{limitKind:'wall',stopReason:'hard-wall'})),610000)};
        progressTimer(pending);
        try{measure('worker.send',()=>worker.postMessage({type,id,diagnostics:!!onEvent,messageTiming:!!onMessageTiming,...data}));}
        catch(error){clearRequest(pending);pending=null;reject(error);}
      });
    }
    function ensureWorker(){
      if(worker)return;
      const owner=worker=workerFactory();
      const handle=({data})=>{
        if(worker!==owner)return;
        if(data.id!==null&&data.id!==pending?.id)return;
        if(data.type==='progress'){
          if(pending){lastProgress=data.progress;progressTimer(pending);}return;
        }
        const update=data.type==='opponent'?data:data.opponent;
        if(update){
          opponentCheckpoint=update.checkpoint;
          opponentProfile=update.profile;frameProfile=update.frameProfile||frameProfile;
          if(update.throughId){
            onProfile({checkpoint:opponentCheckpoint,profile:opponentProfile,balance});
            while(humanObservations.length&&humanObservations[0].id<=update.throughId)humanObservations.shift();
          }
        }
        if(data.type==='opponent'){
          onEvent?.('opponent.update',{profile:data.profile,execution:data.execution,frameProfile,checkpoint:data.checkpoint,balance,observations:data.observations,
            elapsedMs:data.elapsedMs,discardedObservations});discardedObservations=0;return;
        }
        if(data.type==='event'){
          if(data.kind==='search.complete'&&pending)pending.shortlist=data.data.candidates;
          onEvent?.(data.kind,data.data);return;
        }
        if(data.type==='state'){state={...state,...data.state};changed();return;}
        if(data.type==='turn-state'){turnState={...data.state,busy:active?.type==='turn'||data.state.busy};turnChanged();return;}
        if(!pending||data.id!==pending.id)return;
        const done=pending;pending=null;clearRequest(done);
        if(data.type==='error')done.reject(Object.assign(failure(data.error.code,data.error.message),{limitKind:data.error.limitKind,stopReason:data.error.stopReason}));
        else{
          if(data.shortlistFromSearch)data.result.shortlist=done.shortlist;
          done.resolve(data.result);
        }
      };
      owner.onmessage=onMessageTiming?event=>{
        const at=performance.now(),data=event.data;
        lastTransferMs=Number.isFinite(data.sentAt)?Math.max(0,performance.timeOrigin+at-data.sentAt):null;
        try{return measure('worker.message',()=>handle(event));}
        finally{
          lastMessageMs=performance.now()-at;
          if(lastMessageMs>=8||lastTransferMs>=50)onMessageTiming({at,durationMs:lastMessageMs,deliveryDelayMs:lastTransferMs,
            type:data.type,kind:data.kind||null,requestId:data.id,queueLength:queue.length});
        }
      }:handle;
      owner.onerror=event=>{if(worker===owner)stopWorker(failure('worker-failure',event.message||'Local decision worker failed'));};
      if(pacing)owner.postMessage({type:'control',method:'setPacing',args:[pacing]});
    }
    async function initialize(){
      const next=getTrial().exportRuntime();
      if(worker&&runtime===next&&ready)return ready;
      if(runtime!==null&&runtime!==next)stopWorker();
      ensureWorker();runtime=next;
      ready=request('init',{runtime});return ready;
    }
    function settle(task,error,result){
      if(task.settled)return;task.settled=true;
      if(error){task.onFailure?.(error);task.reject(error);}
      else{task.onSuccess?.(result);task.resolve(result);}
    }
    async function drain(){
      if(running||closed||!queue.length)return;
      const task=running=queue.shift();
      try{
        if(profileReady)await profileReady;
        if(task.job?.cancelled)throw failure('cancelled','AI decision cancelled');
        if(task.type==='analyze-stroke')ensureWorker();else await initialize();
        if(task.job?.cancelled)throw failure('cancelled','AI decision cancelled');
        const result=await request(task.type,task.data());
        settle(task,null,result);
      }catch(error){settle(task,error);}
      finally{if(running===task){running=null;drain();}}
    }
    function enqueue(task){
      return new Promise((resolve,reject)=>{
        Object.assign(task,{resolve,reject});
        if(closed){settle(task,failure('cancelled','Decision client disposed'));return;}
        queue.push(task);drain();
      });
    }
    function recordHumanShot(observation){
      if(observation.controller!=='human')return;
      const sample={...observation,id:++observationId};
      humanObservations.push(sample);
      if(humanObservations.length>64){humanObservations.shift();discardedObservations++;}
      return sample;
    }
    const control=(method,...args)=>worker?.postMessage({type:'control',method,args});
    async function run(type,options={},extra={}){
      if(active)throw failure('busy','An AI decision is already running');
      const trial=getTrial(),snapshot=extra.snapshot||trial.snapshot();
      const fingerprint=trial.fingerprint?.()||JSON.stringify(trial.snapshot());
      const job={type,cancelled:false};active=job;
      if(type!=='turn'){state={...state,busy:true,phase:'search',error:null,errorClassification:null};changed();}
      try{
        const decisionState=extra.state||getState(snapshot),context=getContext();
        const result=await enqueue({type,job,data:()=>({payload:{snapshot,state:decisionState,context,options,
          humanOpponent:{checkpoint:opponentCheckpoint,observations:humanObservations,frameProfile,balance},...extra}})});
        if(job.cancelled)throw failure('cancelled','AI decision cancelled');
        let current;try{current=trial.fingerprint?.()||JSON.stringify(trial.snapshot());}catch(_){}
        if(current!==fingerprint)throw failure('stale','Position changed; AI decision is stale');
        return result;
      }catch(error){
        if(!job.cancelled){state={...state,phase:error.code==='cancelled'?'idle':'error',error:error.message,errorClassification:error.code};
          onEvent?.('decision.transport',{operation:type,classification:error.code||'worker-failure',limitKind:error.limitKind||null,stopReason:error.stopReason||null,error:error.message});}
        throw error;
      }finally{if(active===job){active=null;state={...state,busy:false};changed();}}
    }
    function cancel(){
      if(!active)return;
      const job=active,error=failure('cancelled','AI decision cancelled');job.cancelled=true;
      for(let i=queue.length-1;i>=0;i--)if(queue[i].job===job)settle(queue.splice(i,1)[0],error);
      if(running?.job===job)stopWorker(error);
      active=null;state={...state,busy:false,phase:'idle'};changed();
    }
    function createTurnManager({getPending,commit,onError,onChange=()=>{}}){
      let epoch=0;turnChanged=()=>onChange({...turnState});
      return {async run(){
        if(turnState.busy||turnState.failed)return;
        const mark=epoch;turnState={...turnState,busy:true,phase:'turn-search'};turnChanged();
        try{const result=await run('turn',{}, {pending:getPending()});
          if(mark!==epoch)return;
          turnState.lastResult={kind:result.kind,choiceId:result.choice.id,reason:result.reason};
          commit(result.choice,result.kind,result.reason,result.source);
        }catch(error){if(mark===epoch){turnState.failed=true;onError(error);}}
        finally{if(mark===epoch){turnState.busy=false;turnState.phase='idle';turnChanged();}}
      },cancel(){epoch++;if(active?.type==='turn')cancel();turnState={busy:false,failed:false,phase:'idle',lastResult:null};turnChanged();},isBusy:()=>turnState.busy,getStatus:()=>({...turnState})};
    }
    return {decide:options=>run('decide',options),createTurnManager,
      async reviewRuling(evidence){
        if(active)throw failure('busy','An AI decision is already running');
        const job={type:'review',cancelled:false};active=job;
        try{const result=await enqueue({type:'review',job,data:()=>({evidence})});
          if(job.cancelled)throw failure('cancelled','Review cancelled');return result;
        }finally{if(active===job)active=null;}
      },
      analyzeStroke(input){
        const data=structuredClone(input),observation={...data.observation,after:data.after,
          foulCode:data.result.foulCode,points:data.result.score};
        delete observation.intent;delete observation.intentSchema;
        let sample;
        return enqueue({type:'analyze-stroke',data:()=>{
          sample=recordHumanShot(observation);
          return {input:data,...(sample&&{learn:{id:sample.id,checkpoint:opponentCheckpoint,frameProfile,previous:humanObservations.slice(0,-1)}})};
        },onSuccess:result=>{if(sample)Object.assign(sample,{intent:result.intent,intentSchema:1});},
          onFailure:()=>{if(!sample)recordHumanShot(observation);}});
      },
      runSearch:(snapshot,state,options={})=>run('search',options,{snapshot,state}),
      simulate:(snapshot,state,shot,options={})=>run('trial',options,{snapshot,state,shot}),
      rememberDelivery:(...args)=>control('rememberDelivery',...args),recordOutcome:result=>control('recordOutcome',result),
      recordHumanShot,
      clearPlan:()=>control('clearPlan'),resetExperience:()=>{
        frameProfile=opponentProfile;control('resetExperience');
      },cancel,
      recordMatch({humanScore,aiScore,difficulty,aiWon}){
        const record=()=>{
          const target={easy:.35,matched:.5,challenge:.65}[difficulty];
          if(target===undefined||!opponentCheckpoint)return;
          const outcome=aiWon!==undefined?Number(aiWon):aiScore>humanScore?1:aiScore<humanScore?0:.5;
          balance=Math.max(-Math.log(2),Math.min(Math.log(2),balance+.06*(outcome-target)));
          onProfile({checkpoint:opponentCheckpoint,profile:opponentProfile,balance});
          onEvent?.('opponent.checkpoint',{checkpoint:opponentCheckpoint,profile:opponentProfile,balance,reason:'frame-result'});
        };
        return profileReady?profileReady.then(record):record();
      },
      dispose({permanent=false}={}){
        const remainClosed=closed||permanent;closed=true;
        cancel();const error=failure('cancelled','Decision client disposed');
        if(running)settle(running,error);
        for(const task of queue.splice(0))settle(task,error);
        stopWorker(error);closed=remainClosed;
      },setPacing:settings=>{pacing={...settings};control('setPacing',pacing);},
      getPerformance:()=>({workerBusy:!!running,workerQueue:queue.length,workerOperation:running?.type||'',
        workerMessageMs:lastMessageMs,workerDeliveryDelayMs:lastTransferMs,workerProgressWaitMs:lastProgress?.waitMs??null}),
      isBusy:()=>!!active,getStatus:()=>({...state,worker:!!worker,execution:'worker',profile:opponentProfile})};
  }
  return {create};
})();
module.exports=PCOLDecisionClient;
