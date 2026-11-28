const PCOLLocalAI = (() => {
  const failure=(code,message,details={})=>Object.assign(new Error(message),{code},details);
  const ballNames=['白球','红球','黄球','绿球','棕球','蓝球','粉球','黑球'];
  const describeBall=b=>b&&({id:b.i,name:ballNames[b.n],points:b.n});
  const round=value=>{
    if(typeof value==='number')return Number.isFinite(value)?Math.round(value*1000)/1000:null;
    if(Array.isArray(value))return value.map(round);
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,round(v)]));
    return value;
  };
  function create({getSearch,getTrial,getContext,onEvent,onChange=()=>{},scheduler}) {
    const scheduling=scheduler||(typeof PCOLComputeScheduler!=='undefined'?PCOLComputeScheduler:require('./compute-scheduler')).create();
    let activePlan=null,active=null,state={busy:false,phase:'idle',lastDecision:null};
    let delivery=null,failurePosition=null,failures=[];
    // A restored table changes the round and scores, but retains its geometry and legal targets.
    const positionKey=snapshot=>JSON.stringify([snapshot.sceneId||null,
      ...['ballOn','playerIndex','inHand','nominatedColour','freeBallNominee','freeBallAvailable','freeBallDeclined','respottedBlack'].map(k=>snapshot.rules?.[k]??null),
      (snapshot.balls||[]).filter(b=>b.active!==false).slice().sort((a,b)=>a.i-b.i).map(b=>[b.i,b.n,b.x,b.y,b.z,b.r])]);
    const failureEvidence=snapshot=>failurePosition===positionKey(snapshot)?structuredClone(failures):[];
    function rememberDelivery(snapshot,candidate,actualShot) {
      const position=positionKey(snapshot);
      if(position!==failurePosition){failures=[];failurePosition=position;}
      delivery=structuredClone({shot:candidate.shot,kind:candidate.kind,targetIndex:candidate.targetIndex,
        pocketIndex:candidate.pocketIndex,nominatedColour:candidate.nominatedColour,actualShot});
    }
    function recordOutcome(result) {
      const played=delivery;delivery=null;if(!played)return;
      if(!result.foulCode&&(result.score>0||played.kind!=='attack')){failures=[];return;}
      const evidence={...played,result:{score:result.score,foulCode:result.foulCode,firstHits:result.firstHits||[]},count:1};
      failures.push(evidence);if(failures.length>8)failures.shift();
      emit?.('execution.feedback',{...evidence,retained:failures.length});
    }
    const emit=onEvent?(kind,data)=>{try{onEvent(kind,round(data));}catch(_){}}:null;
    const update=patch=>{state={...state,...patch};try{onChange({...state});}catch(_){}};
    const fingerprint=()=>JSON.stringify(getTrial().snapshot());
    const compact=list=>[...list].sort((a,b)=>String(a.id).localeCompare(String(b.id))).slice(0,12).map(c=>round({id:c.id,kind:c.kind,label:c.label,targetIndex:c.targetIndex,
      target:describeBall(getContext().balls?.find(b=>b.i===c.targetIndex)),score:c.score,features:c.features,risk:c.risk,plan:c.plan,evidence:c.evidence,outcome:c.outcome,action:c.action}));
    const score=c=>Number.isFinite(c.score)?c.score:0;
    function guard(job,before) {
      if(job.cancelled)throw failure('cancelled','AI decision cancelled');
      job.schedule?.checkWatchdogs();
      const activeWait=(job.schedule?.stats().waitMs||0)-(job.waitStarted||0);
      if(job.limitKind==='wall'||Date.now()>=job.wallDeadline)throw failure('wall-limit','AI decision wall-time safety limit exceeded',{limitKind:'wall',stopReason:job.stopReason||'hard-wall'});
      if(job.timedOut||Date.now()-activeWait>=job.deadline)throw failure('timeout','AI decision deadline exceeded');
      if(fingerprint()!==before)throw failure('stale','Position changed; AI decision is stale');
    }
    function cancellable(promise,signal) {
      return new Promise((resolve,reject)=>{
        const abort=()=>reject(failure('cancelled','AI decision cancelled'));
        if(signal.aborted)return abort();signal.addEventListener('abort',abort,{once:true});
        Promise.resolve(promise).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
      });
    }
    async function decide(options={}) {
      if(active)throw failure('busy','An AI decision is already running');
      const started=Date.now(),schedule=scheduling.start({cooperativeYield:options.cooperativeYield});
      const job={controller:new AbortController(),search:getSearch(),schedule,deadline:started+90000,wallDeadline:started+600000,cancelled:false};
      active=job;update({busy:true,phase:'search',lastDecision:null,error:null,errorClassification:null});
      const timeout=(limitKind,stopReason=null)=>{if(job.timedOut)return;job.timedOut=true;job.limitKind=limitKind;job.stopReason=stopReason;job.controller.abort();job.search.cancel();schedule.cancel();};
      const clearDeadline=schedule.setDeadline(schedule.now()+90000,()=>timeout('compute'));
      const clearWatchdog=schedule.setWatchdog(60000,()=>timeout('wall','no-progress')),wallTimer=setTimeout(()=>timeout('wall','hard-wall'),600000);
      let search;
      try {
        const before=fingerprint(),context=round(getContext());
        const {plan:unusedPlan,...localOptions}=options;
        const preparation=job.search.preparePlan
          ?await cancellable(job.search.preparePlan(activePlan,{lastOutcome:context.lastOutcome}),job.controller.signal)
          :{brief:{},needsReplan:true,reason:'missing-preparation'};
        guard(job,before);
        emit?.('plan.check',{needsReplan:preparation.needsReplan,reason:preparation.reason,planCompliance:preparation.planCompliance,previousPlan:activePlan});
        const defaultPlan=preparation.brief?.defaultPlan||(preparation.brief?.defaultPrimary&&preparation.brief?.defaultFallback?{primaryIntent:preparation.brief.defaultPrimary,fallbackIntent:preparation.brief.defaultFallback}:null);
        const continued=preparation.needsReplan===false;
        const plan=continued?(preparation.continuedPlan||activePlan||defaultPlan):defaultPlan;
        const source=continued?'continued-plan':'local-plan',reason=preparation.reason||'';
        const planningElapsedMs=Date.now()-started;
        const feedback=failureEvidence(getTrial().snapshot());
        search=await cancellable(job.search.run({...localOptions,schedulerSession:schedule,fastPlan:continued,preparedRoot:preparation.preparedRoot,failureEvidence:feedback,
          budgetMs:Math.max(1,Math.min(Number(options.budgetMs)||65000,65000,job.deadline-Date.now()+schedule.stats().waitMs-500)),plan}),job.controller.signal);
        const shortlist=compact(search.candidates||[]);
        emit?.('search.complete',{status:search.status,completion:search.completion,limitKind:search.limitKind,stopReason:search.stopReason,plannedLimits:search.plannedLimits,elapsedMs:search.elapsedMs,totalElapsedMs:Date.now()-started,budgetMs:search.budgetMs,scheduling:search.scheduling,counts:search.counts,stages:search.stages||search.counts,position:search.position,activePlan:search.activePlan,searchIntent:search.searchIntent,planCompliance:search.planCompliance,categoryBest:search.categoryBest,candidates:shortlist});
        guard(job,before);
        if(['stale','cancelled','needs-ruling','wall-limit'].includes(search.status))throw failure(search.status,'AI search '+search.status,{limitKind:search.limitKind||null,stopReason:search.stopReason||null});
        if(!search.candidates?.length)throw failure('no-candidates','No legal AI candidates available');
        const candidate=search.selected||search.candidates[0];
        activePlan=search.activePlan||(plan?{...plan,actor:context.playerIndex,round:search.position?.round??context.nRounds,
          objective:search.tactical?.objective,expectedNext:candidate.expectedNext||null,lastWasDevelopment:candidate.intent?.task==='develop',
          coverageInsufficient:search.planCompliance?.coverageInsufficient===true}:null);
        const result={candidate,reason,source,shortlist,activePlan,
          search:{status:search.status,completion:search.completion,limitKind:search.limitKind,stopReason:search.stopReason,plannedLimits:search.plannedLimits,elapsedMs:search.elapsedMs,scheduling:search.scheduling,counts:search.counts,stages:search.stages,searchIntent:search.searchIntent,planCompliance:search.planCompliance,categoryBest:search.categoryBest}};
        emit?.('selection.complete',{kind:'shot',id:candidate.id,source,reason,score:candidate.score,
          elapsedMs:planningElapsedMs,totalElapsedMs:Date.now()-started});
        update({phase:'ready',lastDecision:{candidateId:result.candidate.id,source:result.source,reason:result.reason}});return result;
      }catch(error){
        if(job.timedOut&&!job.cancelled)error=failure(job.limitKind==='wall'?'wall-limit':'timeout',job.limitKind==='wall'?'AI decision wall-time safety limit exceeded':'AI decision deadline exceeded',{limitKind:job.limitKind,stopReason:job.stopReason});
        if(!search)emit?.('search.complete',{status:error.code||'error',completion:'failed',limitKind:error.limitKind||job.limitKind||null,stopReason:error.stopReason||job.stopReason||null,elapsedMs:Date.now()-started,scheduling:{...schedule.stats(),stallLimitMs:60000,wallLimitMs:600000},candidates:[],error:error.message});
        update({phase:error.code==='cancelled'?'idle':'error',error:error.message,errorClassification:error.code||'search-failure'});
        emit?.('decision.failure',{classification:error.code||'search-failure',limitKind:error.limitKind||job.limitKind||search?.limitKind||null,stopReason:error.stopReason||job.stopReason||search?.stopReason||null,error:error.message});throw error;
      }finally{clearDeadline();clearWatchdog();clearTimeout(wallTimer);schedule.close();active=null;update({busy:false});}
    }
    async function chooseTurn({kind,choices,timeoutMs=90000,wallTimeoutMs=600000,schedulerSession}) {
      if(active)throw failure('busy','An AI decision is already running');
      if(!Array.isArray(choices)||!choices.length)throw failure('no-candidates','No legal turn choices available');
      const started=Date.now(),job={controller:new AbortController(),schedule:schedulerSession,waitStarted:schedulerSession?.stats().waitMs||0,
        deadline:started+Math.max(1,Math.min(90000,Number(timeoutMs)||90000)),wallDeadline:started+Math.max(1,Math.min(600000,Number(wallTimeoutMs)||600000)),cancelled:false};
      activePlan=null;active=job;update({busy:true,phase:'selection',error:null,errorClassification:null,lastDecision:null});
      try {
        const before=fingerprint();
        const choice=[...choices].sort((a,b)=>score(b)-score(a))[0];
        await Promise.resolve();
        guard(job,before);
        const source='local',reason='Local search selected the highest-scoring legal option.';
        emit?.('selection.complete',{kind,id:choice.id,source,reason,score:choice.score,localBestId:choice.id,
          changedLocalChoice:false,elapsedMs:Date.now()-started,candidateIds:choices.map(c=>c.id)});
        update({phase:'ready',lastDecision:{choiceId:choice.id,source,reason}});
        return {choice,reason,source};
      }catch(error){
        update({phase:error.code==='cancelled'?'idle':'error',error:error.message,errorClassification:error.code||'turn-failure'});
        emit?.('decision.failure',{kind,classification:error.code||'turn-failure',limitKind:error.limitKind||null,stopReason:error.stopReason||null,error:error.message});throw error;
      }finally{active=null;update({busy:false});}
    }
    return {decide,chooseTurn,rememberDelivery,recordOutcome,failureEvidence,
      resetExperience:()=>{delivery=null;failurePosition=null;failures=[];},
      clearPlan:()=>{activePlan=null;},getPlan:()=>activePlan&&JSON.parse(JSON.stringify(activePlan)),setPlan:plan=>{activePlan=plan&&JSON.parse(JSON.stringify(plan));},cancel:()=>{
      if(!active)return;active.cancelled=true;active.controller.abort();active.search?.cancel();active.schedule?.cancel();
    },getStatus:()=>({...state,lastDecision:state.lastDecision&&{...state.lastDecision}})};
  }
  return {create};
})();
module.exports=PCOLLocalAI;
