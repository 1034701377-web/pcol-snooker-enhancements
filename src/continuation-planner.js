/* Bounded minimax replaces a leaf estimate with adjudicated points and a new leaf. */
const PCOLContinuation=(()=>{
  function create({geometry,policy,core,development,skill}) {
    function settled(base,result) {
      if(!result.nextSnapshot||!result.nextBalls||result.adjudication?.foulCode)return null;
      const rules={...base.rules,...result.nextSnapshot.rules,...result.nextContext};
      const next={...base,balls:result.nextBalls,rules,scores:rules.scores,touching:null};
      if(core?.remainingPoints)next.remainingPoints=core.remainingPoints(next.balls,rules.ballOn);
      if(!rules.ballOn||rules.requiresDraw||rules.inHand||rules.freeBallAvailable||rules.freeBallReview)return null;
      if(core?.touchingStatus){next.touching=core.touchingStatus({balls:next.balls,...rules});if(next.touching?.requiresColourDeclaration)return null;}
      return next;
    }
    function orderedSeeds(state,layout) {
      const blocked=layout(state).hasDirectHit===false;
      const developed=development?.generate(state,geometry)||[];
      const pool=geometry.generate(state),attacks=pool.filter(c=>c.kind==='attack'&&!c.development);
      const merit=c=>((c.cut??1)**1.5)/(1+(c.travel||0))*(state.balls?.find(b=>b.i===(c.potTargetIndex??c.targetIndex))?.n||1);
      attacks.sort((a,b)=>merit(b)-merit(a));
      const diverse=geometry.diverse||((items)=>items),objective=policy.analyze?.(state).objective;
      const safety=diverse(pool.filter(c=>c.kind==='safety')),escape=diverse(pool.filter(c=>c.kind==='escape'));
      const ordered=blocked?escape.concat(safety,attacks,developed):objective==='need-snookers'?safety.concat(attacks,developed,escape):
        attacks.length?[attacks[0],...(developed.length?diverse(developed):diverse(attacks.slice(1))),...diverse(attacks.slice(1)),...safety,...escape]:safety.concat(escape,developed);
      const seen=new Set(),first=[],rest=[];
      for(const seed of ordered){const key=geometry.routeKey?geometry.routeKey(seed):[seed.kind,seed.targetIndex,seed.pocketIndex,!!seed.development].join(':');
        if(seen.has(key))rest.push(seed);else{seen.add(key);first.push(seed);}}
      return first.concat(rest);
    }
    // Revisited first layers share immutable nodes and seed order within this search only.
    function createSession({policySession}={}) {
      const sharedPolicy=policySession||policy.createSession?.(geometry);
      const nodes=new WeakMap(),seedLists=new WeakMap(),evaluators=new WeakMap(),rootStates=new WeakMap();
      const layout=state=>sharedPolicy?sharedPolicy.layout(state):policy.layout(state,geometry);
      function nextState(base,result) {
        let children=nodes.get(base);
        if(!children){children=new WeakMap();nodes.set(base,children);}
        if(!children.has(result))children.set(result,settled(base,result));
        return children.get(result);
      }
      function seeds(state,count) {
        let list=seedLists.get(state);
        if(!list){list=orderedSeeds(state,layout);seedLists.set(state,list);}
        return list.slice(0,count);
      }
      function evaluatePolicy(state,candidate,result) {
        if(sharedPolicy)return sharedPolicy.evaluate(state,candidate,result);
        let evaluator=evaluators.get(state);
        if(!evaluator){evaluator=policy.createEvaluator?.(state,geometry)||((c,r)=>policy.evaluate(state,c,r,geometry));evaluators.set(state,evaluator);}
        return evaluator(candidate,result);
      }
    async function evaluate({state,candidate,result,preparedEvaluation,simulateFrom,canContinue=()=>true,maxTrials=6,depth:requestedDepth,breadth:requestedBreadth}) {
      const root=state.rootPlayerIndex??state.rules.playerIndex;
      if(state.rootPlayerIndex==null){
        let rooted=rootStates.get(state);
        if(!rooted){rooted={...state,rootPlayerIndex:root};rootStates.set(state,rooted);}
        state=rooted;
      }
      const original=preparedEvaluation||evaluatePolicy(state,candidate,result);
      const summary={mode:'unassessed',status:'unassessed',trials:0,completed:0,verifiedPath:[],coverage:'unknown',chainVerified:false,insuranceVerified:false,provenTerminalLoss:false,rootTerminalLoss:original.terminalValue<0,
        assessment:'bounded sampled branch; not evidence for every execution outcome'};
      let interrupted=false;
      const cap=Math.max(0,Math.min(12,Math.floor(maxTrials)));
      const levelFor=s=>skill?.forPlayer?skill.forPlayer(s):s.rules.playerIndex===root?s.skill:s.opponentSkill;
      const checkExecution=!!skill&&!!levelFor(nextState(state,result)||state);
      const width=checkExecution?3:1;
      const horizon=requestedDepth??(cap>=(checkExecution?12:6)?2:cap>0?1:0);
      const requestedWidth=requestedBreadth??(checkExecution&&horizon>1?1:2);
      summary.depth=horizon;
      summary.execution=checkExecution?'nominal-and-common-error-pair':'geometric-proxy; opponent skill may be unknown';
      async function visit(base,parent,depth) {
        const next=nextState(base,parent);if(!next||depth<=0)return null;
        const maximise=next.rules.playerIndex===root,branches=[];
        const available=cap-summary.trials;
        // Compare siblings before spending the same bounded cap below a single route.
        const level=levelFor(next),sampleCount=skill&&level?2:0,unit=1+sampleCount;
        const breadth=Math.min(requestedWidth,Math.floor(cap/unit));
        if(!breadth||available<breadth*unit){interrupted=true;return null;}
        for(const seed of seeds(next,breadth)) {
          const executions=[seed],uncertainty=sampleCount?skill.describe(next,seed,level):null;
          for(let i=0;i<sampleCount;i++){let k=0;const values=skill.coordinates(i);
            executions.push({...seed,shot:skill.perturb(seed.shot,uncertainty,()=>values[k++])});}
          const observations=[];
          for(let sample=0;sample<executions.length;sample++){
          if(summary.trials>=cap||!canContinue()){interrupted=true;break;}
          summary.trials++;
          const r=await simulateFrom(parent,executions[sample]);
          if(r?.status!=='complete'||!r.adjudication||!r.nextBalls){interrupted=true;continue;}
          summary.completed++;
          const e=evaluatePolicy(next,seed,r);
          if(!e.terminalValue&&!nextState(next,r)){interrupted=true;summary.adjudicationPending=true;}
          const potted=!r.adjudication.foulCode&&r.adjudication.score>0&&(r.potted||[]).some(i=>i===seed.targetIndex||i===seed.potTargetIndex);
          const cluster=seed.development?.clusterIds||[];
          const opened=cluster.some(i=>(e.features?.freedRedIds||[]).includes(i)&&(r.contacts||[]).some(c=>c.ballIndex===i));
          const entry={actor:next.rules.playerIndex,ballPhase:next.rules.ballOn,targetIndex:seed.targetIndex,execution:sample===0?'nominal':'sample-'+(sample-1),
            nominatedColour:seed.nominatedColour??null,points:r.adjudication.score||0,potted,
            nextActor:e.features?.nextPlayerIndex??r.nextContext?.playerIndex??r.nextSnapshot?.rules?.playerIndex,
            foulCode:r.adjudication.foulCode||0,development:!!seed.development,developmentOpened:opened,clusterIds:cluster,components:{netPoints:e.netPoints,immediateCost:e.immediateCost||0,futureValue:e.futureValue,terminalValue:e.terminalValue}};
          observations.push({value:e.score,path:[entry],r,e,terminalLoss:e.terminalValue<0});
          }
          const nominal=observations.find(row=>row.path[0].execution==='nominal');
          if(!nominal)continue;
          const errors=observations.filter(row=>row!==nominal);
          const value=errors.length===sampleCount&&sampleCount?policy.aggregate({...next,rootPlayerIndex:next.rules.playerIndex},errors.map(row=>maximise?row.value:-row.value)).score*(maximise?1:-1):nominal.value;
          if(observations.length!==executions.length)interrupted=true;
          branches.push({...nominal,value,observations,sampleCount});
        }
        branches.sort((a,b)=>maximise?b.value-a.value:a.value-b.value);
        const expandable=branches.flatMap(branch=>branch.observations.filter(row=>!row.e.terminalValue&&nextState(next,row.r)));
        if(depth>1&&cap-summary.trials<expandable.length*requestedWidth*width){interrupted=true;return branches[0]||null;}
        if(depth>1)for(const branch of expandable) {
          if(summary.trials>=cap||!canContinue()){interrupted=true;break;}
          if(branch.e.terminalValue)continue;
          const child=await visit(next,branch.r,depth-1);
          if(child){branch.value=branch.e.netPoints+(branch.e.immediateCost||0)+branch.e.terminalValue+child.value;branch.path=branch.path.concat(child.path);branch.terminalLoss=child.terminalLoss;}
        }
        if(depth>1)for(const branch of branches){
          const errors=branch.observations.slice(1),nominal=branch.observations[0];
          branch.value=errors.length===branch.sampleCount&&errors.length?policy.aggregate({...next,rootPlayerIndex:next.rules.playerIndex},errors.map(row=>maximise?row.value:-row.value)).score*(maximise?1:-1):nominal.value;
          branch.path=nominal.path;branch.terminalLoss=nominal.terminalLoss;
        }
        branches.sort((a,b)=>maximise?b.value-a.value:a.value-b.value);
        return branches[0]||null;
      }
      const next=nextState(state,result);
      if(next&&result.adjudication&&!original.terminalValue) {
        summary.mode=next.rules.playerIndex===root?'continuation':'opponent-reply';
        const best=await visit(state,result,horizon);
        if(best){
          summary.sampledPath=best.path;
          summary.executionOutcomes=best.observations.map(row=>({value:row.value,path:row.path}));
          if(summary.mode==='continuation'&&!result.adjudication.foulCode&&result.adjudication.score>0)
            for(const entry of best.path){if(entry.actor!==root||!entry.potted)break;summary.verifiedPath.push(entry);}
          summary.provenContinuation=summary.verifiedPath.length>0;
          summary.chainVerified=summary.verifiedPath.length>=2;
          const cluster=candidate.development?.clusterIds||summary.verifiedPath.find(e=>e.development)?.clusterIds||[];
          const developedAt=summary.verifiedPath.findIndex(e=>e.development);
          summary.insuranceVerified=summary.chainVerified&&cluster.length>0&&summary.verifiedPath.some((e,i)=>
            i>developedAt&&e.ballPhase===2&&!cluster.includes(e.targetIndex));
          if(summary.verifiedPath.some(e=>e.development)&&(!summary.verifiedPath.some(e=>e.developmentOpened)||!summary.insuranceVerified))summary.chainVerified=false;
          if(summary.mode==='opponent-reply')summary.opponentBestReply=best.path[0];
          summary.status=interrupted?'partial':'complete';summary.coverage=interrupted?'partial':'covered';
          summary.sampledTerminalLoss=!!best.terminalLoss;
          // A terminal leaf proves that sampled execution lost, not a forced minimax loss.
          summary.provenTerminalLoss=false;
          return {futureValue:best.value,scoreDelta:best.value-original.futureValue,shallowScore:original.score,comparableScore:original.score,horizonScore:original.score+best.value-original.futureValue,summary};
        }
      }
      if(summary.trials){summary.status='partial';summary.coverage='partial';}
      if(result.adjudication?.foulCode)summary.adjudicationPending=true;
      if(original.terminalValue){summary.status='complete';summary.coverage='covered';summary.provenTerminalLoss=original.terminalValue<0;}
      return {futureValue:original.futureValue,scoreDelta:0,shallowScore:original.score,comparableScore:original.score,horizonScore:original.terminalValue?original.score:null,summary};
    }
      return {evaluate};
    }
    return {evaluate:options=>createSession({policySession:options.policySession}).evaluate(options),createSession};
  }
  return {create};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLContinuation;
