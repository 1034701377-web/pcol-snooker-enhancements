/* Local search shares one work budget; a stalled search fails independently. */
const PCOLSearch=(()=>{
  const limit=(v,d,a,b)=>Number.isFinite(v)?Math.max(a,Math.min(b,v)):d;
  const key=s=>[s.nominatedColour||0,Math.atan2(s.shot.direction.z,s.shot.direction.x),s.shot.power,s.shot.vertical||0,s.shot.side||0,s.shot.elevation||0].map(x=>Math.round(x*100000)).join(':');
  function create({getTrial,getState,geometry,policy,skill,continuation,development,brain,scheduler}) {
    const scheduling=scheduler||(typeof PCOLComputeScheduler!=='undefined'?PCOLComputeScheduler:require('./compute-scheduler')).create();
    let active=null,lastResult=null;
    const stop=(reason,stopReason=null)=>{if(active&&!active.reason){active.reason=reason;active.stopReason=stopReason;active.schedule.cancel();if(active.inFlight)active.trial.cancel();}};
    function preparePlan(previous,context={}) {
      const snapshot=getTrial().snapshot(),state=getState(snapshot),brief=brain.analyze(state,geometry),actor=state.rules.playerIndex;
      const planCompliance=brain.compliance(state,previous?.expectedNext,geometry),last=context.lastOutcome;
      let reason=!previous?'new-visit':previous.actor!==actor?'actor-changed':
        !last||last.actor!==actor||!(last.score>0)||last.foulCode?'turn-changed':
        previous.objective!=='need-snookers'&&brief.task==='need-snookers'?'need-snookers':
        previous.lastWasDevelopment?'after-development':
        previous.coverageInsufficient&&(!planCompliance.met||!previous.expectedNext?.intent)?'coverage-insufficient':
        !planCompliance.met?'position-lost':!previous.expectedNext?.intent?'transition-not-covered':null;
      const continuedPlan=reason?null:{...previous,...brain.normalizePlan({primaryIntent:previous.expectedNext.intent,
        fallbackIntent:previous.fallbackIntent,reason:previous.reason},brief)};
      if(continuedPlan?.primaryIntent.task==='develop')reason='prepare-development';
      return {brief,preparedRoot:{fingerprint:JSON.stringify(snapshot),brief,style:state.style},needsReplan:!!reason,reason,planCompliance,continuedPlan};
    }
    async function run(options={}) {
      if(active)throw new Error('A candidate search is already running');
      const started=performance.now(),trial=options.trial||getTrial();
      if(trial.getStatus?.().busy)throw new Error('Wait for the current trial before searching');
      const before=options.snapshot||trial.snapshot(),fingerprint=JSON.stringify(before);
      const liveFingerprint=trial.fingerprint?.(),checkedRoots=new WeakSet();
      const state={...(options.state||getState(before))};state.rules={...state.rules};
      state.rootPlayerIndex=state.rules.playerIndex??0;state.style='unified';
      if(options.skill)state.skill=options.skill;
      const rules=state.rules,reviewReasons=[];
      if(!rules.ballOn||rules.ballOn===65535)reviewReasons.push('Search requires standard snooker rules');
      if(rules.freeBallReview||(rules.freeBallAvailable&&rules.freeBallNominee==null&&!rules.freeBallDeclined))reviewReasons.push('Resolve the free-ball choice first');
      if(state.touching?.requiresColourDeclaration&&rules.nominationSource!=='manual')reviewReasons.push('Declare the touching colour first');
      if(reviewReasons.length)return {status:'needs-ruling',reviewReasons,candidates:[],elapsedMs:performance.now()-started};
      const budgetMs=limit(options.budgetMs,45000,100,90000);
      const maxCandidates=Math.floor(limit(options.maxCandidates,96,1,288)),maxResults=Math.floor(limit(options.maxResults,4,1,4));
      const samples=Math.floor(limit(options.riskSamples,2,0,6)),branchCap=Math.floor(limit(options.continuationTrials,6,0,12));
      const riskCap=samples*8;
      const schedule=options.schedulerSession||scheduling.start({cooperativeYield:options.cooperativeYield});
      const initialScheduling=schedule.stats(),workStarted=schedule.now()-(performance.now()-started),deadline=workStarted+budgetMs;
      const job=active={trial,schedule,inFlight:false,reason:null,phase:'routes'};
      // Total cooperative rest is unbounded here. The decision owns the hard
      // wall limit; this guard detects a lack of progress, not slow pacing.
      const stallLimitMs=60000;
      const clearDeadline=schedule.setDeadline(deadline,()=>stop('budget-exhausted'));
      const clearWatchdog=schedule.setWatchdog(stallLimitMs,()=>stop('wall-limit','no-progress'));
      const cooperate=()=>job.reason?false:schedule.checkpoint();
      const accepted=[],cache=new Map(),outcomes=new Map(),evaluations=new Map(),sampled=new Map(),durations=[],stages=[];
      const plannedSamples=new Set(),missedLines=new Map();
      const counts={generated:0,tried:0,completed:0,incomplete:0,rejected:0,reused:0,recovery:0,refined:0,development:0,riskTrials:0,riskPlanned:0,riskCompleted:0,boundaryTrials:0,branchTrials:0,branchCompleted:0,branchRootsPlanned:0,branchRootsTried:0,branchRootsCompleted:0,trialLimits:{},reasons:{ruling:0,foul:0,miss:0}};
      const current=()=>{try{return liveFingerprint!==undefined?trial.fingerprint()===liveFingerprint:JSON.stringify(trial.snapshot())===fingerprint;}catch(_){return false;}};
      const available=(reserve=0)=>!job.reason&&deadline-schedule.now()>reserve;
      const prepared=options.preparedRoot;
      const brief=brain&&(prepared&&!options.state&&prepared.fingerprint===fingerprint?prepared.brief:brain.analyze(state,geometry)),plan=brain?brain.normalizePlan(options.plan||{},brief):null;
      const searchIntent={primaryIntent:plan?.primaryIntent,fallbackIntent:plan?.fallbackIntent,used:'unified',fallbackTriggered:false,reason:'compare-independent-opportunities'};
      const intentFor=seed=>{
        if(!plan)return null;
        const edge=brief.transitionGraph?.find(e=>e.fromId===seed.targetIndex);
        return {task:seed.development?'develop':seed.kind==='attack'?'position':seed.kind==='escape'?'escape':brief.task==='need-snookers'?'need-snookers':'contain',
          targetId:seed.targetIndex,nextBallId:edge?.toId??null,sectorId:edge?.sectorId??null,preserveIds:(brief.preserveIds||[]).filter(i=>i!==seed.targetIndex)};
      };
      const intentWorks=c=>c.intentMet&&
        (!skill||!samples||(sampled.get(c.id)?.length||0)>=samples)&&
        !(sampled.get(c.id)||[]).some(row=>!row.evidence.legal||row.evidence.planCompliance?.intentMet===false);
      const policySession=policy?.createSession?.(geometry);
      const evaluatePolicy=policySession?((candidate,r)=>policySession.evaluate(state,candidate,r)):policy?.createEvaluator?.(state,geometry);
      const evaluate=(candidate,r,expectedNext=false)=>{
        const e=evaluatePolicy?evaluatePolicy(candidate,r):policy?policy.evaluate(state,candidate,r,geometry):geometry.evaluate(state,candidate,r);
        const assessment=brain&&candidate.intent?brain.assess(state,candidate,r,candidate.intent,geometry,brief,{expectedNext}):null;
        return {...e,score:e.score,features:{...e.features,...assessment?.features},assessment};
      };
      function evidence(r,e) {
        const v=r.adjudication,actor=state.rules.playerIndex??0;
        return {actor,nextActor:e.features?.nextPlayerIndex??r.nextContext?.playerIndex??r.nextSnapshot?.rules?.playerIndex??(v.continueBreak?actor:1-actor),
          legal:!v.foulCode,potted:r.potted||[],foulCode:v.foulCode||0,penalty:v.foulCode?Math.max(0,-(v.score||0)):0,
          points:v.score||0,components:{netPoints:e.netPoints??e.features?.netPoints??null,immediateCost:e.immediateCost??e.features?.immediateCost??null,
            futureValue:e.futureValue??e.features?.futureValue??null,terminalValue:e.terminalValue??e.features?.terminalValue??null},
          opponentSnookered:e.features?.opponentSnookered??null,selfSnookered:e.features?.selfSnookered??null,
          safeMiss:!!e.features?.safeMiss,costlyMiss:!!e.features?.costlyMiss,protectedReturn:!!e.features?.protectedReturn,
          scoreBeforeBranches:e.score,branchDelta:0,scoreAfterBranches:e.score,continuation:{status:'unassessed',trials:0}};
      }
      const context=policy?.analyze(state);
      const aggregate=values=>policy?.aggregate?policy.aggregate(state,values):{score:values.reduce((a,b)=>a+b,0)/values.length,mean:values.reduce((a,b)=>a+b,0)/values.length,downside:0,riskPreference:0};
      const descriptor=c=>skill?.describe(state,c,options.skill||state.skill||'strong');
      const powerWindow=c=>Math.sqrt(3)*(c.skill||descriptor(c))?.powerSigma||0;
      const bufferedPower=(c,reachedPower,observedShortfall=0)=>{
        let power=reachedPower;
        for(let i=0;i<4;i++)power=reachedPower+Math.max(observedShortfall,powerWindow({...c,skill:null,shot:{...c.shot,power}}));
        return Math.min(.85,power+1e-5);
      };
      const sameDirection=(a,b)=>a&&b&&Math.abs(Math.atan2(a.x*b.z-a.z*b.x,a.x*b.x+a.z*b.z))<=.006;
      // The caller supplies only failures from this exact restored layout. Match the
      // stroke as well, so a failure cannot contaminate another ball, pocket or spin.
      const failuresFor=c=>(options.failureEvidence||[]).filter(f=>f.targetIndex===c.targetIndex&&
        (f.nominatedColour||0)===(c.nominatedColour||0)&&
        (c.kind!=='attack'||f.pocketIndex===c.pocketIndex)&&f.shot&&sameDirection(f.shot.direction,c.shot.direction)&&
        Math.abs((f.shot.vertical||0)-(c.shot.vertical||0))<=.08&&
        Math.abs(f.shot.power-c.shot.power)<=Math.max(.025,powerWindow(c))&&
        ((f.result?.firstHits?.length===0)||(c.kind==='attack'&&!(f.result?.score>0))));
      async function simulate(shot,nomination,parent=null) {
        if(!available())return null;
        if(!await cooperate()||!available())return null;
        if(!current()){job.reason='stale';return null;}
        job.inFlight=true;const t=performance.now();
        try {
          const opts={nominatedColour:nomination,maxWallMs:Math.min(5000,Math.max(1,deadline-schedule.now())),trace:brain?'cue':false};
          const pending=parent?trial.simulateFrom(parent,shot,opts):trial.simulate(shot,opts);
          const r=await schedule.wait(pending);
          if(r.limitKind)counts.trialLimits[r.limitKind]=(counts.trialLimits[r.limitKind]||0)+1;
          if(r.limitKind==='wall'){stop('wall-limit','trial-wall');return null;}
          if(r.stale||r.snapshot&&!checkedRoots.has(r.snapshot)&&JSON.stringify(r.snapshot)!==fingerprint){job.reason='stale';return null;}
          if(r.snapshot)checkedRoots.add(r.snapshot);
          return r;
        }catch(error){if(!current())job.reason='stale';if(job.reason)return null;throw error;}
        finally{durations.push(performance.now()-t);job.inFlight=false;}
      }
      async function stage(name,work) {
        job.phase=name;const t=performance.now(),n=durations.length,r=counts.rejected;
        await work();await cooperate();stages.push({name,elapsedMs:Math.round(performance.now()-t),trials:durations.length-n,rejected:counts.rejected-r});
      }
      async function explore(seeds,cap,reserve=0,stopAfterLegal=false) {
        counts.generated+=seeds.length;let used=0;
        for(const input of seeds) {
          const seedIntent=input.intent||intentFor(input);
          const seed=seedIntent?{...input,intent:seedIntent,intentSource:job.phase}:input;
          if(!available(reserve)||used>=cap||counts.tried>=maxCandidates)break;
          const k=key(seed);let r=cache.get(k);
          if(r){counts.reused++;if(accepted.some(c=>key(c)===k))continue;}
          else {used++;counts.tried++;r=await simulate(seed.shot,seed.nominatedColour);if(!r)break;}
          if(r.status!=='complete'){counts.incomplete++;continue;}
          counts.completed++;cache.set(k,r);
          if(!r.adjudication||!r.nextBalls){counts.rejected++;counts.reasons.ruling++;continue;}
          // Fouls never enter the legal pool or continuation tree. Retain
          // settled attempts separately in case a snooker defeats every line.
          if(r.adjudication.foulCode){
            counts.rejected++;counts.reasons.foul++;
            if(!accepted.length&&!missedLines.has(k)&&geometry.approach&&Array.isArray(r.nextBalls)&&
                Number.isFinite(r.adjudication.score)&&r.adjudication.score<0&&Array.isArray(r.stroke)&&
                r.stroke.length===8&&r.stroke.every(Number.isFinite)&&!r.reviewReasons?.length){
              const path=geometry.approach(state,seed,r);
              if(path&&Number.isFinite(path.miss))missedLines.set(k,{seed,r,path});
            }
            continue;
          }
          if(seed.kind==='attack'&&!r.potted?.some(i=>i===seed.targetIndex||i===seed.potTargetIndex))counts.reasons.miss++;
          const e=evaluate(seed,r),cue=r.nextBalls.find(b=>b.n===0),v=r.adjudication;
          let effect=e.features?.effect||policy?.classify?.(state,seed,r,geometry)||(v.score>0?'attack':'contain');
          if(e.assessment?.features.problemHandled)effect='development';
          else if(v.score>0&&e.assessment?.features.cueSectorReached&&e.assessment?.features.nextRouteAvailable)
            effect=e.assessment.features.arrivalAligned?'position':'attack';
          const c={...seed,id:'shot-'+accepted.length,effect,expectedNext:e.assessment?.expectedNext,
            intentMet:e.assessment?.met??false,score:e.score,nominalScore:e.score,features:e.features,evidence:{nominal:{...evidence(r,e),planCompliance:e.assessment?.features},samples:[]},
            skill:descriptor(seed),stroke:r.stroke,actual:r.compiled?.actual,
            outcome:{score:v.score,foulCode:v.foulCode,potted:r.potted,firstHits:r.firstHits,nextBallOn:v.nextBallOn,
              continueBreak:v.continueBreak,nominatedColour:rules.ballOn===252?v.ballOnUsed:rules.nominatedColour,
              cue:cue&&{x:cue.x,y:cue.y,z:cue.z},simulatedSeconds:r.simulatedSeconds}};
          c.evidence.nominal.delivery={firstContactMade:r.firstHits?.includes(seed.targetIndex)??false,
            targetPotted:!!r.potted?.some(i=>i===seed.targetIndex||i===seed.potTargetIndex)};
          if(c.executionRepair)c.executionRepair={...c.executionRepair,lowErrorPower:Math.max(0,c.shot.power-powerWindow(c)),
            goalVerified:c.kind==='attack'?c.evidence.nominal.delivery.targetPotted:c.evidence.nominal.delivery.firstContactMade};
          accepted.push(c);outcomes.set(c.id,r);evaluations.set(c.id,e);
          if(stopAfterLegal)break;
        }
      }
      function rankedAttempts(){
        const cost=({r,path,seed})=>{
          // Prefer a good-faith near hit to an arbitrary low-penalty foul.
          const code=r.adjudication.foulCode;
          const repeated=(options.failureEvidence||[]).filter(f=>f.shot&&f.targetIndex===seed.targetIndex&&
            sameDirection(f.shot.direction,seed.shot.direction)&&Math.abs(f.shot.power-seed.shot.power)<.04).length;
          return path.miss + .04*Math.max(4,-r.adjudication.score) + .08*repeated +
            (code&(8|16|32|128|256)?1:0) + ((code&2) ? .045 : 0);
        };
        return [...missedLines.values()].sort((a,b)=>cost(a)-cost(b));
      }
      function corrections(){
        const result=[];
        for(const {seed,path} of rankedAttempts().slice(0,6)){
          const {direction}=seed.shot;
          if(!path.correction||Math.abs(path.correction)>.17||path.travelled<.1)continue;
          for(const fraction of [1,.65,1.3]){
            const a=Math.atan2(direction.z,direction.x)+fraction*path.correction;
            result.push({kind:'escape',targetIndex:seed.targetIndex,nominatedColour:seed.nominatedColour,
              label:'解球偏差修正',shot:{...seed.shot,direction:{x:Math.cos(a),z:Math.sin(a)}}});
          }
        }
        return result;
      }
      function bestAttempt(){
        const {seed,r,path}=rankedAttempts()[0],v=r.adjudication;
        const cue=r.nextBalls.find(b=>b.n===0),score=v.score;
        // The execution layer still applies exactly one independent skill
        // sample. Never turn a failed trial into a legal result on paper.
        return {id:'escape-attempt',kind:'escape',effect:'escape',label:'尽力解球',forcedEscape:true,
          shot:seed.shot,targetIndex:seed.targetIndex,nominatedColour:seed.nominatedColour,
          stroke:r.stroke,actual:r.compiled?.actual,skill:descriptor(seed),intentMet:false,
          score,nominalScore:score,features:{attempt:true,closestApproach:path.miss,rails:path.rails},
          risk:{samples:0,coverage:'unassessed'},evidence:{nominal:evidence(r,{score}),samples:[]},
          outcome:{score,foulCode:v.foulCode,potted:r.potted,firstHits:r.firstHits,nextBallOn:v.nextBallOn,
            continueBreak:false,nominatedColour:rules.ballOn===252?v.ballOnUsed:rules.nominatedColour,
            cue:cue&&{x:cue.x,y:cue.y,z:cue.z},simulatedSeconds:r.simulatedSeconds}};
      }
      const routeKey=c=>geometry.routeKey?geometry.routeKey(c):[c.kind,c.targetIndex,c.pocketIndex,c.nominatedColour].join(':');
      function shortlist(count,fresh=false) {
        // This is a proposal queue, not a ranking of sampled and nominal values.
        const sorted=accepted.filter(c=>!fresh||(sampled.get(c.id)?.length||0)<samples).sort((a,b)=>b.nominalScore-a.nominalScore);
        const preferred=new Map();
        for(const c of sorted)if(c.executionRepair?.goalVerified&&!preferred.has(routeKey(c)))preferred.set(routeKey(c),c);
        const proposed=[...new Set(sorted.map(c=>preferred.get(routeKey(c))||c))];
        const chosen=[],routes=new Set(),targets=new Set();
        const add=(c,differentLeave=false)=>{if(c&&chosen.length<count&&!chosen.includes(c)&&(differentLeave||!routes.has(routeKey(c)))){
          chosen.push(c);routes.add(routeKey(c));targets.add(c.targetIndex);}};
        add(proposed[0]);add(proposed.find(c=>c.outcome.score>0));
        // A different pace on the same pot lane can hand over a very
        // different table. Reserve paired trials for contrasting leaves,
        // never score a shot for the way its seed was generated.
        const longReturn=c=>c.features?.longReturn&&!c.features.costlyMiss;
        const runningPot=c=>c.kind==='attack'&&c.outcome.score>0&&c.features?.twoWayPotential&&c.features.cueBaulk>=.58;
        if(count>=4)add(proposed.find(c=>c.features?.opponentSnookered&&c.features.hasDirectHit===false));
        add(proposed.find(c=>['snooker','contain'].includes(c.effect)));
        if(count>=4||fresh){
          if(!chosen.some(longReturn))add(sorted.find(longReturn),true);
          if(!chosen.some(runningPot))add(sorted.find(runningPot),true);
          // When a pack-edge return is the best defence, also test a
          // different edge or pace. A scratch on one line must not rule
          // out every leave on the same red.
          const other=sorted.filter(c=>longReturn(c)&&!chosen.includes(c));
          if(chosen.some(longReturn)&&!chosen.some(c=>c.outcome.score>0))
            add(other.find(c=>!targets.has(c.targetIndex))||other[0],true);
        }
        for(const c of proposed)if(!targets.has(c.targetIndex))add(c);
        for(const c of proposed)add(c);
        // Once independent routes are covered, a refinement can challenge its parent.
        for(const c of sorted)if(chosen.length<count&&!chosen.includes(c))chosen.push(c);
        return chosen;
      }
      function updateRisk(c,indices=null) {
        const rows=(sampled.get(c.id)||[]).filter(row=>!indices||indices.includes(row.evidence.sampleIndex)),values=rows.map(r=>r.value),n=values.length;
        if(!n)return;
        const combined=aggregate(values),{mean,downside,riskPreference}=combined;
        const safeMisses=rows.filter(r=>r.features?.safeMiss===true).length;
        const costlyMisses=rows.filter(r=>r.features?.costlyMiss===true).length;
        const hasFoul=rows.some(r=>r.result.adjudication.foulCode);
        const pots=rows.filter(row=>row.result.adjudication.score>0).length;
        const twoWay=pots>0&&!hasFoul&&costlyMisses===0&&safeMisses>0&&safeMisses+pots===n;
        const effectiveDownside=downside,twoWayBonus=0;
        c.score=combined.score;
        c.features={...c.features,twoWay,safeMissRate:safeMisses/n,costlyMissRate:costlyMisses/n,twoWayBonus};
        c.evidence.samples=(sampled.get(c.id)||[]).map(r=>r.evidence);
        c.evidence[indices?'comparisonExecution':'execution']={score:c.score,sampleCount:n,sampleIndices:rows.map(row=>row.evidence.sampleIndex),availableSamples:sampled.get(c.id).length,coverage:n>=samples?'complete':'partial',sampleDesign:'common stratified three-axis pairs; additional pairs change error direction'};
        c.evidence.aggregation={source:'execution-samples',mean,downside,effectiveDownside,twoWayBonus,riskPreference,finalScore:c.score};
        c.risk={...c.risk,samples:n,incomplete:sampled.get(c.id).incomplete||0,legalRate:rows.filter(r=>!r.result.adjudication.foulCode).length/n,
          potRate:pots/n,foulRate:rows.filter(r=>r.result.adjudication.foulCode).length/n,
          safeMissRate:safeMisses/n,costlyMissRate:costlyMisses/n,twoWay,
          meanScore:mean,downside,confidence:'limited',interpretation:'execution samples, not calibrated probabilities'};
      }
      async function risk(finalists,reserve,targetSamples=samples) {
        if(!skill||!samples)return;
        for(const c of finalists)for(let n=0;n<targetSamples;n++)plannedSamples.add(c.id+':'+n);
        counts.riskPlanned=plannedSamples.size;
        for(let n=0;n<targetSamples&&available(reserve);n++) {
          const values=skill.coordinates?skill.coordinates(n):(n%2?[.75,.75,.25]:[.25,.25,.75]);
          for(const c of finalists){if(!available(reserve)||counts.riskTrials>=riskCap)break;if(sampled.get(c.id)?.some(row=>row.evidence.sampleIndex===n))continue;let i=0;counts.riskTrials++;
            const r=await simulate(skill.perturb(c.shot,c.skill,()=>values[i++%3]),c.nominatedColour);
            const rows=sampled.get(c.id)||[];sampled.set(c.id,rows);
            if(r?.status!=='complete'||!r.adjudication||!r.nextBalls){rows.incomplete=(rows.incomplete||0)+1;continue;}
            counts.riskCompleted++;
            const e=evaluate(c,r,false);rows.push({result:r,evaluated:e,value:e.score,features:e.features,evidence:{sampleIndex:n,powerUniformCoordinate:values[1],...evidence(r,e),
              delivery:{firstContactMade:r.firstHits?.includes(c.targetIndex)??false,targetPotted:!!r.potted?.some(i=>i===c.targetIndex||i===c.potTargetIndex)},planCompliance:e.assessment?.features}});
            if(values[1]<.5&&(!r.firstHits?.includes(c.targetIndex)||c.kind==='attack'&&!r.potted?.some(i=>i===c.targetIndex||i===c.potTargetIndex)))c.executionConcern={source:'sampled-low-power-failure'};
            updateRisk(c);
          }
        }
      }
      async function continuations(finalists,commonIndices) {
        if(!continuation||typeof trial.simulateFrom!=='function'||!branchCap)return;
        // Preserve the old total ceiling (four finalists times branchCap), shared by the entire verified pool.
        const commonSamples=commonIndices.length,continuationSession=continuation.createSession?.({policySession})||continuation;
        let remaining=4*branchCap;
        const branchCache=new Map();
        const trialBranch=async(parent,seed)=>{let hits=branchCache.get(parent);if(!hits){hits=new Map();branchCache.set(parent,hits);}const k=key(seed);if(hits.has(k))return hits.get(k);if(remaining<=0)return null;counts.branchTrials++;remaining--;const r=await simulate(seed.shot,seed.nominatedColour,parent);if(r?.status==='complete')counts.branchCompleted++;hits.set(k,r);return r;};
        const assessed=finalists.slice().sort((a,b)=>b.score-a.score).slice(0,4);
        for(const c of finalists)if(!assessed.includes(c)){
          c.horizon='unknown';c.evidence.continuation={score:null,coverage:'unknown',depth:0,samples:0};
        }
        const roots=assessed.reduce((n,c)=>n+(commonSamples||1),0);
        counts.branchRootsPlanned+=roots;
        const capPerRoot=Math.min(branchCap,Math.floor(remaining/Math.max(1,roots)));
        for(const c of assessed) {
          c.shallowScore=c.score;
          const rows=sampled.get(c.id),branches=commonSamples?rows.filter(row=>commonIndices.includes(row.evidence.sampleIndex)):[{result:outcomes.get(c.id),evaluated:evaluations.get(c.id),value:c.score,evidence:c.evidence.nominal}];
          for(let i=0;i<branches.length&&remaining>0&&available();i++) {
            const row=branches[i];
            counts.branchRootsTried++;
            const planned=await continuationSession.evaluate({state,candidate:c,result:row.result,policySession,preparedEvaluation:row.evaluated,maxTrials:Math.min(capPerRoot,remaining),canContinue:()=>available(),
              simulateFrom:trialBranch});
            if(planned.summary.coverage==='covered')counts.branchRootsCompleted++;
            Object.assign(row.evidence,{branchDelta:planned.scoreDelta,scoreAfterBranches:row.value+planned.scoreDelta,continuation:planned.summary});
            if(i===0)c.plan={...planned.summary,source:commonSamples?'execution-sample':'nominal',sampleIndex:commonSamples?row.evidence.sampleIndex:null};
          }
          const depth=branches[0]?.evidence.continuation.depth;
          const covered=branches.every(row=>row.evidence.continuation.coverage==='covered'&&row.evidence.continuation.depth===depth);
          c.horizon=covered?'covered':'unknown';
          if(covered){
            c.continuationScore=aggregate(branches.map(row=>row.evidence.scoreAfterBranches)).score;
          }
          c.evidence.continuation={score:c.continuationScore??null,coverage:covered?'complete':branches.some(row=>row.evidence.continuation.trials>0)?'partial':'unknown',depth,samples:branches.length};
          c.evidence.comparison={...c.evidence.comparison,horizon:c.horizon};
        }
        // With one child per error endpoint, selectively extend two leading independent routes.
        // Reuse their first layer and deepen every sample, including misses; no best-sample cherry-picking.
        if(capPerRoot===1&&remaining>0){
          const ordered=finalists.filter(c=>c.horizon==='covered').sort((a,b)=>b.continuationScore-a.continuationScore),seen=new Set();let probed=0;
          for(const c of ordered){
            if(probed>=2||remaining<(commonSamples||1)||!available())break;
            if(c.horizon!=='covered'||seen.has(routeKey(c)))continue;seen.add(routeKey(c));probed++;
            const rows=sampled.get(c.id),branches=commonSamples?rows.filter(row=>commonIndices.includes(row.evidence.sampleIndex)):[{result:outcomes.get(c.id),evaluated:evaluations.get(c.id),value:c.score,evidence:c.evidence.nominal}];
            const probes=[];counts.branchRootsPlanned+=branches.length;
            for(const row of branches){counts.branchRootsTried++;const p=await continuationSession.evaluate({state,candidate:c,result:row.result,policySession,preparedEvaluation:row.evaluated,maxTrials:2,depth:2,breadth:1,canContinue:()=>available(),simulateFrom:trialBranch});
              if(p.summary.coverage==='covered')counts.branchRootsCompleted++;
              probes.push({...p,score:row.value+p.scoreDelta});}
            c.evidence.secondLayer=probes.map(p=>({score:p.score,summary:p.summary}));
            c.evidence.secondLayerComparison={basis:'diagnostic-only',reason:'second layer is not shared by the comparison pool'};
          }
        }
      }
      async function softControls(reserveMs) {
        for(const seed of geometry.softContacts?.(state)||[]) {
          let low=0,high=.28,reached=false;
          // Native contact, not a distance-to-power guess, brackets the least force that reaches this ball.
          for(let i=0;i<3&&available(reserveMs)&&counts.tried<maxCandidates;i++) {
            const candidate={...seed,shot:{...seed.shot,power:(low+high)/2}};
            await explore([candidate],1,reserveMs);
            const r=cache.get(key(candidate));
            if(r?.firstHits?.includes(seed.targetIndex)){high=candidate.shot.power;reached=true;}
            else low=candidate.shot.power;
          }
          if(reached&&skill&&available(reserveMs)&&counts.tried<maxCandidates){
            const power=bufferedPower(seed,high),candidate={...seed,shot:{...seed.shot,power},
              executionRepair:{source:'native-contact-bracket',failedPower:low,reachedPower:high,
                lowErrorPower:power-powerWindow({...seed,shot:{...seed.shot,power}})}};
            await explore([candidate],1,reserveMs);
          }
        }
      }
      async function boundaryProbe(c,reserveMs) {
        const window=powerWindow(c);if(!window||!available(reserveMs)||counts.tried>=maxCandidates)return;
        const candidate={...c,shot:{...c.shot,power:Math.max(0,c.shot.power-window)}},k=key(candidate);
        let r=cache.get(k);
        if(r)counts.reused++;
        else {counts.tried++;counts.generated++;counts.boundaryTrials++;r=await simulate(candidate.shot,c.nominatedColour);if(r?.status==='complete')cache.set(k,r);}
        const settled=r?.status==='complete'&&r.adjudication&&r.nextBalls;
        if(settled)counts.completed++;else counts.incomplete++;
        const goal=settled&&!r.adjudication.foulCode&&(c.kind==='attack'?r.potted?.some(i=>i===c.targetIndex||i===c.potTargetIndex):r.firstHits?.includes(c.targetIndex));
        c.evidence.robustness={basis:'isolated-power-support-boundary',status:settled?'complete':'incomplete',
          testedPower:candidate.shot.power,goalVerified:!!goal,score:r?.adjudication?.score,foulCode:r?.adjudication?.foulCode,
          firstHits:r?.firstHits,potted:r?.potted,interpretation:'boundary diagnostic, excluded from execution mean'};
        if(settled&&!goal&&c.evidence.nominal.delivery[c.kind==='attack'?'targetPotted':'firstContactMade'])
          c.executionBoundary={source:'native-power-boundary',failedPower:candidate.shot.power,reachedPower:c.shot.power,
            repairPower:bufferedPower(c,c.shot.power)};
      }
      try {
        const useFixedReserve=budgetMs>=4000&&(skill&&samples>0||continuation);
        const finalReserveMs=useFixedReserve?Math.min(9000,budgetMs*.20):0;
        const coverageReserveMs=useFixedReserve?Math.min(15000,budgetMs*.32):0;
        const fallbackReserveMs=useFixedReserve?Math.min(24000,budgetMs*.46):0;
        const reserve=(phase='default')=>{
          const dynamic=Math.min(12000,Math.max(0,deadline-schedule.now())*.3);
          if(!useFixedReserve)return dynamic;
          if(phase==='primary')return Math.max(fallbackReserveMs,dynamic);
          if(phase==='fallback')return Math.max(coverageReserveMs,dynamic*.8);
          return finalReserveMs;
        };
        const baseSeeds=geometry.generate(state);
        const intentSeeds=intent=>{
          const developed=intent.task==='develop'&&development?development.generate(state,geometry):[];
          const directed=brain.directed(state,developed.length?developed:baseSeeds,intent,geometry,brief);
          return directed.concat(developed,baseSeeds.filter(c=>c.targetIndex===intent.targetId));
        };
        // Cover real opportunities before spending on a visit plan's refinements.
        await stage('coverage',()=>explore(baseSeeds,Math.min(36,maxCandidates),reserve('primary')));
        if(!accepted.length&&geometry.escapeSeeds&&available()&&counts.tried<maxCandidates){
          // Try real cushion angles and narrow exits before investing in
          // position or break-building. Corrections use pre-contact error.
          const lines=geometry.escapeSeeds(state);
          counts.recovery+=lines.length;
          await stage('escape-lines',()=>explore(lines.slice(0,8),8,0,true));
          if(!accepted.length&&available())await stage('escape-correction',()=>explore(corrections(),10,0,true));
          if(!accepted.length&&available())await stage('escape-variants',()=>explore(lines.slice(8),20,0,true));
          if(!accepted.length&&available())await stage('escape-fine',()=>explore(corrections(),10,0,true));
        }
        const pace=geometry.returnPace?.(state,accepted)||[];
        if(plan&&available(reserve('fallback'))){
          const intents=[plan.primaryIntent,plan.fallbackIntent];
          for(const c of shortlist(3))if(c.intent&&!intents.some(i=>i.task===c.intent.task&&i.targetId===c.intent.targetId))intents.push(c.intent);
          const groups=intents.map(intent=>intentSeeds(intent).map(c=>({...c,intent:{...intent,targetId:c.targetIndex}})));
          const directed=[];
          for(let i=0;i<Math.max(0,...groups.map(g=>g.length));i++)for(const group of groups)if(group[i])directed.push(group[i]);
          directed.splice(4,0,...pace);
          await stage('position-options',()=>explore(directed,18,reserve('fallback')));
        }else if(pace.length&&available(reserve('fallback')))
          await stage('return-pace',()=>explore(pace,2,reserve('fallback')));
        // Validate early proposals before refinement; their evidence stays eligible.
        await stage('route-evidence',()=>risk(shortlist(4),reserve('coverage')));
        if(development&&available(reserve()))await stage('development',async()=>{const seeds=development.generate(state,geometry);counts.development=seeds.length;await explore(geometry.diverse?geometry.diverse(seeds):seeds,8,reserve());});
        if(geometry.softContacts&&available(reserve()))await stage('soft-control',()=>softControls(reserve()));
        if(!accepted.length&&geometry.generateRecovery&&available(reserve()))await stage('recovery',async()=>{const seeds=geometry.generateRecovery(state);counts.recovery+=seeds.length;await explore(seeds,18,reserve());});
        if(!accepted.length&&geometry.generateRecovery&&available())await stage('multi-cushion-recovery',async()=>{const seeds=geometry.generateRecovery(state,{multiCushion:true});counts.recovery+=seeds.length;await explore(seeds,maxCandidates-counts.tried,0,true);});
        if(geometry.refine&&available(reserve('coverage')))await stage('refinement',async()=>{
          const parents=[],routes=new Set();
          for(const c of accepted.filter(c=>failuresFor(c).length).concat(shortlist(3))){
            if(parents.length===3)break;if(routes.has(routeKey(c)))continue;parents.push(c);routes.add(routeKey(c));
          }
          for(const c of parents){
            const failures=failuresFor(c),count=failures.reduce((sum,f)=>sum+Math.max(1,f.count||1),0);
            if(count)c.evidence.restoredFailures={count,source:'same-layout-delivery',matching:'target, nomination, pocket and stroke'};
            if(c.evidence.nominal.delivery[c.kind==='attack'?'targetPotted':'firstContactMade']&&
              (c.kind==='attack'||c.softContact||count||c.executionConcern)&&!c.executionRepair)await boundaryProbe(c,reserve('coverage'));
            const shortfall=Math.max(0,...failures.map(f=>f.shot.power-(f.actualShot?.power??f.shot.power)));
            if(count>=2&&shortfall>0&&c.evidence.nominal.delivery[c.kind==='attack'?'targetPotted':'firstContactMade'])
              c.executionBoundary={...c.executionBoundary,source:c.executionBoundary?.source||'repeated-delivery-failure',
                reachedPower:c.shot.power,repairPower:bufferedPower(c,c.shot.power,shortfall),failureCount:count};
          }
          const groups=parents.map(c=>geometry.refine(state,{...c,contacts:outcomes.get(c.id)?.contacts})),seeds=[];
          // Spend the existing twelve refinements across routes before second variants.
          for(let i=0;i<Math.max(0,...groups.map(g=>g.length));i++)for(const group of groups)if(group[i])seeds.push(group[i]);
          counts.refined=seeds.length;await explore(seeds,12,reserve('coverage'));});
        const riskReserve=continuation?Math.min(5000,Math.max(0,deadline-schedule.now())*.2):0;
        let contenders=accepted.filter(c=>(sampled.get(c.id)?.length||0)>=samples&&samples>0).sort((a,b)=>b.score-a.score);
        // A new independent route or repaired stroke may challenge the tested pool.
        const fresh=shortlist(2,true).filter(c=>!contenders.length||c.nominalScore>=contenders[0].score||c.executionRepair?.goalVerified||
          c.features.protectedReturn&&contenders[0].risk.potRate===0&&!contenders[0].risk.safeMissRate);
        if(fresh.length)await stage('risk',()=>risk(fresh,riskReserve));
        contenders=accepted.filter(c=>(sampled.get(c.id)?.length||0)>=samples&&samples>0).sort((a,b)=>b.score-a.score);
        let comparedPair=[];
        if(contenders.length>1&&available(riskReserve)){
          const pair=contenders.slice(0,2),gap=pair[0].score-pair[1].score;
          const spread=Math.max(...pair.map(c=>{const v=sampled.get(c.id).map(r=>r.value);return Math.max(...v)-Math.min(...v);}));
          if(gap<=Math.max(1,spread)||pair.some(c=>c.executionConcern||c.development)){
            const extra=2*Math.floor((riskCap-counts.riskTrials)/4),target=Math.min(6,samples+extra);
            if(target>samples){comparedPair=pair;await stage('decision-evidence',()=>risk(pair,riskReserve,target));}
          }
        }
        // A timed-out third line must not erase another stroke's measured
        // foul by shrinking the shared comparison to its favourable half.
        const tested=accepted.filter(c=>(sampled.get(c.id)?.length||0)>0);
        const paired=tested.filter(c=>sampled.get(c.id).filter(r=>r.evidence.sampleIndex<samples).length===samples);
        const verified=paired.length?paired:tested;
        const comparable=verified.length?verified:shortlist(4);
        const commonIndices=verified.length?sampled.get(verified[0].id).map(row=>row.evidence.sampleIndex).filter(i=>i<samples&&verified.every(c=>sampled.get(c.id).some(row=>row.evidence.sampleIndex===i))):[];
        for(const c of comparable) {
          if(commonIndices.length)updateRisk(c,commonIndices);else {c.score=c.nominalScore;c.evidence.aggregation={source:'common-nominal',finalScore:c.score};}
          c.evidence.comparison={basis:commonIndices.length?'common-shallow':'common-nominal',sampleIndices:commonIndices,shallowScore:c.score};
          const n=sampled.get(c.id)?.length||0;
          c.risk={...c.risk,samples:commonIndices.length,availableSamples:n,comparedSamples:commonIndices.length,coverage:!samples||!skill?'disabled':n>=samples?'complete':n?'partial':'unassessed'};
        }
        await stage('continuations',()=>continuations(comparable,commonIndices));
        for(const c of comparable)if(!c.evidence.aggregation)c.evidence.aggregation={source:'nominal',finalScore:c.score};
        schedule.checkWatchdogs();
        let status=job.reason||(schedule.now()>=deadline?'budget-exhausted':counts.tried>=maxCandidates?'candidate-limit':'complete');
        if(!current())status='stale';
        if(!comparable.length&&missedLines.size&&!['stale','cancelled','wall-limit'].includes(status)){
          comparable.push(bestAttempt());
          Object.assign(searchIntent,{fallbackTriggered:true,used:'escape',reason:'no-clean-contact',attempts:missedLines.size});
        }
        if(!comparable.length&&!['stale','cancelled','wall-limit'].includes(status))status='no-candidates';
        const sorted=durations.slice().sort((a,b)=>a-b),quantile=q=>sorted.length?Math.round(sorted[Math.min(sorted.length-1,Math.floor((sorted.length-1)*q))]):null;
        counts.trialMs={count:sorted.length,median:quantile(.5),p90:quantile(.9)};
        const ranking=(a,b)=>Number(!!a.features?.mathematicallyDead)-Number(!!b.features?.mathematicallyDead)||b.score-a.score;
        comparable.sort(ranking);
        // Incomplete horizons are barriers, not zero-valued rivals. Reorder only adjacent
        // fully covered peers at the same depth, preserving the common shallow order elsewhere.
        for(let i=0;i<comparable.length;){
          if(comparable[i].horizon!=='covered'){i++;continue;}
          const depth=comparable[i].evidence.continuation.depth;let j=i+1;
          while(j<comparable.length&&comparable[j].horizon==='covered'&&comparable[j].evidence.continuation.depth===depth&&
            !!comparable[j].features?.mathematicallyDead===!!comparable[i].features?.mathematicallyDead)j++;
          if(j-i>1){const peers=comparable.slice(i,j).sort((a,b)=>b.continuationScore-a.continuationScore);
            for(const c of peers)c.evidence.comparison.basis='common-bounded-horizon';comparable.splice(i,j-i,...peers);}
          i=j;
        }
        if(comparedPair.length===2&&comparedPair.every(c=>comparable.slice(0,2).includes(c))){
          const indices=sampled.get(comparedPair[0].id).map(r=>r.evidence.sampleIndex).filter(i=>sampled.get(comparedPair[1].id).some(r=>r.evidence.sampleIndex===i));
          // Do not replace a completed continuation comparison with a shallower one.
          if(indices.length>commonIndices.length&&!comparedPair.every(c=>c.horizon==='covered')){
            for(const c of comparedPair){const value=aggregate(sampled.get(c.id).filter(r=>indices.includes(r.evidence.sampleIndex)).map(r=>r.value));
              c.evidence.pairedExecution={...value,sampleIndices:indices,peerId:comparedPair.find(p=>p!==c).id};}
            const peers=comparedPair.slice().sort((a,b)=>Number(!!a.features?.mathematicallyDead)-Number(!!b.features?.mathematicallyDead)||b.evidence.pairedExecution.score-a.evidence.pairedExecution.score);
            comparable.splice(0,2,...peers);for(const c of peers)c.evidence.comparison.basis='common-paired-execution';
          }
        }
        const chosen=comparable[0],categoryBest={};
        // Next-visit plans do not affect this shot's score, coverage or ranking.
        // Build them only for the returned candidates, after comparison is complete.
        const finalists=comparable.slice(0,maxResults);
        if(brain)for(const c of finalists)if(c.intent)
          c.expectedNext=brain.assess(state,c,outcomes.get(c.id),c.intent,geometry,brief,{expectedNext:true}).expectedNext;
        searchIntent.selected=chosen?.intentSource||null;
        searchIntent.achieved=!!chosen&&intentWorks(chosen);
        for(const c of accepted.slice().sort((a,b)=>b.score-a.score))if(!categoryBest[c.effect])categoryBest[c.effect]={
          id:c.id,effect:c.effect,targetIndex:c.targetIndex,score:c.score,selected:comparable.includes(c),
          cue:c.outcome.cue,points:c.outcome.score,intentMet:c.intentMet,opponentChance:c.features.opponentChance,
          nextRouteAvailable:c.features.nextRouteAvailable,snookered:c.features.opponentSnookered};
        const activePlan=plan&&{...plan,actor:rules.playerIndex,round:rules.nRounds,objective:context?.objective,
          expectedNext:chosen?.expectedNext,lastWasDevelopment:chosen?.effect==='development'||chosen?.intent?.task==='develop',
          coverageInsufficient:!chosen||(!intentWorks(chosen)&&!(chosen.outcome?.score>0&&chosen.outcome?.continueBreak&&chosen.expectedNext?.intent)),
          selectedIntent:chosen?.intent};
        const elapsedMs=performance.now()-started,metrics=schedule.stats(),waitMs=metrics.waitMs-initialScheduling.waitMs;
        const failed=['stale','cancelled','wall-limit'].includes(status);
        const limitKind=status==='wall-limit'?'wall':job.reason==='budget-exhausted'||status==='budget-exhausted'?'compute':status==='candidate-limit'?'candidate':null;
        const completion=failed?'failed':status!=='complete'||counts.incomplete||counts.riskCompleted<counts.riskPlanned||counts.branchRootsCompleted<counts.branchRootsPlanned?'partial':'complete';
        lastResult={status,completion,limitKind,stopReason:job.stopReason||null,budgetMs,elapsedMs,scheduling:{enabled:metrics.enabled,yields:metrics.yields-initialScheduling.yields,waitMs,budgetElapsedMs:schedule.now()-workStarted,stallLimitMs},counts,stages,tactical:policy?.analyze(state),selected:failed?null:chosen,
          plannedLimits:{candidates:maxCandidates,riskSamplesPerCandidate:samples,riskTrials:riskCap,branchTrials:4*branchCap},
          activePlan,searchIntent,categoryBest,planCompliance:chosen?.evidence.nominal.planCompliance,
          position:{evolution:before.serial?.evolution,round:rules.nRounds,playerIndex:rules.playerIndex},
          riskCoverage:comparable.map(c=>({id:c.id,samples:c.risk.samples,coverage:c.risk.coverage})),
          candidates:failed?[]:finalists};
        lastResult.shortlist=lastResult.candidates.map(c=>({id:c.id,kind:c.kind,targetIndex:c.targetIndex,pocketIndex:c.pocketIndex,score:c.score,samples:c.risk?.samples||0,plan:c.plan?.status}));
        // Opt-in complete local evidence. Never expose hidden ranking to the model player.
        if(typeof options.onAudit==='function')options.onAudit(structuredClone({
          selected:lastResult.selected||null,ranking:comparable,accepted,
          outcomes:[...outcomes].map(([id,result])=>({id,result})),status,completion,limitKind,stopReason:lastResult.stopReason,counts,stages
        }));
        return lastResult;
      }finally{clearDeadline();clearWatchdog();if(!options.schedulerSession)schedule.close();active=null;}
    }
    return {run,preparePlan,cancel:()=>stop('cancelled'),getStatus:()=>({busy:!!active,phase:active?.phase,lastResult:lastResult&&{status:lastResult.status,elapsedMs:lastResult.elapsedMs,count:lastResult.candidates.length,counts:lastResult.counts}})};
  }
  return {create};
})();
module.exports=PCOLSearch;
