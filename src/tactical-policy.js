/* Bounded geometric proxies, not calibrated pot probabilities or opponent trials. */
const PCOLTacticalPolicy = (() => {
  const core=typeof PCOLCore!=='undefined'?PCOLCore:typeof require==='function'?require('./rules-core'):null;
  const skill=()=>typeof PCOLShotSkill!=='undefined'?PCOLShotSkill:require('./shot-skill');
  const active=b=>b.active!==false;
  const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
  const clamp=n=>Math.max(0,Math.min(1,n));
  function analyze(state) {
    const scores=state.scores||state.rules?.scores||[0,0],actor=state.rootPlayerIndex??state.rules?.playerIndex??0;
    const deficit=(scores[1-actor]||0)-(scores[actor]||0);
    const remaining=Number.isFinite(state.remainingPoints)?state.remainingPoints:null;
    const liveReds=(state.balls||[]).filter(b=>active(b)&&b.n===1).length;
    const snookersInHand=remaining!==null&&-deficit>remaining;
    const shallowNeedSnookers=remaining!==null&&deficit>remaining&&(deficit-remaining)<=12&&liveReds>=3;
    return {objective:remaining!==null&&deficit>remaining?'need-snookers':deficit<0&&remaining!==null&&-deficit>remaining*.55?'contain':'build',
      style:'unified',deficit,remainingPoints:remaining,
      snookersInHand,shallowNeedSnookers};
  }
  function routeQuality(route,scale) {
    return clamp((route.cut||.15)**1.5/(1+2*(route.travel||0)/scale));
  }
  function potQuality(state,route,cue,target,scale){
    const base=routeQuality(route,scale),pocket=state.pockets?.[route.pocketIndex];
    const level=skill().forPlayer(state);
    if(!level||!target||!pocket?.r||!route.direction||route.plant||route.doubleShot)return base;
    const shot={direction:route.direction,power:.3,vertical:0};
    const sigma=skill().describe(state,{...route,shot},level).angleSigma;
    const object=dist(target,pocket),travel=route.travel||dist(cue,target)+object;
    const diameter=(cue.r||.026)+(target.r||.026);
    // Across both legs a cue error displaces contact by Lcue * error.
    // The red then magnifies it by Lobject / (diameter * cut). Retain
    // the previous distance bound on hangers and very short approaches.
    const lever=Math.max(0,travel-object)*object/diameter;
    const tolerance=Math.atan2(Math.max(0,pocket.r-(target.r||.026))*(route.cut||.15),Math.max(.01,travel,lever));
    return base*clamp(tolerance/(Math.sqrt(3)*sigma));
  }
  function aggregate(state,values) {
    const context=analyze(state),mean=values.reduce((a,b)=>a+b,0)/values.length;
    const downside=Math.max(0,mean-Math.min(...values));
    const lead=-(context.deficit||0),remaining=Math.max(1,context.remainingPoints||1);
    const riskPreference=.12+.18*clamp(lead/remaining);
    return {score:mean-riskPreference*downside,mean,downside,riskPreference};
  }
  function layout(state,geometry) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0),on=geometry.targets(state,state.rules?.ballOn,null);
    const b=state.bounds,scale=b?Math.hypot(b.maxX-b.minX,b.maxZ-b.minZ):2;
    if(!cue)return {best:0,lanes:0,edgeVisibility:0,rail:1,access:0,buried:1,mobility:0};
    const routes=geometry.attackRoutes(state,cue,on).map(r=>{
      const potId=r.potTargetIndex??r.targetIndex;
      const target=on.find(b=>b.i===potId)||on.find(b=>b.i===r.targetIndex),nominee=state.rules?.freeBallNominee===r.targetIndex;
      const mask=state.rules?.ballOn||0,nominated=state.rules?.nominatedColour;
      const points=nominee?(mask===2?1:mask===252?(nominated||target?.n||2):Math.max(0,...[2,3,4,5,6,7].filter(n=>mask&(1<<n)))):target?.n||0;
      const quality=potQuality(state,r,cue,target,scale);
      return {...r,quality,pointValue:quality*points};
    }).sort((a,b)=>b.pointValue-a.pointValue);
    const best=routes[0],alternative=routes.find(r=>r.targetIndex!==best?.targetIndex);
    const third=routes.find(r=>r.targetIndex!==best?.targetIndex&&r.targetIndex!==alternative?.targetIndex);
    const mobility=clamp((best?.quality||0)+.45*(alternative?.quality||0)+.2*(third?.quality||0));
    let visible=0,total=0;
    for(const target of on){
      const d=dist(cue,target);if(!d)continue;
      const dx=(target.x-cue.x)/d,dz=(target.z-cue.z)/d,offset=(cue.r||.026)+(target.r||.026);
      for(const edge of [-.8,0,.8]){
        total++;
        if(geometry.clear(state,cue,{x:target.x-dz*offset*edge,z:target.z+dx*offset*edge},cue.r||.026,[cue.i,target.i]))visible++;
      }
    }
    const rail=b?clamp(1-Math.min(cue.x-b.minX,b.maxX-cue.x,cue.z-b.minZ,b.maxZ-cue.z)/(.12*scale)):0;
    const neighbours=(state.balls||[]).filter(ball=>active(ball)&&ball.n>0&&dist(cue,ball)<.13).length;
    // Accessibility counts target/pocket lanes independently of the cue path.
    let accessible=0;
    for(const target of on)if((state.pockets||[]).some(p=>geometry.clear(state,target,p,target.r||.026,[cue.i,target.i])))accessible++;
    const effectiveMask=state.rules?.ballOn===252&&state.rules?.nominatedColour?1<<state.rules.nominatedColour:state.rules?.ballOn;
    const snooker=geometry.visibleEdges?null:core?.isSnookered(state.balls||[],effectiveMask,undefined,{inHand:!!state.rules?.inHand});
    const direct=core?.hasDirectHit(state.balls||[],effectiveMask,undefined,{inHand:!!state.rules?.inHand});
    return {best:best?.quality||0,pointValue:best?.pointValue||0,bestQuality:Math.max(0,...routes.map(r=>r.quality)),
      snookered:geometry.visibleEdges?on.length>0&&on.every(target=>geometry.visibleEdges(state,cue,target)===0):snooker?.snookered??null,hasDirectHit:direct?.hasDirectHit??null,
      bestTargetIndex:best?.targetIndex??null,alternative:alternative?.quality||0,
      alternativeTargets:Math.max(0,new Set(routes.map(r=>r.targetIndex)).size-1),targets:on.length,mobility,
      lanes:routes.length,edgeVisibility:total?visible/total:0,
      rail,access:on.length?accessible/on.length:0,buried:clamp(neighbours/3)};
  }
  function accessibleReds(state,ids,geometry) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);
    return new Set((state.balls||[]).filter(b=>active(b)&&b.n===1&&ids.has(b.i)&&
      (state.pockets||[]).some(p=>geometry.clear(state,b,p,b.r||.026,[cue?.i,b.i]))).map(b=>b.i));
  }
  function blockerResources(state) {
    const live=(state.balls||[]).filter(b=>active(b)&&b.n>0),on=core?.ballOnNumbers(state.rules?.ballOn||0)||[];
    return live.filter(b=>!on.includes(b.n)).length;
  }
  function classify(state,candidate,result,geometry,prepared) {
    const verdict=result.adjudication||{};
    if(verdict.foulCode)return 'escape';
    if(verdict.score>0)return 'attack';
    const rules={...state.rules,...result.nextSnapshot?.rules,...result.nextContext};
    rules.ballOn=result.nextContext?.ballOn??result.nextSnapshot?.rules?.ballOn??verdict.nextBallOn??state.rules?.ballOn;
    const next={...state,balls:result.nextBalls||state.balls,rules};
    const before=prepared?(prepared.root.before??=(prepared.root.layout?prepared.root.layout(state):layout(state,geometry))):layout(state,geometry);
    // Classification retains declarations; evaluation clears them for the next turn.
    const sameNext=prepared&&next.balls===prepared.next.balls&&
      Object.keys(rules).every(k=>rules[k]===prepared.next.rules[k])&&
      Object.keys(prepared.next.rules).every(k=>rules[k]===prepared.next.rules[k]);
    const after=sameNext?prepared.after:prepared?.root.layout?prepared.root.layout(next):layout(next,geometry);
    if(before.hasDirectHit===false&&after.hasDirectHit!==false)return 'escape';
    if(after.snookered===true)return 'snooker';
    if(after.bestQuality<.2&&after.pointValue<1)return 'contain';
    return 'exposure';
  }
  function prepareRoot(state,geometry) {
    const redIds=new Set((state.balls||[]).filter(b=>active(b)&&b.n===1).map(b=>b.i));
    return {context:analyze(state),redIds,oldAccess:accessibleReds(state,redIds,geometry),
      scale:state.bounds?Math.hypot(state.bounds.maxX-state.bounds.minX,state.bounds.maxZ-state.bounds.minZ):2,
      blockersBefore:blockerResources(state),shadowBefore:geometry.shadowZones?geometry.shadowZones(state).length:0};
  }
  // A session belongs to one bounded search. Ordinary evaluate calls still accept mutable inputs.
  function createSession(geometry) {
    const roots=new WeakMap(),layouts=new WeakMap();
    // Both unset declaration forms are geometric equivalents; an actual nomination is distinct.
    const sameRules=(a={},b={})=>[...new Set([...Object.keys(a),...Object.keys(b)])].every(k=>
      a[k]===b[k]||['nominatedColour','freeBallNominee'].includes(k)&&a[k]==null&&b[k]==null);
    function cachedLayout(state) {
      const balls=state.balls;
      if(!balls||typeof balls!=='object')return layout(state,geometry);
      let entries=layouts.get(balls);
      const cached=entries?.find(e=>e.bounds===state.bounds&&e.pockets===state.pockets&&e.skill===state.skill&&e.opponentSkill===state.opponentSkill&&e.opponentModel===state.opponentModel&&e.skillPlayerIndex===state.skillPlayerIndex&&e.rootPlayerIndex===state.rootPlayerIndex&&sameRules(e.rules,state.rules));
      if(cached)return cached.value;
      const value=layout(state,geometry);
      if(!entries){entries=[];layouts.set(balls,entries);}
      entries.push({bounds:state.bounds,pockets:state.pockets,rules:state.rules,skill:state.skill,opponentSkill:state.opponentSkill,opponentModel:state.opponentModel,skillPlayerIndex:state.skillPlayerIndex,rootPlayerIndex:state.rootPlayerIndex,value});
      return value;
    }
    return {layout:cachedLayout,evaluate(state,candidate,result){
      let root=roots.get(state);
      if(!root){root={...prepareRoot(state,geometry),layout:cachedLayout,results:new WeakMap()};roots.set(state,root);}
      return evaluate(state,candidate,result,geometry,root);
    }};
  }
  function createEvaluator(state,geometry) {
    const session=createSession(geometry);
    return (candidate,result)=>session.evaluate(state,candidate,result);
  }
  function evaluate(state,candidate,result,geometry,preparedRoot) {
    const verdict=result.adjudication||{},points=Number.isFinite(verdict.score)?verdict.score:0;
    const root=state.rootPlayerIndex??state.rules?.playerIndex??0,actor=state.rules?.playerIndex??0;
    const nextRules={...state.rules,...result.nextSnapshot?.rules,...result.nextContext};
    nextRules.ballOn=result.nextContext?.ballOn??result.nextSnapshot?.rules?.ballOn??verdict.nextBallOn;
    nextRules.playerIndex=result.nextContext?.playerIndex??result.nextSnapshot?.rules?.playerIndex??(verdict.continueBreak?actor:1-actor);
    const stays=nextRules.playerIndex===root;
    const next={...state,balls:result.nextBalls||[],rules:{...nextRules,nominatedColour:null,freeBallNominee:null}};
    const rootData=preparedRoot||prepareRoot(state,geometry),facts=rootData.results?.get(result)||{};
    if(rootData.results)rootData.results.set(result,facts);
    const after=facts.after??=(rootData.layout?rootData.layout(next):layout(next,geometry));
    const {context,redIds,oldAccess,scale,blockersBefore,shadowBefore}=rootData;
    const newAccess=facts.newAccess??=accessibleReds(next,redIds,geometry);
    const freedRedIds=[...newAccess].filter(i=>!oldAccess.has(i));
    // Fixed original-red denominator: a pot or red/colour phase change cannot inflate development.
    const development=(redIds.size?freedRedIds.length/redIds.size:0)*(1-after.buried)*(1-after.rail);
    const effect=facts.effect??=classify(state,candidate,result,geometry,{root:rootData,next,after,newAccess});
    const difficulty=effect==='attack'?1-routeQuality(candidate,scale):0;
    const features={scoreDelta:points,objective:context.objective,style:context.style,routeDifficulty:difficulty,
      nextChance:stays?after.best:0,nextTargetIndex:stays?after.bestTargetIndex:null,
      alternativeLanes:stays?after.alternative||0:0,alternativeTargets:stays?after.alternativeTargets||0:0,
      opponentChance:stays?0:after.best,opponentTargetIndex:stays?null:after.bestTargetIndex,
      visibleTargetEdges:after.edgeVisibility,cueRailRestriction:after.rail,cueBuried:after.buried,
      clusterAccessibility:redIds.size?newAccess.size/redIds.size:0,freedRedIds,
      development,laneAvailability:after.lanes};
    const netPoints=points*(actor===root?1:-1);
    // All values use points. Route quality is a bounded proxy for short-horizon value.
    const incomingProfile=skill().forPlayer(next),position=incomingProfile?.dimensions?.position;
    // Only the continuation proxy changes. Scored points, fouls and verified
    // physics outcomes remain untouched; sparse evidence shrinks toward zero.
    const positionAdjustment=position?Math.max(-.2,Math.min(.2,position.adjustment)):0;
    const alternative=after.alternative||0;
    const leaf=(after.pointValue||0)*(1+positionAdjustment)+.6*alternative+
      Math.min(.25,alternative)*Math.min(2,after.alternativeTargets||0);
    let futureValue=stays?leaf:-leaf;
    const baseScores=state.scores||state.rules?.scores||[0,0];
    const derivedScores=baseScores.map((score,index)=>score+(points>0&&index===actor?points:points<0&&index!==actor?-points:0));
    const scores=result.nextContext?.scores||result.nextSnapshot?.rules?.scores||derivedScores;
    const early=!verdict.foulCode&&core?.earlyFrameOutcome({balls:next.balls,ballOn:next.rules.ballOn,scores,playerIndex:nextRules.playerIndex,
      actor,continueBreak:!!verdict.continueBreak,freeBall:!!nextRules.freeBallAvailable,freeBallReview:!!nextRules.freeBallReview});
    const terminal=verdict.frameOutcome==='end'||nextRules.ballOn===0||!!early;
    const margin=(scores[root]||0)-(scores[1-root]||0);
    const remaining=core?.remainingPoints(next.balls,next.rules.ballOn);
    const removed=Number.isFinite(state.remainingPoints)&&Number.isFinite(remaining)?Math.max(0,state.remainingPoints-remaining):0;
    const blockersAfter=blockerResources(next);
    const blockerDelta=blockersAfter-blockersBefore;
    const live=(next.balls||[]).filter(b=>active(b)&&b.n>0);
    const liveRedsAfter=live.filter(b=>b.n===1).length;
    const mathematicallyDead=margin< -7&&live.length===1&&live[0].n===7;
    const cue=next.balls.find(b=>active(b)&&b.n===0),bounds=next.bounds;
    const cueBaulk=bounds&&cue?clamp(1-(cue.x-bounds.minX)/(bounds.maxX-bounds.minX)):0;
    const displaced=facts.displaced??=(next.balls||[]).filter(b=>active(b)&&b.n>0&&state.balls.some(old=>old.i===b.i&&dist(old,b)>.02));
    const objectBallLeak=facts.objectBallLeak??=(()=>{
      const legalIds=new Set(geometry.targets(next,next.rules.ballOn,null).map(b=>b.i));
      const displacedLegal=displaced.filter(b=>legalIds.has(b.i));
      const leakRoutes=!stays&&cue?geometry.attackRoutes(next,cue,displacedLegal):[];
      return stays?0:leakRoutes.reduce((best,route)=>{
        const target=displacedLegal.find(b=>b.i===route.targetIndex);
        const proximity=target?Math.max(0,...(next.pockets||[]).map(p=>clamp(1-dist(target,p)/(.18*scale)))):0;
        return Math.max(best,potQuality(next,route,cue,target,scale)*(1+proximity));
      },0);
    })();
    const stillNeedsSnookers=Number.isFinite(remaining)&&-margin>remaining;
    const snookerGap=Number.isFinite(remaining)?Math.max(0,-margin-remaining):0;
    const shallowComeback=stillNeedsSnookers&&liveRedsAfter>=2&&snookerGap<=12&&(points>=5||(points===1&&stays&&after.best>=.25));
    const clinchAfter=Number.isFinite(remaining)&&margin>remaining;
    const clinchBonus=!verdict.foulCode&&clinchAfter&&netPoints>0?(context.snookersInHand?1.5:3.5):0;
    const recoveryCost=context.objective==='need-snookers'&&margin<0&&!shallowComeback?Math.max(0,removed-Math.max(0,netPoints)):0;
    const shadowAfter=facts.shadowAfter??=(geometry.shadowZones?geometry.shadowZones(next).length:0);
    const shadowDelta=clamp(shadowAfter/6)-clamp(shadowBefore/6);
    const lostObjects=(state.balls||[]).filter(b=>active(b)&&b.n>0&&!live.some(n=>n.i===b.i)).length;
    const resourceValue=stillNeedsSnookers&&!shallowComeback?(2*blockerDelta-4*lostObjects+6*shadowDelta)+(!stays&&after.snookered?6:0):
      stillNeedsSnookers&&!stays&&after.snookered?6:0;
    const scoringDiscount=stillNeedsSnookers&&netPoints>0?(shallowComeback?-.15*netPoints:-.85*netPoints):0;
    if(stillNeedsSnookers&&futureValue>0)futureValue*=shallowComeback?.75:.15;
    const incomingSign=nextRules.playerIndex===root?1:-1;
    // Compare the actual leave, including a pot on an untouched red. A cue
    // in baulk beside a loose red is not a long safety. A genuine block at
    // the black end can be stronger than any open-table return to baulk.
    const redSafety=!candidate?.opening&&!terminal&&!verdict.foulCode&&points===0&&
      nextRules.ballOn===2&&cue&&bounds&&liveRedsAfter>0;
    const nearestRed=redSafety?Math.min(...live.filter(b=>b.n===1).map(b=>dist(cue,b))):0;
    const separation=redSafety?clamp((nearestRed/scale-.15)/.4):0;
    const deep=clamp((cueBaulk-.54)/.26);
    const danger=Math.max(after.bestQuality||0,objectBallLeak);
    // Only the excess above an easy chance counts as exposure here. The
    // ordinary value of an untouched target is already in the next visit.
    const exposure=redSafety?.5*Math.max(0,danger-.35):0;
    const effectiveLeak=Math.max(exposure,objectBallLeak)*(clinchAfter?.2:1);
    const longReturn=!!redSafety&&deep>.45&&separation>.5;
    const protectedReturn=longReturn&&danger<.22;
    let control=cueBaulk+after.rail;
    if(redSafety){
      const blocked=after.hasDirectHit===false?.97:after.snookered?.72:0;
      const restricted=.12*cueBaulk+.20*after.rail+.20*after.buried+.12*separation+.44*deep*separation;
      // Keep every ordinary red safety below a red scored, and remove the
      // positional credit by the existing costly-miss threshold.
      control=Math.max(blocked,Math.min(.89,restricted))*(1-clamp((danger-.12)/.23));
    }
    const defensiveValue=verdict.continueBreak?0:-incomingSign*(control*(1-Math.min(1,effectiveLeak))-3*effectiveLeak);
    const openingBonus=candidate?.opening&&!verdict.foulCode&&!stays&&bounds&&cue?
      (cueBaulk>=.68?2.5*cueBaulk*(1-Math.min(1,after.best*2)):-5*Math.max(0,.6-cueBaulk)):0;
    const safeMiss=!verdict.foulCode&&points===0&&!stays&&after.best<.22&&objectBallLeak<.25&&
      (redSafety?protectedReturn||after.snookered===true||after.hasDirectHit===false||after.rail>=.5&&separation>.25:
        cueBaulk>=.55||after.rail>=.5||after.snookered===true);
    const costlyMiss=!verdict.foulCode&&points===0&&!stays&&(after.best>=.35||objectBallLeak>=.35);
    const twoWayPotential=!verdict.foulCode&&points>0&&stays&&(cueBaulk>=.58||after.rail>=.55);
    const immediateCost=-recoveryCost+resourceValue+defensiveValue+scoringDiscount+clinchBonus+openingBonus;
    const terminalValue=terminal?(margin>0?100000:margin<0?-100000:0):0;
    if(terminal)futureValue=0;
    Object.assign(features,{netPoints,immediateCost,futureValue,terminalValue,nextPlayerIndex:nextRules.playerIndex,routeQualityProxy:1-difficulty,
      snookered:after.snookered,opponentSnookered:!stays&&after.snookered===true,selfSnookered:stays&&after.snookered===true,
      hasDirectHit:after.hasDirectHit,remainingPoints:remaining,recoveryCost,effect,blockersBefore,blockersAfter,blockerDelta,resourceValue,stillNeedsSnookers,shallowComeback,clinchAfter,scoringDiscount,shadowBefore,shadowAfter,shadowDelta,lostObjects,earlyFrameReason:early?.reason||null,
      cueBaulk,objectBallLeak,longReturn,protectedReturn,nearestRed,mobility:stays?after.mobility||0:0,safeMiss,costlyMiss,twoWayPotential,displacedObjectBallIds:displaced.map(b=>b.i),mathematicallyDead});
    return {score:netPoints+immediateCost+futureValue+terminalValue,netPoints,immediateCost,futureValue,terminalValue,features};
  }
  function estimate(state,geometry) {
    const after=layout(state,geometry);
    return {value:after.pointValue||0,layout:after};
  }
  // Optional concession reuses the finished local search; it never runs another trial.
  // Poor bounded observations support a practical choice, never a claim of impossibility.
  function concession(state,decision,geometry) {
    const rules=state.rules||{},actor=rules.playerIndex,scores=state.scores||rules.scores;
    const evidence={policy:'position-and-local-evidence-v1',actor,
      interpretation:'execution observations, not calibrated win probabilities'};
    const finish=(action,reason)=>({action,reason,evidence});
    if(!core||!Array.isArray(state.balls)||!Array.isArray(scores)||scores.length!==2||!scores.every(Number.isFinite)||
      ![0,1].includes(actor)||!rules.ballOn||rules.ballOn===65535)
      return finish('continue','incomplete-position');
    if(state.pending||rules.freeBallReview||rules.freeBallAvailable&&!rules.freeBallDeclined&&rules.freeBallNominee==null)
      return finish('continue','unresolved-turn-options');
    const status=core.concessionStatus({balls:state.balls,ballOn:rules.ballOn,scores,playerIndex:actor,
      freeBall:!!rules.freeBallAvailable&&!rules.freeBallDeclined});
    Object.assign(evidence,{deficit:status.deficit,remaining:status.remaining,excess:status.excess,
      minimumFoulEvents:Math.ceil(Math.max(0,status.excess)/7)});
    if(!status.eligible)return finish('continue','not-beyond-table-points');
    const search=decision?.search||decision||{},selected=decision?.candidate||decision?.selected;
    const candidates=[...new Map([selected,...(decision?.shortlist||decision?.candidates||[])].filter(Boolean)
      .map(c=>[c.id||c,c])).values()];
    const categories=search.categoryBest||{};
    if(categories.snooker?.snookered===true||candidates.some(c=>c.evidence?.nominal?.legal===true&&
      (c.features?.opponentSnookered===true||(c.evidence.samples||[]).some(r=>r.legal&&r.nextActor!==actor&&r.opponentSnookered))))
      return finish('continue','verified-snooker-available');
    if(categories.contain?.points===0&&Number.isFinite(categories.contain.opponentChance)&&categories.contain.opponentChance<.2||
      candidates.some(c=>c.evidence?.nominal?.legal===true&&(c.features?.safeMiss===true||c.risk?.safeMissRate>0||
        c.evidence.nominal.nextActor!==actor&&c.features?.effect==='contain'&&c.features.opponentChance<.2)))
      return finish('continue','verified-safe-defense-available');
    if(candidates.some(c=>c.evidence?.nominal?.legal===true&&(c.features?.shallowComeback===true||
      c.features?.shadowAfter>c.features?.shadowBefore||c.features?.blockerDelta>0)))
      return finish('continue','recovery-resources-can-improve');
    if(!['complete','candidate-limit','budget-exhausted'].includes(search.status)||!geometry?.shadowZones)
      return finish('continue','incomplete-search-evidence');
    // Two distinct routes and their existing paired execution samples are a minimum
    // safeguard against conceding from one failed seed or an interrupted risk check.
    const routes=new Set(candidates.map(c=>geometry.routeKey?geometry.routeKey(c):[c.kind,c.targetIndex,c.pocketIndex].join(':')));
    const complete=c=>{
      const f=c.features,r=c.risk,rows=c.evidence?.samples,n=c.evidence?.nominal;
      return n?.legal===true&&f&&Number.isFinite(f.opponentChance)&&Number.isFinite(f.objectBallLeak)&&
        r?.coverage==='complete'&&r.samples>=2&&!r.incomplete&&Array.isArray(rows)&&rows.length===r.samples&&
        Number.isFinite(r.costlyMissRate)&&rows.every(row=>typeof row.legal==='boolean'&&Number.isFinite(row.points)&&
          [0,1].includes(row.nextActor)&&typeof row.opponentSnookered==='boolean');
    };
    if(routes.size<2||!candidates.every(complete))return finish('continue','incomplete-recovery-evidence');
    const shadows=geometry.shadowZones(state),usefulBlockers=new Set(shadows.map(s=>s.hideBehindBallId)).size;
    const liveReds=state.balls.filter(b=>active(b)&&b.n===1).length;
    Object.assign(evidence,{blockers:blockerResources(state),usefulBlockers,shadowZones:shadows.length,liveReds,
      routes:routes.size,candidates:candidates.map(c=>{
        const n=c.risk.samples,fouls=c.evidence.samples.filter(r=>!r.legal).length;
        return {id:c.id,samples:n,fouls,costlyMisses:Math.round(c.risk.costlyMissRate*n),
          opponentChanceProxy:c.features.opponentChance,mathematicallyDead:!!c.features.mathematicallyDead};
      })});
    // A blocker can be reused; these counts express scarce resources, not a limit
    // on how many fouls a position can ever produce. Several reds keep options open.
    const scarce=usefulBlockers===0||evidence.minimumFoulEvents>=2&&usefulBlockers===1&&shadows.length<=3;
    if(!scarce||liveReds>=3)return finish('continue','defensive-resources-remain');
    const poor=c=>{
      const f=c.features,n=c.evidence.nominal,observed=evidence.candidates.find(row=>row.id===c.id);
      const poorNominal=f.mathematicallyDead===true||f.costlyMiss===true||
        n.nextActor!==actor&&(f.opponentChance>=.35||f.objectBallLeak>=.35)||
        f.stillNeedsSnookers===true&&f.blockerDelta<0&&f.shadowAfter<=f.shadowBefore;
      const minimumBad=evidence.minimumFoulEvents>=2?Math.ceil(observed.samples/2):observed.samples;
      return poorNominal&&(f.mathematicallyDead===true||observed.fouls+observed.costlyMisses>=minimumBad);
    };
    return candidates.every(poor)?finish('concede','weak-tested-recovery-and-scarce-blockers'):
      finish('continue','recovery-evidence-not-poor-enough');
  }
  return {analyze,aggregate,evaluate,createEvaluator,createSession,layout,estimate,classify,concession};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLTacticalPolicy;
