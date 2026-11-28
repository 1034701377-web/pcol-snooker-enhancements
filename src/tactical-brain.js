/* Local geometric intentions; native trials establish achievement. */
const PCOLTacticalBrain=(()=>{
 const live=b=>b.active!==false&&Number.isFinite(b.x)&&Number.isFinite(b.z),dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z),tasks=['position','build','contain','need-snookers','escape','develop'];
 function analyze(state,g){
  const balls=(state.balls||[]).filter(live),cue=balls.find(b=>b.n===0),on=g.targets(state),routes=cue?g.attackRoutes(state,cue,on):[],reds=balls.filter(b=>b.n===1);
  const graph=g.transitionGraph(state,24),sectors=[...new Map(graph.map(e=>[e.sector.id,e.sector])).values()];
  const clusters=reds.filter(b=>reds.some(c=>c.i!==b.i&&dist(b,c)<2.5*(b.r||.026))).map(b=>b.i);
  const pockets=state.pockets||[],hangingIds=reds.filter(b=>pockets.some(p=>dist(b,p)<=.22)).map(b=>b.i);
  const preserveIds=[...new Set(graph.map(e=>e.toId))].filter(i=>!clusters.includes(i)&&!hangingIds.includes(i)).slice(0,4);
  const actor=state.rules?.playerIndex||0,scores=state.scores||state.rules?.scores||[0,0],deficit=(scores[1-actor]||0)-(scores[actor]||0),remainingPoints=state.remainingPoints??reds.length*8+balls.filter(b=>b.n>=2).reduce((n,b)=>n+b.n,0);
  const hasGoodPot=routes.some(r=>(r.cut||0)>=.38);
  const shallowComeback=deficit>remainingPoints&&(deficit-remainingPoints)<=12&&reds.length>=3&&hasGoodPot;
  const directlyReachable=cue&&on.some(t=>g.clear(state,cue,t,cue.r||.026,[cue.i,t.i])||g.visibleEdges(state,cue,t)>0);
  const task=deficit>remainingPoints?(shallowComeback?'position':'need-snookers'):!routes.length?(directlyReachable?'contain':'escape'):-deficit>remainingPoints*.55&&!hasGoodPot?'contain':'position';
  const edge=graph.find(e=>routes.some(r=>r.targetIndex===e.fromId)),targetId=edge?.fromId??routes[0]?.targetIndex??on[0]?.i??null;
  const primary={task,targetId,nextBallId:edge?.toId??null,sectorId:edge?.sectorId??null,preserveIds:preserveIds.filter(i=>i!==targetId)};
  const fallback={task:deficit>remainingPoints?'need-snookers':routes.length||directlyReachable?'contain':'escape',targetId,nextBallId:null,sectorId:null,preserveIds:primary.preserveIds};
  return {task,allowedTasks:tasks.slice(),tasks:tasks.slice(),ballIds:balls.filter(b=>b.n>0).map(b=>b.i),targetIds:on.map(b=>b.i),sectors,transitionGraph:graph,defaultPrimary:primary,defaultFallback:fallback,primaryIntent:primary,fallbackIntent:fallback,preserveIds,problemOrder:clusters,roles:{problemIds:clusters,insuranceIds:preserveIds,keyColourIds:balls.filter(b=>b.n>=5).map(b=>b.i),transitionIds:graph.map(e=>e.toId),hangingIds},shadowZones:g.shadowZones(state,on),scoreboard:{scores,deficit,remainingPoints}};
 }
 function normalizePlan(raw,brief){
  raw=raw&&typeof raw==='object'?raw:{};
  const normalize=(input,base)=>{input=input&&typeof input==='object'?input:{};const targetId=brief.targetIds.includes(input.targetId)?input.targetId:base.targetId;
   const edge=brief.transitionGraph.find(e=>e.fromId===targetId&&e.toId===input.nextBallId&&(input.sectorId==null||e.sectorId===input.sectorId))||brief.transitionGraph.find(e=>e.fromId===targetId);
   const sector=brief.sectors.find(s=>s.id===input.sectorId&&s.targetId===(input.nextBallId??edge?.toId));
   return {task:tasks.includes(input.task)?input.task:base.task,targetId,nextBallId:sector?.targetId??edge?.toId??null,sectorId:sector?.id??edge?.sectorId??null,preserveIds:[...new Set((Array.isArray(input.preserveIds)?input.preserveIds:base.preserveIds||[]).filter(i=>brief.ballIds.includes(i)&&i!==targetId&&!(brief.roles?.hangingIds||[]).includes(i)))].slice(0,4),...(brief.ballIds.includes(input.hideBehindBallId)?{hideBehindBallId:input.hideBehindBallId}:{}),reason:typeof input.reason==='string'?input.reason.slice(0,180):undefined};};
  return {primaryIntent:normalize(raw.primaryIntent||raw,brief.defaultPrimary),fallbackIntent:normalize(raw.fallbackIntent,brief.defaultFallback),reason:typeof raw.reason==='string'?raw.reason.slice(0,180):'局部几何路线与下一杆走位'};
 }
 function directed(state,seeds,intent,g,brief=analyze(state,g)){
  const sector=brief.sectors.find(s=>s.id===intent.sectorId),shadow=brief.shadowZones.find(z=>intent.hideBehindBallId==null||z.hideBehindBallId===intent.hideBehindBallId),zone=['contain','need-snookers'].includes(intent.task)?shadow?.centre:sector?.centre;
  const attacking=['position','build','develop'].includes(intent.task),defensive=['contain','need-snookers'].includes(intent.task);
  const eligible=seeds.filter(c=>c.shot&&(intent.targetId==null||c.targetIndex===intent.targetId)&&(!attacking||c.kind==='attack')&&(!defensive||c.kind==='safety'));
  // Choose independent pot lanes before spending trials on spin; generator order interleaves safety and escape.
  const lanes=new Map();for(const c of eligible){const key=[c.targetIndex,c.pocketIndex,Math.atan2(c.shot.direction.z,c.shot.direction.x).toFixed(5)].join(':');if(!lanes.has(key))lanes.set(key,c);}
  const picked=[...lanes.values()].slice(0,defensive?7:4),out=[],groups=[];
  for(const c of picked){const target=state.balls.find(b=>b.i===c.targetIndex);if(!target)continue;
   const pocket=state.pockets[c.pocketIndex],length=pocket?dist(target,pocket):0,normal=length?{x:(pocket.x-target.x)/length,z:(pocket.z-target.z)/length}:c.shot.direction;
   const incoming=c.shot.direction,dot=incoming.x*normal.x+incoming.z*normal.z,tangent={x:incoming.x-dot*normal.x,z:incoming.z-dot*normal.z},want=zone?{x:zone.x-target.x,z:zone.z-target.z}:{x:0,z:0},wantLength=Math.hypot(want.x,want.z),along=want.x*normal.x+want.z*normal.z;
   const spin=Math.max(-.55,Math.min(.55,along/Math.max(.08,wantLength)*.55)),delta=zone?Math.min(.12,wantLength*.10):0,group=[];
   for(const [powerDelta,vertical] of [[0,0],[delta,spin],[delta+.06,spin*.65],[-.04,spin],[delta*.5,-spin*.5],[delta+.03,0]]){
    const outgoing={x:tangent.x+vertical*normal.x,z:tangent.z+vertical*normal.z},alignment=(outgoing.x*want.x+outgoing.z*want.z)/(Math.hypot(outgoing.x,outgoing.z)*wantLength||1);
    group.push({...c,directed:true,requiresTrace:true,intentTask:intent.task,destinationAlignment:alignment,label:'任务几何走位',shot:{...c.shot,power:Math.max(.08,Math.min(.85,c.shot.power+powerDelta)),vertical,side:0,elevation:vertical<0?.025*Math.PI:0}});}
   // Preserve a plain pot reference, then try the best predicted outgoing direction on each pocket.
   group.splice(1,group.length-1,...group.slice(1).sort((a,b)=>b.destinationAlignment-a.destinationAlignment));
   if(defensive){const originalVariant=eligible.find(s=>s.shot.power!==c.shot.power&&Math.abs(s.shot.direction.x-c.shot.direction.x)<1e-8&&Math.abs(s.shot.direction.z-c.shot.direction.z)<1e-8);
    if(originalVariant)group.unshift(originalVariant);}
   groups.push(group);
   if((c.kind==='escape'&&/库|cushion|bank/i.test(c.label||''))||c.contacts?.some(e=>e.kind==='cushion'))group.push(...[-.18,.18].map(side=>({...c,directed:true,requiresTrace:true,label:'库边适度侧旋走位',shot:{...c.shot,side,vertical:0,elevation:0}})));
  }
  for(let variant=0;variant<8;variant++)for(const group of groups)if(group[variant])out.push(group[variant]);
  if(zone&&['contain','need-snookers'].includes(intent.task)){
   const cue=state.balls.find(b=>live(b)&&b.n===0),target=state.balls.find(b=>b.i===intent.targetId);if(cue&&target){const d=dist(cue,target),axis={x:(target.x-cue.x)/d,z:(target.z-cue.z)/d};
    const variants=[];for(const thin of [-.94,-.8,-.55,.55,.8,.94]){const sum=(cue.r||.026)+(target.r||.026),aim={x:target.x-axis.z*thin*sum,z:target.z+axis.x*thin*sum},length=dist(cue,aim),direction={x:(aim.x-cue.x)/length,z:(aim.z-cue.z)/length};
     if(!g.clear(state,cue,aim,cue.r||.026,[cue.i,target.i]))continue;const n={x:(aim.x-target.x)/sum,z:(aim.z-target.z)/sum},dot=direction.x*n.x+direction.z*n.z,outgoing={x:direction.x-dot*n.x,z:direction.z-dot*n.z},want={x:zone.x-aim.x,z:zone.z-aim.z},alignment=(outgoing.x*want.x+outgoing.z*want.z)/(Math.hypot(outgoing.x,outgoing.z)*Math.hypot(want.x,want.z)||1);
     for(const power of [.18,.3,.45])variants.push({kind:'safety',targetIndex:target.i,hideBehindBallId:shadow?.hideBehindBallId,directed:true,requiresTrace:true,priority:alignment,label:'遮挡阴影薄球种子',shot:{direction,power,vertical:0,side:0,elevation:0}});}
    const shadows=variants.sort((a,b)=>b.priority-a.priority).slice(0,12),plain=out.splice(0);
    for(let i=0;i<Math.max(plain.length,shadows.length);i++){if(plain[i])out.push(plain[i]);if(shadows[i])out.push(shadows[i]);}}}
  return out.slice(0,28);
 }
 function destination(state,intent,brief){return ['contain','need-snookers'].includes(intent.task)?brief.shadowZones.find(z=>intent.hideBehindBallId==null||z.hideBehindBallId===intent.hideBehindBallId)?.centre:brief.sectors.find(s=>s.id===intent.sectorId)?.centre;}
 function refineIntent(state,candidate,result,intent,g,brief=analyze(state,g)){
  const zone=destination(state,intent,brief),cue=(result.nextBalls||result.balls||[]).find(b=>live(b)&&b.n===0),start=state.balls.find(b=>live(b)&&b.n===0);if(!zone||!cue||!start||!candidate.shot)return [];
  const distance=dist(cue,zone),travel=dist(start,cue),dx=cue.x-start.x,dz=cue.z-start.z,projection=travel>1e-6?((zone.x-cue.x)*dx+(zone.z-cue.z)*dz)/travel:distance;
  const correction=Math.max(-.12,Math.min(.12,projection/(Math.max(.1,travel)*2)*candidate.shot.power)),cushion=result.contacts?.some(c=>c.kind==='cushion'),base=candidate.shot;
  const target=state.balls.find(b=>b.i===candidate.targetIndex),direction=base.direction,forward=target?(zone.x-cue.x)*direction.x+(zone.z-cue.z)*direction.z:projection,spinCorrection=Math.sign(forward)*Math.min(.2,distance*.4);
  const specs=[[correction,0,0],[correction*.5,spinCorrection,0],[correction*1.4,-spinCorrection*.5,0],[-correction*.35,spinCorrection,0]];
  if(cushion)specs.push([correction*.5,0,-.16],[correction*.5,0,.16]);else specs.push([0,spinCorrection*1.25,0],[correction*.8,0,0]);
  return specs.map(([powerDelta,verticalDelta,side])=>({...candidate,parentCandidateId:candidate.id,directed:true,requiresTrace:true,destinationDistance:distance,refinement:'actual-destination-miss',shot:{...base,power:Math.max(.08,Math.min(.85,base.power+powerDelta)),vertical:Math.max(-.6,Math.min(.6,(base.vertical||0)+verticalDelta)),side:cushion?side:0,elevation:(base.vertical||0)+verticalDelta<0?.025*Math.PI:0}}));
 }
 function nextState(state,result){return {...state,balls:result.nextBalls||result.balls||[],rules:{...state.rules,...result.nextSnapshot?.rules,ballOn:result.adjudication?.nextBallOn??state.rules?.ballOn,freeBallNominee:null,nominatedColour:null}};}
 function compliance(state,expected,g){
  if(!expected)return {met:false,reason:'missing expectation'};const cue=state.balls?.find(b=>live(b)&&b.n===0),target=state.balls?.find(b=>live(b)&&b.i===expected.targetId);
  if(!cue||!target||!g.targets(state).some(b=>b.i===target.i))return {met:false,reason:'next target unavailable'};
  const position=g.sectorCheck(cue,expected.sector),route=g.attackRoutes(state,cue,[target]).some(r=>expected.sector?.pocketIndex==null||r.pocketIndex===expected.sector.pocketIndex);
  return {...position,routeAvailable:route,met:route,reason:route?'next route available':'next route blocked'};
 }
 function assess(state,candidate,result,intent,g,brief=analyze(state,g),options){
  const next=nextState(state,result),cue=next.balls.find(b=>live(b)&&b.n===0),sector=brief.sectors.find(s=>s.id===intent.sectorId),position=g.sectorCheck(cue,sector,result.trace),foul=!!(result.adjudication?.foul||result.adjudication?.foulCode),potted=result.potted||[];
  const expectedPotId=candidate?.potTargetIndex??intent.targetId;
  const scored=(result.adjudication?.score||0)>0&&(potted.includes(intent.targetId)||potted.includes(expectedPotId)),continues=result.adjudication?.continueBreak===true;
  const nextTargets=g.targets(next),nextRoutes=cue?g.attackRoutes(next,cue,nextTargets):[];
  const pockets=state.pockets||[],hasReds=(state.balls||[]).some(b=>live(b)&&b.n===1);
  let hasAlternative;
  const preserveConsumed=(intent.preserveIds||[]).filter(i=>{
   if(!potted.includes(i))return false;
   const obj=(state.balls||[]).find(b=>b.i===i);
   if(obj&&obj.n>=2&&(hasReds||(result.adjudication?.respots||[]).includes(i)))return false;
   if(obj&&pockets.some(p=>dist(obj,p)<=.22))return false;
   if(i===expectedPotId&&!foul&&continues){
    if(nextRoutes.length>0)return false;
    if(hasAlternative===undefined){const startCue=(state.balls||[]).find(b=>live(b)&&b.n===0);hasAlternative=!!startCue&&g.attackRoutes(state,startCue,g.targets(state)).some(r=>r.targetIndex!==expectedPotId&&(r.cut||0)>=.45);}
    if(!hasAlternative)return false;
   }
   return true;
  }).length;
  const nextTarget=next.balls.find(b=>live(b)&&b.i===intent.nextBallId),targetPositionChanged=!!(sector&&nextTarget&&dist(nextTarget,sector.origin)>(nextTarget.r||.026));
  const route=sector&&cue&&!targetPositionChanged?g.attackRoutes(next,cue,nextTargets.filter(b=>b.i===intent.nextBallId)).some(r=>r.pocketIndex===sector.pocketIndex):false;
  const hidden=cue&&nextTargets.length>0&&nextTargets.every(t=>g.visibleEdges(next,cue,t)===0);
  let developed=false;
  if(!foul&&scored&&continues&&cue){
   const clusterIds=candidate?.development?.clusterIds||brief.problemOrder||[],contact=result.contacts?.some(c=>clusterIds.includes(c.ballIndex));
   if(contact&&clusterIds.some(i=>{const a=state.balls.find(b=>b.i===i),b=next.balls.find(b=>live(b)&&b.i===i);return a&&b&&dist(a,b)>(a.r||.026)*2;})){
    const baseline={...state,balls:state.balls.filter(b=>!potted.includes(b.i))},beforeOpen=new Set(g.attackRoutes(baseline,cue,baseline.balls.filter(b=>live(b)&&b.n===1)).map(r=>r.targetIndex)),afterOpen=new Set(g.attackRoutes(next,cue,next.balls.filter(b=>live(b)&&b.n===1)).map(r=>r.targetIndex));
    const freed=clusterIds.some(i=>afterOpen.has(i)&&!beforeOpen.has(i)),insuranceIds=candidate?.development?.insuranceIds||intent.preserveIds||[];
    developed=freed&&(insuranceIds.some(i=>afterOpen.has(i)&&!clusterIds.includes(i))||(!!candidate?.development?.powerSplit&&!insuranceIds.length));
   }
  }
  const defensive=['contain','need-snookers'].includes(intent.task);
  const actor=state.rules?.playerIndex??0,nextActor=result.nextContext?.playerIndex??result.nextSnapshot?.rules?.playerIndex??(continues?actor:1-actor),handedOver=nextActor!==actor&&!continues&&(result.adjudication?.score||0)<=0&&potted.length===0;
  const zone=destination(state,intent,brief),destinationDistance=cue&&zone?dist(cue,zone):null;
  const b=state.bounds,fullTable=b&&(b.maxX-b.minX)>2.5,scale=b?Math.hypot(b.maxX-b.minX,b.maxZ-b.minZ):2;
  const cueBaulk=b&&cue?Math.max(0,Math.min(1,1-(cue.x-b.minX)/(b.maxX-b.minX))):0;
  const rail=b&&cue?Math.max(0,Math.min(1,1-Math.min(cue.x-b.minX,b.maxX-cue.x,cue.z-b.minZ,b.maxZ-cue.z)/(.12*scale))):0;
  const containSafe=!fullTable||cueBaulk>=.52||rail>=.45||hidden||(destinationDistance!==null&&destinationDistance<=.28);
  const met=!foul&&(defensive?(handedOver&&(intent.task==='need-snookers'?hidden:nextRoutes.length===0&&containSafe)):intent.task==='escape'?(result.firstHits||[]).some(i=>g.targets(state).some(b=>b.i===i)):intent.task==='develop'?!!developed:scored&&continues&&nextRoutes.length>0);
  const qFn=r=>Math.max(0,Math.min(1,((r.cut||.15)**1.4)/(1+(r.travel||0)/1.8)));
  const distinctNext=[],seenNext=new Set();for(const r of nextRoutes.slice().sort((a,b)=>qFn(b)-qFn(a)))if(!seenNext.has(r.targetIndex)){distinctNext.push(r);seenNext.add(r.targetIndex);if(distinctNext.length===3)break;}
  const mobilityBonus=scored&&continues&&!foul?Math.min(4.5,2.8*(distinctNext[0]?qFn(distinctNext[0]):0)+1.1*(distinctNext[1]?qFn(distinctNext[1]):0)+.5*(distinctNext[2]?qFn(distinctNext[2]):0)):0;
  const sectorProx=scored&&continues&&!foul&&sector&&cue?Math.max(0,1-dist(cue,sector.centre)/.55)*(route?1.8:.6):0;
  let expectedNext=null;
  if(options?.expectedNext!==false&&scored&&continues&&sector&&route&&(position.met||!distinctNext.length)){
   const edge=g.transitionGraph(next,24).find(e=>e.fromId===intent.nextBallId);
   expectedNext={targetId:intent.nextBallId,sector:{...sector,axis:{...sector.axis},origin:{...sector.origin},centre:{...sector.centre}},preserveIds:(intent.preserveIds||[]).filter(i=>next.balls.some(b=>live(b)&&b.i===i)),intent:edge?{task:'position',targetId:edge.fromId,nextBallId:edge.toId,sectorId:edge.sectorId,preserveIds:(intent.preserveIds||[]).filter(i=>i!==edge.fromId)}:undefined};
  }else if(options?.expectedNext!==false&&scored&&continues&&!foul&&cue&&distinctNext.length){
   const graph=g.transitionGraph(next,24),bestR=distinctNext[0],nb=next.balls.find(x=>live(x)&&x.i===bestR.targetIndex);
   const edge=graph.find(e=>e.fromId===bestR.targetIndex)||graph[0];
   if(nb&&edge){
    const d=Math.max(.08,dist(nb,cue)),ax={x:(cue.x-nb.x)/d,z:(cue.z-nb.z)/d};
    expectedNext={targetId:nb.i,sector:{id:`opportunistic-${nb.i}-${bestR.pocketIndex}`,targetId:nb.i,pocketIndex:bestR.pocketIndex,origin:{x:nb.x,z:nb.z},axis:ax,centre:{x:cue.x,z:cue.z},distance:d,minDistance:Math.max(.05,d-.18),maxDistance:d+.18,angleTolerance:.32,arrivalTolerance:.85},preserveIds:(intent.preserveIds||[]).filter(i=>next.balls.some(x=>live(x)&&x.i===i)),intent:{task:'position',targetId:edge.fromId,nextBallId:edge.toId,sectorId:edge.sectorId,preserveIds:(intent.preserveIds||[]).filter(i=>i!==edge.fromId)}};
   }
  }
  // Intent is planning metadata. Value is assigned once, in the shared points-based policy.
  const scoreDelta=0;
  return {met,destinationDistance,scoreDelta,features:{visitTask:intent.task,intentMet:met,destinationDistance,cueSectorReached:position.met,arrivalAligned:position.arrivalAligned,arrivalAngle:position.arrivalAngle,cueSectorAngle:position.angle,cueSectorDistance:position.distance,nextRouteAvailable:!!route,targetPositionChanged,snookerAchieved:!!hidden,handedOver,problemHandled:!!developed,preserveConsumed,mobilityBonus},expectedNext};
 }
 function rank(state,candidate,result,intent,g,brief){return assess(state,candidate,result,intent,g,brief);}
 return {analyze,normalizePlan,directed,refineIntent,assess,compliance,rank};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLTacticalBrain;

