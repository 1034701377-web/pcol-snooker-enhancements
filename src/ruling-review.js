/* Review an immutable delivered stroke, never a new aim or execution-error draw.
 * Two native replays are corroboration, not independent votes. Incomplete or
 * physically divergent replays cannot replace what happened on the live table. */
const PCOLRulingReview=(()=>{
  const setKey=xs=>[...new Set(xs)].sort((a,b)=>a-b).join(',');
  const verdictKey=r=>JSON.stringify([r.foulCode,r.score,r.nextBallOn,setKey(r.respots),r.requiresInHand]);
  function samePhysical(a,b){
    return setKey(a.potted)===setKey(b.potted)&&setKey(a.outOfBounds)===setKey(b.outOfBounds)&&
      a.balls.every(ball=>{const other=b.balls.find(v=>v.i===ball.i);
        return other&&ball.active===other.active&&(!ball.active||Math.hypot(ball.x-other.x,ball.y-other.y,ball.z-other.z)<1e-5);});
  }
  async function review(evidence,simulate){
    const passes=[];
    for(let i=0;i<2;i++){
      const r=await simulate({snapshot:evidence.snapshot,stroke:evidence.stroke,
        options:{maxWallMs:2500,maxSteps:15000,trace:false}});
      passes.push({status:r.status,elapsedMs:r.elapsedMs,steps:r.steps,firstHits:r.firstHits,potted:r.potted,
        jump:r.jump,adjudication:r.adjudication,physicalMatch:samePhysical(evidence,r)});
      if(r.status!=='complete'||!r.adjudication||r.jump.indeterminate||!passes[i].physicalMatch)
        return {status:'inconclusive',reason:'Replay evidence did not match the live table; original ruling stands.',passes};
      if(evidence.original.cueStrikes>1&&r.adjudication.cueStrikes!==evidence.original.cueStrikes)
        return {status:'inconclusive',reason:'Multiple tip contacts cannot be reconstructed from a single replay; original ruling stands.',passes};
    }
    if(verdictKey(passes[0].adjudication)!==verdictKey(passes[1].adjudication))
      return {status:'inconclusive',reason:'Replay passes were inconclusive; original ruling stands.',passes};
    const result=passes[0].adjudication,changed=verdictKey(result)!==verdictKey(evidence.original);
    return {status:changed?'corrected':'upheld',result,jump:passes[0].jump,firstHits:passes[0].firstHits,passes,
      reason:changed?'Both physics replays matched; ruling updated.':'Both physics replays confirmed the original ruling.'};
  }
  return {review,samePhysical};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLRulingReview;
