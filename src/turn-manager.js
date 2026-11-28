/* One pre-shot decision: adjudicated foul options, nomination and legal D placement. */
const PCOLTurnManager = (() => {
  function create({getState,getPending,getTrial,options,geometry,policy,skill,choose,commit,onError,onChange=()=>{},onEvent,scheduler,cooperativeYield}) {
    const scheduling=scheduler||(typeof PCOLComputeScheduler!=='undefined'?PCOLComputeScheduler:require('./compute-scheduler')).create();
    let active=null,epoch=0,failed=false,lastResult=null;
    const status=()=>({busy:!!active,failed,phase:active?.phase||'idle',lastResult});
    const changed=()=>onChange(status());
    function cancel(){epoch++;if(active){active.schedule.cancel();getTrial().cancel();}active=null;failed=false;changed();}
    const available=(job,deadline=job.deadline)=>epoch===job.epoch&&!job.control.expired&&job.schedule.now()<deadline;
    async function simulate(job,trial,scenario,shot,nomination,deadline,maxWallMs,kind='nominal') {
      if(!available(job,deadline)||!await job.schedule.checkpoint()||!available(job,deadline))return null;
      job.control.inFlight=true;
      job.counts[kind+'Tried']++;
      try{const result=await job.schedule.wait(trial.simulateScenario(scenario,shot,{nominatedColour:nomination,
        maxWallMs:Math.min(maxWallMs,Math.max(1,deadline-job.schedule.now())),trace:false}));
        if(result.limitKind)job.counts.trialLimits[result.limitKind]=(job.counts.trialLimits[result.limitKind]||0)+1;
        if(result.limitKind==='wall')throw Object.assign(new Error('Turn trial wall-time safety limit exceeded'),{code:'wall-limit',limitKind:'wall',stopReason:'trial-wall'});
        if(result.status==='complete')job.counts[kind+'Completed']++;
        return result;}
      catch(error){if(epoch!==job.epoch||job.control.expired)return null;throw error;}
      finally{job.control.inFlight=false;}
    }
    function variants(state) {
      const positions=state.rules.inHand>0?options.placements(state):[null];
      const result=[];
      for(const position of positions)for(const nomination of options.nominations(state)) {
        const balls=state.balls.map(b=>b.n===0&&position?{...b,...position,active:true}:{...b});
        const rules={...state.rules,...nomination.rulesOverride,freeBallReview:false,
          freeBallDeclined:nomination.nominee==null,nominationSource:state.rules.nominationSource};
        const next={...state,balls,rules},features=options.summarize(next);
        result.push({id:(position?.id||'current')+'-'+nomination.id,position,nominee:nomination.nominee,state:next,
          features,score:null,preorder:features.bestPotQuality});
      }
      return result.sort((a,b)=>b.preorder-a.preorder).slice(0,options.isOpening(state)?9:8);
    }
    function seeds(state) {
      const pool=options.isOpening(state)?options.openingShots(state):geometry.generate(state),picked=[],used=new Set();
      // Cycle kinds and spread targets/powers before revisiting a route family.
      for(let i=0;i<3;i++)for(const kind of ['attack','safety','escape']){
        const candidates=pool.filter(s=>s.kind===kind&&!picked.includes(s));
        const seed=candidates.find(s=>!used.has(s.targetIndex+'_'+s.shot.power))||candidates[0];
        if(seed){picked.push(seed);used.add(seed.targetIndex+'_'+seed.shot.power);}
      }
      if(options.isOpening(state))return pool.filter((_,i)=>[0,3,8,11,14,17,20,25,28].includes(i));
      return picked;
    }
    async function evaluateOption(option,trial,job,serial) {
      const state=option.state;
      const evaluate=policy.createEvaluator?policy.createEvaluator(state,geometry):(c,r)=>policy.evaluate(state,c,r,geometry);
      const nominalDeadline=job.schedule.now()+Math.max(0,job.deadline-job.schedule.now())*.65;
      const scenario={balls:state.balls,rules:state.rules,cuePosition:option.position};
      if(serial)scenario.serial=serial;
      let best=null,tested=0,legal=0,fouls=0;const finalists=[];
      const routes=seeds(state);
      job.counts.optionsTried++;job.counts.nominalPlanned+=routes.length;
      for(const seed of routes) {
        if(!available(job,nominalDeadline))break;
        const r=await simulate(job,trial,scenario,seed.shot,seed.nominatedColour,nominalDeadline,2200);
        if(!r)break;tested++;
        if(r.stale)throw new Error('Position changed; AI decision is stale');
        if(r.status!=='complete'||!r.adjudication)continue;
        const evaluated=evaluate(seed,r);
        if(r.adjudication.foulCode){fouls++;continue;}
        legal++;
        const score=evaluated.score;
        finalists.push({score,seed,result:r,features:evaluated.features});
      }
      const testedFinalists=finalists.sort((a,b)=>b.score-a.score).slice(0,2);
      job.counts.riskPlanned+=testedFinalists.length*2;
      for(const candidate of testedFinalists) {
        const level=skill.forPlayer?skill.forPlayer(state):state.skill;
        const uncertainty=skill.describe(state,candidate.seed,level);
        candidate.samples=[];
        for(let index=0;index<2;index++) {
          const values=skill.coordinates(index);
          if(!available(job))break;
          let i=0;const shot=skill.perturb(candidate.seed.shot,uncertainty,()=>values[i++]);
          const r=await simulate(job,trial,scenario,shot,candidate.seed.nominatedColour,job.deadline,2000,'risk');
          if(!r)break;
          if(r.stale)throw new Error('Position changed; AI decision is stale');
          if(r.status==='complete'&&r.adjudication){
            candidate.samples.push({index,value:evaluate(candidate.seed,r).score,foul:!!r.adjudication.foulCode});
          }
        }
      }
      const indices=[0,1].filter(i=>testedFinalists.every(c=>c.samples.some(row=>row.index===i)));
      for(const candidate of testedFinalists){
        const rows=candidate.samples.filter(row=>indices.includes(row.index));
        candidate.nominalScore=candidate.score;
        candidate.features={...candidate.features,executionSamples:rows.length,sampledFoulRate:rows.length?rows.filter(r=>r.foul).length/rows.length:null};
        if(rows.length){const value=policy.aggregate(state,rows.map(r=>r.value));candidate.score=value.score;
          candidate.features={...candidate.features,executionMean:value.mean,executionDownside:value.downside};}
        if(!best||candidate.score>best.score)best=candidate;
      }
      option.features={...option.features,tested,legal,fouls,verified:!!best,freeBallNominee:option.nominee,
        cuePosition:option.position&&{x:option.position.x,z:option.position.z}};
      if(best) {
        const r=best.result,v=r.adjudication,cue=r.nextBalls.find(b=>b.n===0);
        option.score=best.score;option.features={...option.features,...best.features,
          executionProfile:state.opponentModel?.playerIndex===state.rules.playerIndex?state.opponentModel.kind:(state.skill?.kind||state.skill),
          opponentRevision:state.opponentModel?.revision??null};
        option.nominalScore=best.nominalScore;option.executionScores=best.samples;
        option.outcome={score:v.score,foulCode:0,nextBallOn:v.nextBallOn,cue:{x:cue.x,z:cue.z}};
        option.candidate={...best.seed,score:best.score,features:best.features,stroke:r.stroke,actual:r.compiled.actual,
          skill:skill.describe(state,best.seed,skill.forPlayer?skill.forPlayer(state):state.skill),outcome:{...option.outcome,nominatedColour:v.ballOnUsed}};
      } else {option.score=null;option.features.assessment='unknown';}
      return option;
    }
    async function run() {
      if(active||failed)return;
      const started=performance.now(),schedule=scheduling.start({cooperativeYield}),workStarted=schedule.now();
      const wallLimitMs=600000,stallLimitMs=60000,counts={optionsPlanned:0,optionsTried:0,nominalPlanned:0,nominalTried:0,nominalCompleted:0,riskPlanned:0,riskTried:0,riskCompleted:0,trialLimits:{}};
      const job=active={epoch,schedule,counts,phase:'turn-search',deadline:workStarted+18000,control:{expired:false,inFlight:false,limitKind:null}};changed();
      const expire=(limitKind,stopReason=null)=>{if(job.control.expired)return;job.control.expired=true;job.control.limitKind=limitKind;job.control.stopReason=stopReason;schedule.cancel();if(job.control.inFlight)getTrial().cancel();};
      const clearDeadline=schedule.setDeadline(job.deadline,()=>expire('compute'));
      const clearWatchdog=schedule.setWatchdog(stallLimitMs,()=>expire('wall','no-progress')),wallTimer=setTimeout(()=>expire('wall','hard-wall'),wallLimitMs);
      try {
        const trial=getTrial(),before=JSON.stringify(trial.snapshot()),state=getState(),pending=getPending();
        let choices=[],kind;
        if(pending) {
          kind='foul';
          const actions=options.foulChoices(state,pending);
          for(let actionIndex=0;actionIndex<actions.length;actionIndex++) {
            const action=actions[actionIndex];let best=null;
            const actionDeadline=schedule.now()+Math.max(0,job.deadline-schedule.now())/(actions.length-actionIndex);
            const places=variants(action.state).slice(0,3);
            counts.optionsPlanned+=places.length;
            for(let i=0;i<places.length;i++) {
              const deadline=schedule.now()+Math.max(0,actionDeadline-schedule.now())/(places.length-i);
              const tested=await evaluateOption(places[i],trial,{...job,deadline},action.action==='restore'?pending.before.serial:null);
              if(tested.candidate&&(!best||tested.score>best.score))best=tested;
            }
            action.features={...action.features,verified:!!best,assessment:best?'trial':'unknown',actingPlayer:action.state.rules.playerIndex};
            action.score=null;
            if(best){action.features={...action.features,...best.features};
              const sign=action.action==='continue'?1:-1;
              action.score=sign*best.score;action.nominalScore=sign*best.nominalScore;
              action.executionScores=best.executionScores.map(row=>({...row,value:sign*row.value}));action.outcome=best.outcome;}
            choices.push({...action,label:{continue:'接手当前球形',again:'让对手从现位再打',restore:'复位后让对手重打'}[action.action]});
          }
          const verified=choices.filter(c=>c.features.verified);
          choices=verified.length?verified:choices.filter(c=>c.action==='continue');
        } else {
          kind=options.isOpening(state)?'opening':state.rules.freeBallAvailable?'free-ball':state.rules.inHand>0?'placement':'colour';
          let places=variants(state);
          // Touching colours need an explicit declaration, even for a play-away.
          if(state.touching?.requiresColourDeclaration)places=state.balls.filter(b=>b.active&&b.n>1).map(b=>({
            id:'colour-'+b.n,nominee:null,state:{...state,rules:{...state.rules,nominatedColour:b.n,nominationSource:'manual'}},
            score:null,features:{nominatedColour:b.n}}));
          counts.optionsPlanned+=places.length;
          for(let i=0;i<places.length;i++) {
            const place=places[i];
            if(!available(job))break;
            const deadline=schedule.now()+Math.max(0,job.deadline-schedule.now())/(places.length-i);
            await evaluateOption(place,trial,{...job,deadline});
            place.label=kind==='opening'?'D区薄红球开球':kind==='free-ball'?(place.nominee==null?'不选自由球':'指定自由球'):'安排本杆球位与目标';
            choices.push(place);
          }
          const verified=choices.filter(c=>c.candidate);
          choices=verified.length?verified:choices.slice(0,1);
        }
        if(epoch!==job.epoch)return;
        schedule.checkWatchdogs();
        if(job.control.limitKind==='wall'||performance.now()-started>=wallLimitMs)throw Object.assign(new Error('Turn search wall-time safety limit exceeded'),{code:'wall-limit',limitKind:'wall',stopReason:job.control.stopReason||'hard-wall'});
        if(!choices.length)throw new Error('No legal turn choices available for AI');
        const shared=[0,1].filter(i=>choices.every(c=>c.executionScores?.some(row=>row.index===i)));
        for(const choice of choices){
          if(choice.nominalScore==null)continue;
          choice.score=shared.length?policy.aggregate(state,choice.executionScores.filter(row=>shared.includes(row.index)).map(row=>row.value)).score:choice.nominalScore;
          choice.features.comparisonBasis=shared.length?'common-execution':'common-nominal';choice.features.comparedSampleIndices=shared;
        }
        choices.sort((a,b)=>b.score-a.score);choices=choices.slice(0,6);
        clearDeadline();clearWatchdog();clearTimeout(wallTimer);
        const limitKind=job.control.limitKind||(schedule.now()>=job.deadline?'compute':null);
        const completion=limitKind||counts.optionsTried<counts.optionsPlanned||counts.nominalCompleted<counts.nominalPlanned||counts.riskCompleted<counts.riskPlanned?'partial':'complete';
        try {onEvent?.('turn.search',{kind,completion,limitKind,stopReason:job.control.stopReason||null,counts,elapsedMs:performance.now()-started,budgetMs:18000,scheduling:{...schedule.stats(),stallLimitMs,wallLimitMs},choices:choices.map(c=>({id:c.id,action:c.action,score:c.score,features:c.features,outcome:c.outcome,position:c.position,nominee:c.nominee}))});}catch(_){}
        job.phase='turn-selection';changed();
        const selected=await choose({kind,state:{ballOn:state.rules.ballOn,playerIndex:state.rules.playerIndex,
          scores:state.scores,remainingPoints:state.remainingPoints,skill:state.skill},choices,
          timeoutMs:Math.max(1000,90000-(schedule.now()-workStarted)),wallTimeoutMs:Math.max(1,wallLimitMs-(performance.now()-started)),schedulerSession:schedule});
        if(epoch!==job.epoch)return;
        if(JSON.stringify(trial.snapshot())!==before)throw new Error('Position changed; AI decision is stale');
        lastResult={kind,completion,limitKind,stopReason:job.control.stopReason||null,counts,choiceId:selected.choice.id,reason:selected.reason,...(onEvent?{options:choices.map(c=>({id:c.id,score:c.score,features:c.features}))}:{})};
        commit(selected.choice,kind,selected.reason,selected.source);
      } catch(error) {if(epoch===job.epoch){failed=true;
        try{onEvent?.('turn.search',{status:error.code||'error',completion:'failed',limitKind:error.limitKind||job.control.limitKind,stopReason:error.stopReason||job.control.stopReason||null,counts,elapsedMs:performance.now()-started,scheduling:{...schedule.stats(),stallLimitMs,wallLimitMs},choices:[],error:error.message});}catch(_){}
        onError(error);}}
      finally {clearDeadline();clearWatchdog();clearTimeout(wallTimer);schedule.close();if(active===job)active=null;changed();}
    }
    return {run,cancel,getStatus:status};
  }
  return {create};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLTurnManager;
