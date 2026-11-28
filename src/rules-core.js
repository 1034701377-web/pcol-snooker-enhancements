/* PCOL rule helpers. x/z are cloth coordinates; y is height. No game mutation.
 * WPBSA 2024-25: definitions 17/20/21, play 3/4/7/8/11/12/14.
 * https://wpbsa.com/wp-content/uploads/2198_WPBSA-Rulebook-2024-25.pdf
 */
const PCOLCore = (() => {
  'use strict';
  const RADIUS = 0.02625;
  const RED = 2, COLOUR_ALL = 252;
  const FOUL = Object.freeze({MISS:1, FIRST_HIT:2, POTTING:4, CUE_POTTED:8, OFF_TABLE:16, JUMP:32, FREE_BALL_SNOOKER:64, PUSH:128, DOUBLE_HIT:256});
  // Referee tolerance: the observed 0.188 mm resting gap counts as touching.
  // Keep physical spotting clearance independent of this judgement tolerance.
  const CONTACT_EPS = 1e-5, TOUCH_EPS = 2e-4;
  const unique = a => [...new Set(a)];
  const radius = (b, fallback = RADIUS) => b.r > 0 ? b.r : fallback;
  const hypot2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const active = b => b.active !== false;
  const ballOnNumbers = mask => [1,2,3,4,5,6,7].filter(n => (mask & (1 << n)) !== 0);

  // PCOL's x axis runs from Baulk to the black end. Leave a small gap beyond
  // the touching tolerance, and only consider Baulk after the top side is full.
  function pinkRespotX(balls, pink, minX, maxX) {
    const intervals=[];
    for(const b of balls){
      if(!active(b)||b.i===pink.i)continue;
      const rr=radius(pink)+radius(b)+2*CONTACT_EPS;
      const across=(b.y-pink.y)**2+(b.z-pink.z)**2;
      if(across>=rr*rr)continue;
      const half=Math.sqrt(rr*rr-across);
      intervals.push([b.x-half,b.x+half]);
    }
    intervals.sort((a,b)=>a[0]-b[0]);
    const blocked=[];
    for(const range of intervals){
      const last=blocked[blocked.length-1];
      if(last&&range[0]<last[1])last[1]=Math.max(last[1],range[1]);
      else blocked.push(range);
    }
    let x=pink.x;
    for(const [left,right] of blocked){
      if(x<=left)break;
      if(x<right)x=right;
    }
    if(x<=maxX)return x;
    x=pink.x;
    for(let i=blocked.length-1;i>=0;i--){
      const [left,right]=blocked[i];
      if(x>=right)break;
      if(x>left)x=left;
    }
    return x>=minX?x:null;
  }

  function touchingStatus({balls,ballOn,nominatedColour=null,freeBallNominee=null}) {
    const cue=balls.find(b=>b.n===0 && active(b));
    const touched=cue?balls.filter(b=>b.n>0 && active(b) && Math.hypot(cue.x-b.x,cue.y-b.y,cue.z-b.z)<=radius(cue)+radius(b)+TOUCH_EPS):[];
    const on=ballOn===COLOUR_ALL?(nominatedColour?[nominatedColour]:[]):ballOnNumbers(ballOn);
    const eligible=freeBallNominee!=null?touched.filter(b=>b.i===freeBallNominee):touched.filter(b=>on.includes(b.n));
    return {indices:touched.map(b=>b.i),eligibleIndices:eligible.map(b=>b.i),deemedHit:eligible.length>0,requiresColourDeclaration:ballOn===COLOUR_ALL && touched.some(b=>b.n>=2),tolerance:TOUCH_EPS};
  }

  function remainingPoints(balls, ballOn, {freeBall = false} = {}) {
    if (!ballOn || ballOn === 65535) return 0;
    const live = balls.filter(b => active(b) && b.n > 0);
    const reds = live.filter(b => b.n === 1).length;
    let maximum = reds || ballOn === COLOUR_ALL ? reds * 8 + 27 + (ballOn === COLOUR_ALL ? 7 : 0) : live.filter(b => b.n >= 2).reduce((sum,b) => sum+b.n,0);
    if (freeBall) maximum += ballOn === RED ? 8 : ballOn === COLOUR_ALL ? 7 : ballOnNumbers(ballOn)[0] || 0;
    return maximum;
  }

  // User-requested optional concession threshold, not a mandatory match rule.
  function concessionStatus({balls, ballOn, scores, playerIndex, freeBall = false, threshold = 1}) {
    const maximum = remainingPoints(balls,ballOn,{freeBall});
    const valid = scores.length === 2 && (playerIndex === 0 || playerIndex === 1) && ballOn > 0 && ballOn !== 65535;
    const deficit = valid ? scores[1-playerIndex]-scores[playerIndex] : 0;
    const excess = deficit-maximum;
    return {eligible:valid && excess >= threshold,playerIndex,remaining:maximum,deficit,excess,threshold};
  }

  /** User-customised early finish, separate from the official final-black rule.
   * Supply settled post-stroke balls/scores, including foul penalties and respots.
   * A known free-ball opportunity adds its possible points; unresolved review
   * cannot establish an early finish. Omit actor/continueBreak for a stable turn.
   * At 17 over only the leader's legal scoring break may continue. The separate
   * blackLeadThreshold is a score lead (default 8), not points over the table.
   * On the last Black, playerIndex is the incoming player: the leader keeps
   * their shot, including after potting Pink; the trailing player's turn ends it.
   */
  function earlyFrameOutcome({balls,ballOn,scores,playerIndex=null,actor=null,continueBreak=false,freeBall=false,freeBallReview=false,threshold=17,blackLeadThreshold=8}) {
    if(!Array.isArray(balls)||!Array.isArray(scores)||scores.length!==2||!scores.every(Number.isFinite)||
      !ballOn||ballOn===65535||freeBallReview||freeBall==null||scores[0]===scores[1])return null;
    const winner=scores[0]>scores[1]?0:1,loser=1-winner;
    const deficit=scores[winner]-scores[loser],remaining=remainingPoints(balls,ballOn,{freeBall}),excess=deficit-remaining;
    const live=balls.filter(b=>b.n>0&&active(b));
    if(ballOn===128&&live.length===1&&live[0].n===7&&Number.isFinite(blackLeadThreshold)&&deficit>=blackLeadThreshold)
      return playerIndex===loser?{winner,loser,deficit,remaining,excess,threshold:blackLeadThreshold,reason:'black-lead'}:null;
    if(Number.isFinite(threshold)&&excess>=threshold&&!(actor===winner&&continueBreak===true))
      return {winner,loser,deficit,remaining,excess,threshold,reason:'excess-threshold'};
    return null;
  }

  // Earliest intersection of a cue-centre ray with a ball's expanded disc.
  function rayBlocker(cue, direction, length, b, cueRadius, eps) {
    const dx = b.x - cue.x, dz = b.z - cue.z;
    const projection = dx * direction.x + dz * direction.z;
    const rr = cueRadius + radius(b);
    const perpendicular2 = dx * dx + dz * dz - projection * projection;
    if (perpendicular2 >= rr * rr - eps || projection + rr < 0) return false;
    const enter = projection - Math.sqrt(Math.max(0, rr * rr - perpendicular2));
    return enter < length - eps && projection + Math.sqrt(Math.max(0, rr * rr - perpendicular2)) > eps;
  }

  /** Both extreme physical contacts must be available on at least one ball on.
   * Cushions and other balls on cannot cause a snooker under definition 17.
   * options.inHand requires an all-positions proof which this helper does not
   * attempt: it returns null, never true based on a finite sample of the D.
   * Effective blockers are returned for the free-ball safety restriction.
   */
  function isSnookered(balls, ballOn, cuePosition, options = {}) {
    if (options.inHand) return {snookered:null, indeterminate:true, clearTargets:[], details:[], effectiveSnookeringBalls:[], reason:'All legal cue positions in the D must be considered.'};
    const cue = cuePosition || balls.find(b => b.n === 0 && active(b));
    const on = ballOnNumbers(ballOn);
    const targets = balls.filter(b => active(b) && on.includes(b.n));
    if (!cue || targets.length === 0) return {snookered:null, indeterminate:true, clearTargets:[], details:[], effectiveSnookeringBalls:[], reason:'Cue position or ball on unavailable.'};
    const rc = radius(cue, options.radius || RADIUS), eps = options.epsilon || 1e-8;
    const byIndex = new Map(balls.map(b => [b.i, b]));
    const blockers = balls.filter(b => active(b) && b.n > 0 && !on.includes(b.n));
    const nearest = ids => {
      if (!ids.length) return [];
      const distances = ids.map(i => hypot2(cue, byIndex.get(i)));
      const min = Math.min(...distances);
      return ids.filter((_, k) => Math.abs(distances[k] - min) <= eps);
    };
    const details = targets.map(target => {
      const distance = hypot2(cue, target), rr = rc + radius(target);
      if (distance <= rr + eps) return {target:target.i, indeterminate:true, leftBlockedBy:[], rightBlockedBy:[], effective:[]};
      const angle = Math.atan2(target.z - cue.z, target.x - cue.x);
      const halfAngle = Math.asin(Math.min(1, rr / distance));
      const travel = Math.sqrt(distance * distance - rr * rr);
      const edge = sign => {
        const theta = angle + sign * halfAngle;
        const direction = {x:Math.cos(theta), z:Math.sin(theta)};
        return blockers.filter(b => rayBlocker(cue, direction, travel, b, rc, eps)).map(b => b.i);
      };
      const leftBlockedBy = edge(1), rightBlockedBy = edge(-1);
      const effective = unique([...nearest(leftBlockedBy), ...nearest(rightBlockedBy)]);
      return {target:target.i, leftBlockedBy, rightBlockedBy, effective, clear:leftBlockedBy.length === 0 && rightBlockedBy.length === 0};
    });
    const clearTargets = details.filter(d => d.clear).map(d => d.target);
    const indeterminate = !clearTargets.length && details.some(d => d.indeterminate);
    const snookered = clearTargets.length ? false : indeterminate ? null : true;
    let effectiveSnookeringBalls = snookered ? details[0].effective.slice() : [];
    for (const d of details) effectiveSnookeringBalls = effectiveSnookeringBalls.filter(i => d.effective.includes(i));
    return {snookered, indeterminate, clearTargets, details, effectiveSnookeringBalls};
  }

  /** Proves visibility of any part of a legal ball, not both extreme edges.
   * Ray collision order can only change at disc tangent angles or the angles
   * of expanded-disc intersections. Test each angular cell plus its boundaries.
   * This handles arbitrarily narrow positive gaps without a fixed angle grid.
   */
  function hasDirectHit(balls, ballOn, cuePosition, options = {}) {
    const unknown=reason=>({hasDirectHit:null,indeterminate:true,target:null,direction:null,reason});
    if(options.inHand) return unknown('All legal cue positions in the D must be considered.');
    const cue=cuePosition || balls.find(b=>b.n===0 && active(b));
    if(!cue) return unknown('Cue position unavailable.');
    const on=ballOnNumbers(ballOn), rc=radius(cue,options.radius || RADIUS),eps=options.epsilon || 1e-9;
    const objects=balls.filter(b=>b.n>0 && active(b));
    const canHit=b=>options.targetIndex==null?on.includes(b.n):b.i===options.targetIndex;
    if(!objects.some(canHit)) return unknown('Ball on unavailable.');
    const circles=objects.map(b=>({b,x:b.x-cue.x,z:b.z-cue.z,r:rc+radius(b)}));
    const tau=2*Math.PI,normal=a=>(a%tau+tau)%tau;
    const angles=[];
    let touching=false;
    for(const c of circles) {
      const d=Math.hypot(c.x,c.z);
      if(d<=c.r+eps){touching=true;continue;}
      const angle=Math.atan2(c.z,c.x),h=Math.asin(c.r/d);
      angles.push(normal(angle-h),normal(angle+h),normal(angle));
    }
    for(let i=0;i<circles.length;i++) for(let j=i+1;j<circles.length;j++) {
      const a=circles[i],b=circles[j],dx=b.x-a.x,dz=b.z-a.z,d=Math.hypot(dx,dz);
      if(d<=eps || d>a.r+b.r+eps || d<Math.abs(a.r-b.r)-eps)continue;
      const along=(a.r*a.r-b.r*b.r+d*d)/(2*d),height=Math.sqrt(Math.max(0,a.r*a.r-along*along));
      const x=a.x+along*dx/d,z=a.z+along*dz/d;
      angles.push(normal(Math.atan2(z+height*dx/d,x-height*dz/d)),normal(Math.atan2(z-height*dx/d,x+height*dz/d)));
    }
    angles.sort((a,b)=>a-b);
    const candidates=angles.slice();
    for(let i=0;i<angles.length;i++)candidates.push(normal((angles[i]+(i+1<angles.length?angles[i+1]:angles[0]+tau))/2));
    for(const angle of candidates) {
      const direction={x:Math.cos(angle),z:Math.sin(angle)};
      const entries=[];
      for(const c of circles) {
        const projection=c.x*direction.x+c.z*direction.z;
        const discriminant=c.r*c.r-(c.x*c.x+c.z*c.z-projection*projection);
        if(discriminant < -eps) continue;
        const root=Math.sqrt(Math.max(0,discriminant)),near=projection-root,far=projection+root;
        if(far<eps)continue;
        entries.push({i:c.b.i,n:c.b.n,t:Math.max(0,near)});
      }
      if(!entries.length)continue;
      const nearest=Math.min(...entries.map(e=>e.t));
      const first=entries.filter(e=>Math.abs(e.t-nearest)<=eps);
      if(first.every(canHit) && nearest>eps) {
        const point={x:cue.x+direction.x*nearest,y:cue.y,z:cue.z+direction.z*nearest};
        if(options.isPathClear && !options.isPathClear(cue,point))continue;
        return {hasDirectHit:true,indeterminate:false,target:first[0].i,direction,contactPoint:point,reason:'Direct first contact with a ball on is available.'};
      }
    }
    if(touching) return unknown('Cue is touching or overlapping an object; touching-ball ruling required.');
    return {hasDirectHit:false,indeterminate:false,target:null,direction:null,reason:'Every straight ray to a ball on first meets a ball not on.'};
  }

  // Rule 14(d) asks for a straight *central* contact. When Reds are on,
  // other Reds do not conceal a Red's diameter for the purpose of this test.
  function centralContact(balls,mask,targetIndex,touched,isPathClear) {
    const cue=balls.find(b=>b.n===0&&active(b));
    if(!cue)return false;
    const targets=balls.filter(b=>active(b)&&b.n>0&&(targetIndex!=null?b.i===targetIndex:!!(mask&(1<<b.n))));
    return targets.some(t=>{
      if(touched.includes(t.i))return true;
      const d=hypot2(t,cue),travel=d-radius(cue)-radius(t);
      if(travel<=TOUCH_EPS)return false;
      const dx=(t.x-cue.x)/d,dz=(t.z-cue.z)/d;
      if(isPathClear&&!isPathClear(cue,{x:cue.x+dx*travel,y:cue.y,z:cue.z+dz*travel}))return false;
      return !balls.some(b=>{
        if(!active(b)||b.n===0||b.i===t.i||(targetIndex==null&&mask===RED&&b.n===1))return false;
        const x=b.x-cue.x,z=b.z-cue.z,along=x*dx+z*dz;
        if(along<=0)return false; // a touching ball behind the ray is played away from
        const nearest=Math.min(along,travel);
        return Math.hypot(x-nearest*dx,z-nearest*dz)<=radius(cue)+radius(b)+1e-9;
      });
    });
  }

  function assessMiss({before,result,needsSnookers=false,repeat=false,isPathClear}) {
    const ordinary={miss:false,reviewMiss:false,fullBall:false};
    if(!(result.foulCode&(FOUL.MISS|FOUL.FIRST_HIT))||result.touching?.deemedHit)return ordinary;
    const {balls,context,freeBallNominee}=before,mask=context.ballOn;
    const on=mask===COLOUR_ALL?before.nominatedColour??result.ballOnUsed:ballOnNumbers(mask)[0];
    const touched=before.touching||touchingStatus({balls,ballOn:mask,nominatedColour:on,freeBallNominee});
    const actual=b=>freeBallNominee!=null?b.i===freeBallNominee:b.n===on;
    if(touched.deemedHit||balls.some(b=>actual(b)&&result.firstHits?.includes(b.i)))return ordinary;
    // The previous 14(d) call and replacement already established this layout.
    if(repeat)return {miss:true,reviewMiss:false,fullBall:true};
    // In ordinary play assume the striker attempted the escape in good faith.
    if(needsSnookers)return ordinary;
    const nominee=freeBallNominee!=null?balls.find(b=>b.i===freeBallNominee):null;
    const eligible=nominee?1<<nominee.n:mask;
    const fullBall=centralContact(balls,eligible,nominee?.i,touched.indices,isPathClear);
    const direct=fullBall||hasDirectHit(balls,eligible,undefined,{targetIndex:nominee?.i,isPathClear}).hasDirectHit===true;
    if(direct)return {miss:true,reviewMiss:false,fullBall};
    // Failure from the chosen in-hand position cannot prove every point of the D blocked;
    // bank-shot feasibility, best effort and strength in an impossible escape are referee decisions.
    return {miss:false,reviewMiss:true,fullBall:false,reviewReason:context.inHand?'in-hand':'effort'};
  }

  // Nominate BEFORE the stroke from the current horizontal aim, never from its
  // eventual outcome. A farther ball on the same ray cannot obscure the intent
  // to hit the nearer ball. Touching/tangent/tied contacts need a declaration.
  function inferColour(balls, direction) {
    const unknown = reason => ({colour:null,ballIndex:null,reason});
    const cue = balls.find(b => b.n === 0 && active(b));
    const length = Math.hypot(direction?.x, direction?.z);
    if (!cue || !Number.isFinite(length) || length < 1e-9) return unknown('invalid-aim');
    const dx = direction.x / length, dz = direction.z / length, entries = [];
    for (const b of balls) {
      if (!active(b) || b.n < 1) continue;
      const x = b.x-cue.x, z = b.z-cue.z, rr = radius(cue)+radius(b);
      if (Math.hypot(x,z) <= rr+1e-8) return unknown('touching');
      const projection = x*dx+z*dz;
      const disc = rr*rr-(x*x+z*z-projection*projection);
      if (projection <= 0 || disc < -1e-12) continue;
      entries.push({b,t:projection-Math.sqrt(Math.max(0,disc)),tangent:disc <= 1e-12});
    }
    entries.sort((a,b) => a.t-b.t);
    if (!entries.length) return unknown('no-direct-target');
    const first = entries[0];
    if (first.tangent || entries[1] && entries[1].t-first.t < 1e-7) return unknown('ambiguous');
    if (first.b.n < 2) return unknown('blocked-by-red');
    return {colour:first.b.n,ballIndex:first.b.i,reason:'direct'};
  }

  function lerp(a, b, u) { return {x:a.x+(b.x-a.x)*u, y:a.y+(b.y-a.y)*u, z:a.z+(b.z-a.z)*u}; }
  function sampleBall(sample, b, indexed) {
    if (!sample.balls) return b;
    // Only rows whose IDs exactly match every array index may bypass find.
    // Other rows retain its first-match behavior, including duplicate IDs.
    const found = indexed && Number.isInteger(b.i) && b.i>=0 && b.i<sample.balls.length ? sample.balls[b.i] : sample.balls.find(v => v.i === b.i);
    return found || {...b,active:false};
  }
  function traceReader(trace) {
    if(typeof trace.readCue==='function' && typeof trace.readBall==='function')
      return {length:trace.length,cue:(k,out)=>trace.readCue(k,out),ball:(k,b,out)=>trace.readBall(k,b,out),hasBalls:()=>true,
        airborneSpans:typeof trace.airborneSpans==='function'?floor=>trace.airborneSpans(floor):null};
    // Validate only legacy rows actually used by the airborne ranges.
    // Non-indexed/duplicate IDs retain first-match and missing-ball behavior.
    const indexedRows=new Uint8Array(trace.length);
    function ball(k,b) {
      if(!indexedRows[k]) {
        const row=trace[k].balls;
        let indexed=!!row;
        if(row)for(let i=0;i<row.length;i++)if(!row[i]||row[i].i!==i){indexed=false;break;}
        indexedRows[k]=indexed?2:1;
      }
      return sampleBall(trace[k],b,indexedRows[k]===2);
    }
    return {length:trace.length,cue:k=>trace[k],ball,hasBalls:k=>!!trace[k].balls};
  }
  function airborneSpans(reader,floor) {
    if(reader.airborneSpans)return reader.airborneSpans(floor);
    const spans=[],point={};
    let previousY=reader.cue(0,point).y,start=-1;
    for(let k=1;k<reader.length;k++) {
      const y=reader.cue(k,point).y;
      if(!(previousY<=floor&&y<=floor)){if(start<0)start=k-1;}
      else if(start>=0){spans.push(start,k-1);start=-1;}
      previousY=y;
    }
    if(start>=0)spans.push(start,reader.length-1);
    return spans;
  }
  function ballAt(reader, b, t) {
    const a={},next={},objectA={},objectB={};
    let j = 0;
    while (j + 1 < reader.length && reader.cue(j+1,next).t < t) j++;
    if (j + 1 === reader.length) return reader.ball(j,b,objectA);
    const current=reader.cue(j,a),following=reader.cue(j+1,next);
    const u = Math.max(0, Math.min(1, (t-current.t) / (following.t-current.t || 1)));
    return lerp(reader.ball(j,b,objectA),reader.ball(j+1,b,objectB),u);
  }

  // Relative swept-disc overlap, retaining only points with the cue above
  // the object's surface. Merely lifting the cue/using masse is not a foul.
  function sweptOver(a, b, objectA, objectB, rr, eps, floor=-Infinity) {
    const py=a.y-objectA.y,vy=b.y-objectB.y-py,endY=py+vy;
    // Use the same relative-height interpolation as below, including its
    // rounded endpoint. A finite linear segment cannot rise above both ends.
    // Non-finite inputs retain the original conservative geometry path.
    if(Number.isFinite(py)&&Number.isFinite(vy)&&Number.isFinite(endY)&&py<=eps&&endY<=eps)return null;
    const px=a.x-objectA.x,pz=a.z-objectA.z;
    const vx=b.x-objectB.x-px,vz=b.z-objectB.z-pz;
    const limit2=(rr-eps)*(rr-eps);
    const A = vx*vx+vz*vz, B = 2*(px*vx+pz*vz), C = px*px+pz*pz-limit2;
    let lo = 0, hi = 1;
    if (A < eps*eps) { if (C >= 0) return null; }
    else {
      const D = B*B-4*A*C;
      if (D <= 0) return null;
      lo = Math.max(0,(-B-Math.sqrt(D))/(2*A));
      hi = Math.min(1,(-B+Math.sqrt(D))/(2*A));
      if (lo > hi) return null;
    }
    if(a.y<=floor&&b.y<=floor)return null;
    if(a.y<=floor)lo=Math.max(lo,(floor-a.y)/(b.y-a.y));
    if(b.y<=floor)hi=Math.min(hi,(floor-a.y)/(b.y-a.y));
    if(lo>=hi)return null;
    // Total distance squared is convex. Endpoints and horizontal closest
    // approach catch above-surface passage without treating overlap caused
    // by the collision solver's penetration tolerance as an illegal jump.
    const near = A > 0 ? Math.max(lo,Math.min(hi,-B/(2*A))) : (lo+hi)/2;
    for (let i=0;i<4;i++) {
      const u=i===0?near:i===1?(lo+hi)/2:i===2?lo+(hi-lo)*1e-4:hi-(hi-lo)*1e-4;
      const qx=px+u*vx, qy=py+u*vy, qz=pz+u*vz;
      const horizontal2 = qx*qx+qz*qz;
      if (qy > eps && horizontal2 < limit2 && horizontal2+qy*qy >= limit2) return {u,position:lerp(a,b,u)};
    }
    return null;
  }

  /** Physics-step trace; optional trace[k].balls records moving object centres.
   * contactEvents: {t,ballIndex,legal?}; cushions: {t,kind:'cushion'}.
   * legal is only needed for exception 20(c). Missing legal metadata is treated
   * conservatively; other rule checks still reject an illegal first hit.
   * Borderline/unfinished airborne paths are indeterminate, not auto-penalised.
   */
  function evaluateJump(trace, ballsAtStart, contactEvents = [], fallbackRadius = RADIUS) {
    if (!trace || trace.length < 2) return {foul:false, offendingBalls:[], reason:'Insufficient trajectory.', indeterminate:true, details:[]};
    const reader=traceReader(trace);
    const cue = ballsAtStart.find(b => b.n === 0) || {r:fallbackRadius,...reader.cue(0,{})};
    const rc = radius(cue,fallbackRadius), eps = Math.max(1e-6,rc*0.002);
    const groundY = cue.y;
    // A cue on the cloth can sit above a potted ball descending below it.
    // The original endpoint comparison excludes exactly those grounded
    // segments before examining any target, once for the entire stroke.
    const spans=airborneSpans(reader,groundY+eps);
    if(!spans.length)return {foul:false,offendingBalls:[],reason:'No illegal jump found.',indeterminate:false,details:[]};
    const events = contactEvents.slice().sort((a,b) => a.t-b.t);
    const objects = ballsAtStart.filter(b => b.n > 0 && active(b));
    const touching = new Set(objects.filter(b => Math.hypot(cue.x-b.x,cue.y-b.y,cue.z-b.z) <= rc+radius(b,fallbackRadius)+eps).map(b => b.i));
    const contacts = events.filter(e => e.ballIndex != null && objects.some(b => b.i === e.ballIndex));
    const first = contacts[0];
    const offendingBalls = [], details = [];
    let indeterminate = false;
    const cueA={},cueB={},objectA={},objectB={},takeoff={},landing={};
    for (const object of objects) {
      const passages=[];
      for(let span=0;span<spans.length;span+=2) {
      let wasOver=false;
      const begin=spans[span],end=spans[span+1];
      let previous=reader.ball(begin,object,begin%2?objectB:objectA);
      for (let k=begin;k<end;k++) {
        const a=reader.cue(k,cueA),b=reader.cue(k+1,cueB),oa=previous,ob=reader.ball(k+1,object,k%2?objectA:objectB);
        previous=ob;
        if (oa.active === false || ob.active === false) {wasOver=false;continue;}
        const over=sweptOver(a,b,oa,ob,rc+radius(object,fallbackRadius),eps,groundY+eps);
        if (over && !wasOver) passages.push({k,t:a.t+(b.t-a.t)*over.u,position:over.position});
        wasOver=!!over;
      }
      }
      for(const passage of passages) {
      const detail = {ballIndex:object.i,t:passage.t};
      if (first && first.t <= passage.t && first.ballIndex !== object.i && !touching.has(first.ballIndex)) {
        details.push({...detail,exception:'20(a): first hit another non-touching object ball.'});
        continue;
      }
      const prior = contacts.find(e => e.ballIndex===object.i && e.t<=passage.t && !touching.has(e.ballIndex));
      if (prior && prior.legal !== false && events.some(e => e.t > prior.t && e.t < passage.t && (e.kind==='cushion' || (e.ballIndex!=null && e.ballIndex!==object.i)))) {
        details.push({...detail,exception:'20(c): returned after object/cushion contact.'});
        continue;
      }
      // Find the takeoff and landing belonging to this airborne passage.
      let start=passage.k;
      while(start>0 && reader.cue(start,takeoff).y>groundY+eps) start--;
      let land=passage.k+1;
      while(land<trace.length && reader.cue(land,landing).y>groundY+eps) land++;
      const startPoint=reader.cue(start,takeoff),landPoint=land<trace.length?reader.cue(land,landing):null;
      const hitDuringFlight = contacts.find(e => e.ballIndex===object.i && e.t>=startPoint.t && (!landPoint || e.t<=landPoint.t));
      if (hitDuringFlight && !touching.has(object.i)) {
        if (land===trace.length) {indeterminate=true;details.push({...detail,indeterminate:true,reason:'Contacted ball; landing not yet recorded.'});continue;}
        if(!reader.hasBalls(land)) {indeterminate=true;details.push({...detail,indeterminate:true,reason:'Contacted ball current position at landing is unavailable.'});continue;}
        const objectAtLanding=ballAt(reader,object,landPoint.t);
        const approach=ballAt(reader,object,passage.t);
        const vx=approach.x-startPoint.x,vz=approach.z-startPoint.z;
        const length=Math.hypot(vx,vz);
        const far=length ? ((landPoint.x-objectAtLanding.x)*vx+(landPoint.z-objectAtLanding.z)*vz)/length : 0;
        if (far <= eps) {details.push({...detail,exception:'20(b): hit airborne, landed on near side of the ball current position.'});continue;}
        if (far < rc+radius(object,fallbackRadius)+eps) {indeterminate=true;details.push({...detail,indeterminate:true,reason:'Landing close to dividing plane; manual decision required.'});continue;}
      }
      offendingBalls.push(object.i);
      details.push({...detail,foul:true,reason:'Cue passed above an object ball without a recorded exception.'});
      }
    }
    return {foul:offendingBalls.length>0,offendingBalls:unique(offendingBalls),reason:offendingBalls.length?'Illegal jump over an object ball.':indeterminate?'Some airborne contact needs review.':'No illegal jump found.',indeterminate,details};
  }

  // Section 3.4: assess the scores after the final Black's pot or foul.
  function blackFrameOutcome({ballOn,balls,score,scores,respottedBlack=false}) {
    if(ballOn!==128 || score===0 || scores.length!==2)return null;
    const remaining=balls.filter(b=>b.n>0 && active(b));
    if(remaining.length!==1 || remaining[0].n!==7)return null;
    return !respottedBlack && scores[0]===scores[1]?'respot':'end';
  }

  /** Indices identify firstHits (simultaneous), potted, outOfBounds and nominee.
   * nominatedColour is a number 2..7. balls contains final positions and all
   * objects including inactive entries. Removed indices are also excluded when
   * callers supply pre-stroke active flags. Colours to respot are indices.
   * This pure function does not decide discretionary Foul and a Miss, restore
   * positions, choose colour spot geometry, or decide a tied-frame re-spot.
   */
  function adjudicate({ballOn,nominatedColour=null,freeBallNominee=null,balls,firstHits=[],potted=[],outOfBounds=[],jumpFoul=false,touchingAtStart=[],pushedTouching=[],cueStrikes=1}) {
    const byIndex=new Map(balls.map(b=>[b.i,b]));
    const hits=unique(firstHits).map(i=>byIndex.get(i)).filter(b=>b && b.n>0);
    const pots=unique(potted).map(i=>byIndex.get(i)).filter(Boolean);
    const outs=unique(outOfBounds).map(i=>byIndex.get(i)).filter(Boolean);
    const removed=new Set([...potted,...outOfBounds]);
    const onNumbers=ballOnNumbers(ballOn), colourChoice=ballOn===COLOUR_ALL;
    const nominee=freeBallNominee==null?null:byIndex.get(freeBallNominee);
    let on=onNumbers.length===1?onNumbers[0]:null;
    if(colourChoice) on=nominatedColour>=2 && nominatedColour<=7?nominatedColour:(hits.length===1 && hits[0].n>=2?hits[0].n:null);
    let foulCode=0,penalty=0;
    const reasons=[];
    const penalise=(code,value,reason)=>{foulCode|=code;penalty=Math.max(penalty,4,value||0);reasons.push(reason);};
    const baseValue=on || (colourChoice?7:4);
    const validNominee=nominee && nominee.n>0 && nominee.n!==on;
    const value=b=>validNominee && b.i===nominee.i?baseValue:b.n;
    const touching=unique(touchingAtStart).map(i=>byIndex.get(i)).filter(b=>b && b.n>0);
    const deemedHit=validNominee?touching.some(b=>b.i===nominee.i):on!=null && touching.some(b=>b.n===on);
    if(freeBallNominee!=null && !validNominee) penalise(FOUL.FIRST_HIT,baseValue,'Invalid free-ball nomination.');
    if(!deemedHit && hits.length===0) penalise(FOUL.MISS,baseValue,'No object ball contacted.');
    else if(!deemedHit) {
      const firstLegal=validNominee?hits.some(b=>b.i===nominee.i) && hits.every(b=>b.i===nominee.i || b.n===on):on!=null && hits.every(b=>b.n===on);
      if(!firstLegal) penalise(FOUL.FIRST_HIT,Math.max(baseValue,...hits.map(value)),'First contact was not on.');
    }
    for(const i of unique(pushedTouching)) {
      const b=touching.find(b=>b.i===i);
      if(b) penalise(FOUL.PUSH,Math.max(baseValue,value(b)),'Striking the cue caused an initially touching ball to move before playing away.');
    }
    if(cueStrikes>1)penalise(FOUL.DOUBLE_HIT,baseValue,'The cue tip struck the cue ball more than once in this stroke.');
    for(const b of pots) {
      if(b.n===0) penalise(FOUL.CUE_POTTED,baseValue,'Cue ball pocketed.');
      else if(b.n!==on && !(validNominee && b.i===nominee.i)) penalise(FOUL.POTTING,Math.max(baseValue,value(b)),'Ball not on pocketed.');
    }
    for(const b of outs) penalise(FOUL.OFF_TABLE,Math.max(baseValue,value(b)),'Ball forced off the table.');
    if(jumpFoul===true || jumpFoul && jumpFoul.foul) penalise(FOUL.JUMP,baseValue,'Illegal jump.');
    let points=on===1?pots.filter(b=>b.n===1 || validNominee && b.i===nominee.i).length:pots.some(b=>b.n===on || validNominee && b.i===nominee.i)?(on||0):0;
    const finalBalls=balls.map(b=>removed.has(b.i)?{...b,active:false}:b);
    let freeBallSafety=null;
    if(validNominee && !foulCode && points===0) {
      const remaining=finalBalls.filter(b=>b.n>0 && active(b));
      const twoColoursWithBlack=remaining.length===2 && remaining.every(b=>b.n>=2) && remaining.some(b=>b.n===7);
      if(!twoColoursWithBlack) {
        freeBallSafety=isSnookered(finalBalls,1<<on);
        if(freeBallSafety.snookered && freeBallSafety.effectiveSnookeringBalls.includes(nominee.i)) penalise(FOUL.FREE_BALL_SNOOKER,baseValue,'Nominated free ball left an effective snooker after a non-scoring stroke.');
      }
    }
    const score=foulCode?-penalty:points;
    const redsRemain=finalBalls.some(b=>b.n===1 && active(b));
    const canonicalPotted=pots.some(b=>b.n===on && !(validNominee && b.i===nominee.i));
    let nextBallOn=ballOn;
    if(score>0) {
      if(ballOn===RED) nextBallOn=COLOUR_ALL;
      else if(colourChoice) nextBallOn=redsRemain?RED:4;
      else if(canonicalPotted) nextBallOn=on===7?0:1<<(on+1);
    } else if(ballOn===RED || colourChoice) nextBallOn=redsRemain?RED:4;
    // The host retains responsibility for tied scores and re-spotted black.
    if(on===7 && !colourChoice && score<0 && !validNominee) nextBallOn=0;
    const respots=unique([...pots,...outs].filter(b=>b.n>=2 && (foulCode || ballOn===RED || colourChoice || validNominee && b.i===nominee.i)).map(b=>b.i)).sort((a,b)=>byIndex.get(b).n-byIndex.get(a).n);
    const cueBall=balls.find(b=>b.n===0);
    const requiresInHand=!!cueBall && (removed.has(cueBall.i) || !active(cueBall));
    return {score,foulCode,nextBallOn,respots,requiresInHand,ballOnUsed:on,penalty:foulCode?penalty:0,freeBallNominee:validNominee?nominee.i:null,reasons,freeBallSafety,canonicalPotted,continueBreak:score>0,cueStrikes,touching:{indices:touching.map(b=>b.i),deemedHit,pushedIndices:unique(pushedTouching)}};
  }
  return Object.freeze({RADIUS,RED,COLOUR_ALL,FOUL,CONTACT_EPS,TOUCH_EPS,ballOnNumbers,pinkRespotX,touchingStatus,remainingPoints,concessionStatus,earlyFrameOutcome,isSnookered,hasDirectHit,assessMiss,inferColour,evaluateJump,blackFrameOutcome,adjudicate});
})();
module.exports = PCOLCore;
