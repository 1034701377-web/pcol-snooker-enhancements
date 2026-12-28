// ==UserScript==
// @name         PCOL Snooker Rules Patch
// @namespace    local.pcol.rules
// @version      0.29.0
// @description  Snooker rules, celebrations, practice layouts, stroke retry and isolated full-shot trials.
// @match        http://www.heyzxz.me/pcol/*
// @match        https://www.heyzxz.me/pcol/*
// @run-at       document-start
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      127.0.0.1
// @noframes
// @updateURL    https://raw.githubusercontent.com/1034701377-web/pcol-snooker-enhancements/main/outputs/pcol-rules-patch.user.js
// @downloadURL  https://raw.githubusercontent.com/1034701377-web/pcol-snooker-enhancements/main/outputs/pcol-rules-patch.user.js
// ==/UserScript==
(() => {
const window = typeof unsafeWindow === "undefined" ? globalThis.window : unsafeWindow;
const {Math,Number,Array,Object,Set,Map,WeakMap,WeakSet,JSON,Reflect,Float32Array,Float64Array,Uint8Array,Uint32Array,ArrayBuffer,DataView,String,Boolean,Date,Promise,Error,TypeError,RangeError,Infinity,NaN,performance,structuredClone}=globalThis;
/* Per-stroke Float64 trajectory. Native ball identity/radius are immutable;
 * every physics/contact sample retains position and active state unchanged.
 * Object rows are materialized only for explicit external trace exports. */
const PCOLShotTrace = (() => {
  function createPool({maxBytes=8*1024*1024,maxChunks=128}={}) {
    maxBytes=Number.isFinite(maxBytes)?Math.max(0,Math.floor(maxBytes)):8*1024*1024;
    maxChunks=Number.isFinite(maxChunks)?Math.max(0,Math.floor(maxChunks)):128;
    const buckets=new Map(),leased=new WeakSet();
    let pooledBytes=0,pooledChunks=0,activeBytes=0,activeChunks=0,allocations=0,reuses=0;
    function acquire(size) {
      const bucket=buckets.get(size);
      let data=bucket?.pop();
      if(data){pooledBytes-=data.byteLength;pooledChunks--;reuses++;if(!bucket.length)buckets.delete(size);}
      else{data=new Float64Array(size);allocations++;}
      leased.add(data);activeBytes+=data.byteLength;activeChunks++;
      return data;
    }
    function release(data) {
      if(!leased.delete(data))return false;
      activeBytes-=data.byteLength;activeChunks--;
      if(pooledChunks<maxChunks&&pooledBytes+data.byteLength<=maxBytes){
        let bucket=buckets.get(data.length);if(!bucket)buckets.set(data.length,bucket=[]);
        bucket.push(data);pooledBytes+=data.byteLength;pooledChunks++;
      }
      return true;
    }
    return {acquire,release,clear(){buckets.clear();pooledBytes=0;pooledChunks=0;},
      stats:()=>({maxBytes,maxChunks,pooledBytes,pooledChunks,activeBytes,activeChunks,allocations,reuses})};
  }
  const pool=createPool();
  function create(nativeBalls, {cap = 15000, seconds = false, chunkSize = 128, pool:owner=pool} = {}) {
    const metadata = nativeBalls.map(b => ({i:b.index,n:b.number,r:b.radius}));
    const slots = new Map();
    for(let i=0;i<metadata.length;i++)if(!slots.has(metadata[i].i))slots.set(metadata[i].i,i);
    const stride = 1 + 4*metadata.length, chunks = [];
    const last = {t:0,x:0,y:0,z:0};
    let length = 0,released=false;
    function assertOwned(){if(released)throw new Error('Shot trace has been released');}
    function sample(balls, time) {
      assertOwned();
      if(length >= cap)return null;
      const chunkIndex = Math.floor(length/chunkSize), offset = (length%chunkSize)*stride;
      let data = chunks[chunkIndex];
      if(!data)data=chunks[chunkIndex]=owner.acquire(Math.min(chunkSize,cap-chunkIndex*chunkSize)*stride);
      data[offset]=time;
      for(let i=0;i<metadata.length;i++) {
        const b=balls[i],p=b.position,k=offset+1+i*4;
        data[k]=p.x;data[k+1]=p.y;data[k+2]=p.z;data[k+3]=b.active===false?0:1;
      }
      last.t=length++;last.x=data[offset+1];last.y=data[offset+2];last.z=data[offset+3];
      return last;
    }
    function readCue(index, out = {}) {
      assertOwned();
      const data=chunks[Math.floor(index/chunkSize)],offset=(index%chunkSize)*stride;
      out.t=index;out.x=data[offset+1];out.y=data[offset+2];out.z=data[offset+3];
      if(seconds)out.seconds=data[offset];
      return out;
    }
    function readBall(index, fallback, out = {}) {
      assertOwned();
      const slot=slots.get(fallback.i);
      if(slot===undefined){Object.assign(out,fallback);out.active=false;return out;}
      const data=chunks[Math.floor(index/chunkSize)],offset=(index%chunkSize)*stride+1+slot*4;
      const m=metadata[slot];
      out.i=m.i;out.n=m.n;out.r=m.r;
      out.x=data[offset];out.y=data[offset+1];out.z=data[offset+2];out.active=data[offset+3]!==0;
      return out;
    }
    // Segment ranges whose endpoints are not both on the cloth. Scan the cue
    // height directly once; jump adjudication then visits every sample in
    // these ranges without decoding each ball throughout the grounded path.
    function airborneSpans(floor) {
      assertOwned();
      const spans=[];
      let previousY=0,start=-1,index=0;
      for(const data of chunks) {
        const count=Math.min(chunkSize,length-index);
        for(let k=0;k<count;k++,index++) {
          const y=data[k*stride+2];
          if(index>0) {
            if(!(previousY<=floor&&y<=floor)){if(start<0)start=index-1;}
            else if(start>=0){spans.push(start,index-1);start=-1;}
          }
          previousY=y;
        }
      }
      if(start>=0)spans.push(start,length-1);
      return spans;
    }
    function toArray() {
      assertOwned();
      const rows=new Array(length);
      for(let i=0;i<length;i++) {
        const row=readCue(i);
        row.balls=metadata.map(b=>readBall(i,b));rows[i]=row;
      }
      return rows;
    }
    function toCueArray() {
      assertOwned();
      const rows=new Array(length),point={};
      for(let i=0;i<length;i++) {
        readCue(i,point);rows[i]={t:point.t,x:point.x,z:point.z};
      }
      return rows;
    }
    function release() {
      if(released)return false;
      released=true;for(const data of chunks)if(data)owner.release(data);
      chunks.length=0;length=0;return true;
    }
    return {get length(){return length;},get released(){return released;},sample,readCue,readBall,airborneSpans,toArray,toCueArray,toJSON:toArray,release};
  }
  return {create,createPool,poolStats:pool.stats};
})();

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

/* Non-interactive Crucible ceremonial ribbon. Escalates across 100 / 147 / 155. */
const PCOLCelebration = (() => {
  'use strict';
  const tiers={
    century:{duration:3200,label:'CENTURY BREAK'},
    maximum:{duration:4600,label:'MAXIMUM BREAK'},
    ultimate:{duration:6000,label:'ULTIMATE BREAK'}
  };
  const style=tokens=>`
    :host{all:initial;${tokens}position:fixed;z-index:2147482990;top:calc(var(--pc-edge-y,10px) + var(--pc-row,44px) + clamp(14px,4.5vh,42px));left:50%;transform:translateX(-50%);width:max-content;max-width:calc(100vw - 20px);pointer-events:none;color-scheme:dark}
    *,*:before,*:after{box-sizing:border-box}
    .stage{--accent:#e5b24c;--glow:rgb(229 178 76 / 26%);position:relative;display:block;width:max-content;max-width:100%;overflow:hidden;
      background:linear-gradient(90deg,transparent,rgb(14 16 12 / 88%) 12%,rgb(16 15 10 / 94%) 50%,rgb(14 16 12 / 88%) 88%,transparent);
      color:var(--pc-text,#dcd9cf);animation:ribbon var(--duration) cubic-bezier(.2,.78,.26,1) both}
    .stage:before,.stage:after{content:'';position:absolute;left:8%;right:8%;height:1px;
      background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--accent) 62%,transparent) 50%,transparent)}
    .stage:before{top:0}.stage:after{bottom:0}
    .card{position:relative;display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:20px;padding:12px 44px 13px 40px;line-height:1.1}
    .card:before{content:'';position:absolute;inset:-60% -40%;pointer-events:none;opacity:0;
      background:linear-gradient(112deg,transparent 43%,rgb(255 245 210 / 16%) 50%,transparent 57%)}
    .number{display:block;font:700 54px/.96 var(--pc-display,"Saira ExtraCondensed ExCond",sans-serif);font-variant-numeric:tabular-nums;letter-spacing:.01em;color:var(--accent);text-shadow:0 2px 18px var(--glow)}
    .words{min-width:0;position:relative;padding-inline-start:18px;border-inline-start:1px solid color-mix(in srgb,var(--accent) 28%,transparent)}
    .eyebrow{display:block;font:700 22px/1.05 var(--pc-display,"Saira ExtraCondensed ExCond",sans-serif);letter-spacing:.12em;text-transform:uppercase;color:var(--pc-text-strong,#f3f0e6);white-space:nowrap}
    .player{display:block;overflow:hidden;max-width:14em;margin-top:4px;color:var(--accent);font:700 14px/1.15 var(--pc-display,"Saira ExtraCondensed ExCond",sans-serif);letter-spacing:.12em;text-transform:uppercase;text-overflow:ellipsis;white-space:nowrap}
    .maximum{--accent:#f4dc9c;--glow:rgb(244 220 156 / 34%)}
    .ultimate{--accent:#ffe596;--glow:rgb(255 224 130 / 45%);
      background:radial-gradient(ellipse at 50% 50%,rgb(62 48 18 / 38%),transparent 68%),linear-gradient(90deg,transparent,rgb(16 14 9 / 92%) 10%,rgb(22 18 10 / 96%) 50%,rgb(16 14 9 / 92%) 90%,transparent)}
    .maximum .number,.ultimate .number{font-size:66px;background:linear-gradient(170deg,#fffdf4 10%,var(--accent) 52%,#b88938 96%);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;filter:drop-shadow(0 2px 14px var(--glow))}
    .ultimate .number{font-size:72px}
    .maximum .eyebrow,.ultimate .eyebrow{font-size:25px}
    .maximum .card:before,.ultimate .card:before{opacity:1;animation:glint 1600ms 220ms ease-out both}
    .ultimate:after{height:1.5px;background:linear-gradient(90deg,transparent,#c89b3c 22%,#fff2c6 50%,#c89b3c 78%,transparent)}
    @keyframes ribbon{0%{opacity:0;transform:translateY(-6px)}9%,86%{opacity:1;transform:none}100%{opacity:0;transform:translateY(-4px)}}
    @keyframes glint{from{transform:translateX(-46%)}to{transform:translateX(46%)}}
    @media(max-width:500px),(max-height:490px){.card{gap:12px;padding:8px 24px 9px}.words{padding-inline-start:12px}.number{font-size:41px}.maximum .number{font-size:50px}.ultimate .number{font-size:54px}.eyebrow{font-size:18px}.maximum .eyebrow,.ultimate .eyebrow{font-size:20px}}
    @media(prefers-reduced-motion:reduce){.stage,.card:before{animation:none}}
  `;
  function create({document,window,host=document.body}){
    let overlay=null,timer=null,destroyed=false;
    function clear(){
      if(timer!==null)window.clearTimeout(timer);
      timer=null;if(overlay)overlay.remove();overlay=null;
    }
    function show({playerLabel,breakScore}){
      if(destroyed)return;
      clear();
      const name=breakScore===155?'ultimate':breakScore===147?'maximum':'century',tier=tiers[name];
      overlay=document.createElement('div');overlay.dataset.pcolCelebration=name;
      const shadow=overlay.attachShadow({mode:'open'}),sheet=document.createElement('style');
      sheet.textContent=style(typeof PCOLUITokens==='string'?PCOLUITokens:'');
      const stage=document.createElement('div');stage.className='stage '+name;stage.style.cssText='--duration:'+tier.duration+'ms';
      const card=document.createElement('section');card.className='card';card.setAttribute('role','status');card.setAttribute('aria-live','polite');card.setAttribute('aria-atomic','true');
      card.innerHTML=`<strong class="number"></strong><div class="words"><span class="eyebrow">${tier.label}</span><span class="player"></span></div>`;
      card.querySelector('.number').textContent=String(breakScore);card.querySelector('.player').textContent=playerLabel;
      stage.append(card);shadow.append(sheet,stage);host.append(overlay);timer=window.setTimeout(clear,tier.duration);
    }
    return {show,clear,destroy(){clear();destroyed=true;}};
  }
  return {create};
})();

/* Constant-size frame counters, active turn timing and native result rows. */
const PCOLFrameResult=(()=>{
  function create(){
    let breaks,clock;
    const reset=()=>{breaks=[0,1].map(()=>({fifties:0,centuries:0,shots:0,thinkMs:0,timedShots:0,
      attacks:0,pots:0,longAttacks:0,longPots:0}));clock=null;};
    reset();
    function analyzeStroke(actor,{intent,potted,foulCode}){
      if(!intent?.route)return null;
      const stats=breaks[actor],success=!foulCode&&potted.includes(intent.route.targetIndex);
      stats.attacks++;stats.pots+=Number(success);
      if(intent.range==='long'){stats.longAttacks++;stats.longPots+=Number(success);}
      return success;
    }
    return {reset,
      time(now,round,actor,running){
        if(!clock||clock.round!==round||clock.actor!==actor)clock={round,actor,elapsed:0,since:null};
        if(clock.since!==null&&now-clock.since<250)clock.elapsed+=now-clock.since;
        clock.since=running?now:null;
        return clock.elapsed;
      },
      score(actor,before,after){
        if(before<50&&after>=50)breaks[actor].fifties++;
        if(before<100&&after>=100){breaks[actor].fifties--;breaks[actor].centuries++;}
      },
      stroke(actor,{thinkMs,intent,potted,foulCode}){
        const stats=breaks[actor];stats.shots++;
        if(Number.isFinite(thinkMs)&&thinkMs>0){stats.thinkMs+=thinkMs;stats.timedShots++;}
        return analyzeStroke(actor,{intent,potted,foulCode});
      },
      analyzeStroke,
      snapshot:()=>breaks.map(b=>({...b}))};
  }
  // The original result box owns focus, retry/back and the responsive game UI layer.
  // Only the score sheet and its award caption are styled here.
  const sheetStyle=tokens=>`
    .pcol-scorecard{${tokens}}
    .game-box.pcol-scorecard{width:min(38rem,calc(100% - 24px));min-width:0;max-height:calc(100% - 16px);background:var(--pc-slab-solid);color:var(--pc-text);box-shadow:0 24px 64px rgb(0 0 0 / 58%),inset 0 0 0 1px var(--pc-line-soft)}
    .pcol-scorecard>.box-head{padding:.75rem 1rem .6rem;text-align:center;font-size:clamp(28px,5.2vw,44px);line-height:1.05;letter-spacing:.03em;white-space:nowrap;border-bottom:1px solid var(--pc-line)}
    .pcol-scorecard>.box-head.success-copy{color:var(--pc-amber)}
    .pcol-scorecard>.box-head.error-copy{color:var(--pc-soft)}
    .pcol-scorecard>.box-body{max-height:min(63dvh,32rem);min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:var(--pc-line) transparent}
    .pcol-scorecard .duo-result-box{width:100%;box-sizing:border-box}
    .pcol-scorecard .duo-result-box>.flex-section{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.28fr) minmax(0,1fr);align-items:center;padding:0 1.25rem;gap:.25rem;text-align:center;font-variant-numeric:tabular-nums;border:0;background:transparent}
    .pcol-scorecard .duo-result-box>.flex-section>*{width:auto;min-width:0;line-height:1.12}
    .pcol-scorecard .duo-result-box>.flex-section>label{color:var(--pc-muted);font-size:.92rem;letter-spacing:.08em;text-transform:uppercase}
    .pcol-scorecard .duo-result-box>.flex-section>div{font-size:1.28rem;color:var(--pc-text)}
    .pcol-scorecard .duo-result-box>.pcol-names{height:2.55rem;background:rgb(255 248 232 / 3.5%)}
    .pcol-scorecard .duo-result-box>.pcol-names>div{font-size:1.38rem;color:var(--pc-soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .pcol-scorecard .duo-result-box>.pcol-names>.pcol-winner{color:var(--pc-amber)}
    .pcol-scorecard .pcol-names>:last-child{grid-column:3}
    .pcol-scorecard .duo-result-box>.pcol-points{height:3.5rem;background:rgb(255 248 232 / 2%);border-bottom:1px solid var(--pc-line)}
    .pcol-scorecard .duo-result-box>.pcol-points>div{justify-self:center;min-width:4rem;padding:0 .35rem;font-size:2.45rem;line-height:1;color:var(--pc-text-strong)}
    .pcol-scorecard .duo-result-box>.pcol-points>.pcol-winner{color:var(--pc-amber);text-shadow:0 2px 16px rgb(240 168 48 / 28%)}
    .pcol-scorecard .duo-result-box>.pcol-metric{height:2rem}
    .pcol-scorecard .duo-result-box>.pcol-metric:nth-child(odd){background:rgb(255 248 232 / 3.2%)}
    .pcol-scorecard .duo-result-box>.pcol-frame-time{display:flex;justify-content:center;align-items:baseline;gap:.75rem;height:auto;padding:.55rem .8rem;border-top:1px solid var(--pc-line-soft)}
    .pcol-scorecard .duo-result-box>.pcol-frame-time>div{font-size:1.15rem;color:var(--pc-soft)}
    .pcol-scorecard .pcol-award{margin:0;padding:.5rem 1rem;color:var(--pc-soft);background:rgb(240 168 48 / 7%);border:0;border-bottom:1px solid var(--pc-line-soft);text-align:center;font:600 clamp(13.5px,1.6vw,15px)/1.35 var(--pc-display);letter-spacing:.08em;text-transform:uppercase;text-wrap:balance}
    .pcol-scorecard .pcol-award[hidden]{display:none}
    .pcol-scorecard>.box-foot{display:flex;justify-content:center;gap:1.1rem;padding:.85rem 1.2rem;border-top:1px solid var(--pc-line)}
    .pcol-scorecard>.box-foot>button{min-width:6.8rem;min-height:2.25rem;white-space:nowrap;font-size:1.25rem;padding:.3rem 1.4rem;border-radius:2px;transition:background-color .14s ease,color .14s ease}
    .pcol-scorecard>.box-foot>button:focus-visible{outline:2px solid var(--pc-amber);outline-offset:2px}
    @media(max-width:500px){.pcol-scorecard .duo-result-box>.flex-section{padding-inline:.5rem}.pcol-scorecard .duo-result-box>.flex-section>label{font-size:.88rem}}
    @media(pointer:coarse){.pcol-scorecard>.box-foot>button{min-height:44px}}
    @media(max-height:440px){.game-box.pcol-scorecard{top:min(50%,50dvh)}.pcol-scorecard>.box-body{max-height:calc(100dvh - 150px)}.pcol-scorecard>.box-head{padding-block:.35rem}}
  `;
  function render(box,players,breaks,outcome){
    const container=box._pts[0].closest('.duo-result-box'),sheet=box._head.parentElement,doc=sheet.ownerDocument;
    if(!sheet.classList.contains('pcol-scorecard')){
      sheet.classList.add('pcol-scorecard');
      const style=doc.createElement('style');style.textContent=sheetStyle(typeof PCOLUITokens==='string'?PCOLUITokens:'');sheet.append(style);
      const note=doc.createElement('p');note.className='pcol-award';note.hidden=true;container.before(note);
    }
    if(outcome){
      const {winner,reason,hotseat,human}=outcome;
      const title=winner==null?'DRAW':hotseat?`PLAYER ${winner+1} WINS`:winner===human?'YOU WIN!':'YOU LOSE';
      box.head(title);
      box._head.className='box-head '+(winner==null?'bright-copy':hotseat||winner===human?'success-copy':'error-copy');
      [...box._pts,...box._names].forEach((cell,index)=>{
        cell.classList.remove('success-copy');cell.classList.toggle('pcol-winner',index%2===winner);
      });
      const note=sheet.querySelector('.pcol-award');
      const caption={'three-miss':'Frame awarded · three consecutive misses','black-lead':'Frame awarded · 8+ points ahead on final Black','excess-threshold':'Frame awarded · snookers beyond reach','concession':'Opponent conceded'}[reason];
      note.textContent=reason==='concession'?(hotseat?`Player ${2-winner} conceded`:winner===human?'Opponent conceded':'Frame conceded'):caption||'';
      note.hidden=!note.textContent;
    }
    const row=(cells,label,values,title,kind='pcol-metric')=>{
      const section=cells[0].parentElement;
      section.classList.add(kind);section.querySelector('label').textContent=label;section.title=title;
      cells.forEach((cell,i)=>{cell.textContent=String(values[i]);});
    };
    box._names[0].parentElement.classList.add('pcol-names');
    row(box._pts,'FRAME SCORE',players.map((p,i)=>p.pts-players[1-i].penalty),'Frame Score','pcol-points');
    row(box._brks,'HIGHEST BREAK',players.map(p=>p.maxbrk),'Highest Break');
    row(box._fouls,'50s / 100s',breaks.map(b=>`${b.fifties} / ${b.centuries}`),'50+ / 100+ Breaks');
    row(box._accuracies,'FOUL POINTS',players.map(p=>-p.penalty),'Foul Points Conceded');
    const extra=(key,label,values,title)=>{
      let section=container.querySelector('.'+key);
      if(!section){
        section=box._brks[0].parentElement.cloneNode(true);section.classList.add(key);
        for(const cell of section.querySelectorAll('div'))cell.className='label-div-150 bright-copy';
        container.insertBefore(section,box._timeValue.parentElement);
      }
      row([...section.querySelectorAll('div')],label,values,title);return [...section.querySelectorAll('div')];
    };
    extra('pcol-shot-time','AVG SHOT TIME',breaks.map(b=>b.timedShots?(b.thinkMs/b.timedShots/1000).toFixed(1)+'s':'—'),'Average Shot Time');
    const rate=(pots,attempts)=>attempts?(100*pots/attempts).toFixed(0)+'%':'—';
    for(const [key,label,attempts,pots,title] of [
      ['pcol-pot-rate','POT SUCCESS','attacks','pots','Pot Success'],['pcol-long-pot','LONG POTS','longAttacks','longPots','Long Pot Success']
    ]){
      extra(key,label,breaks.map(b=>rate(b[pots],b[attempts])),title)
        .forEach((cell,i)=>{cell.title=`${title} · ${breaks[i][pots]} / ${breaks[i][attempts]}`;});
    }
    const timeRow=box._timeValue.parentElement;timeRow.classList.add('pcol-frame-time');timeRow.querySelector('label').textContent='FRAME TIME';timeRow.title='Frame Time';
  }
  return {create,render};
})();

/* Outcome-blind direct-attack inference shared by player profiles and frame stats. */
const PCOLShotIntent=(()=>{
  const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
    function classify(observation,table,geometry,skill) {
      const {before,stroke,power}=observation,cue=before.balls.find(b=>b.n===0&&b.active!==false);
      if(!cue||!Array.isArray(stroke)||stroke.length!==8)return {reason:'missing-stroke'};
      const state={...table,balls:before.balls,rules:before.rules},dx=stroke[3],dz=stroke[5],length=Math.hypot(dx,dz);
      if(!length)return {reason:'missing-direction'};
      const side=Math.abs((stroke[0]-cue.x)*(-dz/length)+(stroke[2]-cue.z)*(dx/length));
      if(Math.abs(stroke[4])>.20||side>(cue.r||.02625)*.45)return {reason:'spin-or-elevation-ambiguous'};
      if(Number.isFinite(power)?power<.16:stroke[6]<10)return {reason:'soft-control-or-insufficient-power'};
      const routes=geometry.attackRoutes(state,cue,geometry.targets(state),{directOnly:true}).map(route=>{
        const target=state.balls.find(b=>b.i===route.targetIndex),error=Math.abs(Math.atan2(dx*route.direction.z-dz*route.direction.x,dx*route.direction.x+dz*route.direction.z));
        const cone=Math.min(.08,Math.atan2(.65*((cue.r||.02625)+(target.r||.02625)),Math.max(.01,distance(cue,target))));
        return {...route,error,cone};
      }).filter(r=>r.error<r.cone).sort((a,b)=>a.error-b.error);
      const route=routes[0];
      if(!route)return {reason:'no-clear-direct-attack'};
      if(routes[1]&&routes[1].error<route.error*1.8+.003)return {reason:'ambiguous-target-or-pocket'};
      const target=state.balls.find(b=>b.i===route.targetIndex),pocket=state.pockets[route.pocketIndex];
      const candidate={...route,shot:{direction:route.direction,power:Number.isFinite(power)?power:.3,vertical:0}};
      const unit=skill.describe(state,candidate,{angle:1,power:0,vertical:0});
      const tolerance=Math.atan2(Math.max(0,pocket.r-(target.r||.02625))*route.cut,Math.max(.01,route.travel));
      return {reason:'direct-attack',route,candidate,range:skill.range(state,candidate),factor:unit.angleSigma,tolerance};
    }
  return {classify};
})();

const PCOLPractice = (() => {
  'use strict';
  const NAMES = ['Cue Ball', 'Red', 'Yellow', 'Green', 'Brown', 'Blue', 'Pink', 'Black'];
  const EPSILON = 1e-6;

  function placementError(layout, candidate, bounds) {
    const { x, z, r } = candidate;
    if (![x, z, r].every(Number.isFinite) || r <= 0) return 'Invalid ball position';
    if (!bounds.contains(x, z)) return 'Ball must stay on the cloth';
    if (layout.some(b => b.active && b.i !== candidate.i && Math.hypot(x - b.x, z - b.z) < r + b.r - EPSILON)) return 'Overlaps another ball';
    return '';
  }

  function createEditor({ document, window, container, balls, onSelect, onClear, onStandard, onCancel }) {
    const POSITION_KEY = 'pcol-rules-patch:practice-palette-position';
    const root = document.createElement('aside');
    root.className = 'pe-palette-panel';
    root.setAttribute('aria-label', 'Free table editor');
    root.innerHTML = `
      <style>
        .pe-palette-panel{position:fixed;inset:auto max(var(--pc-edge-x),env(safe-area-inset-right)) auto auto;top:calc(var(--pc-edge-y) + var(--pc-row) + 12px);width:222px;max-width:calc(100vw - 16px);max-height:calc(100dvh - 88px);overflow:auto;overscroll-behavior:contain;z-index:3;pointer-events:auto;box-sizing:border-box;border-radius:4px;background:var(--pc-slab);box-shadow:0 16px 42px rgb(0 0 0 / 48%),inset 0 0 0 1px var(--pc-line-soft);color:var(--pc-text);font:500 14px/1.35 var(--pc-font);letter-spacing:.02em;scrollbar-width:thin;scrollbar-color:var(--pc-line) transparent}
        .pe-palette-panel[hidden],.pe-palette-panel [hidden]{display:none!important}.pe-palette-panel *{box-sizing:border-box}
        .pe-palette-panel button{font:inherit;border-radius:var(--pc-r);cursor:pointer;white-space:nowrap;transition:background-color .14s ease,color .14s ease,box-shadow .14s ease}.pe-palette-panel button:disabled{opacity:.36;cursor:default}.pe-palette-panel button:focus-visible{outline:2px solid var(--pc-amber);outline-offset:-2px}
        .pe-strip{display:grid;grid-template-columns:1fr 38px;align-items:stretch;border-bottom:1px solid var(--pc-line-soft)}.pe-palette-panel[data-folded="true"] .pe-strip{border-bottom:0}
        .pe-heading{display:flex;gap:8px;align-items:center;margin:0;padding:0 0 0 12px;min-height:40px;color:var(--pc-text-strong);font:700 17px/1 var(--pc-display);letter-spacing:.08em;text-transform:uppercase;cursor:grab;touch-action:none;user-select:none;white-space:nowrap}.pe-heading:before{content:'';width:4px;height:13px;opacity:.65;background:radial-gradient(circle,var(--pc-muted) 1px,transparent 1.4px) 0 0 / 4px 4.5px}.pe-heading:active{cursor:grabbing}
        .pe-palette-panel .pe-disclosure{display:grid;place-items:center;min-height:40px;padding:0;border:0;border-radius:0;background:transparent;color:var(--pc-muted)}.pe-disclosure:after{content:'';border:solid currentColor;border-width:0 1.5px 1.5px 0;width:6.5px;height:6.5px;transform:rotate(225deg);transition:transform .16s ease}.pe-disclosure[aria-expanded="false"]:after{transform:rotate(45deg)}
        .pe-palette-panel[data-folded="true"]{width:118px}.pe-body{padding:0 9px 9px}
        .pe-caption{display:flex;justify-content:space-between;gap:8px;align-items:baseline;min-height:28px;padding:8px 2px 6px;color:var(--pc-muted);font:600 13px/1.2 var(--pc-display);letter-spacing:.06em;text-transform:uppercase;white-space:nowrap}.pe-caption strong{color:var(--pc-amber);font-weight:700}
        .pe-ball-list{display:flex;flex-wrap:wrap;justify-content:center;gap:6px}
        .pe-palette-panel .pe-ball-button{display:grid;place-items:center;width:var(--pc-row);height:var(--pc-row);padding:0;border:0;border-radius:50%;background:var(--pc-raise-hover)}
        .pe-palette-panel .pe-ball-button[aria-pressed="true"]{background:var(--pc-amber-soft);color:var(--pc-amber);box-shadow:inset 0 0 0 1px var(--pc-amber-rim)}
        .pe-orb{display:block;width:24px;aspect-ratio:1;flex:none;border-radius:50%;background:var(--pc-orb),var(--ball);box-shadow:0 1px 4px rgb(0 0 0 / 45%),inset 0 0 0 1px rgb(255 255 255 / 22%)}
        .pe-controls{display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:9px;padding-top:9px;border-top:1px solid var(--pc-line-soft)}
        .pe-palette-panel .pe-control{min-height:34px;padding:4px 6px;border:0;color:var(--pc-soft);background:var(--pc-velvet);font:700 13.5px/1.15 var(--pc-display);letter-spacing:.06em;text-transform:uppercase}
        .pe-palette-panel .pe-cancel{grid-column:1/-1;min-height:30px;background:transparent;color:var(--pc-muted)}
        @media(hover:hover){.pe-palette-panel :is(.pe-ball-button,.pe-control):enabled:hover{background:var(--pc-velvet-hover);color:var(--pc-text-strong)}
          .pe-palette-panel .pe-ball-button[aria-pressed="true"]:enabled:hover{background:rgb(240 168 48 / 22%);color:var(--pc-amber)}
          .pe-palette-panel .pe-cancel:enabled:hover{background:transparent;color:var(--pc-text);text-decoration:underline;text-underline-offset:.25em}}
        @media(pointer:coarse){.pe-palette-panel .pe-ball-button,.pe-palette-panel .pe-control,.pe-palette-panel .pe-cancel,.pe-heading,.pe-palette-panel .pe-disclosure{min-height:44px}.pe-strip{grid-template-columns:1fr 44px}.pe-palette-panel[data-folded="true"]{width:126px}}
        @media(max-width:520px),(max-height:490px){.pe-palette-panel{width:226px;max-height:calc(100dvh - 76px)}}
      </style>
      <div class="pe-strip"><h2 class="pe-heading" title="Drag · Double-click to reset">Balls</h2><button type="button" class="pe-disclosure" aria-label="Collapse ball tray" aria-controls="pcol-practice-tools" aria-expanded="true"></button></div>
      <div class="pe-body" id="pcol-practice-tools"><div class="pe-caption"><strong class="pe-selected">Select ball</strong><span class="pe-red-count"></span></div>
        <div class="pe-ball-list" role="group" aria-label="Select ball to place"></div>
        <div class="pe-controls"><button type="button" class="pe-control pe-standard">Standard</button><button type="button" class="pe-control pe-clear">Clear</button><button type="button" class="pe-control pe-cancel" hidden>Cancel Placement</button></div>
      </div>`;
    const $ = selector => root.querySelector(selector);
    const heading = $('.pe-heading'),toggle=$('.pe-disclosure'),body=$('.pe-body');
    function fold(value){
      root.dataset.folded=String(value);body.hidden=value;
      toggle.setAttribute('aria-expanded',String(!value));toggle.setAttribute('aria-label',(value?'Expand':'Collapse')+' ball tray');
    }
    fold(false);
    toggle.addEventListener('click',()=>{fold(!body.hidden);clamp();});
    const buttons = [];
    for (let n = 0; n <= 7; n++) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pe-ball-button';
      button.setAttribute('aria-label', `Select ${NAMES[n]}`);
      button.title = NAMES[n];
      button.innerHTML = `<span class="pe-orb" style="--ball:var(--pc-ball-${n})" aria-hidden="true"></span>`;
      button.addEventListener('click', () => onSelect(n));
      $('.pe-ball-list').append(button);
      buttons.push(button);
    }
    $('.pe-clear').addEventListener('click', onClear);
    $('.pe-standard').addEventListener('click', onStandard);
    $('.pe-cancel').addEventListener('click', onCancel);
    for (const type of ['pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup', 'mousemove', 'click', 'dblclick', 'wheel', 'contextmenu']) {
      root.addEventListener(type, event => event.stopPropagation());
    }
    for (const type of ['keydown', 'keyup', 'keypress']) {
      root.addEventListener(type, event => {
        if (!['w', 'ArrowUp', 'Escape'].includes(event.key.length === 1 ? event.key.toLowerCase() : event.key)) event.stopPropagation();
      });
    }
    let position = null, drag = null;
    try {
      const saved = JSON.parse(window.localStorage.getItem(POSITION_KEY));
      if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) position = saved;
    } catch (_) {}
    function savePosition() {
      try {
        if (position) window.localStorage.setItem(POSITION_KEY, JSON.stringify(position));
        else window.localStorage.removeItem(POSITION_KEY);
      } catch (_) {}
    }
    function apply(x, y, persist = false) {
      const rect = root.getBoundingClientRect();
      if (root.hidden || !rect.width || !rect.height) return;
      const effX = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
      const effY = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
      if (persist) position = { x: effX, y: effY };
      root.style.left = `${effX}px`;
      root.style.top = `${effY}px`;
      root.style.right = 'auto';
    }
    function clamp() {
      if (!position) return; // Render-only clamping preserves the saved anchor across fold/resize.
      apply(position.x, position.y, false);
    }
    function finishDrag() {
      if (!drag) return;
      const pointerId = drag.pointerId;
      drag = null;
      if (heading.hasPointerCapture(pointerId)) heading.releasePointerCapture(pointerId);
      savePosition();
    }
    heading.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      const rect = root.getBoundingClientRect();
      drag = { pointerId: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
      heading.setPointerCapture(event.pointerId);
    });
    heading.addEventListener('pointermove', event => {
      if (drag?.pointerId === event.pointerId) apply(event.clientX - drag.x, event.clientY - drag.y, true);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) heading.addEventListener(type, finishDrag);
    heading.addEventListener('dblclick', () => {
      position = null;
      root.style.left = '';
      root.style.top = '';
      root.style.right = '';
      savePosition();
    });
    window.addEventListener('resize', clamp);
    function update(current, selectedIndex, editing = false) {
      const selected = current.find(b => b.i === selectedIndex);
      buttons.forEach((button, n) => button.setAttribute('aria-pressed', String(selected?.n === n)));
      const reds=current.filter(b=>b.n===1&&b.active).length;
      $('.pe-red-count').textContent=`Reds ${reds}/15`;
      $('.pe-selected').textContent=editing&&selected?'Place '+NAMES[selected.n]:'Select ball';
      buttons[1].title = `Red · ${reds} / 15`;
      $('.pe-clear').disabled = !current.some(b => b.n !== 0 && b.active);
      $('.pe-cancel').hidden = !editing;
    }
    function setVisible(visible) {
      if (!visible) finishDrag();
      root.hidden = !visible;
      if (visible) clamp();
    }
    container.append(root);
    update(balls, null);
    clamp();
    return {
      update,
      setVisible,
      destroy() {
        finishDrag();
        window.removeEventListener('resize', clamp);
        root.remove();
      }
    };
  }
  return { placementError, createEditor };
})();

/* Design tokens and base controls for every surface the script draws.
 * Aesthetic: Crucible TV broadcast discipline x late-night snooker room velvet light. */
const PCOLUITokens = `
  --pc-slab:rgb(14 12 7 / 88%); --pc-slab-solid:rgb(16 14 9 / 94%);
  --pc-raise:rgb(255 248 232 / 5%); --pc-raise-hover:rgb(255 248 232 / 10%);
  --pc-velvet:rgb(255 248 232 / 4.5%); --pc-velvet-hover:rgb(255 248 232 / 9.5%);
  --pc-line:rgb(255 242 214 / 13%); --pc-line-soft:rgb(255 242 214 / 6.5%);
  --pc-hairline:linear-gradient(90deg,transparent,rgb(255 236 198 / 18%) 18%,rgb(255 236 198 / 18%) 82%,transparent);
  --pc-text-strong:#f3f0e6; --pc-text:#dcd9cf; --pc-soft:#b5b0a4; --pc-muted:#868176;
  --pc-key:#dcd8ce; --pc-on-key:#0f0d06;
  --pc-amber:#f0a830; --pc-amber-soft:rgb(240 168 48 / 15%); --pc-amber-rim:rgb(240 168 48 / 48%);
  --pc-foul:#b81d18; --pc-foul-text:#ff6f59; --pc-warn:#f59b38;
  --pc-info:#4ec0ff; --pc-ok:#2bb663;
  --pc-level-1:#96b02a; --pc-level-2:#d1a338; --pc-level-3:#bf4a36;
  --pc-ball-0:#f3f0e2; --pc-ball-1:#c92434; --pc-ball-2:#f0c23c; --pc-ball-3:#1c9460;
  --pc-ball-4:#915a36; --pc-ball-5:#327fd4; --pc-ball-6:#f092ae; --pc-ball-7:#1c2024;
  --pc-orb:radial-gradient(circle at 31% 25%,rgb(255 255 255 / 78%),rgb(255 255 255 / 16%) 24%,transparent 44%),
    radial-gradient(circle at 42% 38%,transparent 50%,rgb(0 0 0 / 46%));
  --pc-font:"Saira ExtraCondensed","Arial Narrow","Microsoft YaHei UI","PingFang SC",sans-serif;
  --pc-display:"Saira ExtraCondensed ExCond","Saira ExtraCondensed","Arial Narrow",var(--pc-font);
  --pc-edge-x:20px; --pc-edge-y:10px; --pc-row:44px; --ui-hit:40px; --pc-r:3px;
`;
const PCOLUIStyle = `
  :host {${PCOLUITokens}
    font:500 16px/1.45 var(--pc-font); color:var(--pc-text); color-scheme:dark;
    font-variant-numeric:tabular-nums; text-align:start; letter-spacing:.02em;
  }
  *,*::before,*::after{box-sizing:border-box}
  [hidden]{display:none!important}
  button,a{touch-action:manipulation}
  button{appearance:none;font:700 16px/1.2 var(--pc-display);letter-spacing:.05em;color:var(--pc-text);cursor:pointer;
    min-block-size:var(--ui-hit);padding:6px 16px;border:0;border-radius:var(--pc-r);
    background:var(--pc-velvet);text-align:center;text-wrap:balance;
    transition:background-color .14s ease,color .14s ease,box-shadow .14s ease,opacity .14s ease}
  @media(hover:hover){button:enabled:hover{background:var(--pc-velvet-hover);color:var(--pc-text-strong)}}
  button:focus-visible,a:focus-visible,summary:focus-visible{outline:2px solid var(--pc-amber);outline-offset:2px}
  button:disabled{opacity:.38;cursor:default}
  h2,h3,p,dl,dd{margin:0}
  h2,h3,dt,dd{line-break:strict;text-wrap:balance}
  p{line-break:strict;text-wrap:pretty}
  a{color:var(--pc-text);text-underline-offset:.2em}
  @media(pointer:coarse){:host{--ui-hit:44px}}
`;

/* Home status mark, persistent top-center rule banner, and non-modal table controls. */
const PCOLTableHUD = (() => {
  const style = `
    :host {
      --hud-width:min(26.5rem,calc(100vw - 2 * var(--pc-edge-x)));
      position:fixed;left:max(var(--pc-edge-x),env(safe-area-inset-left));
      bottom:max(var(--pc-edge-y),env(safe-area-inset-bottom));z-index:2147483000;
      width:max-content;max-width:calc(100vw - 2 * var(--pc-edge-x));pointer-events:none
    }
    .bar,.modal>.veil,.pe-palette-panel {pointer-events:auto}
    .rule-banner {
      position:fixed;top:calc(max(var(--pc-edge-y),env(safe-area-inset-top)) + 54px);left:50%;
      transform:translateX(-50%);z-index:2;display:flex;align-items:center;justify-content:center;gap:14px;
      width:max-content;max-width:calc(100vw - 24px);padding:6px 16px;border-radius:var(--pc-r);
      background:var(--pc-slab);color:var(--pc-text);pointer-events:none;user-select:none;
      box-shadow:0 10px 28px rgb(0 0 0 / 46%),inset 0 2px var(--pc-info),inset 0 0 0 1px var(--pc-line-soft);
      animation:banner-in .18s cubic-bezier(.18,.72,.24,1) both
    }
    .rule-banner:has(.touch-rule[data-action-needed=true]:not([hidden])) {
      box-shadow:0 10px 28px rgb(0 0 0 / 46%),inset 0 2px var(--pc-amber),inset 0 0 0 1px var(--pc-line-soft)
    }
    .rule-banner:has(~.modal:not(:empty)) {display:none}
    @keyframes banner-in {from{opacity:0;transform:translate(-50%,-4px)}}
    .rule-chip {display:inline-flex;align-items:center;gap:8px;min-width:0;white-space:nowrap}
    .rule-chip:not([hidden]) ~ .rule-chip:not([hidden]) {padding-inline-start:14px;border-inline-start:1px solid var(--pc-line)}
    .rule-orb {
      --ball:var(--pc-ball-1);flex:none;width:14px;height:14px;border-radius:50%;
      background:var(--pc-orb),var(--ball);
      box-shadow:0 1px 4px rgb(0 0 0 / 55%),inset 0 0 0 1px rgb(255 255 255 / 24%)
    }
    .rule-orb[data-ball="1"]{--ball:var(--pc-ball-1)}.rule-orb[data-ball="2"]{--ball:var(--pc-ball-2)}
    .rule-orb[data-ball="3"]{--ball:var(--pc-ball-3)}.rule-orb[data-ball="4"]{--ball:var(--pc-ball-4)}
    .rule-orb[data-ball="5"]{--ball:var(--pc-ball-5)}.rule-orb[data-ball="6"]{--ball:var(--pc-ball-6)}
    .rule-orb[data-ball="7"]{--ball:var(--pc-ball-7)}
    .touch-tag,.free-tag {color:var(--pc-info);font:700 15px/1 var(--pc-display);letter-spacing:.09em;text-transform:uppercase}
    .touch-detail,.free-detail {color:var(--pc-text-strong);font:600 15px/1.15 var(--pc-font);letter-spacing:.03em}
    .touch-rule[data-action-needed=true] .touch-detail {color:var(--pc-amber)}

    .bar {
      position:relative;display:grid;width:max-content;max-width:100%;
      max-height:calc(100dvh - 2 * var(--pc-edge-y));overflow:auto;overscroll-behavior:contain;
      border-radius:4px;color:var(--pc-text);background:var(--pc-slab);
      box-shadow:0 12px 34px rgb(0 0 0 / 42%),inset 0 0 0 1px var(--pc-line-soft);
      scrollbar-width:thin;scrollbar-color:var(--pc-line) transparent;
      transition:opacity .18s ease,background-color .18s ease
    }
    .bar:has(~.modal:not(:empty)),.practice-controls:has(~.modal:not(:empty)){display:none}
    .hud-head,.hud-main,.hud-tools,.recording {display:flex;align-items:center}
    .hud-head {min-height:40px}
    .hud-head,.hud-tools,.hud-head button,.hud-tools button {touch-action:none;user-select:none}
    .hud-head button:disabled {pointer-events:none}
    .bar button {
      display:inline-flex;align-items:center;justify-content:center;gap:8px;
      min-height:40px;padding:0 15px;border:0;border-radius:var(--pc-r);
      background:transparent;color:var(--pc-text);
      font:700 16px/1.15 var(--pc-display);letter-spacing:.06em;text-transform:uppercase;white-space:nowrap
    }
    @media(hover:hover){.bar button:enabled:hover {background:var(--pc-velvet-hover);color:var(--pc-text-strong)}}
    .bar button:focus-visible {outline:2px solid var(--pc-amber);outline-offset:-2px}
    .bar button:disabled {opacity:.36}
    .drag {width:14px;flex:none;align-self:stretch;cursor:grab;touch-action:none}
    .drag::before {content:'';display:block;width:4px;height:14px;margin:auto;position:relative;top:50%;transform:translateY(-50%);
      opacity:.65;background:radial-gradient(circle,var(--pc-muted) 1px,transparent 1.4px) 0 0 / 4px 4.5px}
    .drag:active,.hud-copy:active {cursor:grabbing}
    .bar[data-mode=home] {background:transparent;box-shadow:none;border-radius:0}
    .bar[data-mode=home] :is(.drag,.hud-main,.hud-copy,.hud-head,.foul-options,.concession-panel) {display:none}
    .bar[data-mode=home] .hud-tools {border:0;padding:0}
    .bar .recording {gap:9px;padding:0 12px;min-height:36px;color:var(--pc-soft);font:600 14.5px/1 var(--pc-display);letter-spacing:.08em;text-transform:uppercase;border-radius:var(--pc-r)}
    .bar[data-mode=home] .recording {padding:0 10px 0 4px;background:transparent;box-shadow:none;color:var(--pc-soft)}
    @media(hover:hover){.bar[data-mode=home] .recording:hover {background:var(--pc-slab);color:var(--pc-text-strong)}}
    .record-state {
      position:relative;display:inline-flex;align-items:center;gap:6px;
      color:var(--pc-muted);font:700 13px/1 var(--pc-display);letter-spacing:.08em
    }
    .record-state::before {content:'';width:7px;height:7px;border-radius:50%;border:1.5px solid var(--pc-muted);background:transparent;transition:all .16s ease}
    .recording[aria-checked=true] .record-state {color:var(--pc-amber)}
    .recording[aria-checked=true] .record-state::before {border-color:var(--pc-amber);background:var(--pc-amber);box-shadow:0 0 8px rgb(240 168 48 / 65%)}
    .bar .hud-more {width:40px;padding:0;flex:none}
    .hud-more::after {content:'';width:17px;height:4px;
      background:radial-gradient(circle,currentColor 1.45px,transparent 1.85px) left center / 6px 4px repeat-x}
    .bar:not([data-mode=home]) .hud-tools {order:-1;flex-direction:column;align-items:stretch;padding:4px;border-bottom:1px solid var(--pc-line-soft)}
    .bar:not([data-mode=home]) .hud-tools>button {justify-content:flex-start;min-height:38px;padding:0 12px;border-radius:var(--pc-r)}
    .bar:not([data-mode=home]) .hud-tools .recording {justify-content:space-between;border-radius:var(--pc-r)}
    .bar .concede {color:var(--pc-foul-text)}
    .bar:not([data-foul=true]):not([data-concession=true]):not([data-mode=home]):not([data-open=true]):not([data-dragged=true]) .drag {display:none}
    .bar:not([data-foul=true]):not([data-concession=true]):not([data-mode=home]):not([data-open=true]):has(.hud-main[hidden]):not(:hover):not(:focus-within) {opacity:.46;background:rgb(14 12 7 / 54%);box-shadow:none}
    .bar[data-foul=true] {background:var(--pc-slab-solid);box-shadow:inset 0 2px var(--pc-foul),0 18px 46px rgb(0 0 0 / 54%),inset 0 0 0 1px var(--pc-line-soft)}
    .bar[data-concession=true] {background:var(--pc-slab-solid);box-shadow:inset 0 2px var(--pc-warn),0 18px 46px rgb(0 0 0 / 54%),inset 0 0 0 1px var(--pc-line-soft)}
    .bar:is([data-foul=true],[data-concession=true]):not([data-folded=true]) {width:var(--hud-width)}
    .hud-copy {min-width:0;flex:1;display:grid;gap:4px;align-content:center;padding:12px 6px 10px 4px;cursor:grab;touch-action:none;user-select:none}
    .hud-phase {width:max-content;padding:2px 8px;border-radius:2px;background:var(--pc-foul);color:#fff;font:700 14px/1.15 var(--pc-display);letter-spacing:.09em;text-transform:uppercase}
    .bar[data-concession=true] .hud-phase {background:var(--pc-warn);color:var(--pc-on-key)}
    .status {color:var(--pc-text-strong);font:700 19px/1.15 var(--pc-display);letter-spacing:.04em;text-transform:uppercase}
    .bar .choose {color:var(--pc-amber)}
    .bar .foul-toggle,.bar .concession-toggle {color:var(--pc-soft);font-size:15px}
    .bar[data-folded=true] .foul-toggle {color:var(--pc-foul-text)}
    .bar[data-folded=true] .concession-toggle {color:var(--pc-warn)}

    .foul-options,.concession-panel {padding:11px 16px 15px;border-top:1px solid var(--pc-line-soft)}
    .foul-cause {margin:0 0 10px;color:var(--pc-soft);font:500 14.5px/1.4 var(--pc-font);letter-spacing:.03em;text-align:center}
    .foul-cause span {display:inline-block}
    .foul-cause span+span::before {content:' · ';white-space:pre;color:var(--pc-muted)}
    .foul-options .choices {display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:7px}
    .foul-options .choices button {display:grid;place-content:center;justify-items:center;gap:3px;
      min-height:56px;padding:7px 6px;border:0;border-radius:var(--pc-r);background:var(--pc-velvet);white-space:normal}
    .foul-options strong {font:700 16px/1.15 var(--pc-display);letter-spacing:.06em;text-transform:uppercase}
    .foul-options small {font:500 13px/1.25 var(--pc-font);letter-spacing:.02em;text-transform:none;color:var(--pc-muted)}
    .foul-notice {padding-top:10px;color:var(--pc-warn);font:500 13.5px/1.35 var(--pc-font);letter-spacing:.02em;text-align:center}

    .hud-facts {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin:0 0 11px;padding:2px 0;border-radius:var(--pc-r);background:var(--pc-velvet)}
    .hud-facts>div {display:grid;align-content:center;justify-items:center;gap:2px;min-width:0;padding:8px 8px 9px;text-align:center}
    .hud-facts>div+div {border-inline-start:1px solid var(--pc-line-soft)}
    .hud-facts dt {margin:0;color:var(--pc-muted);font:700 12px/1.15 var(--pc-display);letter-spacing:.1em;text-transform:uppercase}
    .hud-facts dd {margin:0;color:var(--pc-text-strong);font:700 22px/1.1 var(--pc-display);font-variant-numeric:tabular-nums}
    .concession-panel .choices {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
    .concession-panel .choices button {min-height:44px;padding:8px 10px;background:var(--pc-velvet)}
    @media(hover:hover){
      .foul-options .choices button:enabled:hover,.concession-panel .choices button:enabled:hover {background:var(--pc-velvet-hover);color:var(--pc-text-strong)}
      .concession-panel .choices button.concede:enabled:hover {color:var(--pc-foul-text)}
    }
    @media(max-width:520px){
      .rule-banner {flex-direction:column;gap:4px;padding:6px 12px}
      .rule-chip:not([hidden]) ~ .rule-chip:not([hidden]) {padding-inline-start:0;border-inline-start:0}
    }
    @media(max-width:440px){.bar button{padding-inline:11px}.drag{width:10px}.bar .recording{gap:7px;padding-inline:10px}}
    @media(pointer:coarse){
      .bar button,.bar .recording,.bar:not([data-mode=home]) .hud-tools>button,.bar .hud-more {min-height:44px}
      .bar .hud-more {width:44px}
    }
    @media(prefers-reduced-motion:reduce){.rule-banner{animation:none}}
  `;

  function create(document, shadow) {
    const ui = {};
    function add(tag, key, parent, label = '') {
      const el = document.createElement(tag);
      el.className = key;
      if (tag === 'button') el.type = 'button';
      if (label) el.textContent = label;
      parent.append(el);
      ui[key] = el;
      return el;
    }
    const banner = add('div','rule-banner',shadow);
    banner.setAttribute('role','status');
    banner.setAttribute('aria-live','polite');
    banner.hidden = true;
    const touching = add('div','rule-chip touch-rule',banner);
    ui['touch-rule'] = touching;
    touching.hidden = true;
    const orb = add('span','rule-orb',touching);
    orb.setAttribute('aria-hidden','true');
    ui['touch-orb'] = orb;
    add('span','touch-tag',touching,'TOUCHING BALL');
    add('span','touch-detail',touching);
    const free = add('div','rule-chip free-rule',banner);
    ui['free-rule'] = free;
    free.hidden = true;
    add('span','free-tag',free,'FREE BALL');
    add('span','free-detail',free);

    const bar = add('section','bar',shadow);
    bar.setAttribute('aria-label','Table controls');
    const head = add('div','hud-head',bar);
    const grip = add('span','drag',head);
    const copy = add('div','hud-copy',head);
    grip.title = copy.title = 'Drag · Double-click to reset';
    grip.setAttribute('aria-hidden','true');
    add('span','hud-phase',copy);
    add('span','status',copy);
    const main = add('div','hud-main',head);
    add('button','ai',main,'Single Play');
    add('button','hotseat',main,'Duo Play');
    add('button','practice',main,'Practice');
    add('button','retry',main,'Retry Shot');
    add('button','choose',main,'Nominate');
    add('button','foul-toggle',main,'Foul Options').setAttribute('aria-controls','table-foul-choices');
    const concessionToggle = add('button','concession-toggle',main,'Snookers Req.');
    concessionToggle.setAttribute('aria-controls','table-concession-panel');
    concessionToggle.hidden = true;
    const more = add('button','hud-more',head);
    more.setAttribute('aria-label','More');
    more.setAttribute('aria-controls','table-tools');
    more.title = 'More';

    const foul = add('section','foul-options',bar);
    foul.id = 'table-foul-choices';foul.setAttribute('aria-label','Foul options');

    const concession = add('section','concession-panel',bar);
    concession.id = 'table-concession-panel';concession.setAttribute('aria-label','Concession');
    concession.hidden = true;
    const facts = add('dl','hud-facts',concession);
    ui['concession-stats'] = facts;
    for (const [key, title] of [['concession-deficit','BEHIND'],['concession-remaining','ON TABLE'],['concession-excess','OVER']]) {
      const cell = document.createElement('div');
      const dt = document.createElement('dt'); dt.textContent = title;
      const dd = document.createElement('dd');
      cell.append(dt, dd); facts.append(cell); ui[key] = dd;
    }
    const cChoices = document.createElement('div'); cChoices.className = 'choices';
    const cContinue = add('button','concession-continue',cChoices,'Continue');
    cContinue.setAttribute('data-action','continue');
    const cConcede = add('button','concession-concede',cChoices,'Concede');
    cConcede.className = 'concession-concede concede';
    cConcede.setAttribute('data-action','concede');
    concession.append(cChoices);

    const tools = add('div','hud-tools',bar);
    tools.id = 'table-tools';
    const recording = add('button','recording',tools);
    recording.setAttribute('role','switch');
    recording.setAttribute('aria-label','Record shots');
    add('span','record-label',recording,'Record Shots');add('span','record-state',recording);
    add('button','opponent-settings',tools,'Opponent');
    add('button','concede',tools,'Concede Frame');
    add('div','practice-controls',shadow);add('div','modal',shadow);
    return ui;
  }
  return {create,style};
})();

/* Feather-edged lower-center broadcast whisper. Never intercepts table input. */
const PCOLTurnCue=(()=>{
  const style=`
    .turn-cue{position:fixed;left:50%;bottom:clamp(84px,16vh,156px);transform:translateX(-50%);
      width:max-content;max-width:calc(100vw - 28px);pointer-events:none;user-select:none;
      color:var(--pc-text);font-family:var(--pc-font);text-align:start}
    .cue-card{--cue-accent:var(--pc-amber);position:relative;display:flex;align-items:center;gap:15px;
      padding:11px 42px 12px 34px;
      background:linear-gradient(90deg,transparent,rgb(14 12 7 / 78%) 16%,rgb(14 12 7 / 90%) 50%,rgb(14 12 7 / 78%) 84%,transparent);
      opacity:0;visibility:hidden;transform:translateY(5px);
      transition:opacity .2s ease,transform .22s ease,visibility 0s .22s}
    .cue-card::before,.cue-card::after{content:'';position:absolute;left:10%;right:10%;height:1px;
      background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--cue-accent) 42%,transparent) 50%,transparent)}
    .cue-card::before{top:0}.cue-card::after{bottom:0}
    .turn-cue[data-tone=warning] .cue-card{--cue-accent:var(--pc-warn)}
    .turn-cue[data-state=visible] .cue-card{opacity:1;visibility:visible;transform:none;
      transition:opacity .18s ease,transform .24s cubic-bezier(.18,.72,.24,1),visibility 0s}
    .turn-cue[data-state=quiet] .cue-card{transition:none}
    .cue-copy{min-width:0;display:grid;gap:2px}
    .cue-player{font:700 13px/1.15 var(--pc-display);letter-spacing:.14em;text-transform:uppercase;color:var(--cue-accent)}
    .cue-line{font:700 clamp(21px,2.4vw,26px)/1.12 var(--pc-display);letter-spacing:.04em;text-transform:uppercase;color:var(--pc-text-strong);
      text-shadow:0 1px 10px rgb(0 0 0 / 55%)}
    .cue-orb{--ball:var(--pc-ball-1);position:relative;flex:none;width:28px;height:28px;border-radius:50%;
      background:var(--pc-orb),var(--ball);
      box-shadow:0 2px 10px rgb(0 0 0 / 48%),inset 0 0 0 1px rgb(255 255 255 / 22%)}
    .cue-orb[data-ball="0"]{--ball:var(--pc-ball-0)}.cue-orb[data-ball="2"]{--ball:var(--pc-ball-2)}
    .cue-orb[data-ball="3"]{--ball:var(--pc-ball-3)}.cue-orb[data-ball="4"]{--ball:var(--pc-ball-4)}
    .cue-orb[data-ball="5"]{--ball:var(--pc-ball-5)}.cue-orb[data-ball="6"]{--ball:var(--pc-ball-6)}
    .cue-orb[data-ball="7"]{--ball:var(--pc-ball-7)}
    .cue-orb[data-ball="colours"]{background:none;box-shadow:none}
    .cue-orb[data-ball="colours"]::before{content:'';position:absolute;left:7px;top:1px;width:13px;height:13px;
      border-radius:50%;background:var(--pc-orb),var(--pc-ball-2);
      box-shadow:-7px 13px 0 var(--pc-ball-3),7px 13px 0 var(--pc-ball-5)}
    @media(max-width:520px){.cue-card{gap:11px;padding:9px 26px 10px 22px}.cue-orb{width:24px;height:24px}}
    @media(prefers-reduced-motion:reduce){.cue-card,.turn-cue[data-state=visible] .cue-card{transition:none;transform:none}}
  `;
  function create(document,window,shadow){
    function element(tag,cls,parent){
      const node=document.createElement(tag);node.className=cls;parent.append(node);return node;
    }
    const cue=element('div','turn-cue',shadow),card=element('div','cue-card',cue);
    cue.setAttribute('role','status');cue.setAttribute('aria-atomic','true');
    const orb=element('span','cue-orb',card);orb.setAttribute('aria-hidden','true');
    const copy=element('div','cue-copy',card),player=element('span','cue-player',copy),line=element('strong','cue-line',copy);
    const input=['pointerdown','pointermove','keydown','wheel'];
    let lastKey=null,timer=null;
    function dismiss(){
      if(timer===null)return;
      clearTimeout(timer);timer=null;
      for(const name of input)window.removeEventListener(name,dismiss,true);
      cue.setAttribute('data-state','leaving');cue.setAttribute('aria-hidden','true');
    }
    function quiet(){
      dismiss();
      if(cue.getAttribute('data-state')!=='quiet'){
        cue.setAttribute('data-state','quiet');cue.setAttribute('aria-hidden','true');
      }
    }
    quiet();
    function show(key,{label,title,ball,tone}){
      if(key===lastKey)return;
      dismiss();lastKey=key;
      player.textContent=label;line.textContent=title||'';line.hidden=!title;
      orb.setAttribute('data-ball',String(ball));
      cue.setAttribute('data-tone',tone||'none');
      cue.setAttribute('aria-hidden','false');cue.setAttribute('data-state','visible');
      timer=setTimeout(dismiss,tone==='warning'?2600:1800);
      for(const name of input)window.addEventListener(name,dismiss,{capture:true,passive:true});
    }
    return {show,quiet,reset(){quiet();lastKey=null;},destroy(){quiet();cue.remove();}};
  }
  return {style,create};
})();

/* Surfaces that require a formal decision. Non-modal controls live on the table HUD.
 * Questions about the current table dock to the left so the cloth stays visible. */
const PCOLDialogUI=(()=>{
  const TABLE_KINDS=new Set(['miss-warning','concession','free-verdict','free-ball','nomination','touching','jump-verdict','foul-verdict','review','review-result']);
  const style=`
.veil{position:fixed;inset:0;z-index:5;display:grid;place-items:center;overscroll-behavior:contain;pointer-events:auto;background:rgb(4 4 2 / 52%);padding:12px;padding:max(12px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right)) max(12px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left))}
.veil[data-place="side"]{place-items:center start;padding-left:max(var(--pc-edge-x),env(safe-area-inset-left));background:linear-gradient(90deg,rgb(6 5 3 / 58%),rgb(6 5 3 / 18%) 44%,transparent 68%)}
.panel{--dialog-pad:24px;position:relative;box-sizing:border-box;width:min(100%,28.75rem);max-height:100%;max-block-size:calc(100dvh - max(12px,env(safe-area-inset-top)) - max(12px,env(safe-area-inset-bottom)));overflow:auto;overscroll-behavior:contain;padding:0;color:var(--pc-soft);background:var(--pc-slab-solid);border:0;border-radius:4px;box-shadow:0 24px 60px rgb(0 0 0 / 56%),inset 0 0 0 1px var(--pc-line-soft);text-align:start;font:500 16px/1.5 var(--pc-font);letter-spacing:.02em;scrollbar-width:thin;scrollbar-color:var(--pc-line) transparent;animation:panel-in .2s cubic-bezier(.18,.72,.24,1) both}
.veil[data-place="center"] .panel{border-radius:2px}
.veil[data-place="side"] .panel{width:min(100%,26.5rem)}
.panel[data-kind="difficulty"]{width:min(100%,31rem)}
.panel[data-kind="practice"]{width:min(100%,28.75rem)}
.panel[data-tone="warning"]{box-shadow:inset 0 2px var(--pc-warn),0 24px 60px rgb(0 0 0 / 56%),inset 0 0 0 1px var(--pc-line-soft)}
.panel[data-kind="foul-verdict"]{box-shadow:inset 0 2px var(--pc-foul),0 24px 60px rgb(0 0 0 / 56%),inset 0 0 0 1px var(--pc-line-soft)}
@keyframes panel-in{from{opacity:0;transform:translateY(5px)}}

.dialog-head{display:grid;justify-items:center;text-align:center;gap:4px;padding:20px var(--dialog-pad) 15px;border-bottom:1px solid var(--pc-line)}
.panel[data-dismissible] .dialog-head{padding-inline:52px}
.dialog-kicker{margin:0;color:var(--pc-muted);font:700 13px/1.15 var(--pc-display);letter-spacing:.14em;text-transform:uppercase}
.panel[data-tone="warning"] .dialog-kicker{color:var(--pc-warn)}
.panel[data-kind="foul-verdict"] .dialog-kicker{color:var(--pc-foul-text)}
.panel:is([data-kind="free-ball"],[data-kind="touching"],[data-kind="free-verdict"],[data-kind="nomination"]) .dialog-kicker{color:var(--pc-info)}
.panel h2{margin:0;max-width:100%;color:var(--pc-text-strong);font:700 28px/1.1 var(--pc-display);letter-spacing:.04em;text-transform:uppercase;text-wrap:balance;overflow-wrap:anywhere}
.panel h2:focus{outline:none}
.panel[data-kind="practice"] h2{font:700 clamp(34px,4.8vw,44px)/1.02 var(--pc-display);letter-spacing:.04em;text-transform:uppercase}
.panel:is([data-kind="free-ball"],[data-kind="touching"],[data-kind="free-verdict"]) h2{color:var(--pc-info);font:700 clamp(32px,4.8vw,40px)/1 var(--pc-display);letter-spacing:.04em;text-transform:uppercase}
.panel .dialog-lead{margin:0;padding:14px var(--dialog-pad) 0;color:var(--pc-soft);line-height:1.45;letter-spacing:.02em;overflow-wrap:anywhere;text-align:center;text-wrap:balance}
.panel .dialog-body{padding:0 var(--dialog-pad)}
.panel .dialog-body:empty,.panel .choices:empty,.panel [hidden]{display:none!important}

.panel .choices{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;align-items:stretch;margin:18px 0 0;padding:0 var(--dialog-pad) 22px}
.panel .choices:is([data-layout="pair"],[data-layout="single"]){padding-top:16px;border-top:1px solid var(--pc-line-soft)}
.panel .choices[data-layout="single"]{display:flex;justify-content:center}
.panel .choices[data-layout="practice-actions"]{grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);padding-top:16px;border-top:1px solid var(--pc-line-soft)}
.panel .choices[data-layout="practice-actions"] button{padding-inline:8px}
.panel button,.panel summary{font:inherit;touch-action:manipulation}
.panel .choices button,.panel .difficulty-option{display:flex;align-items:center;justify-content:center;gap:10px;min-width:0;min-height:44px;padding:8px 16px;border:0;border-radius:var(--pc-r);color:var(--pc-text);background:var(--pc-velvet);font:700 17px/1.2 var(--pc-display);letter-spacing:.06em;text-transform:uppercase;text-align:center;cursor:pointer;text-wrap:balance;overflow-wrap:anywhere;transition:background-color .14s ease,color .14s ease,box-shadow .14s ease}
.panel .choices[data-layout="single"] button{min-width:min(100%,11rem)}
.veil[data-place="center"] .panel .choices[data-layout="single"] .primary{min-width:10rem;padding:8px 28px;border-radius:var(--pc-r);background:var(--pc-amber-soft);color:var(--pc-amber);box-shadow:inset 0 0 0 1px var(--pc-amber-rim);font:700 18px/1.1 var(--pc-display);letter-spacing:.08em}
.panel button:disabled{opacity:.45;cursor:wait}
.panel :is(button,a,summary):focus-visible{outline:2px solid var(--pc-amber);outline-offset:2px}
@media(hover:hover){
  .panel .choices button:enabled:hover,.panel .difficulty-option:enabled:hover{background:var(--pc-velvet-hover);color:var(--pc-text-strong)}
  .veil[data-place="center"] .panel .choices[data-layout="single"] .primary:enabled:hover{background:rgb(240 168 48 / 24%);color:var(--pc-text-strong);box-shadow:inset 0 0 0 1px var(--pc-amber)}
  .panel .choices [data-role="alternative"]:enabled:hover{background:transparent;color:var(--pc-text-strong);text-decoration:underline;text-underline-offset:.25em}
  .panel .dismiss-dialog:hover{background:var(--pc-velvet-hover);color:var(--pc-text-strong)}
}
.panel .dismiss-dialog{position:absolute;right:8px;top:8px;display:grid;place-items:center;width:40px;height:40px;padding:0;border:0;border-radius:var(--pc-r);background:transparent;color:var(--pc-muted);font:300 28px/1 var(--pc-font);cursor:pointer}

.panel .dialog-facts{display:grid;grid-template-columns:repeat(var(--fact-cols,3),minmax(0,1fr));margin:16px 0 0;padding:2px 0;border-radius:var(--pc-r);background:var(--pc-velvet)}
.dialog-facts>div{display:grid;align-content:center;justify-items:center;text-align:center;gap:4px;min-width:0;padding:10px 14px 11px}
.dialog-facts>div+div{border-inline-start:1px solid var(--pc-line-soft)}
.dialog-facts dt{margin:0;color:var(--pc-muted);font:700 12.5px/1.15 var(--pc-display);letter-spacing:.1em;text-transform:uppercase}
.dialog-facts dd{margin:0;color:var(--pc-text-strong);font:700 21px/1.15 var(--pc-display);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}

.panel .choices[data-layout="balls"]{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:8px}
.panel .choices[data-layout="balls"] [data-ball]{display:grid;place-items:center;flex:none;width:var(--pc-row);height:var(--pc-row);padding:0;border-radius:50%;background:var(--pc-raise-hover)}
.panel [data-ball]::before{content:"";flex:none;width:24px;height:24px;border-radius:50%;background:var(--pc-orb),var(--ball);box-shadow:0 2px 6px rgb(0 0 0 / 45%),inset 0 0 0 1px rgb(255 255 255 / 22%)}
.panel [data-ball="1"]{--ball:var(--pc-ball-1)}.panel [data-ball="2"]{--ball:var(--pc-ball-2)}.panel [data-ball="3"]{--ball:var(--pc-ball-3)}.panel [data-ball="4"]{--ball:var(--pc-ball-4)}.panel [data-ball="5"]{--ball:var(--pc-ball-5)}.panel [data-ball="6"]{--ball:var(--pc-ball-6)}.panel [data-ball="7"]{--ball:var(--pc-ball-7)}
@media(hover:hover){.panel .choices[data-layout="balls"] [data-ball]:enabled:hover{background:color-mix(in srgb,var(--ball) 18%,rgb(255 248 232 / 6%));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ball) 48%,transparent);color:#fff}}
.panel .choices[data-layout="balls"] [data-ball][aria-pressed="true"]{background:color-mix(in srgb,var(--ball) 22%,rgb(240 168 48 / 10%));box-shadow:inset 0 0 0 1.5px var(--pc-amber);color:var(--pc-amber)}
.panel .choices[data-layout="balls"] [data-role="alternative"]{flex:1 0 100%;justify-content:center;background:transparent;color:var(--pc-soft);font:600 15px/1.2 var(--pc-font);letter-spacing:.03em;text-transform:none}
.panel .choices[data-layout="tiles"]{gap:8px}
.panel .choices[data-layout="tiles"] button{display:grid;align-content:center;justify-items:center;gap:5px;min-height:94px;padding:15px 18px;text-align:center;background:var(--pc-velvet)}
.panel .choices[data-layout="tiles"] strong{color:var(--pc-text-strong);font:700 22px/1.15 var(--pc-display);letter-spacing:.04em;text-transform:uppercase}
.panel .choices[data-layout="rows"]{grid-template-columns:1fr;gap:0;margin:0;padding:0}
.panel .choices[data-layout="rows"] button{display:flex;justify-content:space-between;align-items:center;gap:16px;min-height:84px;padding:16px 28px;border-radius:0;background:transparent;text-align:start;text-transform:none}
.panel .choices[data-layout="rows"] button:nth-child(odd){background:rgb(255 248 232 / 3%)}
.panel .choices[data-layout="rows"] button+button{border-top:1px solid var(--pc-line-soft)}
.panel .choices[data-layout="rows"] strong{color:var(--pc-text-strong);font:700 26px/1.1 var(--pc-display);letter-spacing:.04em;text-transform:uppercase}
@media(hover:hover){.panel .choices[data-layout="rows"] button:enabled:hover{background:rgb(255 244 218 / 9%);box-shadow:inset 3px 0 var(--pc-amber)}}
.panel button small{display:block;color:var(--pc-soft);font:500 14.5px/1.35 var(--pc-font);letter-spacing:.02em;text-transform:none;text-wrap:balance}
.panel .difficulty-options{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:18px 0 0}
.panel .difficulty-option{flex-direction:column;align-items:center;gap:4px;min-height:82px;padding:13px 10px;text-align:center;background:var(--pc-velvet);box-shadow:inset 0 2.5px var(--level)}
.panel .difficulty-option:nth-child(1){--level:var(--pc-level-1)}.panel .difficulty-option:nth-child(2){--level:var(--pc-level-2)}.panel .difficulty-option:nth-child(3){--level:var(--pc-level-3)}
.panel .difficulty-option strong{color:var(--pc-text-strong);font:700 21px/1.1 var(--pc-display);letter-spacing:.05em;text-transform:uppercase}
.panel .difficulty-option[aria-pressed="true"]{background:var(--pc-amber-soft);box-shadow:inset 0 2.5px var(--pc-amber),inset 0 0 0 1px var(--pc-amber-rim);color:var(--pc-amber)}
.panel .difficulty-option[aria-pressed="true"] strong{color:var(--pc-amber)}
.panel .dialog-foot{display:flex;justify-content:center;padding:15px var(--dialog-pad) 16px;border-top:1px solid var(--pc-line)}
.panel .dialog-cancel{min-width:6.8rem;min-height:38px;padding:6px 26px;border:0;border-radius:2px;background:var(--pc-key);color:var(--pc-on-key);font:700 22px/1 var(--pc-display);letter-spacing:.04em;text-transform:uppercase;cursor:pointer}
@media(hover:hover){.panel .dialog-cancel:hover{background:#0b0a05;color:var(--pc-key);box-shadow:inset 0 0 0 1px var(--pc-line)}}

.panel .dialog-fold{margin:16px 0 0;border-top:1px solid var(--pc-line-soft)}
.panel .dialog-fold+.dialog-fold{margin-top:0}
.panel .dialog-fold summary{padding:10px 0;color:var(--pc-muted);font:700 14px/1.4 var(--pc-display);letter-spacing:.08em;text-transform:uppercase;cursor:pointer}
.panel .dialog-fold summary:focus-visible{outline-offset:-2px}
.panel .dialog-fold p{margin:0 0 10px;color:var(--pc-soft);font:400 14px/1.45 var(--pc-font);overflow-wrap:anywhere}
.panel[data-busy]::after{content:"";display:block;height:3px;margin:22px var(--dialog-pad) 24px;background:linear-gradient(90deg,transparent,var(--pc-info),transparent) 0 0/40% 100% no-repeat var(--pc-line-soft);animation:busy 1.2s linear infinite}
@keyframes busy{from{background-position:-67% 0}to{background-position:167% 0}}

@media(max-height:440px){.veil{padding-block:6px}.panel{--dialog-pad:20px;max-block-size:calc(100dvh - 12px)}.dialog-head{padding-block:14px 12px}.panel .dialog-lead{padding-top:10px}.panel .choices{margin-top:14px;padding-bottom:14px}.panel .choices:is([data-layout="pair"],[data-layout="single"]){padding-top:12px}.panel .dialog-facts,.panel .difficulty-options{margin-top:12px}.panel .choices[data-layout="tiles"] button{min-height:72px}}
@media(max-width:520px){.veil[data-place="side"]{place-items:end center;padding-left:max(12px,env(safe-area-inset-left));background:linear-gradient(0deg,rgb(0 0 0 / 50%),transparent 70%)}.veil[data-place="side"] .panel{width:100%}}
@media(max-width:400px){.panel .choices[data-layout="rows"] button{padding:14px 18px;gap:12px}.panel .choices[data-layout="rows"] strong{font-size:22px}}
@media(max-width:360px){.panel{--dialog-pad:16px}.panel .choices[data-layout="tiles"]{grid-template-columns:1fr}.panel .choices[data-layout="tiles"] button{min-height:64px}.panel .difficulty-option{padding-inline:8px}}
@media(pointer:coarse){.panel button,.panel summary,.panel .dialog-cancel,.panel .dismiss-dialog{min-height:44px}.panel .dismiss-dialog{width:44px;height:44px}}
@media(prefers-reduced-motion:reduce){.panel{animation:none}.panel[data-busy]::after{animation:none;background-position:50% 0}}
`;
  function make(doc,tag,cls,text){const node=doc.createElement(tag);if(cls)node.className=cls;if(text!=null)node.textContent=String(text);return node;}
  function facts(doc,items){
    const dl=make(doc,'dl','dialog-facts');dl.style.cssText='--fact-cols:'+items.length;
    for(const [label,value] of items){const cell=make(doc,'div');cell.append(make(doc,'dt',null,label),make(doc,'dd',null,value));dl.append(cell);}
    return dl;
  }
  function details(doc,label){
    const el=make(doc,'details','dialog-fold');el.append(make(doc,'summary',null,label));return el;
  }
  function open(doc,{kind='ruling',kicker,title,message='',choices=[],layout,tone,stats,close,cancelLabel,busy=false}){
    const veil=make(doc,'div','veil'),panel=make(doc,'section','panel'),head=make(doc,'header','dialog-head');
    veil.setAttribute('data-place',TABLE_KINDS.has(kind)?'side':'center');
    panel.setAttribute('role',kind==='miss-warning'?'alertdialog':'dialog');panel.setAttribute('aria-modal','true');panel.setAttribute('aria-label',title);
    panel.setAttribute('data-kind',kind);if(tone)panel.setAttribute('data-tone',tone);if(busy)panel.setAttribute('data-busy','true');
    if(kicker)head.append(make(doc,'div','dialog-kicker',kicker));
    const heading=make(doc,'h2',null,title);heading.tabIndex=-1;head.append(heading);panel.append(head);
    if(message)panel.append(make(doc,'p','dialog-lead',message));
    const body=make(doc,'div','dialog-body');if(stats?.length)body.append(facts(doc,stats));panel.append(body);
    const actions=make(doc,'div','choices');actions.setAttribute('data-layout',layout||(choices.length>1?'pair':'single'));
    for(const [label,action,primary,config={}] of choices){
      const b=make(doc,'button',primary&&choices.length===1?'primary':null,config.detail||config.ball!=null?null:label);b.type='button';
      if(config.detail)b.append(make(doc,'strong',null,label),make(doc,'small',null,config.detail));
      if(config.ball!=null){b.setAttribute('data-ball',String(config.ball));b.setAttribute('aria-label',label);b.title=label;}
      if(config.selected!=null)b.setAttribute('aria-pressed',String(config.selected));
      if(config.role)b.setAttribute('data-role',config.role);
      b.onclick=action;actions.append(b);
    }
    panel.append(actions);
    if(close&&cancelLabel){
      const foot=make(doc,'footer','dialog-foot'),c=make(doc,'button','dialog-cancel',cancelLabel);
      c.type='button';c.onclick=close;foot.append(c);panel.append(foot);
    }else if(close){
      panel.setAttribute('data-dismissible','');const x=make(doc,'button','dismiss-dialog','×');x.type='button';x.setAttribute('aria-label','Close');x.onclick=close;panel.append(x);
    }
    // Prevent game shortcuts from firing while a formal decision owns keyboard focus.
    panel.addEventListener('keydown',e=>{
      e.stopPropagation();
      if(e.key==='Escape'&&close){e.preventDefault();close();return;}
      if(e.key!=='Tab')return;
      const items=[...panel.querySelectorAll('button:not(:disabled),a[href],summary')].filter(el=>el.getClientRects().length);
      const active=panel.getRootNode().activeElement,first=items[0],last=items.at(-1);
      if(!first){e.preventDefault();heading.focus();return;}
      if((e.shiftKey&&(active===first||!items.includes(active)))||(!e.shiftKey&&(active===last||!items.includes(active)))){
        e.preventDefault();(e.shiftKey?last:first).focus();
      }
    });
    panel.addEventListener('keyup',e=>e.stopPropagation());
    veil.append(panel);return {veil,panel,heading,body,actions};
  }
  return {style,open,make,facts,details};
})();

/* Compile a native stroke without touching the live controller or physics world. */
const PCOLTrialShot = (() => {
  const finite = (value, name) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${name} must be finite`);
    return value;
  };
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  // Public main-thread compilation owns one detached cushion graph. The
  // decision worker reconstructs the native cushion once from exported bounds.
  function clone(value, seen = new Map()) {
    if (value === null || typeof value !== 'object') return value;
    if (seen.has(value)) return seen.get(value);
    if (ArrayBuffer.isView(value)) {
      const buffer = clone(value.buffer, seen);
      const copy = value instanceof DataView
        ? new DataView(buffer, value.byteOffset, value.byteLength)
        : new value.constructor(buffer, value.byteOffset, value.length);
      seen.set(value, copy);
      return copy;
    }
    if (value instanceof ArrayBuffer) {
      const copy = value.slice(0);
      seen.set(value, copy);
      return copy;
    }
    const copy = Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value));
    seen.set(value, copy);
    for (const key of Reflect.ownKeys(value)) {
      if (Array.isArray(value) && key === 'length') continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!('value' in descriptor)) throw new Error('Unsupported accessor in native geometry');
      descriptor.value = clone(descriptor.value, seen);
      Object.defineProperty(copy, key, descriptor);
    }
    return copy;
  }
  function resetCushion(cushion) {
    if(Array.isArray(cushion.actives))cushion.actives.length=0;
    cushion.crtCushion=null;
    for(let segment=cushion.head;segment;segment=segment.next) {
      segment.toi=0;
      const point=segment.tp;
      if(point) {
        point.x=point.y=point.z=0;
        // Native near-plane detection calls copyFrom on a physics Vec3.
        if(typeof point.copyFrom!=='function' && typeof point.copy==='function')point.copyFrom=point.copy;
      }
    }
  }
  const contexts=new WeakMap();
  function compile(game, shot, overrideBalls) {
    const live=game?._fpc?._stickCtl,props=live?._state1?._cachedProps;
    const sourceBalls=game?._simulator?.getBalls?.();
    if(!props || !sourceBalls?.length || typeof live.getStrokeSpdWithPower!=='function')throw new Error('Native PCOL shot controller is unavailable');
    const source=live._state1._cushionBody;
    if(!source)throw new Error('Native cushion geometry is unavailable');
    let context=contexts.get(live);
    if(!context || context.source!==source) {
      context={source,cushion:clone(source)};contexts.set(live,context);
    }
    const balls=overrideBalls==null
      ? sourceBalls.map(b=>({number:b.number,radius:b.radius,active:b.active,position:clone(b.position)}))
      : overrideBalls.map(b=>{
        const original=sourceBalls.find(source=>source.index===b.i);
        if(!original || original.number!==b.n || !(b.r>0))throw new Error('Invalid detached ball configuration');
        const position=clone(original.position);
        for(const key of ['x','y','z'])position[key]=finite(b[key],`ball.${key}`);
        return {number:b.n,radius:b.r,active:b.active,position};
      });
    return compilePrepared({Stick:live.constructor,props,cushion:context.cushion},shot,balls);
  }

  function compilePrepared({Stick,props,cushion}, { direction, power, side = 0, vertical = 0, elevation = 0 } = {}, balls) {
    const x = finite(direction?.x, 'direction.x'), z = finite(direction?.z, 'direction.z');
    const length = Math.hypot(x, z);
    if (!Number.isFinite(length) || length === 0) throw new RangeError('direction must have nonzero finite length');
    const requested = { direction: { x, z }, power: finite(power, 'power'),
      side: finite(side, 'side'), vertical: finite(vertical, 'vertical'), elevation: finite(elevation, 'elevation') };
    for (const key of ['ballRadius', 'tipRadius', 'midRadius', 'stickLen']) finite(props[key], `stick.${key}`);
    if (!props.stickName || props.tipRadius <= 0 || props.stickLen <= 0) throw new Error('Native stick is not bound');
    const cue = balls.find(b => b.number === 0 && b.active);
    if (!cue) throw new Error('Active cue ball is unavailable');
    // These are all native Cushion filter/detect caches. A fresh Stick keeps
    // every aim, dirty flag and potential-touch cache private to this shot.
    resetCushion(cushion);
    const stick = new Stick(), state = stick._state1;
    if (!state || typeof state.bind !== 'function') throw new Error('Unsupported native stick constructor');
    state.onKissPropsChanged = () => {};
    state.bind({ stickName: props.stickName, specs: { tipRadius: props.tipRadius,
      buttRadius: 2 * props.midRadius - props.tipRadius, len: props.stickLen } }, balls, cushion);
    const dx = x / length, dz = z / length;
    state.resetAimPoint(cue.position);
    state.setCtlPoint(cue.position.x - dx, cue.position.z - dz);
    // The native initial slope sentinel (999) can skip exact matching slopes.
    // Initialize only this detached state, also handling opposite azimuths.
    const cx = state._worCtlPoint.x - cue.position.x, cz = state._worCtlPoint.z - cue.position.z;
    state._angleH = Math.atan2(-cz, cx) + Math.PI;
    state._cachedSlopeH = Number.isFinite(cz / cx) ? Infinity : 0;
    const radial = Math.max(1, Math.hypot(side, vertical));
    state.setLocTip(side / radial * state.maxTipOffset, vertical / radial * state.maxTipOffset, false);
    const normalizedPower = clamp(power, 0, 1);
    state.setAngleV(clamp(elevation, 0, Math.PI / 4));
    const point = state.getKissPoint(), dir = state.getKissDir();
    const stroke = Array.from(new Float32Array([point.x, point.y, point.z, dir.x, dir.y, dir.z,
      stick.getStrokeSpdWithPower(normalizedPower), props.tipRadius]));
    if (!stroke.every(Number.isFinite)) throw new Error('Native stroke geometry is non-finite');
    return { stroke, requested, actual: {
      direction: { x: stroke[3], y: stroke[4], z: stroke[5] },
      contactPoint: { x: stroke[0], y: stroke[1], z: stroke[2] },
      elevation: Math.asin(clamp(-stroke[4] / Math.hypot(...stroke.slice(3, 6)), -1, 1)),
      power: normalizedPower, side: state._locTipPoint.z / state.maxTipOffset,
      vertical: state._locTipPoint.y / state.maxTipOffset, speed: stroke[6], tipRadius: stroke[7],
      maxTipOffset: state.maxTipOffset
    } };
  }
  function exportCompiler(game, source) {
    const live=game?._fpc?._stickCtl,state=live?._state1,cushion=state?._cushionBody;
    if(!state || !live._state0 || !cushion || typeof source!=='string')throw new Error('Native compiler source is unavailable');
    // PCOL 1.0.0 inlines these classes in module 10. Preserve their complete
    // original closure, without executing its renderer, DOM or game startup.
    const section=(start,end)=>{
      const from=source.indexOf(start),to=from<0?-1:source.indexOf(end,from+start.length);
      if(from<0 || to<0)throw new Error('Unsupported native compiler closure: '+start);
      return source.slice(from,to);
    };
    if(live.constructor.name!=='Ei' || state.constructor.name!=='Ci' || live._state0.constructor.name!=='hi' || cushion.constructor.name!=='E')throw new Error('Unsupported native compiler classes');
    const native=section('const E=function(t,e){',';var w=E;')+';'+
      section('const G=1e-6,q=','class W extends')+
      section('class hi{','const wi=-.9');
    if(!native.includes(live.constructor.toString()) || !native.includes(state.constructor.toString()))throw new Error('Native compiler source does not match the live controller');
    const Vector=state._worTargetPoint.constructor,methods={},statics={};
    for(const key of ['equals','copyFrom','copyFromFloats','subtractToRef','normalize','length','lengthSquared']) {
      if(typeof Vector.prototype[key]!=='function')throw new Error('Missing native Vector3.'+key);
      methods[key]=Vector.prototype[key].toString();
    }
    for(const key of ['Dot','DistanceSquared']) {
      if(typeof Vector[key]!=='function')throw new Error('Missing native Vector3.'+key);
      statics[key]=Vector[key].toString();
    }
    const props={};
    for(const key of ['stickName','ballRadius','tipRadius','midRadius','stickLen'])props[key]=state._cachedProps[key];
    const bounds=[];
    for(let segment=cushion.head;segment;segment=segment.next)bounds.push(segment.a.x,segment.a.z);
    if(bounds.length<6 || !bounds.every(Number.isFinite) || !Number.isFinite(cushion.boundsY))throw new Error('Invalid native cushion bounds');
    return {native,vector:{constructor:Vector.toString(),methods,statics},props,cushion:{id:cushion.id,y:cushion.boundsY,bounds}};
  }

  function createCompiler(payload,req) {
    if(!payload?.vector || typeof payload.native!=='string' || typeof req!=='function')throw new Error('Invalid native compiler payload');
    const restore=source=>new Function('return ('+source+')')();
    const Vector=restore(payload.vector.constructor);
    for(const [key,source] of Object.entries(payload.vector.methods))Vector.prototype[key]=restore(source);
    for(const [key,source] of Object.entries(payload.vector.statics))Vector[key]=restore(source);
    const native=new Function('req','Vector','const A={a:req(13)},I={a:req(18)},s={Vector3:Vector};'+payload.native+';return {Stick:Ei,Cushion:E};')(req,Vector);
    const data=payload.cushion,cushion=new native.Cushion(data.id,{y:data.y,bounds:data.bounds});
    const context={Stick:native.Stick,props:{...payload.props},cushion};
    return {compile(shot,sourceBalls) {
      if(!Array.isArray(sourceBalls) || !sourceBalls.length)throw new Error('Detached compiler balls are required');
      const balls=sourceBalls.map(b=>{
        if(!Number.isInteger(b.i) || !Number.isInteger(b.n) || !(b.r>0))throw new Error('Invalid detached ball configuration');
        const position=new Vector(finite(b.x,'ball.x'),finite(b.y,'ball.y'),finite(b.z,'ball.z'));
        return {number:b.n,radius:b.r,active:b.active,position};
      });
      return compilePrepared(context,shot,balls);
    }};
  }
  return { compile,exportCompiler,createCompiler };
})();

const PCOLTrialWorkerSource = "/* Per-stroke Float64 trajectory. Native ball identity/radius are immutable;\n * every physics/contact sample retains position and active state unchanged.\n * Object rows are materialized only for explicit external trace exports. */\nconst PCOLShotTrace = (() => {\n  function createPool({maxBytes=8*1024*1024,maxChunks=128}={}) {\n    maxBytes=Number.isFinite(maxBytes)?Math.max(0,Math.floor(maxBytes)):8*1024*1024;\n    maxChunks=Number.isFinite(maxChunks)?Math.max(0,Math.floor(maxChunks)):128;\n    const buckets=new Map(),leased=new WeakSet();\n    let pooledBytes=0,pooledChunks=0,activeBytes=0,activeChunks=0,allocations=0,reuses=0;\n    function acquire(size) {\n      const bucket=buckets.get(size);\n      let data=bucket?.pop();\n      if(data){pooledBytes-=data.byteLength;pooledChunks--;reuses++;if(!bucket.length)buckets.delete(size);}\n      else{data=new Float64Array(size);allocations++;}\n      leased.add(data);activeBytes+=data.byteLength;activeChunks++;\n      return data;\n    }\n    function release(data) {\n      if(!leased.delete(data))return false;\n      activeBytes-=data.byteLength;activeChunks--;\n      if(pooledChunks<maxChunks&&pooledBytes+data.byteLength<=maxBytes){\n        let bucket=buckets.get(data.length);if(!bucket)buckets.set(data.length,bucket=[]);\n        bucket.push(data);pooledBytes+=data.byteLength;pooledChunks++;\n      }\n      return true;\n    }\n    return {acquire,release,clear(){buckets.clear();pooledBytes=0;pooledChunks=0;},\n      stats:()=>({maxBytes,maxChunks,pooledBytes,pooledChunks,activeBytes,activeChunks,allocations,reuses})};\n  }\n  const pool=createPool();\n  function create(nativeBalls, {cap = 15000, seconds = false, chunkSize = 128, pool:owner=pool} = {}) {\n    const metadata = nativeBalls.map(b => ({i:b.index,n:b.number,r:b.radius}));\n    const slots = new Map();\n    for(let i=0;i<metadata.length;i++)if(!slots.has(metadata[i].i))slots.set(metadata[i].i,i);\n    const stride = 1 + 4*metadata.length, chunks = [];\n    const last = {t:0,x:0,y:0,z:0};\n    let length = 0,released=false;\n    function assertOwned(){if(released)throw new Error('Shot trace has been released');}\n    function sample(balls, time) {\n      assertOwned();\n      if(length >= cap)return null;\n      const chunkIndex = Math.floor(length/chunkSize), offset = (length%chunkSize)*stride;\n      let data = chunks[chunkIndex];\n      if(!data)data=chunks[chunkIndex]=owner.acquire(Math.min(chunkSize,cap-chunkIndex*chunkSize)*stride);\n      data[offset]=time;\n      for(let i=0;i<metadata.length;i++) {\n        const b=balls[i],p=b.position,k=offset+1+i*4;\n        data[k]=p.x;data[k+1]=p.y;data[k+2]=p.z;data[k+3]=b.active===false?0:1;\n      }\n      last.t=length++;last.x=data[offset+1];last.y=data[offset+2];last.z=data[offset+3];\n      return last;\n    }\n    function readCue(index, out = {}) {\n      assertOwned();\n      const data=chunks[Math.floor(index/chunkSize)],offset=(index%chunkSize)*stride;\n      out.t=index;out.x=data[offset+1];out.y=data[offset+2];out.z=data[offset+3];\n      if(seconds)out.seconds=data[offset];\n      return out;\n    }\n    function readBall(index, fallback, out = {}) {\n      assertOwned();\n      const slot=slots.get(fallback.i);\n      if(slot===undefined){Object.assign(out,fallback);out.active=false;return out;}\n      const data=chunks[Math.floor(index/chunkSize)],offset=(index%chunkSize)*stride+1+slot*4;\n      const m=metadata[slot];\n      out.i=m.i;out.n=m.n;out.r=m.r;\n      out.x=data[offset];out.y=data[offset+1];out.z=data[offset+2];out.active=data[offset+3]!==0;\n      return out;\n    }\n    // Segment ranges whose endpoints are not both on the cloth. Scan the cue\n    // height directly once; jump adjudication then visits every sample in\n    // these ranges without decoding each ball throughout the grounded path.\n    function airborneSpans(floor) {\n      assertOwned();\n      const spans=[];\n      let previousY=0,start=-1,index=0;\n      for(const data of chunks) {\n        const count=Math.min(chunkSize,length-index);\n        for(let k=0;k<count;k++,index++) {\n          const y=data[k*stride+2];\n          if(index>0) {\n            if(!(previousY<=floor&&y<=floor)){if(start<0)start=index-1;}\n            else if(start>=0){spans.push(start,index-1);start=-1;}\n          }\n          previousY=y;\n        }\n      }\n      if(start>=0)spans.push(start,length-1);\n      return spans;\n    }\n    function toArray() {\n      assertOwned();\n      const rows=new Array(length);\n      for(let i=0;i<length;i++) {\n        const row=readCue(i);\n        row.balls=metadata.map(b=>readBall(i,b));rows[i]=row;\n      }\n      return rows;\n    }\n    function toCueArray() {\n      assertOwned();\n      const rows=new Array(length),point={};\n      for(let i=0;i<length;i++) {\n        readCue(i,point);rows[i]={t:point.t,x:point.x,z:point.z};\n      }\n      return rows;\n    }\n    function release() {\n      if(released)return false;\n      released=true;for(const data of chunks)if(data)owner.release(data);\n      chunks.length=0;length=0;return true;\n    }\n    return {get length(){return length;},get released(){return released;},sample,readCue,readBall,airborneSpans,toArray,toCueArray,toJSON:toArray,release};\n  }\n  return {create,createPool,poolStats:pool.stats};\n})();\n\n/* PCOL rule helpers. x/z are cloth coordinates; y is height. No game mutation.\n * WPBSA 2024-25: definitions 17/20/21, play 3/4/7/8/11/12/14.\n * https://wpbsa.com/wp-content/uploads/2198_WPBSA-Rulebook-2024-25.pdf\n */\nconst PCOLCore = (() => {\n  'use strict';\n  const RADIUS = 0.02625;\n  const RED = 2, COLOUR_ALL = 252;\n  const FOUL = Object.freeze({MISS:1, FIRST_HIT:2, POTTING:4, CUE_POTTED:8, OFF_TABLE:16, JUMP:32, FREE_BALL_SNOOKER:64, PUSH:128, DOUBLE_HIT:256});\n  // Referee tolerance: the observed 0.188 mm resting gap counts as touching.\n  // Keep physical spotting clearance independent of this judgement tolerance.\n  const CONTACT_EPS = 1e-5, TOUCH_EPS = 2e-4;\n  const unique = a => [...new Set(a)];\n  const radius = (b, fallback = RADIUS) => b.r > 0 ? b.r : fallback;\n  const hypot2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);\n  const active = b => b.active !== false;\n  const ballOnNumbers = mask => [1,2,3,4,5,6,7].filter(n => (mask & (1 << n)) !== 0);\n\n  // PCOL's x axis runs from Baulk to the black end. Leave a small gap beyond\n  // the touching tolerance, and only consider Baulk after the top side is full.\n  function pinkRespotX(balls, pink, minX, maxX) {\n    const intervals=[];\n    for(const b of balls){\n      if(!active(b)||b.i===pink.i)continue;\n      const rr=radius(pink)+radius(b)+2*CONTACT_EPS;\n      const across=(b.y-pink.y)**2+(b.z-pink.z)**2;\n      if(across>=rr*rr)continue;\n      const half=Math.sqrt(rr*rr-across);\n      intervals.push([b.x-half,b.x+half]);\n    }\n    intervals.sort((a,b)=>a[0]-b[0]);\n    const blocked=[];\n    for(const range of intervals){\n      const last=blocked[blocked.length-1];\n      if(last&&range[0]<last[1])last[1]=Math.max(last[1],range[1]);\n      else blocked.push(range);\n    }\n    let x=pink.x;\n    for(const [left,right] of blocked){\n      if(x<=left)break;\n      if(x<right)x=right;\n    }\n    if(x<=maxX)return x;\n    x=pink.x;\n    for(let i=blocked.length-1;i>=0;i--){\n      const [left,right]=blocked[i];\n      if(x>=right)break;\n      if(x>left)x=left;\n    }\n    return x>=minX?x:null;\n  }\n\n  function touchingStatus({balls,ballOn,nominatedColour=null,freeBallNominee=null}) {\n    const cue=balls.find(b=>b.n===0 && active(b));\n    const touched=cue?balls.filter(b=>b.n>0 && active(b) && Math.hypot(cue.x-b.x,cue.y-b.y,cue.z-b.z)<=radius(cue)+radius(b)+TOUCH_EPS):[];\n    const on=ballOn===COLOUR_ALL?(nominatedColour?[nominatedColour]:[]):ballOnNumbers(ballOn);\n    const eligible=freeBallNominee!=null?touched.filter(b=>b.i===freeBallNominee):touched.filter(b=>on.includes(b.n));\n    return {indices:touched.map(b=>b.i),eligibleIndices:eligible.map(b=>b.i),deemedHit:eligible.length>0,requiresColourDeclaration:ballOn===COLOUR_ALL && touched.some(b=>b.n>=2),tolerance:TOUCH_EPS};\n  }\n\n  function remainingPoints(balls, ballOn, {freeBall = false} = {}) {\n    if (!ballOn || ballOn === 65535) return 0;\n    const live = balls.filter(b => active(b) && b.n > 0);\n    const reds = live.filter(b => b.n === 1).length;\n    let maximum = reds || ballOn === COLOUR_ALL ? reds * 8 + 27 + (ballOn === COLOUR_ALL ? 7 : 0) : live.filter(b => b.n >= 2).reduce((sum,b) => sum+b.n,0);\n    if (freeBall) maximum += ballOn === RED ? 8 : ballOn === COLOUR_ALL ? 7 : ballOnNumbers(ballOn)[0] || 0;\n    return maximum;\n  }\n\n  // User-requested optional concession threshold, not a mandatory match rule.\n  function concessionStatus({balls, ballOn, scores, playerIndex, freeBall = false, threshold = 1}) {\n    const maximum = remainingPoints(balls,ballOn,{freeBall});\n    const valid = scores.length === 2 && (playerIndex === 0 || playerIndex === 1) && ballOn > 0 && ballOn !== 65535;\n    const deficit = valid ? scores[1-playerIndex]-scores[playerIndex] : 0;\n    const excess = deficit-maximum;\n    return {eligible:valid && excess >= threshold,playerIndex,remaining:maximum,deficit,excess,threshold};\n  }\n\n  /** User-customised early finish, separate from the official final-black rule.\n   * Supply settled post-stroke balls/scores, including foul penalties and respots.\n   * A known free-ball opportunity adds its possible points; unresolved review\n   * cannot establish an early finish. Omit actor/continueBreak for a stable turn.\n   * At 17 over only the leader's legal scoring break may continue. The separate\n   * blackLeadThreshold is a score lead (default 8), not points over the table.\n   * On the last Black, playerIndex is the incoming player: the leader keeps\n   * their shot, including after potting Pink; the trailing player's turn ends it.\n   */\n  function earlyFrameOutcome({balls,ballOn,scores,playerIndex=null,actor=null,continueBreak=false,freeBall=false,freeBallReview=false,threshold=17,blackLeadThreshold=8}) {\n    if(!Array.isArray(balls)||!Array.isArray(scores)||scores.length!==2||!scores.every(Number.isFinite)||\n      !ballOn||ballOn===65535||freeBallReview||freeBall==null||scores[0]===scores[1])return null;\n    const winner=scores[0]>scores[1]?0:1,loser=1-winner;\n    const deficit=scores[winner]-scores[loser],remaining=remainingPoints(balls,ballOn,{freeBall}),excess=deficit-remaining;\n    const live=balls.filter(b=>b.n>0&&active(b));\n    if(ballOn===128&&live.length===1&&live[0].n===7&&Number.isFinite(blackLeadThreshold)&&deficit>=blackLeadThreshold)\n      return playerIndex===loser?{winner,loser,deficit,remaining,excess,threshold:blackLeadThreshold,reason:'black-lead'}:null;\n    if(Number.isFinite(threshold)&&excess>=threshold&&!(actor===winner&&continueBreak===true))\n      return {winner,loser,deficit,remaining,excess,threshold,reason:'excess-threshold'};\n    return null;\n  }\n\n  // Earliest intersection of a cue-centre ray with a ball's expanded disc.\n  function rayBlocker(cue, direction, length, b, cueRadius, eps) {\n    const dx = b.x - cue.x, dz = b.z - cue.z;\n    const projection = dx * direction.x + dz * direction.z;\n    const rr = cueRadius + radius(b);\n    const perpendicular2 = dx * dx + dz * dz - projection * projection;\n    if (perpendicular2 >= rr * rr - eps || projection + rr < 0) return false;\n    const enter = projection - Math.sqrt(Math.max(0, rr * rr - perpendicular2));\n    return enter < length - eps && projection + Math.sqrt(Math.max(0, rr * rr - perpendicular2)) > eps;\n  }\n\n  /** Both extreme physical contacts must be available on at least one ball on.\n   * Cushions and other balls on cannot cause a snooker under definition 17.\n   * options.inHand requires an all-positions proof which this helper does not\n   * attempt: it returns null, never true based on a finite sample of the D.\n   * Effective blockers are returned for the free-ball safety restriction.\n   */\n  function isSnookered(balls, ballOn, cuePosition, options = {}) {\n    if (options.inHand) return {snookered:null, indeterminate:true, clearTargets:[], details:[], effectiveSnookeringBalls:[], reason:'All legal cue positions in the D must be considered.'};\n    const cue = cuePosition || balls.find(b => b.n === 0 && active(b));\n    const on = ballOnNumbers(ballOn);\n    const targets = balls.filter(b => active(b) && on.includes(b.n));\n    if (!cue || targets.length === 0) return {snookered:null, indeterminate:true, clearTargets:[], details:[], effectiveSnookeringBalls:[], reason:'Cue position or ball on unavailable.'};\n    const rc = radius(cue, options.radius || RADIUS), eps = options.epsilon || 1e-8;\n    const byIndex = new Map(balls.map(b => [b.i, b]));\n    const blockers = balls.filter(b => active(b) && b.n > 0 && !on.includes(b.n));\n    const nearest = ids => {\n      if (!ids.length) return [];\n      const distances = ids.map(i => hypot2(cue, byIndex.get(i)));\n      const min = Math.min(...distances);\n      return ids.filter((_, k) => Math.abs(distances[k] - min) <= eps);\n    };\n    const details = targets.map(target => {\n      const distance = hypot2(cue, target), rr = rc + radius(target);\n      if (distance <= rr + eps) return {target:target.i, indeterminate:true, leftBlockedBy:[], rightBlockedBy:[], effective:[]};\n      const angle = Math.atan2(target.z - cue.z, target.x - cue.x);\n      const halfAngle = Math.asin(Math.min(1, rr / distance));\n      const travel = Math.sqrt(distance * distance - rr * rr);\n      const edge = sign => {\n        const theta = angle + sign * halfAngle;\n        const direction = {x:Math.cos(theta), z:Math.sin(theta)};\n        return blockers.filter(b => rayBlocker(cue, direction, travel, b, rc, eps)).map(b => b.i);\n      };\n      const leftBlockedBy = edge(1), rightBlockedBy = edge(-1);\n      const effective = unique([...nearest(leftBlockedBy), ...nearest(rightBlockedBy)]);\n      return {target:target.i, leftBlockedBy, rightBlockedBy, effective, clear:leftBlockedBy.length === 0 && rightBlockedBy.length === 0};\n    });\n    const clearTargets = details.filter(d => d.clear).map(d => d.target);\n    const indeterminate = !clearTargets.length && details.some(d => d.indeterminate);\n    const snookered = clearTargets.length ? false : indeterminate ? null : true;\n    let effectiveSnookeringBalls = snookered ? details[0].effective.slice() : [];\n    for (const d of details) effectiveSnookeringBalls = effectiveSnookeringBalls.filter(i => d.effective.includes(i));\n    return {snookered, indeterminate, clearTargets, details, effectiveSnookeringBalls};\n  }\n\n  /** Proves visibility of any part of a legal ball, not both extreme edges.\n   * Ray collision order can only change at disc tangent angles or the angles\n   * of expanded-disc intersections. Test each angular cell plus its boundaries.\n   * This handles arbitrarily narrow positive gaps without a fixed angle grid.\n   */\n  function hasDirectHit(balls, ballOn, cuePosition, options = {}) {\n    const unknown=reason=>({hasDirectHit:null,indeterminate:true,target:null,direction:null,reason});\n    if(options.inHand) return unknown('All legal cue positions in the D must be considered.');\n    const cue=cuePosition || balls.find(b=>b.n===0 && active(b));\n    if(!cue) return unknown('Cue position unavailable.');\n    const on=ballOnNumbers(ballOn), rc=radius(cue,options.radius || RADIUS),eps=options.epsilon || 1e-9;\n    const objects=balls.filter(b=>b.n>0 && active(b));\n    const canHit=b=>options.targetIndex==null?on.includes(b.n):b.i===options.targetIndex;\n    if(!objects.some(canHit)) return unknown('Ball on unavailable.');\n    const circles=objects.map(b=>({b,x:b.x-cue.x,z:b.z-cue.z,r:rc+radius(b)}));\n    const tau=2*Math.PI,normal=a=>(a%tau+tau)%tau;\n    const angles=[];\n    let touching=false;\n    for(const c of circles) {\n      const d=Math.hypot(c.x,c.z);\n      if(d<=c.r+eps){touching=true;continue;}\n      const angle=Math.atan2(c.z,c.x),h=Math.asin(c.r/d);\n      angles.push(normal(angle-h),normal(angle+h),normal(angle));\n    }\n    for(let i=0;i<circles.length;i++) for(let j=i+1;j<circles.length;j++) {\n      const a=circles[i],b=circles[j],dx=b.x-a.x,dz=b.z-a.z,d=Math.hypot(dx,dz);\n      if(d<=eps || d>a.r+b.r+eps || d<Math.abs(a.r-b.r)-eps)continue;\n      const along=(a.r*a.r-b.r*b.r+d*d)/(2*d),height=Math.sqrt(Math.max(0,a.r*a.r-along*along));\n      const x=a.x+along*dx/d,z=a.z+along*dz/d;\n      angles.push(normal(Math.atan2(z+height*dx/d,x-height*dz/d)),normal(Math.atan2(z-height*dx/d,x+height*dz/d)));\n    }\n    angles.sort((a,b)=>a-b);\n    const candidates=angles.slice();\n    for(let i=0;i<angles.length;i++)candidates.push(normal((angles[i]+(i+1<angles.length?angles[i+1]:angles[0]+tau))/2));\n    for(const angle of candidates) {\n      const direction={x:Math.cos(angle),z:Math.sin(angle)};\n      const entries=[];\n      for(const c of circles) {\n        const projection=c.x*direction.x+c.z*direction.z;\n        const discriminant=c.r*c.r-(c.x*c.x+c.z*c.z-projection*projection);\n        if(discriminant < -eps) continue;\n        const root=Math.sqrt(Math.max(0,discriminant)),near=projection-root,far=projection+root;\n        if(far<eps)continue;\n        entries.push({i:c.b.i,n:c.b.n,t:Math.max(0,near)});\n      }\n      if(!entries.length)continue;\n      const nearest=Math.min(...entries.map(e=>e.t));\n      const first=entries.filter(e=>Math.abs(e.t-nearest)<=eps);\n      if(first.every(canHit) && nearest>eps) {\n        const point={x:cue.x+direction.x*nearest,y:cue.y,z:cue.z+direction.z*nearest};\n        if(options.isPathClear && !options.isPathClear(cue,point))continue;\n        return {hasDirectHit:true,indeterminate:false,target:first[0].i,direction,contactPoint:point,reason:'Direct first contact with a ball on is available.'};\n      }\n    }\n    if(touching) return unknown('Cue is touching or overlapping an object; touching-ball ruling required.');\n    return {hasDirectHit:false,indeterminate:false,target:null,direction:null,reason:'Every straight ray to a ball on first meets a ball not on.'};\n  }\n\n  // Rule 14(d) asks for a straight *central* contact. When Reds are on,\n  // other Reds do not conceal a Red's diameter for the purpose of this test.\n  function centralContact(balls,mask,targetIndex,touched,isPathClear) {\n    const cue=balls.find(b=>b.n===0&&active(b));\n    if(!cue)return false;\n    const targets=balls.filter(b=>active(b)&&b.n>0&&(targetIndex!=null?b.i===targetIndex:!!(mask&(1<<b.n))));\n    return targets.some(t=>{\n      if(touched.includes(t.i))return true;\n      const d=hypot2(t,cue),travel=d-radius(cue)-radius(t);\n      if(travel<=TOUCH_EPS)return false;\n      const dx=(t.x-cue.x)/d,dz=(t.z-cue.z)/d;\n      if(isPathClear&&!isPathClear(cue,{x:cue.x+dx*travel,y:cue.y,z:cue.z+dz*travel}))return false;\n      return !balls.some(b=>{\n        if(!active(b)||b.n===0||b.i===t.i||(targetIndex==null&&mask===RED&&b.n===1))return false;\n        const x=b.x-cue.x,z=b.z-cue.z,along=x*dx+z*dz;\n        if(along<=0)return false; // a touching ball behind the ray is played away from\n        const nearest=Math.min(along,travel);\n        return Math.hypot(x-nearest*dx,z-nearest*dz)<=radius(cue)+radius(b)+1e-9;\n      });\n    });\n  }\n\n  function assessMiss({before,result,needsSnookers=false,repeat=false,isPathClear}) {\n    const ordinary={miss:false,reviewMiss:false,fullBall:false};\n    if(!(result.foulCode&(FOUL.MISS|FOUL.FIRST_HIT))||result.touching?.deemedHit)return ordinary;\n    const {balls,context,freeBallNominee}=before,mask=context.ballOn;\n    const on=mask===COLOUR_ALL?before.nominatedColour??result.ballOnUsed:ballOnNumbers(mask)[0];\n    const touched=before.touching||touchingStatus({balls,ballOn:mask,nominatedColour:on,freeBallNominee});\n    const actual=b=>freeBallNominee!=null?b.i===freeBallNominee:b.n===on;\n    if(touched.deemedHit||balls.some(b=>actual(b)&&result.firstHits?.includes(b.i)))return ordinary;\n    // The previous 14(d) call and replacement already established this layout.\n    if(repeat)return {miss:true,reviewMiss:false,fullBall:true};\n    // In ordinary play assume the striker attempted the escape in good faith.\n    if(needsSnookers)return ordinary;\n    const nominee=freeBallNominee!=null?balls.find(b=>b.i===freeBallNominee):null;\n    const eligible=nominee?1<<nominee.n:mask;\n    const fullBall=centralContact(balls,eligible,nominee?.i,touched.indices,isPathClear);\n    const direct=fullBall||hasDirectHit(balls,eligible,undefined,{targetIndex:nominee?.i,isPathClear}).hasDirectHit===true;\n    if(direct)return {miss:true,reviewMiss:false,fullBall};\n    // Failure from the chosen in-hand position cannot prove every point of the D blocked;\n    // bank-shot feasibility, best effort and strength in an impossible escape are referee decisions.\n    return {miss:false,reviewMiss:true,fullBall:false,reviewReason:context.inHand?'in-hand':'effort'};\n  }\n\n  // Nominate BEFORE the stroke from the current horizontal aim, never from its\n  // eventual outcome. A farther ball on the same ray cannot obscure the intent\n  // to hit the nearer ball. Touching/tangent/tied contacts need a declaration.\n  function inferColour(balls, direction) {\n    const unknown = reason => ({colour:null,ballIndex:null,reason});\n    const cue = balls.find(b => b.n === 0 && active(b));\n    const length = Math.hypot(direction?.x, direction?.z);\n    if (!cue || !Number.isFinite(length) || length < 1e-9) return unknown('invalid-aim');\n    const dx = direction.x / length, dz = direction.z / length, entries = [];\n    for (const b of balls) {\n      if (!active(b) || b.n < 1) continue;\n      const x = b.x-cue.x, z = b.z-cue.z, rr = radius(cue)+radius(b);\n      if (Math.hypot(x,z) <= rr+1e-8) return unknown('touching');\n      const projection = x*dx+z*dz;\n      const disc = rr*rr-(x*x+z*z-projection*projection);\n      if (projection <= 0 || disc < -1e-12) continue;\n      entries.push({b,t:projection-Math.sqrt(Math.max(0,disc)),tangent:disc <= 1e-12});\n    }\n    entries.sort((a,b) => a.t-b.t);\n    if (!entries.length) return unknown('no-direct-target');\n    const first = entries[0];\n    if (first.tangent || entries[1] && entries[1].t-first.t < 1e-7) return unknown('ambiguous');\n    if (first.b.n < 2) return unknown('blocked-by-red');\n    return {colour:first.b.n,ballIndex:first.b.i,reason:'direct'};\n  }\n\n  function lerp(a, b, u) { return {x:a.x+(b.x-a.x)*u, y:a.y+(b.y-a.y)*u, z:a.z+(b.z-a.z)*u}; }\n  function sampleBall(sample, b, indexed) {\n    if (!sample.balls) return b;\n    // Only rows whose IDs exactly match every array index may bypass find.\n    // Other rows retain its first-match behavior, including duplicate IDs.\n    const found = indexed && Number.isInteger(b.i) && b.i>=0 && b.i<sample.balls.length ? sample.balls[b.i] : sample.balls.find(v => v.i === b.i);\n    return found || {...b,active:false};\n  }\n  function traceReader(trace) {\n    if(typeof trace.readCue==='function' && typeof trace.readBall==='function')\n      return {length:trace.length,cue:(k,out)=>trace.readCue(k,out),ball:(k,b,out)=>trace.readBall(k,b,out),hasBalls:()=>true,\n        airborneSpans:typeof trace.airborneSpans==='function'?floor=>trace.airborneSpans(floor):null};\n    // Validate only legacy rows actually used by the airborne ranges.\n    // Non-indexed/duplicate IDs retain first-match and missing-ball behavior.\n    const indexedRows=new Uint8Array(trace.length);\n    function ball(k,b) {\n      if(!indexedRows[k]) {\n        const row=trace[k].balls;\n        let indexed=!!row;\n        if(row)for(let i=0;i<row.length;i++)if(!row[i]||row[i].i!==i){indexed=false;break;}\n        indexedRows[k]=indexed?2:1;\n      }\n      return sampleBall(trace[k],b,indexedRows[k]===2);\n    }\n    return {length:trace.length,cue:k=>trace[k],ball,hasBalls:k=>!!trace[k].balls};\n  }\n  function airborneSpans(reader,floor) {\n    if(reader.airborneSpans)return reader.airborneSpans(floor);\n    const spans=[],point={};\n    let previousY=reader.cue(0,point).y,start=-1;\n    for(let k=1;k<reader.length;k++) {\n      const y=reader.cue(k,point).y;\n      if(!(previousY<=floor&&y<=floor)){if(start<0)start=k-1;}\n      else if(start>=0){spans.push(start,k-1);start=-1;}\n      previousY=y;\n    }\n    if(start>=0)spans.push(start,reader.length-1);\n    return spans;\n  }\n  function ballAt(reader, b, t) {\n    const a={},next={},objectA={},objectB={};\n    let j = 0;\n    while (j + 1 < reader.length && reader.cue(j+1,next).t < t) j++;\n    if (j + 1 === reader.length) return reader.ball(j,b,objectA);\n    const current=reader.cue(j,a),following=reader.cue(j+1,next);\n    const u = Math.max(0, Math.min(1, (t-current.t) / (following.t-current.t || 1)));\n    return lerp(reader.ball(j,b,objectA),reader.ball(j+1,b,objectB),u);\n  }\n\n  // Relative swept-disc overlap, retaining only points with the cue above\n  // the object's surface. Merely lifting the cue/using masse is not a foul.\n  function sweptOver(a, b, objectA, objectB, rr, eps, floor=-Infinity) {\n    const py=a.y-objectA.y,vy=b.y-objectB.y-py,endY=py+vy;\n    // Use the same relative-height interpolation as below, including its\n    // rounded endpoint. A finite linear segment cannot rise above both ends.\n    // Non-finite inputs retain the original conservative geometry path.\n    if(Number.isFinite(py)&&Number.isFinite(vy)&&Number.isFinite(endY)&&py<=eps&&endY<=eps)return null;\n    const px=a.x-objectA.x,pz=a.z-objectA.z;\n    const vx=b.x-objectB.x-px,vz=b.z-objectB.z-pz;\n    const limit2=(rr-eps)*(rr-eps);\n    const A = vx*vx+vz*vz, B = 2*(px*vx+pz*vz), C = px*px+pz*pz-limit2;\n    let lo = 0, hi = 1;\n    if (A < eps*eps) { if (C >= 0) return null; }\n    else {\n      const D = B*B-4*A*C;\n      if (D <= 0) return null;\n      lo = Math.max(0,(-B-Math.sqrt(D))/(2*A));\n      hi = Math.min(1,(-B+Math.sqrt(D))/(2*A));\n      if (lo > hi) return null;\n    }\n    if(a.y<=floor&&b.y<=floor)return null;\n    if(a.y<=floor)lo=Math.max(lo,(floor-a.y)/(b.y-a.y));\n    if(b.y<=floor)hi=Math.min(hi,(floor-a.y)/(b.y-a.y));\n    if(lo>=hi)return null;\n    // Total distance squared is convex. Endpoints and horizontal closest\n    // approach catch above-surface passage without treating overlap caused\n    // by the collision solver's penetration tolerance as an illegal jump.\n    const near = A > 0 ? Math.max(lo,Math.min(hi,-B/(2*A))) : (lo+hi)/2;\n    for (let i=0;i<4;i++) {\n      const u=i===0?near:i===1?(lo+hi)/2:i===2?lo+(hi-lo)*1e-4:hi-(hi-lo)*1e-4;\n      const qx=px+u*vx, qy=py+u*vy, qz=pz+u*vz;\n      const horizontal2 = qx*qx+qz*qz;\n      if (qy > eps && horizontal2 < limit2 && horizontal2+qy*qy >= limit2) return {u,position:lerp(a,b,u)};\n    }\n    return null;\n  }\n\n  /** Physics-step trace; optional trace[k].balls records moving object centres.\n   * contactEvents: {t,ballIndex,legal?}; cushions: {t,kind:'cushion'}.\n   * legal is only needed for exception 20(c). Missing legal metadata is treated\n   * conservatively; other rule checks still reject an illegal first hit.\n   * Borderline/unfinished airborne paths are indeterminate, not auto-penalised.\n   */\n  function evaluateJump(trace, ballsAtStart, contactEvents = [], fallbackRadius = RADIUS) {\n    if (!trace || trace.length < 2) return {foul:false, offendingBalls:[], reason:'Insufficient trajectory.', indeterminate:true, details:[]};\n    const reader=traceReader(trace);\n    const cue = ballsAtStart.find(b => b.n === 0) || {r:fallbackRadius,...reader.cue(0,{})};\n    const rc = radius(cue,fallbackRadius), eps = Math.max(1e-6,rc*0.002);\n    const groundY = cue.y;\n    // A cue on the cloth can sit above a potted ball descending below it.\n    // The original endpoint comparison excludes exactly those grounded\n    // segments before examining any target, once for the entire stroke.\n    const spans=airborneSpans(reader,groundY+eps);\n    if(!spans.length)return {foul:false,offendingBalls:[],reason:'No illegal jump found.',indeterminate:false,details:[]};\n    const events = contactEvents.slice().sort((a,b) => a.t-b.t);\n    const objects = ballsAtStart.filter(b => b.n > 0 && active(b));\n    const touching = new Set(objects.filter(b => Math.hypot(cue.x-b.x,cue.y-b.y,cue.z-b.z) <= rc+radius(b,fallbackRadius)+eps).map(b => b.i));\n    const contacts = events.filter(e => e.ballIndex != null && objects.some(b => b.i === e.ballIndex));\n    const first = contacts[0];\n    const offendingBalls = [], details = [];\n    let indeterminate = false;\n    const cueA={},cueB={},objectA={},objectB={},takeoff={},landing={};\n    for (const object of objects) {\n      const passages=[];\n      for(let span=0;span<spans.length;span+=2) {\n      let wasOver=false;\n      const begin=spans[span],end=spans[span+1];\n      let previous=reader.ball(begin,object,begin%2?objectB:objectA);\n      for (let k=begin;k<end;k++) {\n        const a=reader.cue(k,cueA),b=reader.cue(k+1,cueB),oa=previous,ob=reader.ball(k+1,object,k%2?objectA:objectB);\n        previous=ob;\n        if (oa.active === false || ob.active === false) {wasOver=false;continue;}\n        const over=sweptOver(a,b,oa,ob,rc+radius(object,fallbackRadius),eps,groundY+eps);\n        if (over && !wasOver) passages.push({k,t:a.t+(b.t-a.t)*over.u,position:over.position});\n        wasOver=!!over;\n      }\n      }\n      for(const passage of passages) {\n      const detail = {ballIndex:object.i,t:passage.t};\n      if (first && first.t <= passage.t && first.ballIndex !== object.i && !touching.has(first.ballIndex)) {\n        details.push({...detail,exception:'20(a): first hit another non-touching object ball.'});\n        continue;\n      }\n      const prior = contacts.find(e => e.ballIndex===object.i && e.t<=passage.t && !touching.has(e.ballIndex));\n      if (prior && prior.legal !== false && events.some(e => e.t > prior.t && e.t < passage.t && (e.kind==='cushion' || (e.ballIndex!=null && e.ballIndex!==object.i)))) {\n        details.push({...detail,exception:'20(c): returned after object/cushion contact.'});\n        continue;\n      }\n      // Find the takeoff and landing belonging to this airborne passage.\n      let start=passage.k;\n      while(start>0 && reader.cue(start,takeoff).y>groundY+eps) start--;\n      let land=passage.k+1;\n      while(land<trace.length && reader.cue(land,landing).y>groundY+eps) land++;\n      const startPoint=reader.cue(start,takeoff),landPoint=land<trace.length?reader.cue(land,landing):null;\n      const hitDuringFlight = contacts.find(e => e.ballIndex===object.i && e.t>=startPoint.t && (!landPoint || e.t<=landPoint.t));\n      if (hitDuringFlight && !touching.has(object.i)) {\n        if (land===trace.length) {indeterminate=true;details.push({...detail,indeterminate:true,reason:'Contacted ball; landing not yet recorded.'});continue;}\n        if(!reader.hasBalls(land)) {indeterminate=true;details.push({...detail,indeterminate:true,reason:'Contacted ball current position at landing is unavailable.'});continue;}\n        const objectAtLanding=ballAt(reader,object,landPoint.t);\n        const approach=ballAt(reader,object,passage.t);\n        const vx=approach.x-startPoint.x,vz=approach.z-startPoint.z;\n        const length=Math.hypot(vx,vz);\n        const far=length ? ((landPoint.x-objectAtLanding.x)*vx+(landPoint.z-objectAtLanding.z)*vz)/length : 0;\n        if (far <= eps) {details.push({...detail,exception:'20(b): hit airborne, landed on near side of the ball current position.'});continue;}\n        if (far < rc+radius(object,fallbackRadius)+eps) {indeterminate=true;details.push({...detail,indeterminate:true,reason:'Landing close to dividing plane; manual decision required.'});continue;}\n      }\n      offendingBalls.push(object.i);\n      details.push({...detail,foul:true,reason:'Cue passed above an object ball without a recorded exception.'});\n      }\n    }\n    return {foul:offendingBalls.length>0,offendingBalls:unique(offendingBalls),reason:offendingBalls.length?'Illegal jump over an object ball.':indeterminate?'Some airborne contact needs review.':'No illegal jump found.',indeterminate,details};\n  }\n\n  // Section 3.4: assess the scores after the final Black's pot or foul.\n  function blackFrameOutcome({ballOn,balls,score,scores,respottedBlack=false}) {\n    if(ballOn!==128 || score===0 || scores.length!==2)return null;\n    const remaining=balls.filter(b=>b.n>0 && active(b));\n    if(remaining.length!==1 || remaining[0].n!==7)return null;\n    return !respottedBlack && scores[0]===scores[1]?'respot':'end';\n  }\n\n  /** Indices identify firstHits (simultaneous), potted, outOfBounds and nominee.\n   * nominatedColour is a number 2..7. balls contains final positions and all\n   * objects including inactive entries. Removed indices are also excluded when\n   * callers supply pre-stroke active flags. Colours to respot are indices.\n   * This pure function does not decide discretionary Foul and a Miss, restore\n   * positions, choose colour spot geometry, or decide a tied-frame re-spot.\n   */\n  function adjudicate({ballOn,nominatedColour=null,freeBallNominee=null,balls,firstHits=[],potted=[],outOfBounds=[],jumpFoul=false,touchingAtStart=[],pushedTouching=[],cueStrikes=1}) {\n    const byIndex=new Map(balls.map(b=>[b.i,b]));\n    const hits=unique(firstHits).map(i=>byIndex.get(i)).filter(b=>b && b.n>0);\n    const pots=unique(potted).map(i=>byIndex.get(i)).filter(Boolean);\n    const outs=unique(outOfBounds).map(i=>byIndex.get(i)).filter(Boolean);\n    const removed=new Set([...potted,...outOfBounds]);\n    const onNumbers=ballOnNumbers(ballOn), colourChoice=ballOn===COLOUR_ALL;\n    const nominee=freeBallNominee==null?null:byIndex.get(freeBallNominee);\n    let on=onNumbers.length===1?onNumbers[0]:null;\n    if(colourChoice) on=nominatedColour>=2 && nominatedColour<=7?nominatedColour:(hits.length===1 && hits[0].n>=2?hits[0].n:null);\n    let foulCode=0,penalty=0;\n    const reasons=[];\n    const penalise=(code,value,reason)=>{foulCode|=code;penalty=Math.max(penalty,4,value||0);reasons.push(reason);};\n    const baseValue=on || (colourChoice?7:4);\n    const validNominee=nominee && nominee.n>0 && nominee.n!==on;\n    const value=b=>validNominee && b.i===nominee.i?baseValue:b.n;\n    const touching=unique(touchingAtStart).map(i=>byIndex.get(i)).filter(b=>b && b.n>0);\n    const deemedHit=validNominee?touching.some(b=>b.i===nominee.i):on!=null && touching.some(b=>b.n===on);\n    if(freeBallNominee!=null && !validNominee) penalise(FOUL.FIRST_HIT,baseValue,'Invalid free-ball nomination.');\n    if(!deemedHit && hits.length===0) penalise(FOUL.MISS,baseValue,'No object ball contacted.');\n    else if(!deemedHit) {\n      const firstLegal=validNominee?hits.some(b=>b.i===nominee.i) && hits.every(b=>b.i===nominee.i || b.n===on):on!=null && hits.every(b=>b.n===on);\n      if(!firstLegal) penalise(FOUL.FIRST_HIT,Math.max(baseValue,...hits.map(value)),'First contact was not on.');\n    }\n    for(const i of unique(pushedTouching)) {\n      const b=touching.find(b=>b.i===i);\n      if(b) penalise(FOUL.PUSH,Math.max(baseValue,value(b)),'Striking the cue caused an initially touching ball to move before playing away.');\n    }\n    if(cueStrikes>1)penalise(FOUL.DOUBLE_HIT,baseValue,'The cue tip struck the cue ball more than once in this stroke.');\n    for(const b of pots) {\n      if(b.n===0) penalise(FOUL.CUE_POTTED,baseValue,'Cue ball pocketed.');\n      else if(b.n!==on && !(validNominee && b.i===nominee.i)) penalise(FOUL.POTTING,Math.max(baseValue,value(b)),'Ball not on pocketed.');\n    }\n    for(const b of outs) penalise(FOUL.OFF_TABLE,Math.max(baseValue,value(b)),'Ball forced off the table.');\n    if(jumpFoul===true || jumpFoul && jumpFoul.foul) penalise(FOUL.JUMP,baseValue,'Illegal jump.');\n    let points=on===1?pots.filter(b=>b.n===1 || validNominee && b.i===nominee.i).length:pots.some(b=>b.n===on || validNominee && b.i===nominee.i)?(on||0):0;\n    const finalBalls=balls.map(b=>removed.has(b.i)?{...b,active:false}:b);\n    let freeBallSafety=null;\n    if(validNominee && !foulCode && points===0) {\n      const remaining=finalBalls.filter(b=>b.n>0 && active(b));\n      const twoColoursWithBlack=remaining.length===2 && remaining.every(b=>b.n>=2) && remaining.some(b=>b.n===7);\n      if(!twoColoursWithBlack) {\n        freeBallSafety=isSnookered(finalBalls,1<<on);\n        if(freeBallSafety.snookered && freeBallSafety.effectiveSnookeringBalls.includes(nominee.i)) penalise(FOUL.FREE_BALL_SNOOKER,baseValue,'Nominated free ball left an effective snooker after a non-scoring stroke.');\n      }\n    }\n    const score=foulCode?-penalty:points;\n    const redsRemain=finalBalls.some(b=>b.n===1 && active(b));\n    const canonicalPotted=pots.some(b=>b.n===on && !(validNominee && b.i===nominee.i));\n    let nextBallOn=ballOn;\n    if(score>0) {\n      if(ballOn===RED) nextBallOn=COLOUR_ALL;\n      else if(colourChoice) nextBallOn=redsRemain?RED:4;\n      else if(canonicalPotted) nextBallOn=on===7?0:1<<(on+1);\n    } else if(ballOn===RED || colourChoice) nextBallOn=redsRemain?RED:4;\n    // The host retains responsibility for tied scores and re-spotted black.\n    if(on===7 && !colourChoice && score<0 && !validNominee) nextBallOn=0;\n    const respots=unique([...pots,...outs].filter(b=>b.n>=2 && (foulCode || ballOn===RED || colourChoice || validNominee && b.i===nominee.i)).map(b=>b.i)).sort((a,b)=>byIndex.get(b).n-byIndex.get(a).n);\n    const cueBall=balls.find(b=>b.n===0);\n    const requiresInHand=!!cueBall && (removed.has(cueBall.i) || !active(cueBall));\n    return {score,foulCode,nextBallOn,respots,requiresInHand,ballOnUsed:on,penalty:foulCode?penalty:0,freeBallNominee:validNominee?nominee.i:null,reasons,freeBallSafety,canonicalPotted,continueBreak:score>0,cueStrikes,touching:{indices:touching.map(b=>b.i),deemedHit,pushedIndices:unique(pushedTouching)}};\n  }\n  return Object.freeze({RADIUS,RED,COLOUR_ALL,FOUL,CONTACT_EPS,TOUCH_EPS,ballOnNumbers,pinkRespotX,touchingStatus,remainingPoints,concessionStatus,earlyFrameOutcome,isSnookered,hasDirectHit,assessMiss,inferColour,evaluateJump,blackFrameOutcome,adjudicate});\n})();\n\n/* All nested jobs share one effective clock. Only explicit cooperative rests\n * stop that clock; independent wall guards continue to use performance.now(). */\nconst PCOLComputeScheduler=(()=>{\n  const bounded=(value,fallback,max)=>Number.isFinite(value)?Math.max(0,Math.min(max,value)):fallback;\n  function create({now=()=>performance.now(),setTimer=setTimeout,clearTimer=clearTimeout}={}) {\n    let pacing={sliceMs:8,delayMs:2},waitMs=0,pause=null,yieldCount=0;\n    const sessions=new Set(),listeners=new Set();\n    const wallStarted=now();let lastNotification=-Infinity;\n    const pausedMs=()=>waitMs+(pause?now()-pause.started:0);\n    const clock=()=>now()-pausedMs();\n    function progress() {\n      const wallNow=now();\n      for(const session of sessions)session.checkWatchdogs(wallNow);\n      for(const session of sessions)session.progress(wallNow);\n      if(wallNow-lastNotification>=1000){\n        lastNotification=wallNow;\n        const stats={wallElapsedMs:wallNow-wallStarted,budgetElapsedMs:clock()-wallStarted,waitMs:pausedMs(),yields:yieldCount};\n        for(const listener of listeners)try{listener(stats);}catch(_){}\n      }\n    }\n    function setPacing(settings={}) {\n      pacing={sliceMs:bounded(settings.sliceMs,pacing.sliceMs,16),delayMs:bounded(settings.delayMs,pacing.delayMs,64)};\n    }\n    function resume() {\n      if(!pause)return;\n      const current=pause;pause=null;clearTimer(current.timer);\n      waitMs+=now()-current.started;\n      for(const session of sessions)session.resume();\n      current.resolve();\n    }\n    function rest(delayMs) {\n      if(pause)return pause.promise;\n      yieldCount++;\n      for(const session of sessions)session.suspend();\n      const current={started:now()};pause=current;\n      current.promise=new Promise(resolve=>{current.resolve=resolve;current.timer=setTimer(resume,delayMs);});\n      return current.promise;\n    }\n    function start({cooperativeYield}={}) {\n      const enabled=cooperativeYield!==false,settings=cooperativeYield||{},started=clock(),waitStarted=pausedMs(),yieldStarted=yieldCount;\n      let sliceStarted=now(),cancelled=false,closed=false;\n      const deadlines=new Set(),watchdogs=new Set();\n      function checkWatchdogs(wallNow=now()) {\n        for(const entry of watchdogs)if(wallNow-entry.progressAt>=entry.timeoutMs){\n          watchdogs.delete(entry);clearTimer(entry.timer);entry.callback();\n        }\n      }\n      function armWatchdog(entry) {\n        entry.timer=setTimer(()=>{\n          checkWatchdogs();\n          if(watchdogs.has(entry))armWatchdog(entry);\n        },Math.max(0,entry.progressAt+entry.timeoutMs-now()));\n      }\n      function setWatchdog(timeoutMs,callback) {\n        const entry={timeoutMs,callback,progressAt:now()};watchdogs.add(entry);armWatchdog(entry);\n        return ()=>{clearTimer(entry.timer);watchdogs.delete(entry);};\n      }\n      function arm(entry) {\n        clearTimer(entry.timer);\n        if(!pause&&!closed&&!cancelled)entry.timer=setTimer(()=>{\n          if(!deadlines.delete(entry))return;\n          entry.callback();\n        },Math.max(0,entry.deadline-clock()));\n      }\n      const session={\n        checkWatchdogs,\n        progress(wallNow){if(!closed&&!cancelled)for(const entry of watchdogs)entry.progressAt=wallNow;},\n        suspend(){for(const entry of deadlines)clearTimer(entry.timer);},\n        resume(){sliceStarted=now();for(const entry of deadlines)arm(entry);}\n      };\n      sessions.add(session);\n      function setDeadline(deadline,callback) {\n        const entry={deadline,callback};deadlines.add(entry);arm(entry);\n        return ()=>{clearTimer(entry.timer);deadlines.delete(entry);};\n      }\n      async function checkpoint() {\n        if(cancelled||closed)return false;\n        progress();if(cancelled||closed)return false;\n        const sliceMs=bounded(settings.sliceMs,pacing.sliceMs,16),delayMs=bounded(settings.delayMs,pacing.delayMs,64);\n        if(!enabled||!pause&&now()-sliceStarted<sliceMs)return true;\n        await rest(delayMs);\n        if(!cancelled&&!closed)progress();\n        return !cancelled&&!closed;\n      }\n      // External waits do not fill this session's CPU slice. They still count\n      // as work time unless a child explicitly rests on this shared scheduler.\n      async function wait(promise) {\n        const waiting=now();try{return await promise;}finally{sliceStarted=Math.min(now(),sliceStarted+now()-waiting);}\n      }\n      function cancel() {cancelled=true;session.suspend();for(const entry of watchdogs)clearTimer(entry.timer);watchdogs.clear();resume();}\n      function close() {closed=true;session.suspend();deadlines.clear();for(const entry of watchdogs)clearTimer(entry.timer);watchdogs.clear();sessions.delete(session);resume();}\n      return {now:clock,checkpoint,wait,setDeadline,setWatchdog,checkWatchdogs,cancel,close,\n        stats:()=>({enabled,yields:yieldCount-yieldStarted,waitMs:pausedMs()-waitStarted,budgetElapsedMs:clock()-started})};\n    }\n    return {start,setPacing,onProgress(listener){listeners.add(listener);return ()=>listeners.delete(listener);}};\n  }\n  return {create};\n})();\n\n/* Isolated full-shot runner. This function is stringified into a dedicated worker. */\nfunction PCOLTrialWorker(options) {\n  'use strict';\n  const listen=options?.listen!==false;\n  const scheduler=options?.scheduler||(typeof PCOLComputeScheduler!=='undefined'?PCOLComputeScheduler.create():null);\n  let active=null;\n  let setup = null;\n  const requireModules = sources => {\n    const cache = Object.create(null);\n    function req(id) {\n      if (cache[id]) return cache[id].exports;\n      if (typeof sources[id] !== 'string') throw new Error('Missing physics module ' + id);\n      const mod = cache[id] = {exports:{}};\n      new Function('return (' + sources[id] + ')')()(mod, mod.exports, req);\n      return mod.exports;\n    }\n    req.o = (object, key) => Object.prototype.hasOwnProperty.call(object, key);\n    req.d = (exports, key, getter) => {\n      if (!req.o(exports,key)) Object.defineProperty(exports,key,{enumerable:true,get:getter});\n    };\n    req.r = exports => {\n      if (typeof Symbol !== 'undefined' && Symbol.toStringTag) Object.defineProperty(exports,Symbol.toStringTag,{value:'Module'});\n      Object.defineProperty(exports,'__esModule',{value:true});\n    };\n    req.n = mod => {\n      const getter = mod && mod.__esModule ? () => mod.default : () => mod;\n      req.d(getter,'a',getter); return getter;\n    };\n    return req;\n  };\n  const clock = () => performance.now();\n  const centres = world => world.balls.map(b => ({i:b.index,n:b.number,active:b.active,x:b.position.x,y:b.position.y,z:b.position.z,r:b.radius}));\n\n  function init(message) {\n    if(active)throw Object.assign(new Error('A trial is already running'),{code:'busy'});\n    if(!message.modules || !message.geometry || !message.geometry.data || !(message.stepSize>0) || !Number.isFinite(message.stepSize) || !Number.isInteger(message.maxIter) || message.maxIter<1 || message.maxIter>100)throw new Error('Invalid worker initialization');\n    const req=requireModules(message.modules),MeshBody=req(84),mesh=new MeshBody(message.geometry.data);\n    mesh.id=message.geometry.id;\n    for(const group of mesh.groups) {\n      const nt=message.geometry.data[group.name].nt;\n      if(nt) {\n        const uv=req(80),table=uv.createNTableWithImgData({width:0,height:0,data:[]});\n        Object.assign(table,nt);uv.extendPolyGroup(group,table);\n      }\n    }\n    // Native collision/contact state belongs to each World, not MeshBody.\n    // Polygon._size is only a deterministic lazy geometry cache. Reuse this\n    // worker-owned geometry, but keep balls, solver and all contacts per shot.\n    setup={req,mesh,compiler:message.compiler,stepSize:message.stepSize,maxIter:message.maxIter};\n    return {ready:true};\n  }\n\n  function createCompiler() {\n    if(!setup || !setup.compiler)throw new Error('Native trial compiler is not initialized');\n    return PCOLTrialShot.createCompiler(setup.compiler,setup.req);\n  }\n\n  function preservePinkRespot(ref) {\n    const original=ref._liveRespotColorBalls;\n    ref._liveRespotColorBalls=function(list,sim) {\n      if(!list.some(b=>b.number===6))return original.call(this,list,sim);\n      const clearance=1.05*sim.ballRadius,reserved=new Set();\n      for(let i=list.length-1;i>=0;i--) {\n        const b=list[i];reserved.add(b.number);\n        if(!sim.touchBalls(b.index,b.spot,clearance)){list.splice(i,1);sim.respotIndexDefault(b.index);}\n      }\n      list.sort((a,b)=>a.number-b.number);\n      const colours=sim.getBalls().filter(b=>b.number>=2).sort((a,b)=>b.number-a.number);\n      for(const spotBall of colours) {\n        if(!list.length)break;\n        const b=list[list.length-1];\n        if(!reserved.has(spotBall.number)&&!sim.touchBalls(b.index,spotBall.spot,clearance))sim.resetBallPosition(list.pop(),spotBall.spot);\n      }\n      while(list.length) {\n        const b=list.pop();\n        if(b.number!==6){original.call(this,[b],sim);continue;}\n        const ground=sim.ground,margin=sim.ballRadius+2*PCOLCore.CONTACT_EPS;\n        const minX=ground.centerPosition.x-ground.size.x/2+margin,maxX=ground.centerPosition.x+ground.size.x/2-margin;\n        const bs=sim.getBalls().map(b=>({i:b.index,active:b.active,x:b.position.x,y:b.position.y,z:b.position.z,r:b.radius}));\n        const x=PCOLCore.pinkRespotX(bs,{i:b.index,...b.spot,r:b.radius},minX,maxX);\n        if(x===null)throw new Error('No legal pink-ball respot position');\n        sim.resetBallXYZ(b,x,b.spot.y,b.spot.z);\n      }\n    };\n  }\n\n  function createSimulation(message,workClock=clock) {\n    if (!setup) throw new Error('Worker is not initialized');\n    const {snapshot,stroke} = message, options = message.options || {};\n    if (!snapshot || !snapshot.serial || !Array.isArray(snapshot.balls) || !snapshot.rules) throw new Error('Invalid trial snapshot');\n    if ((!Array.isArray(stroke) && !ArrayBuffer.isView(stroke)) || stroke.length !== 8 || !Array.from(stroke).every(Number.isFinite)) throw new Error('Invalid trial stroke');\n    const started = clock(),workStarted=workClock(),req = setup.req;\n    const World=req(39), Ball=req(49), Simulator=req(50), Solver=req(21);\n    const world = new World();\n    world.stepSize=setup.stepSize;\n    world.solver=new Solver();\n    world.solver.maxIter=setup.maxIter;\n    world.setMeshBody(setup.mesh);\n    for (const b of snapshot.balls) {\n      if (b.i !== world.balls.length || !(b.r>0) || !(b.mass>0) || !b.spot) throw new Error('Invalid ball configuration');\n      world.addBall(new Ball(b.n,b.r,b.mass,b.spot.x,b.spot.y,b.spot.z,b.i));\n    }\n    world.reset();\n    world.deserialize(snapshot.serial);\n    for(const source of snapshot.balls) {\n      const transient=source.transient;\n      if(!transient)continue;\n      const ball=world.balls[source.i];\n      for(const key of ['rfPower','penetration','collisionMask']) {\n        if(transient[key]!==undefined)ball[key]=transient[key];\n      }\n      for(const key of ['rfDir','peneOffset']) {\n        if(transient[key])ball[key].copy(transient[key]);\n      }\n    }\n    const sim=new Simulator('trial',world,null);\n    sim._syncList.ballRadius=world.balls[0].radius;\n    sim._sceneId=snapshot.sceneId || 'tigerClubSno';\n    sim._spotY=sim.ground.centerPosition.y+sim.ballRadius;\n    if(options.scenarioBalls)for(const b of options.scenarioBalls){\n      const ball=world.balls[b.i];\n      if(b.active!==false)sim.respotIndexXYZ(b.i,b.x,b.y,b.z);\n      else ball.active=false;\n    }\n    if (options.cuePosition != null) {\n      const position=options.cuePosition;\n      if (!['x','y','z'].every(key=>Number.isFinite(position[key]))) throw new Error('Invalid trial cue position');\n      sim.respotIndexXYZ(0,position.x,position.y,position.z);\n    }\n    const before=centres(world), rules={...snapshot.rules},custom=rules.ballOn===65535;\n    // A banked colour shot must declare its target before physics, rather than\n    // trying to infer a colour from the initial ray toward a cushion.\n    if (options.nominatedColour != null) {\n      const colour=options.nominatedColour;\n      if(rules.ballOn!==252 || !Number.isInteger(colour) || colour<2 || colour>7 ||\n        (rules.nominatedColour && rules.nominatedColour!==colour) ||\n        !before.some(b=>b.active && b.n===colour)) throw new Error('Invalid trial colour nomination');\n      rules.nominatedColour=colour;rules.nominationSource='manual';\n    }\n    const reviewReasons=[];\n    let touching=PCOLCore.touchingStatus({balls:before,...rules});\n    if(!custom) {\n      if(rules.freeBallReview)reviewReasons.push('Free-ball decision requires review.');\n      if(rules.freeBallAvailable && rules.freeBallNominee==null && !rules.freeBallDeclined)reviewReasons.push('Nominate or decline the available free ball.');\n      if(touching.requiresColourDeclaration && rules.nominationSource!=='manual')reviewReasons.push('Touching colour requires manual nomination.');\n      if(rules.ballOn===252 && !rules.nominatedColour && !touching.requiresColourDeclaration) {\n        const inferred=PCOLCore.inferColour(before,{x:stroke[3],z:stroke[5]});\n        if(inferred.colour) {\n          rules.nominatedColour=inferred.colour;rules.nominationSource='auto';\n          touching=PCOLCore.touchingStatus({balls:before,...rules});\n        } else reviewReasons.push('Colour nomination is ambiguous.');\n      }\n    }\n    const watches=new Map(touching.indices.map(i=>[i,{initial:true}]));\n    const trace=PCOLShotTrace.create(world.balls,{cap:15000,seconds:true}), contacts=[], pushedTouching=[];\n    try {\n    let overflow=false,recording=false,steps=0,simulatedSeconds=0,cueStrikes=0;\n    function sample() {\n      const row=trace.sample(world.balls,simulatedSeconds);\n      if(!row){overflow=true;return null;}\n      const cue=world.balls[0],q=cue.position;\n      for(const [i,watch] of watches) {\n        const b=world.balls[i],p=b.position;\n        if(watch.initial && (!b.active || Math.hypot(q.x-p.x,q.y-p.y,q.z-p.z)>cue.radius+b.radius+PCOLCore.TOUCH_EPS*2)) watch.initial=false;\n      }\n      return row;\n    }\n    function record(contact,vix,viy,viz,vjx,vjy,vjz,closeSpeed) {\n      if (!(closeSpeed < -1e-6)) return;\n      const q=contact.bi.number===0?contact.bi:contact.isSS && contact.bj.number===0?contact.bj:null;\n      if (!contact.isSS) {\n        const normal=contact.normal || contact.bj.normal;\n        if(!q || contact.bj.end || contact.bj.tunnel || !normal || Math.abs(normal.y)>=.7)return;\n        if(!((q.v.x-vix)*normal.x+(q.v.y-viy)*normal.y+(q.v.z-viz)*normal.z>1e-7))return;\n        const row=sample();if(!row)return;\n        contacts.push({t:row.t,kind:'cushion',evolution:world.evolution,x:row.x,y:row.y,z:row.z});\n        for(const watch of watches.values())watch.initial=false;\n        return;\n      }\n      if(!q) {\n        if(!watches.size)return;\n        const bi=contact.bi,bj=contact.bj;\n        if(Math.hypot(bi.v.x-vix,bi.v.y-viy,bi.v.z-viz)>1e-7) {\n          const watch=watches.get(bi.index);if(watch)watch.initial=false;\n        }\n        if(Math.hypot(bj.v.x-vjx,bj.v.y-vjy,bj.v.z-vjz)>1e-7) {\n          const watch=watches.get(bj.index);if(watch)watch.initial=false;\n        }\n        return;\n      }\n      const cueIsI=q===contact.bi,obj=cueIsI?contact.bj:contact.bi;\n      const vx=cueIsI?vjx:vix,vy=cueIsI?vjy:viy,vz=cueIsI?vjz:viz;\n      const dx=obj.position.x-q.position.x,dy=obj.position.y-q.position.y,dz=obj.position.z-q.position.z;\n      const distance=Math.hypot(dx,dy,dz);\n      if(!distance || !(((obj.v.x-vx)*dx+(obj.v.y-vy)*dy+(obj.v.z-vz)*dz)/distance>1e-7))return;\n      const row=sample();if(!row)return;\n      const initialPush=watches.get(obj.index)?.initial;\n      if(initialPush && !pushedTouching.includes(obj.index))pushedTouching.push(obj.index);\n      const target=rules.ballOn===252 && rules.nominatedColour?2**rules.nominatedColour:rules.ballOn;\n      const allowed=touching.deemedHit || obj.index===rules.freeBallNominee || PCOLCore.ballOnNumbers(target).includes(obj.number);\n      const firstLegal=!contacts.some(c=>c.ballIndex!=null && c.legal===false);\n      contacts.push({t:row.t,ballIndex:obj.index,evolution:world.evolution,x:row.x,y:row.y,z:row.z,legal:allowed && firstLegal});\n      if(!initialPush)for(const watch of watches.values())watch.initial=false;\n    }\n    const solve=world.solver.solveContact;\n    world.solver.solveContact=function(contact) {\n      if(contact===world.tipContact&&contact.getCloseSpeed() < -1e-6)cueStrikes++;\n      const capture=recording && (contact.isSS || contact.bi.number===0);\n      // These pre-solve values are used only by this synchronous call. Scalars\n      // avoid temporary vector objects without sharing mutable contact state.\n      let vix,viy,viz,vjx,vjy,vjz;\n      if(capture) {\n        vix=contact.bi.v.x;viy=contact.bi.v.y;viz=contact.bi.v.z;\n        if(contact.isSS){vjx=contact.bj.v.x;vjy=contact.bj.v.y;vjz=contact.bj.v.z;}\n      }\n      const speed=capture?contact.getCloseSpeed():0;\n      const result=solve.call(this,contact);\n      if(capture)record(contact,vix,viy,viz,vjx,vjy,vjz,speed);\n      return result;\n    };\n    const internal=world.internalStep;\n    world.internalStep=function(){const result=internal.call(this);sample();return result;};\n    sim.stroke(Array.from(stroke));\n    recording=true;\n    const cue=world.balls[0];\n    for(const [i,watch] of watches) {\n      const obj=world.balls[i],dx=obj.position.x-cue.position.x,dy=obj.position.y-cue.position.y,dz=obj.position.z-cue.position.z;\n      const distance=Math.hypot(dx,dy,dz);\n      if(distance && (cue.v.x*dx+cue.v.y*dy+cue.v.z*dz)/distance < -1e-6)watch.initial=false;\n    }\n    sample();\n    const maxSteps=Number.isFinite(options.maxSteps)?Math.max(1,Math.min(100000,Math.floor(options.maxSteps))):12000;\n    const maxWallMs=Number.isFinite(options.maxWallMs)?Math.max(1,Math.min(60000,options.maxWallMs)):5000;\n    const wallTimeoutMs=Number.isFinite(options.wallTimeoutMs)?Math.max(1,Math.min(600000,options.wallTimeoutMs)):600000;\n    let reason=null,limitKind=null,done=false;\n    function step() {\n      if(done)return false;\n      if(clock()-started>=wallTimeoutMs)limitKind='wall';\n      else if(workClock()-workStarted>=maxWallMs)limitKind='compute';\n      if(limitKind){reason='wall-time limit';done=true;return false;}\n      // The native Simulator owns the complete physical/contact step. Yielding\n      // happens only after it returns, with this same World retained by this job.\n      simulatedSeconds+=sim.step(setup.stepSize);steps++;\n      if(overflow)reason='trajectory limit';\n      else if(!world.balls.some(b=>b.active && !b.asleep))done=true;\n      else if(steps>=maxSteps)reason='step limit';\n      if(reason)done=true;\n      return !done;\n    }\n    function finish() {\n      try {\n    const balls=centres(world),status=reason?'incomplete':'complete';\n    const first=contacts.find(c=>c.ballIndex!=null);\n    const firstHits=first?[...new Set(contacts.filter(c=>c.ballIndex!=null && c.evolution===first.evolution && Math.hypot(c.x-first.x,c.y-first.y,c.z-first.z)<1e-5).map(c=>c.ballIndex))]:[];\n    const jump=PCOLCore.evaluateJump(trace,before,contacts,sim.ballRadius);\n    if(reason) {jump.indeterminate=true;jump.reason=reason;}\n    const potted=[...sim.result.pottedIndices],outOfBounds=[...sim.result.outOfBoundsIndices];\n    if(!custom && jump.indeterminate)reviewReasons.push('Jump assessment requires review.');\n    const adjudication=!custom && status==='complete' && !reviewReasons.length?PCOLCore.adjudicate({...rules,balls,firstHits,potted,outOfBounds,jumpFoul:jump.foul,touchingAtStart:touching.indices,pushedTouching,cueStrikes}):null;\n    const afterScores=(rules.scores||[]).map((score,index)=>score+(adjudication?.score>0 && index===rules.playerIndex?adjudication.score:adjudication?.score<0 && index!==rules.playerIndex?-adjudication.score:0));\n    const blackFrame=adjudication?PCOLCore.blackFrameOutcome({ballOn:rules.ballOn,balls:before,score:adjudication.score,scores:afterScores,respottedBlack:rules.respottedBlack}):null;\n    if(blackFrame){adjudication.frameOutcome=blackFrame;adjudication.continueBreak=false;}\n    const elapsedMs=clock()-started,budgetElapsedMs=workClock()-workStarted;\n    const result={status,completion:reason?'partial':'complete',steps,simulatedSeconds,elapsedMs,budgetElapsedMs,waitMs:Math.max(0,elapsedMs-budgetElapsedMs),balls,potted,outOfBounds,firstHits,contacts,stroke:Array.from(stroke),adjudication,jump};\n    if(reviewReasons.length)result.reviewReasons=reviewReasons;\n    if(status==='complete' && (custom || adjudication)) {\n      const Ref=req(54),ref=new Ref();\n      ref.syncAreaWithSimulator(sim);\n      preservePinkRespot(ref);\n      if(custom) {\n        if(!world.balls[0].active)ref._liveRespotCueBall(sim);\n      } else {\n        ref._liveRespot(adjudication.respots,[],sim);\n        if(adjudication.requiresInHand)ref._liveRespotCueBall(sim);\n        if(blackFrame==='respot'){\n          ref._liveRespotCueBall(sim);\n          sim.respotIndexDefault(world.balls.find(b=>b.number===7).index);\n        }\n      }\n      result.nextBalls=centres(world);\n      result.nextContext={ballOn:custom?65535:adjudication.nextBallOn,inHand:custom?1:adjudication.requiresInHand?2:0};\n      if(blackFrame==='respot')Object.assign(result.nextContext,{ballOn:128,inHand:2,respottedBlack:true,requiresDraw:true});\n      if(blackFrame==='end')Object.assign(result.nextContext,{ballOn:0,inHand:0});\n      // Only adjudicated legal continuations have an automatic next player/state.\n      // Fouls, cue placement and a drawn black decider require human decisions.\n      if(!custom && !adjudication.foulCode && !adjudication.requiresInHand && !result.nextContext.requiresDraw) {\n        const nextRules={...rules,...result.nextContext,scores:afterScores,\n          nRounds:(rules.nRounds || 0)+1,\n          playerIndex:adjudication.continueBreak?rules.playerIndex:(rules.playerIndex+1)%Math.max(1,afterScores.length),\n          nominatedColour:null,nominationSource:null,freeBallNominee:null,\n          freeBallAvailable:false,freeBallReview:false,freeBallDeclined:false,\n          respottedBlack:blackFrame==='end'?false:!!rules.respottedBlack};\n        result.nextSnapshot={sceneId:snapshot.sceneId,serial:world.serialize({balls:[]}),rules:nextRules,\n          balls:snapshot.balls.map(source=>{\n            const b=world.balls[source.i];\n            return {...source,active:b.active,x:b.position.x,y:b.position.y,z:b.position.z,spot:{...source.spot},transient:{rfPower:b.rfPower,\n              rfDir:{x:b.rfDir.x,y:b.rfDir.y,z:b.rfDir.z},penetration:b.penetration,\n              peneOffset:{x:b.peneOffset.x,y:b.peneOffset.y,z:b.peneOffset.z},collisionMask:b.collisionMask}};\n          })};\n      }\n    }\n    if(reason)result.reason=reason;\n    if(limitKind)result.limitKind=limitKind;\n    if(limitKind==='wall')result.stopReason='trial-wall';\n    if(options.trace)result.trace=options.trace==='cue'?trace.toCueArray():trace.toArray();\n    return result;\n      } finally {trace.release();}\n    }\n    return {step,finish,release:()=>trace.release()};\n    } catch(error) {trace.release();throw error;}\n  }\n  const cancelled=()=>Object.assign(new Error('Trial cancelled'),{code:'cancelled'});\n  function simulate(message) {\n    if(active)throw Object.assign(new Error('A trial is already running'),{code:'busy'});\n    const job=createSimulation(message);\n    try {while(job.step()){}return job.finish();}\n    finally {job.release();}\n  }\n  async function simulateAsync(message,{schedulerSession,isCancelled,signal}={}) {\n    if(active)throw Object.assign(new Error('A trial is already running'),{code:'busy'});\n    const schedule=schedulerSession||scheduler?.start({cooperativeYield:message.options?.cooperativeYield});\n    if(!schedule)throw new Error('Trial scheduler is unavailable');\n    const control=active={schedule,cancelled:false};let job;\n    const check=()=>{if(control.cancelled||signal?.aborted||isCancelled?.())throw cancelled();};\n    try {\n      check();job=createSimulation(message,schedule.now);\n      do {\n        check();\n        if(!await schedule.checkpoint())throw cancelled();\n        check();\n      } while(job.step());\n      check();return job.finish();\n    } finally {job?.release();if(!schedulerSession)schedule.close();if(active===control)active=null;}\n  }\n  function cancel() {if(active){active.cancelled=true;active.schedule.cancel();}}\n  let responseId=null;\n  if(listen)scheduler?.onProgress?.(progress=>{if(responseId!==null)self.postMessage({id:responseId,type:'progress',progress});});\n  if(listen)self.onmessage = async event => {\n    const message=event.data;\n    if(message.type==='control') {\n      if(message.method==='setPacing')scheduler?.setPacing(message.args?.[0]||{});\n      else if(message.method==='cancel')cancel();\n      return;\n    }\n    if(responseId!==null){self.postMessage({id:message.id,error:'A trial is already running'});return;}\n    responseId=message.id;\n    try {\n      let result;\n      if(message.type==='init') result=init(message);\n      else if(message.type==='simulate') result=await simulateAsync(message);\n      else throw new Error('Unknown worker request');\n      self.postMessage({id:message.id,result});\n    } catch(error) {self.postMessage({id:message && message.id,error:String(error && error.message || error)});}\n    finally{responseId=null;}\n  };\n  return {init,simulate,simulateAsync,cancel,createCompiler};\n}\n\nPCOLTrialWorker();";

/* A lazy worker client. Only copied values cross the boundary into physics. */
const PCOLTrial = (() => {
  const moduleCache=new WeakMap();
  function collectModules(factories, compiler=false) {
    let cached=moduleCache.get(factories);
    if(!cached){cached={};moduleCache.set(factories,cached);}
    const key=compiler?'compiler':'physics';
    if(cached[key])return cached[key];
    const sources = {};
    function visit(id) {
      if (sources[id]) return;
      if(typeof factories[id]!=='function')throw new Error('Missing native module '+id);
      const source = factories[id].toString();
      sources[id] = source;
      const parameter = source.match(/^function\s*\([^,]+,[^,]+,\s*([^\s,)]+)/)?.[1];
      if (parameter) for (const match of source.matchAll(new RegExp('\\b' + parameter + '\\((\\d+)\\)', 'g'))) visit(Number(match[1]));
    }
    for (const id of compiler?[13,18,49,50,54]:[13,49,50,54]) visit(id);
    return cached[key]=sources;
  }
  function exportGeometry(mesh) {
    const data = {};
    // Preserve polygon uid order as well as shared edges from the native mesh.
    const groups = [...mesh.groups].sort((a,b) => a.polys[0].uid-b.polys[0].uid);
    for (const group of groups) {
      const vertices = new Map(), p = [], q = [];
      for (const poly of group.polys) {
        const indices = poly.edges.map(edge => {
          if (!vertices.has(edge.va)) {
            vertices.set(edge.va, p.length / 3);
            p.push(edge.va.x, edge.va.y, edge.va.z);
          }
          return vertices.get(edge.va);
        });
        const row = {i:indices,n:[poly.normal.x,poly.normal.y,poly.normal.z],
          f:['ground','sidesoft','sidehard','pocket','tunnel','end'].filter(flag => poly[flag])};
        if (poly.uv) row.uv = Array.from(poly.uv);
        if (poly.bCenter) row.s = [poly.bCenter.x,poly.bCenter.y,poly.bCenter.z,poly.bR];
        q.push(row);
      }
      data[group.name] = {p,q};
      const table = group.polys.find(poly => poly.hasCustomNormalHandler)?.nTable;
      if (table) data[group.name].nt = {array2D:table.array2D.map(row=>row.slice()),maxRow:table.maxRow,maxLine:table.maxLine};
    }
    return {id:mesh.id,data};
  }
  function create({game, factories, getRules, isReady, fixedSnapshot=null, runtimeCache={}}) {
    let worker = null, workerRuntime = null, initialized = null, pending = null, sequence = 0, generation = 0, busy = false;
    let lastResult = null,pacing=null;
    let cachedSnapshot = fixedSnapshot, cachedKey = fixedSnapshot ? JSON.stringify(fixedSnapshot) : null;
    const fixedKey = cachedKey;
    function dispose(reason = 'Trial cancelled') {
      generation++;
      worker?.terminate(); worker = null; initialized = null; workerRuntime = null;
      if (pending) { clearTimeout(pending.timer);clearTimeout(pending.progressTimer); pending.reject(new Error(reason)); pending = null; }
    }
    function request(type, payload, timeout = 10000) {
      return new Promise((resolve,reject) => {
        const id = ++sequence;
        pending = {id,resolve,reject,timer:setTimeout(() => dispose('Trial worker timed out'),timeout)};
        pending.progressTimer=setTimeout(()=>dispose('Trial worker stopped making progress'),60000);
        worker.postMessage({id,type,...payload});
      });
    }
    function exportPhysics() {
      const sim=game._simulator,world=sim._world;
      if(runtimeCache.mesh!==world.meshBody || runtimeCache.sceneId!==sim.sceneId) {
        runtimeCache.mesh=world.meshBody;runtimeCache.sceneId=sim.sceneId;
        runtimeCache.geometry=exportGeometry(world.meshBody);runtimeCache.physics=null;
      }
      let payload=runtimeCache.physics;
      if(!payload || payload.stepSize!==world.stepSize || payload.maxIter!==world.solver.maxIter) {
        payload=runtimeCache.physics={modules:collectModules(factories),geometry:runtimeCache.geometry,
          stepSize:world.stepSize,maxIter:world.solver.maxIter};
      }
      return payload;
    }
    function exportRuntime() {
      const physics=exportPhysics(),state=game._fpc?._stickCtl?._state1,props=state?._cachedProps;
      if(!props)throw new Error('Native shot compiler is unavailable');
      const key=JSON.stringify(['stickName','ballRadius','tipRadius','midRadius','stickLen'].map(name=>props[name]));
      if(runtimeCache.runtimePhysics!==physics || runtimeCache.compilerKey!==key || runtimeCache.cushion!==state._cushionBody) {
        const factory=factories[10],source=factory?.__pcolNativeSource || factory?.toString();
        const compiler=PCOLTrialShot.exportCompiler(game,source);
        runtimeCache.runtime={...physics,modules:collectModules(factories,true),compiler};
        runtimeCache.runtimePhysics=physics;runtimeCache.compilerKey=key;runtimeCache.cushion=state._cushionBody;
      }
      return runtimeCache.runtime;
    }
    function initialize() {
      const payload=exportPhysics();
      if (worker && workerRuntime === payload) return initialized;
      dispose();
      workerRuntime=payload;
      const url = URL.createObjectURL(new Blob([PCOLTrialWorkerSource],{type:'text/javascript'}));
      try { worker = new Worker(url); } finally { URL.revokeObjectURL(url); }
      worker.onmessage = ({data}) => {
        if (!pending || data.id !== pending.id) return;
        if(data.type==='progress'){clearTimeout(pending.progressTimer);pending.progressTimer=setTimeout(()=>dispose('Trial worker stopped making progress'),60000);return;}
        const task = pending; pending = null; clearTimeout(task.timer);clearTimeout(task.progressTimer);
        data.error ? task.reject(new Error(data.error)) : task.resolve(data.result);
      };
      worker.onerror = event => dispose(event.message || 'Trial worker failed');
      initialized = request('init',payload);
      if(pacing)worker.postMessage({type:'control',method:'setPacing',args:[pacing]});
      return initialized;
    }
    function fingerprint() {
      if(fixedSnapshot)return fixedKey;
      const sim=game._simulator,balls=sim.getBalls();
      if(!isReady()||balls.some(b=>b.active&&!b.asleep))throw new Error('Wait for a settled, playable table');
      return JSON.stringify([sim.sceneId,sim._world.evolution,getRules(),balls.map(b=>
        [b.index,b.number,b.radius,b.mass,b.active,b.position.x,b.position.y,b.position.z,b.spot.x,b.spot.y,b.spot.z])]);
    }
    function readSnapshot(refresh=false) {
      if(fixedSnapshot)return fixedSnapshot;
      const key=fingerprint();
      if(cachedSnapshot&&key===cachedKey&&!refresh)return cachedSnapshot;
      const sim = game._simulator;
      const state = {sceneId:sim.sceneId,serial:sim._world.serialize({balls:[]}),rules:getRules(),
        balls:sim.getBalls().map(b => ({i:b.index,n:b.number,r:b.radius,mass:b.mass,active:b.active,
          x:b.position.x,y:b.position.y,z:b.position.z,
          spot:{x:b.spot.x,y:b.spot.y,z:b.spot.z},transient:{rfPower:b.rfPower,
            rfDir:{x:b.rfDir.x,y:b.rfDir.y,z:b.rfDir.z},penetration:b.penetration,
            peneOffset:{x:b.peneOffset.x,y:b.peneOffset.y,z:b.peneOffset.z},collisionMask:b.collisionMask}}))};
      const captured=structuredClone(state);
      if(!cachedSnapshot||key!==cachedKey){cachedKey=key;cachedSnapshot=refresh?structuredClone(captured):captured;}
      return refresh?captured:cachedSnapshot;
    }
    // Explicit/public checks still capture the full world; trials reuse the settled root.
    const snapshot=()=>fixedSnapshot?structuredClone(fixedSnapshot):readSnapshot(true);
    function currentStroke() {
      const ctl = game._fpc;
      if (!ctl.isReadyToStroke()) throw new Error('Aim and let the cue settle before simulating this shot');
      const stroke = new Float32Array(ctl._strokeVars);
      stroke[6] = ctl._stickCtl.getStrokeSpdWithPower(ctl.strokePower);
      return {stroke:Array.from(stroke)};
    }
    const roots = new WeakSet();
    async function runTrial(before, root, compiled, options, rootKey) {
      busy = true;
      try {
        const ready = initialize(), run = generation;
        await ready;
        if (run !== generation || !worker) throw new Error('Trial cancelled');
        const result = await request('simulate',{snapshot:before,stroke:compiled.stroke,options},
          Math.min(600000, Math.max(1, options.wallTimeoutMs || 600000)) + 10000);
        let stale = true;
        try { stale = rootKey !== fingerprint(); } catch (_) {}
        lastResult = {...result,stale,compiled,snapshot:root};
        roots.add(lastResult);
        return lastResult;
      } finally { busy = false; }
    }
    async function simulate(shot, options = {}) {
      if (busy) throw new Error('A trial is already running');
      const before = readSnapshot(),rootKey=cachedKey;
      const compiled = shot == null ? currentStroke() : Array.isArray(shot) || ArrayBuffer.isView(shot)
        ? {stroke:Array.from(new Float32Array(shot))} : PCOLTrialShot.compile(game,shot,fixedSnapshot?before.balls:undefined);
      return runTrial(before,before,compiled,options,rootKey);
    }
    async function simulateFrom(parentResult, shot, options = {}) {
      if (busy) throw new Error('A trial is already running');
      if (!parentResult || !roots.has(parentResult) || parentResult.stale || !parentResult.nextSnapshot || !parentResult.nextBalls)
        throw new Error('A settled legal trial continuation is required');
      if (parentResult.snapshot !== readSnapshot()) throw new Error('Trial root is stale');
      const rootKey=cachedKey;
      if (shot == null) throw new Error('A detached continuation shot is required');
      const compiled = Array.isArray(shot) || ArrayBuffer.isView(shot)
        ? {stroke:Array.from(new Float32Array(shot))} : PCOLTrialShot.compile(game,shot,parentResult.nextBalls);
      return runTrial(parentResult.nextSnapshot,parentResult.snapshot,compiled,options,rootKey);
    }
    async function simulateScenario(scenario, shot, options = {}) {
      if (busy) throw new Error('A trial is already running');
      if (!scenario || typeof scenario !== 'object' || shot == null) throw new Error('A detached scenario and shot are required');
      const root = readSnapshot(), rootKey=cachedKey, before = structuredClone(root);
      if (scenario.serial != null) {
        before.serial = structuredClone(scenario.serial);
        for (const ball of before.balls) delete ball.transient;
      }
      if (scenario.rules != null) before.rules = structuredClone(scenario.rules);
      const balls = scenario.balls != null ? structuredClone(scenario.balls)
        : game._simulator.getBalls().map(b => ({i:b.index,n:b.number,active:b.active,
          x:b.position.x,y:b.position.y,z:b.position.z,r:b.radius}));
      const trialOptions = {...options};
      if(scenario.balls != null)trialOptions.scenarioBalls=balls;
      if (scenario.cuePosition != null) {
        const position = structuredClone(scenario.cuePosition);
        if (!['x','y','z'].every(key => Number.isFinite(position[key]))) throw new Error('Invalid trial cue position');
        const cue = balls.find(b => b.n === 0);
        if (!cue) throw new Error('Scenario cue ball is unavailable');
        Object.assign(cue,position,{active:true});
        trialOptions.cuePosition = position;
      } else delete trialOptions.cuePosition;
      const compiled = Array.isArray(shot) || ArrayBuffer.isView(shot)
        ? {stroke:Array.from(new Float32Array(shot))} : PCOLTrialShot.compile(game,shot,balls);
      return runTrial(before,root,compiled,trialOptions,rootKey);
    }
    return {snapshot,fingerprint,exportRuntime,simulate,simulateFrom,simulateScenario,simulateAim:options => simulate(null,options),
      createSession:root=>create({game,factories,getRules,isReady,fixedSnapshot:structuredClone(root),runtimeCache}),
      compile:shot => { const before=readSnapshot(); return PCOLTrialShot.compile(game,shot,fixedSnapshot?before.balls:undefined); },
      cancel:() => dispose(),dispose,
      setPacing:settings=>{pacing={...settings};worker?.postMessage({type:'control',method:'setPacing',args:[pacing]});},
      getStatus:() => ({busy,initialized:!!worker,lastResult:lastResult && {
        status:lastResult.status,stale:lastResult.stale,steps:lastResult.steps,elapsedMs:lastResult.elapsedMs}})};
  }
  return {create};
})();

// Propose escapes even when no ideal centre-to-centre mirror line is clear.
// The native trial or Stillroom simulation always makes the final ruling.
const SnookerEscapes = (() => {
  const tau = 2 * Math.PI
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
  const live = b => b.active !== false && Number.isFinite(b.x) && Number.isFinite(b.z)
  const radius = b => Number.isFinite(b.r) && b.r > 0 ? b.r : .02625
  const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle))

  // A cheap ray sweep preserves narrow tangential paths between blockers.
  // Propagate the cue centre and stop at the first ball, not at its centre.
  function propose({balls, bounds, pockets = []}, targets, options = {}) {
    const cue = balls.find(b => live(b) && b.n === 0)
    const on = targets.filter(live)
    if (!cue || !on.length) return []
    const objects = balls.filter(b => b.n && live(b))
    const allowed = new Set(on.map(b => b.i)), r = radius(cue)
    const marked = objects.map(b => ({b, on: allowed.has(b.i), size: r + radius(b)}))
    const touching = marked.filter(({b, size}) => distance(b, cue) <= size + .0001)
    const frozen = touching.find(v => v.on)
    const angles = [], samples = 1440
    for (const {b, size} of marked) {
      const d = distance(b, cue)
      const centre = Math.atan2(b.z - cue.z, b.x - cue.x)
      if (allowed.has(b.i)) angles.push(centre)
      if (d <= size) continue
      const tangent = Math.asin(size / d)
      for (const side of [-1, 1]) {
        angles.push(centre + side * (tangent + .0004), centre + side * (tangent - .0004))
      }
    }
    for (let i = 0; i < samples; i++) angles.push(tau * i / samples)
    const loX = bounds ? bounds.minX + r : -Infinity, hiX = bounds ? bounds.maxX - r : Infinity
    const loZ = bounds ? bounds.minZ + r : -Infinity, hiZ = bounds ? bounds.maxZ - r : Infinity
    const maxRails = bounds ? 4 : 0
    const plans = []
    for (const angle of angles) {
      let dx = Math.cos(angle), dz = Math.sin(angle), x = cue.x, z = cue.z
      let travelled = 0, effort = 0, loss = 1, route = '', danger = 0
      const pushes = touching.some(({b}) => (b.x - x) * dx + (b.z - z) * dz > -1e-6)
      let best = Infinity, aim = null
      for (let rails = 0; rails <= maxRails; rails++) {
        const tx = Math.abs(dx) < 1e-9 ? Infinity : ((dx > 0 ? hiX : loX) - x) / dx
        const tz = Math.abs(dz) < 1e-9 ? Infinity : ((dz > 0 ? hiZ : loZ) - z) / dz
        let span = Math.max(0, Math.min(tx, tz, 8))
        let hit = null
        for (const v of marked) {
          const bx = v.b.x - x, bz = v.b.z - z
          const along = bx * dx + bz * dz
          if (along <= 0 || along > span + v.size) continue
          const offset = bx * dz - bz * dx
          const disc = v.size * v.size - offset * offset
          if (disc < 0) continue
          const t = Math.max(0, along - Math.sqrt(disc))
          if (t <= span) { span = t; hit = v }
        }
        for (const b of on) {
          const bx = b.x - x, bz = b.z - z
          const along = bx * dx + bz * dz
          const t = Math.min(span, Math.max(0, along))
          const direct = hit?.b === b
          const residual = direct ? Math.abs(bx * dz - bz * dx) :
            Math.hypot(bx - t * dx, bz - t * dz)
          const progress = Math.max(0, distance(cue, b) - residual)
          const cost = residual + .009 * (travelled + t) + .009 * rails + danger
            + (direct ? -1 : 0) + (pushes ? 4 : 0) - .03 * progress
          if (cost < best) {
            best = cost
            aim = {target: b, angle, rails, route, direct, length: travelled + t,
              effort: effort + t * loss, cost, residual}
          }
        }
        if (frozen && !pushes && !rails && span > .08) {
          const cost = -2 - .2 * Math.min(1, span)
          aim = {target: frozen.b, angle, rails: 0, route: 'away', direct: true,
            length: .56, effort: .56, cost, residual: 0}
          break
        }
        if (hit || rails === maxRails || travelled + span > 8 || !Number.isFinite(span)) break
        x += dx * span; z += dz * span
        travelled += span; effort += span * loss
        if (pockets.some(p => Math.hypot(x - p.x, z - p.z) < (p.r || .055) + r * 1.25)) break
        const axisX = tx < tz, normal = Math.abs(axisX ? dx : dz)
        // The outgoing angle varies with incidence, cloth and cushion.
        // Callers supply a model for their own physics.
        const ratio = options.rebound ? options.rebound(normal) : .86 + .38 * normal
        route += axisX ? (dx < 0 ? 'L' : 'R') : (dz < 0 ? 'N' : 'S')
        if (axisX) dx *= -ratio
        else dz *= -ratio
        const norm = Math.hypot(dx, dz)
        dx /= norm; dz /= norm
        loss *= 1.1 + .74 * normal * normal
        danger += .003 * Math.max(0, loss - 2)
      }
      if (aim) plans.push(aim)
    }
    plans.sort((a, b) => a.cost - b.cost)
    const chosen = [], seen = new Set(), limit = options.limit || 18
    // Cover independent routes before spending on variations of the same one.
    for (let pass = 0; pass < 2; pass++) {
      for (const plan of plans) {
        const key = plan.target.i + ':' + plan.route
        if (!pass && seen.has(key)) continue
        const spacing = plan.direct ? .012 : .099
        if (chosen.some(q => Math.abs(wrap(plan.angle - q.angle)) < spacing)) continue
        chosen.push(plan); seen.add(key)
        if (chosen.length >= limit) return chosen
      }
    }
    return chosen
  }

  // Measure only the white's approach BEFORE its first object contact.
  // A lucky rebound off the wrong colour is not progress towards an escape.
  function approach(cue, target, contacts, end) {
    let start = cue, travelled = 0, rails = 0
    let best = {gap: distance(cue, target), rails, travelled, correction: 0}
    for (const point of [...contacts, end]) {
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.z)) continue
      const len = distance(start, point)
      if (len > 1e-7) {
        const dx = (point.x - start.x) / len, dz = (point.z - start.z) / len
        const x = target.x - start.x, z = target.z - start.z
        const along = x * dx + z * dz
        const t = Math.max(0, Math.min(along, len))
        const gap = Math.hypot(x - t * dx, z - t * dz)
        if (gap < best.gap) {
          const error = dx * z - dz * x
          const correction = along > 0 && along <= len + .2
            ? (rails % 2 ? -1 : 1) * Math.atan2(error, Math.max(.08, travelled + along)) : 0
          best = {gap, rails, travelled: travelled + t, correction}
        }
        travelled += len
      }
      if (point.kind !== 'cushion') break
      start = point; rails++
    }
    return best
  }
  return {propose, approach}
})()

/* Bounded geometric seeds and terminal-position heuristics; legality belongs to the trial. */
const PCOLSearchGeometry = (() => {
  const escapes=typeof SnookerEscapes!=='undefined'?SnookerEscapes:require('./escape-lines');
  const distance = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
  const unit = (a,b) => { const d=distance(a,b); return d>1e-9?{x:(b.x-a.x)/d,z:(b.z-a.z)/d}:null; };
  const radius = b => Number.isFinite(b.r)&&b.r>0?b.r:.026;
  const active = b => b.active!==false && Number.isFinite(b.x) && Number.isFinite(b.z);
  function targets(state, mask=state.rules?.ballOn, nominee=state.rules?.freeBallNominee) {
    const nomination=mask===252?state.rules?.nominatedColour:null;
    const effectiveMask=Number.isInteger(nomination)&&nomination>=2&&nomination<=7?1<<nomination:mask;
    return (state.balls||[]).filter(b=>active(b)&&b.n>0&&(nominee!=null?b.i===nominee:((effectiveMask||0)&(1<<b.n))));
  }
  function clear(state,a,b,movingRadius,excluded=[]) {
    const dx=b.x-a.x,dz=b.z-a.z,l2=dx*dx+dz*dz;
    if(l2<1e-12)return false;
    for(const ball of state.balls||[]){
      if(!active(ball)||excluded.includes(ball.i))continue;
      const t=Math.max(0,Math.min(1,((ball.x-a.x)*dx+(ball.z-a.z)*dz)/l2));
      const x=ball.x-a.x-t*dx,z=ball.z-a.z-t*dz,limit=movingRadius+radius(ball)-1e-5;
      // Component bounds reject distant balls without changing the contact comparison.
      if(Math.abs(x)>=limit||Math.abs(z)>=limit)continue;
      if(Math.hypot(x,z)<limit)return false;
    }
    return true;
  }
  function pocketAccepts(target,pocket) {
    const d=unit(target,pocket),n=pocket.normal;
    if(!d)return false;
    if(!n||!Number.isFinite(n.x)||!Number.isFinite(n.z))return true;
    // Native normals face into the table; maxHalfOpen is a dot threshold.
    const dot=d.x*n.x+d.z*n.z;
    return !Number.isFinite(pocket.maxHalfOpen)||dot<=pocket.maxHalfOpen;
  }
  function plantRoutes(state,cue,on=targets(state)) {
    if(!cue||!Array.isArray(on)||on.length<2)return [];
    const routes=[],pockets=state.pockets||[];
    for(const potBall of on)for(let p=0;p<pockets.length;p++){
      const pocket=pockets[p],d2=unit(potBall,pocket);
      if(!d2||!pocketAccepts(potBall,pocket)||!clear(state,potBall,pocket,radius(potBall),[cue.i,potBall.i]))continue;
      const g2={x:potBall.x-d2.x*(radius(potBall)*2),z:potBall.z-d2.z*(radius(potBall)*2)};
      for(const hitBall of on){
        if(hitBall.i===potBall.i)continue;
        const pairDist=distance(hitBall,potBall);if(pairDist>.42)continue;
        const d12=unit(hitBall,g2);if(!d12)continue;
        const plantCut=d12.x*d2.x+d12.z*d2.z;if(plantCut<.45)continue;
        if(!clear(state,hitBall,g2,radius(hitBall),[cue.i,hitBall.i,potBall.i]))continue;
        const g1={x:hitBall.x-d12.x*(radius(cue)+radius(hitBall)),z:hitBall.z-d12.z*(radius(cue)+radius(hitBall))};
        const direction=unit(cue,g1);if(!direction)continue;
        const cueCut=direction.x*d12.x+direction.z*d12.z;if(cueCut<.25)continue;
        if(!clear(state,cue,g1,radius(cue),[cue.i,hitBall.i,potBall.i]))continue;
        const gap=distance(hitBall,g2),travel=distance(cue,g1)+gap+distance(potBall,pocket);
        const deadPlant=plantCut>=.96&&pairDist<=.14;
        const cut=Math.min(.95,cueCut*(plantCut**1.15)*(deadPlant?1.08:1/(1+gap*1.1)));
        routes.push({kind:'attack',targetIndex:hitBall.i,potTargetIndex:potBall.i,pocketIndex:p,
          priority:(deadPlant?1.15:.92)/(.1+travel),label:deadPlant?'死传球进攻':'组合传球进攻',
          direction,travel,cut,plant:true,deadPlant,plantCut,cueCut});
      }
    }
    return routes.sort((a,b)=>b.priority-a.priority);
  }
  function doubleRoutes(state,cue,on=targets(state)) {
    const b=state.bounds,pockets=state.pockets||[];
    if(!cue||!b||pockets.length<2||!Array.isArray(on)||!on.length)return [];
    const routes=[];
    for(const target of on){
      const r=radius(target),walls=[
        ['z',b.minZ+r,pk=>pk.z>0],
        ['z',b.maxZ-r,pk=>pk.z<0],
        ['x',b.minX+r,pk=>pk.x>-.2],
        ['x',b.maxX-r,pk=>pk.x<.2]
      ];
      for(let p=0;p<pockets.length;p++){
        const pocket=pockets[p];
        for(const [axis,value,validPocket] of walls){
          if(!validPocket(pocket))continue;
          const other=axis==='x'?'z':'x';
          const denom=Math.abs(target[axis]-value)+Math.abs(pocket[axis]-value);
          if(denom<=1e-5)continue;
          const tRatio=Math.abs(target[axis]-value)/denom;
          const bounceNominal={x:target.x,z:target.z};
          bounceNominal[axis]=value;
          bounceNominal[other]=target[other]+(pocket[other]-target[other])*tRatio;
          if(pockets.some(q=>distance(bounceNominal,q)<.14))continue;
          const d1=distance(target,bounceNominal),d2=distance(bounceNominal,pocket);
          if(d1<=.08||d2<=.08)continue;
          const incidenceCos=Math.abs(bounceNominal[axis]-target[axis])/d1;
          if(incidenceCos<.35||!pocketAccepts(bounceNominal,pocket))continue;
          if(!clear(state,target,bounceNominal,r,[cue.i,target.i])||!clear(state,bounceNominal,pocket,r,[cue.i,target.i]))continue;
          const makeVariant=comp=>{
            const bounce={...bounceNominal};
            bounce[other]=bounceNominal[other]+(pocket[other]-bounceNominal[other])*comp;
            const d1Vec=unit(target,bounce);if(!d1Vec)return null;
            const ghost={x:target.x-d1Vec.x*(radius(cue)+r),z:target.z-d1Vec.z*(radius(cue)+r)};
            const direction=unit(cue,ghost);if(!direction)return null;
            const cueCut=direction.x*d1Vec.x+direction.z*d1Vec.z;
            return {bounce,ghost,direction,cueCut,travel:distance(cue,ghost)+d1+d2};
          };
          const primary=makeVariant(.05);
          if(!primary||primary.cueCut<.32||!clear(state,cue,primary.ghost,radius(cue),[cue.i,target.i]))continue;
          const aimVariants=[0,.05,.1].map(makeVariant).filter(v=>v&&v.cueCut>=.28&&clear(state,cue,v.ghost,radius(cue),[cue.i,target.i]));
          const cut=Math.min(.78,primary.cueCut*incidenceCos*.68);
          routes.push({kind:'attack',targetIndex:target.i,pocketIndex:p,priority:.72/(.1+primary.travel),
            label:'翻袋进攻',direction:primary.direction,aimVariants,travel:primary.travel,cut,doubleShot:true,cushionAxis:axis});
        }
      }
    }
    return routes.sort((a,b)=>b.priority-a.priority);
  }
  function attackRoutes(state,cue,on,{directOnly=false}={}) {
    const routes=[];
    for(const target of on)for(let p=0;p<(state.pockets||[]).length;p++){
      const pocket=state.pockets[p],d=unit(target,pocket);
      if(!d||!pocketAccepts(target,pocket))continue;
      const ghost={x:target.x-d.x*(radius(cue)+radius(target)),z:target.z-d.z*(radius(cue)+radius(target))};
      const direction=unit(cue,ghost);
      const cut=direction?direction.x*d.x+direction.z*d.z:0;
      if(!direction||cut<.15)continue;
      if(!clear(state,target,pocket,radius(target),[cue.i,target.i])||!clear(state,cue,ghost,radius(cue),[cue.i,target.i]))continue;
      const travel=distance(cue,ghost)+distance(target,pocket);
      routes.push({kind:'attack',targetIndex:target.i,pocketIndex:p,priority:1/(.1+travel),label:'直线进攻',direction,travel,cut});
    }
    if(!directOnly&&Array.isArray(on)&&on.length>=2)routes.push(...plantRoutes(state,cue,on));
    return routes.sort((a,b)=>b.priority-a.priority);
  }
  function banks(state,cue,target) {
    const b=state.bounds;if(!b)return [];
    const r=radius(cue),routes=[];
    const walls=[['x',b.minX+r],['x',b.maxX-r],['z',b.minZ+r],['z',b.maxZ-r]];
    for(const [axis,value] of walls){
      const other=axis==='x'?'z':'x',mirror={x:target.x,z:target.z};mirror[axis]=2*value-target[axis];
      const denom=mirror[axis]-cue[axis],t=(value-cue[axis])/denom;
      if(!Number.isFinite(t)||t<=0||t>=1)continue;
      const contact={x:cue.x+t*(mirror.x-cue.x),z:cue.z+t*(mirror.z-cue.z)};
      const lo=other==='x'?b.minX+r:b.minZ+r,hi=other==='x'?b.maxX-r:b.maxZ-r;
      if(contact[other]<lo||contact[other]>hi)continue;
      if(!clear(state,cue,contact,r,[cue.i])||!clear(state,contact,target,r,[cue.i,target.i]))continue;
      routes.push({kind:'escape',targetIndex:target.i,priority:.5/(.1+distance(cue,contact)+distance(contact,target)),label:'一库解球',direction:unit(cue,contact)});
    }
    return routes;
  }
  function roundRobin(items,key) {
    const groups=new Map();for(const item of items){const k=key(item);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(item);}
    const out=[];for(let i=0;out.length<items.length;i++)for(const group of groups.values())if(group[i])out.push(group[i]);
    return out;
  }
  const routeKey=c=>[c.kind,c.targetIndex,c.potTargetIndex??c.targetIndex,c.pocketIndex??null,c.development?'development':c.doubleShot?'double':c.plant?'plant':'direct'].join(':');
  function diverse(items) { return roundRobin(roundRobin(items,routeKey),c=>c.targetIndex); }
  function softContacts(state) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);if(!cue)return [];
    return targets(state).filter(t=>clear(state,cue,t,radius(cue),[cue.i,t.i])).sort((a,b)=>distance(cue,a)-distance(cue,b)).slice(0,2).map(t=>({
      kind:'safety',targetIndex:t.i,...nomination(state,t.i),softContact:true,label:'物理校准轻贴',
      shot:{direction:unit(cue,t),power:.14,vertical:0,side:0,elevation:0}}));
  }
  // Signed k is the transverse distance of the target from the ray in ball
  // diameters. Stop the clearance test at first contact, not past the red.
  function thinContact(state,cue,target,k){
    const d=distance(cue,target),r=radius(cue)+radius(target);
    if(!(d>r)||!(Math.abs(k)<1))return null;
    const delta=Math.asin(k*r/d),angle=Math.atan2(target.z-cue.z,target.x-cue.x)+delta;
    const direction={x:Math.cos(angle),z:Math.sin(angle)};
    const travel=d*Math.cos(delta)-r*Math.sqrt(1-k*k);
    const contact={x:cue.x+travel*direction.x,z:cue.z+travel*direction.z};
    if(!clear(state,cue,contact,radius(cue),[cue.i,target.i]))return null;
    return {direction,contact};
  }
  function baulkProbes(state,cue,on,direct){
    const b=state.bounds,rules=state.rules||{};
    if(!b||rules.ballOn!==2||rules.inHand||rules.freeBallNominee!=null)return [];
    const length=b.maxX-b.minX,width=b.maxZ-b.minZ;
    if(!(width>0&&length>1.5*width))return [];
    const reds=on.filter(t=>t.n===1&&t.x>b.minX+.55*length&&t.x-cue.x>.18*length);
    if(!reds.length)return [];
    const probes=[],centre=reds.reduce((sum,t)=>sum+t.z,0)/reds.length;
    // Prefer the exposed edge on each side. An approximate tangent only
    // orders proposals. Native trials decide the rebounds and the leave.
    const edges=new Map();
    function edge(sign,thin){
      const key=sign*thin;
      if(edges.has(key))return edges.get(key);
      let best=null;
      for(const target of reds){
        const ray=thinContact(state,cue,target,key);if(!ray)continue;
        const {direction,contact}=ray,normal=unit(contact,target),cut=Math.sqrt(1-key*key);
        const end={x:contact.x+.15*(direction.x-cut*normal.x),z:contact.z+.15*(direction.z-cut*normal.z)};
        const free=clear(state,contact,end,radius(cue),[cue.i,target.i]);
        const priority=sign*(target.z-centre)/width+(free?.5:0);
        if(!best||priority>best.priority)best={kind:'safety',targetIndex:target.i,priority,direction,baulkProbe:'thin',thin:key,label:'薄红回开球区'};
      }
      edges.set(key,best);return best;
    }
    function add(route,power,vertical=0){
      if(!route)return;
      const {direction,...meta}=route;
      probes.push({...meta,shot:{direction,power,side:0,vertical,elevation:vertical<0?.025*Math.PI:0}});
    }
    // Centre-ball pace was bracketed on the native table. Extra side can
    // turn an outside clip into a complete miss, especially across the pack.
    for(const sign of [-1,1])add(edge(sign,.82),.54);
    const attacks=diverse(direct.filter(r=>!r.plant&&reds.some(t=>t.i===r.targetIndex))).slice(0,2);
    for(const r of attacks){
      // Keep the exact pot line and also try pace for the cue to get away.
      // A full contact needs draw, a fine cut can run off the far cushions.
      const full=r.cut>.72;
      add({...r,baulkProbe:'pot',label:'进攻带防守'},full?.57:.47+.12*r.cut,full?-.5:0);
    }
    for(const [thin,power] of [[.82,.61],[.945,.46],[.89,.54],[.945,.54]])
      for(const sign of [-1,1])add(edge(sign,thin),power);
    return probes;
  }
  function returnPace(state,accepted){
    const b=state.bounds;if(!b)return [];
    const length=b.maxX-b.minX,baulk=state.dArea?.center?.x??(b.minX+.21*length);
    const goal=baulk-.04*length,probes=[],lines=new Map();
    // The same edge may meet a side cushion first or catch another ball.
    // Only bracket the pace on one observed line with two legal contacts.
    for(const c of accepted){
      if(c.baulkProbe!=='thin'||c.shot.side||c.shot.vertical||c.outcome?.score!==0||c.outcome.foulCode||
          c.outcome.firstHits?.[0]!==c.targetIndex||!Number.isFinite(c.outcome.cue?.x))continue;
      const key=[c.targetIndex,c.thin,c.shot.direction.x,c.shot.direction.z].join(':');
      const other=lines.get(key);if(!other){lines.set(key,c);continue;}
      const [lo,hi]=other.shot.power<c.shot.power?[other,c]:[c,other];
      const x=lo.outcome.cue.x,y=hi.outcome.cue.x;
      if(x<=goal||x-y<.08*length||y>b.minX+.62*length)continue;
      const estimate=lo.shot.power+(hi.shot.power-lo.shot.power)*(x-goal)/(x-y);
      const power=Math.min(.72,hi.shot.power+.10,estimate);
      if(Math.min(Math.abs(power-lo.shot.power),Math.abs(power-hi.shot.power))<.012)continue;
      probes.push({kind:'safety',baulkProbe:'pace',thin:c.thin,targetIndex:c.targetIndex,
        label:'回程力度校准',parentCandidateId:hi.id,shot:{...hi.shot,power}});
      if(probes.length===2)break;
    }
    return probes;
  }
  function generate(state) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);if(!cue)return [];
    const on=targets(state),direct=attackRoutes(state,cue,on),doubles=doubleRoutes(state,cue,on).slice(0,4);
    const doubleExpanded=doubles.flatMap(r=>(r.aimVariants?.length?r.aimVariants:[{direction:r.direction,travel:r.travel}]).map(v=>({...r,direction:v.direction,travel:v.travel,aimVariants:undefined})));
    const groups={attack:direct.concat(doubleExpanded),safety:[],escape:[]};
    for(const target of on){
      const d=unit(cue,target);if(!d)continue;
      if(clear(state,cue,target,radius(cue),[cue.i,target.i])){
        groups.escape.push({kind:'escape',targetIndex:target.i,priority:1/(.1+distance(cue,target)),label:'直接解球',direction:d});
      }
        for(const thin of [0,-.45,.45,-.8,.8,-.94,.94]){
          const aim={x:target.x-d.z*thin*(radius(cue)+radius(target)),z:target.z+d.x*thin*(radius(cue)+radius(target))};
          if(clear(state,cue,aim,radius(cue),[cue.i,target.i]))groups.safety.push({kind:'safety',targetIndex:target.i,priority:1/(.1+distance(cue,target)),label:thin?'薄球防守':'直接防守',direction:unit(cue,aim)});
        }
      groups.escape.push(...banks(state,cue,target));
    }
    // Rotate target balls before thickness variants; obstruction decides escape allocation.
    groups.attack=diverse(groups.attack);groups.safety=roundRobin(groups.safety,c=>c.targetIndex);
    const blocked=!groups.escape.some(c=>c.label==='直接解球');
    groups.escape=roundRobin(groups.escape,c=>c.targetIndex);
    if(!blocked)groups.escape=groups.escape.filter(c=>c.label!=='直接解球').slice(0,2);
    // Explore independent routes before parameter variants.
    const result=[],kinds=['attack','safety','escape'];
    const longest=Math.max(...kinds.map(k=>groups[k].length));
    for(let variant=0;variant<5&&result.length<96;variant++){
      for(let i=0;i<longest&&result.length<96;i++)for(const kind of kinds){
        const route=groups[kind][i];if(!route||result.length>=96)continue;
        const base=kind==='attack'?Math.max(.20,Math.min(.55,.20+.045*route.travel+.10*(1-route.cut))):kind==='safety'?.28:.48;
        const {direction,...meta}=route;
        const draw=kind==='attack'&&variant===1;
        const vertical=draw?-.35:[0,-.35,.3,-.5,.5][variant];
        result.push({...meta,...nomination(state,route.targetIndex),shot:{direction,power:Math.max(.08,Math.min(.85,draw?base*.9:base+[0,-.1,.1,.2,.04][variant])),side:0,vertical,elevation:vertical<0?.025*Math.PI:0}});
      }
    }
    // Keep the original opening proposals and ordinary pot lanes first.
    // At most twelve probes share the existing 36-trial coverage window.
    const probes=baulkProbes(state,cue,on,direct);
    for(let i=0;i<probes.length;i++)result.splice(2+3*i,0,probes[i]);
    return result.slice(0,96);
  }
  function nomination(state,index) {
    if(state.rules?.ballOn!==252)return {};
    const explicit=state.rules?.nominatedColour;
    const target=(state.balls||[]).find(b=>b.i===index);
    // A free ball may stand for an explicitly nominated colour; never overwrite it.
    return {nominatedColour:explicit>=2&&explicit<=7?explicit:target?.n>=2&&target.n<=7?target.n:2};
  }
  function refine(state,candidate) {
    if(!candidate.shot)return [];
    const boundary=candidate.executionBoundary,repairPower=boundary?.repairPower;
    if(candidate.kind!=='attack')return Number.isFinite(repairPower)?[{...candidate,parentCandidateId:candidate.id,label:'到球力度修正',
      executionRepair:{...boundary,referenceReachedPower:boundary.reachedPower},shot:{...candidate.shot,power:repairPower}}]:[];
    // Compare adequate speed with stun, a modest draw and a deeper draw before
    // reducing speed for position. Native outcomes decide which spin is useful.
    const minimumDelta=Number.isFinite(repairPower)?Math.max(0,repairPower-candidate.shot.power):0,seen=new Set();
    return [[Math.max(.06,minimumDelta),0],[Math.max(.10,minimumDelta),-.2],[Math.max(.12,minimumDelta),-.5],
      [-.06,0],[.06,0],[-.03,-.5],[.04,-.5],[-.03,.5],[.04,.5]].flatMap(([delta,vertical],index)=>{
      const power=Math.max(.08,Math.min(.85,candidate.shot.power+delta)),signature=[power,vertical].join(':');
      if(seen.has(signature))return [];seen.add(signature);
      return [{...candidate,...nomination(state,candidate.targetIndex),parentCandidateId:candidate.id,label:'进攻走位微调',
        executionRepair:index<3&&boundary?{...boundary,referenceReachedPower:boundary.reachedPower}:undefined,
        shot:{...candidate.shot,power,side:0,vertical,elevation:vertical<0?.025*Math.PI:0}}];
    });
  }
  function multiBanks(state,cue,on) {
    const b=state.bounds;if(!b)return [];
    const r=radius(cue),walls=[['x',b.minX+r],['x',b.maxX-r],['z',b.minZ+r],['z',b.maxZ-r]],routes=[];
    function trace(target,sequence) {
      const mirror={x:target.x,z:target.z};
      for(const index of sequence.slice().reverse()){const [axis,value]=walls[index];mirror[axis]=2*value-mirror[axis];}
      const direction=unit(cue,mirror);if(!direction)return;
      let point=cue,ray={...direction},travel=0;
      for(const index of sequence){
        const [axis,value]=walls[index],other=axis==='x'?'z':'x';
        const t=(value-point[axis])/ray[axis];if(!Number.isFinite(t)||t<=1e-6)return;
        const contact={x:point.x+t*ray.x,z:point.z+t*ray.z};
        const lo=other==='x'?b.minX+r:b.minZ+r,hi=other==='x'?b.maxX-r:b.maxZ-r;
        if(contact[other]<=lo+1e-5||contact[other]>=hi-1e-5||!clear(state,point,contact,r,[cue.i]))return;
        travel+=t;point=contact;ray[axis]*=-1;
      }
      if(!clear(state,point,target,r,[cue.i,target.i]))return;
      travel+=distance(point,target);
      routes.push({kind:'escape',targetIndex:target.i,label:sequence.length===2?'两库解球':'三库解球',direction,travel,priority:1/(.1+travel)});
    }
    for(const depth of [2,3]){
      function enumerate(sequence){
        if(sequence.length===depth){for(const target of on)trace(target,sequence);return;}
        for(let w=0;w<4;w++)if(w!==sequence[sequence.length-1])enumerate([...sequence,w]);
      }
      enumerate([]);
    }
    return roundRobin(routes.sort((a,b)=>b.priority-a.priority),r=>r.label).slice(0,32);
  }
  function escapeSeeds(state) {
    const paths=escapes.propose(state,targets(state));
    const trapped=paths.length>0&&paths.every(p=>!p.direct&&p.length<.08);
    // If completely enclosed, try several genuine lines to the ball on.
    // More speed cannot open a corridor before the first contact.
    const lines=paths.slice(0,trapped?6:18);
    const seeds=lines.map(({angle,target,rails,route,effort})=>({
      kind:'escape',targetIndex:target.i,...nomination(state,target.i),label:route==='away'?'贴球打离':'解球路线',
      route,rails,shot:{direction:{x:Math.cos(angle),z:Math.sin(angle)},
        power:Math.min(.82,.185+.039*effort+.011*rails),side:0,vertical:0,elevation:0}
    }));
    if(!trapped)for(const c of seeds.slice(0,5))for(const side of [-.32,.32])
      seeds.push({...c,shot:{...c.shot,side}});
    return seeds;
  }
  function approach(state,seed,r) {
    const cue=state.balls.find(b=>active(b)&&b.n===0);
    const target=targets(state).find(b=>b.i===seed.targetIndex);
    if(!cue||!target)return null;
    const end=r.balls?.find(b=>b.n===0)??r.nextBalls?.find(b=>b.n===0);
    const path=escapes.approach(cue,target,r.contacts||[],end);
    return {...path,miss:Math.max(0,path.gap-radius(cue)-radius(target))};
  }
  function generateRecovery(state,options={}) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);if(!cue)return [];
    const routes=options.multiCushion?multiBanks(state,cue,targets(state)):[];
    for(const target of options.multiCushion?[]:targets(state)){
      const d=unit(cue,target);if(!d)continue;
      for(const thin of [0,-.92,.92]){
        const aim={x:target.x-d.z*thin*(radius(cue)+radius(target)),z:target.z+d.x*thin*(radius(cue)+radius(target))};
        if(clear(state,cue,aim,radius(cue),[cue.i,target.i]))routes.push({kind:'escape',targetIndex:target.i,label:thin?'薄球解球微调':'直接解球微调',direction:unit(cue,aim)});
      }
      routes.push(...banks(state,cue,target));
    }
    const result=[],seen=new Set();
    const variants=options.multiCushion?[.67,.85,.39].flatMap(power=>routes.map(route=>({route,power}))):routes.flatMap(route=>[.19,.39,.67].map(power=>({route,power})));
    for(const offset of [0,-.003,.003])for(const {route,power} of variants){
      if(result.length>=96)return result;
      const a=Math.atan2(route.direction.z,route.direction.x)+offset;
      const key=[a.toFixed(5),power,route.targetIndex].join(':');if(seen.has(key))continue;seen.add(key);
      const {direction,...meta}=route;
      result.push({...meta,...nomination(state,route.targetIndex),shot:{direction:{x:Math.cos(a),z:Math.sin(a)},power,side:0,vertical:0,elevation:0}});
    }
    return result;
  }
  function opportunity(state,mask) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);
    if(!cue||!mask)return {chance:0,lanes:0};
    const routes=attackRoutes(state,cue,targets(state,mask,null));
    return {chance:routes.length?Math.max(...routes.map(r=>r.priority)):0,lanes:routes.length};
  }
  function evaluate(state,candidate,trialResult) {
    const adjudication=trialResult.adjudication;
    const scoreDelta=Number.isFinite(adjudication.score)?adjudication.score:0;
    const next={...state,balls:trialResult.nextBalls||[],rules:{ballOn:adjudication.nextBallOn}};
    const cue=next.balls.find(b=>active(b)&&b.n===0),on=targets(next,adjudication.nextBallOn,null);
    const scale=state.bounds?Math.hypot(state.bounds.maxX-state.bounds.minX,state.bounds.maxZ-state.bounds.minZ):1;
    const separation=cue&&on.length?Math.min(...on.map(b=>distance(cue,b)))/Math.max(scale,1e-9):0;
    const incoming=opportunity(next,adjudication.nextBallOn);
    const root=state.rootPlayerIndex??state.rules?.playerIndex??0,actor=state.rules?.playerIndex??0;
    const nextActor=trialResult.nextContext?.playerIndex??trialResult.nextSnapshot?.rules?.playerIndex??(adjudication.continueBreak?actor:1-actor);
    const stays=nextActor===root;
    const features={scoreDelta,cueSafety:separation,targetSeparation:separation,
      opponentChance:stays?0:incoming.chance,nextChance:stays?incoming.chance:0,
      laneAvailability:incoming.lanes};
    const netPoints=scoreDelta*(actor===root?1:-1),futureValue=Math.min(7,incoming.chance*3)*(stays?1:-1);
    Object.assign(features,{netPoints,futureValue,nextPlayerIndex:nextActor});
    return {score:netPoints+futureValue,netPoints,futureValue,terminalValue:0,features};
  }
  function positionSectors(state,target,limit=4,ignoredIds=[]) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);if(!cue||!target)return [];
    const out=[],b=state.bounds;
    for(let p=0;p<(state.pockets||[]).length;p++){
      const pocket=state.pockets[p],toward=unit(target,pocket);if(!toward||!pocketAccepts(target,pocket)||!clear(state,target,pocket,radius(target),[cue.i,target.i,...ignoredIds]))continue;
      for(const offset of [0,-.35,.35])for(const length of [.24,.42]){
        const angle=Math.atan2(-toward.z,-toward.x)+offset,axis={x:Math.cos(angle),z:Math.sin(angle)};
        const centre={x:target.x+axis.x*length,z:target.z+axis.z*length};
        if(b&&(centre.x<b.minX+radius(cue)||centre.x>b.maxX-radius(cue)||centre.z<b.minZ+radius(cue)||centre.z>b.maxZ-radius(cue)))continue;
        const ghost={x:target.x+axis.x*(radius(cue)+radius(target)),z:target.z+axis.z*(radius(cue)+radius(target))};
        if(!clear(state,centre,ghost,radius(cue),[cue.i,target.i,...ignoredIds]))continue;
        out.push({id:`sector-${target.i}-${p}-${length}-${offset}`,targetId:target.i,pocketIndex:p,origin:{x:target.x,z:target.z},axis,centre,distance:length,minDistance:Math.max(.09,length-.12),maxDistance:length+.12,angleTolerance:.15,arrivalTolerance:.75,priority:1/(.2+distance(target,pocket)+length+Math.abs(offset)*.15)});
      }
    }
    return out.sort((a,b)=>b.priority-a.priority).slice(0,limit);
  }
  function sectorCheck(cue,sector,trace) {
    if(!cue||!sector)return {met:false,distance:null,angle:null,arrivalAligned:false};
    const dx=cue.x-sector.origin.x,dz=cue.z-sector.origin.z,length=Math.hypot(dx,dz);
    const angle=length>1e-9?Math.acos(Math.max(-1,Math.min(1,(dx*sector.axis.x+dz*sector.axis.z)/length))):Math.PI;
    let arrivalAngle=null;
    if(Array.isArray(trace))for(let j=trace.length-2;j>=0;j--){const a=trace[j];if(!Number.isFinite(a.x)||!Number.isFinite(a.z))continue;const d=Math.hypot(cue.x-a.x,cue.z-a.z);if(d<.015)continue;
      arrivalAngle=Math.acos(Math.max(-1,Math.min(1,Math.abs(((cue.x-a.x)*sector.axis.x+(cue.z-a.z)*sector.axis.z)/d))));break;}
    const inSector=length>=sector.minDistance&&length<=sector.maxDistance&&angle<=sector.angleTolerance;
    const arrivalAligned=arrivalAngle!==null&&arrivalAngle<=sector.arrivalTolerance;
    return {met:inSector,inSector,distance:length,angle,arrivalAngle,arrivalAligned};
  }
  function transitionGraph(state,limit=12) {
    const balls=(state.balls||[]).filter(active),cue=balls.find(b=>b.n===0),allReds=balls.filter(b=>b.n===1),colours=balls.filter(b=>b.n>=2),edges=[];
    const open=cue?attackRoutes(state,cue,allReds):[],openIds=new Set(open.map(r=>r.targetIndex));
    const pocketableReds=allReds.filter(b=>(state.pockets||[]).some(p=>pocketAccepts(b,p)&&clear(state,b,p,radius(b),[cue?.i,b.i]))||openIds.has(b.i))
      .sort((a,b)=>Number(openIds.has(b.i))-Number(openIds.has(a.i))||
        Math.min(...(state.pockets||[{x:0,z:0}]).map(p=>distance(a,p)))-Math.min(...(state.pockets||[{x:0,z:0}]).map(p=>distance(b,p))));
    const toReds=(pocketableReds.length?pocketableReds:allReds).slice(0,6);
    const fromReds=state.rules?.ballOn===2&&openIds.size?allReds.filter(b=>openIds.has(b.i)).slice(0,5):toReds;
    const poolReds=[...new Map([...fromReds,...toReds].map(b=>[b.i,b])).values()];
    const sectorTargets=[...poolReds,...colours],ignoredIds=sectorTargets.map(b=>b.i);
    const sectorsById=new Map(sectorTargets.map(b=>[b.i,positionSectors(state,b,24,ignoredIds)]));
    // All sectors aimed at one pocket share this geometry; keep caches private to this call.
    const pocketGeometry=new Map();
    for(const from of [...fromReds,...colours])for(const to of from.n===1?colours:toReds){
      const sectors=sectorsById.get(to.i);if(!sectors?.length)continue;
      let byPocket=pocketGeometry.get(to);if(!byPocket){byPocket=new Map();pocketGeometry.set(to,byPocket);}
      const pocketClear=new Map(),excluded=[cue.i,to.i,from.i];
      for(const sector of sectors){
        const p=sector.pocketIndex;let path=byPocket.get(p);
        if(!path){const pocket=state.pockets[p],toward=unit(to,pocket);
          path={pocket,ghost:{x:to.x-toward.x*(radius(cue)+radius(to)),z:to.z-toward.z*(radius(cue)+radius(to))}};byPocket.set(p,path);}
        const {pocket,ghost}=path;
        let laneClear=pocketClear.get(p);
        if(laneClear===undefined){laneClear=clear(state,to,pocket,radius(to),excluded);pocketClear.set(p,laneClear);}
        if(!laneClear||!clear(state,sector.centre,ghost,radius(cue),excluded))continue;
        const travel=distance(from,sector.centre);edges.push({fromId:from.i,toId:to.i,sectorId:sector.id,sector,priority:sector.priority/(.2+travel)});}}
    const ranked=edges.sort((a,b)=>b.priority-a.priority),out=[];
    for(const from of [...fromReds,...colours])out.push(...ranked.filter(e=>e.fromId===from.i).slice(0,2));
    for(const edge of out.filter(e=>fromReds.some(b=>b.i===e.fromId))){const successor=out.find(e=>e.fromId===edge.toId&&e.toId!==edge.fromId);edge.successor=successor?{fromId:successor.fromId,toId:successor.toId,sectorId:successor.sectorId}:null;}
    return out.sort((a,b)=>b.priority-a.priority).slice(0,limit);
  }
  function shadowZones(state,on=targets(state)) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0),out=[],bounds=state.bounds;if(!cue)return out;
    for(const blocker of (state.balls||[]).filter(b=>active(b)&&b.n>0&&!on.some(t=>t.i===b.i)))for(const target of on){
      const axis=unit(target,blocker);if(!axis)continue;
      let visibleTarget=null;
      for(const length of [.10,.22,.36]){const centre={x:blocker.x+axis.x*length,z:blocker.z+axis.z*length};
        if(bounds&&(centre.x<bounds.minX+radius(cue)||centre.x>bounds.maxX-radius(cue)||centre.z<bounds.minZ+radius(cue)||centre.z>bounds.maxZ-radius(cue)))continue;
        const shadowCue={...cue,...centre};
        let hidden=true;
        if(visibleTarget&&edgeVisibility(state,shadowCue,visibleTarget,true)!==0)hidden=false;
        else for(const t of on){if(t===visibleTarget)continue;if(edgeVisibility(state,shadowCue,t,true)!==0){visibleTarget=t;hidden=false;break;}}
        if(hidden){out.push({id:`shadow-${blocker.i}-${target.i}-${length}`,hideBehindBallId:blocker.i,centre,radius:.045});if(out.length===12)return out;}}}
    return out;
  }
  function edgeVisibility(state,cue,target,stopAtFirst) {
    const length=distance(cue,target);if(!(length>1e-9))return 0;
    const cueRadius=radius(cue),r=cueRadius+radius(target),excluded=[cue.i,target.i];
    if(length<=r)return clear(state,cue,target,cueRadius,excluded)?2:0;
    const tangent=Math.asin(Math.min(1,r/length)),angle=Math.atan2((target.z-cue.z)/length,(target.x-cue.x)/length),travel=Math.sqrt(length*length-r*r);
    let visible=0;
    for(let sign=-1;sign<=1;sign+=2){const a=angle+sign*tangent,contact={x:cue.x+Math.cos(a)*travel,z:cue.z+Math.sin(a)*travel};if(clear(state,cue,contact,cueRadius,excluded)){visible++;if(stopAtFirst)return visible;}}
    return visible;
  }
  function visibleEdges(state,cue,target) { return edgeVisibility(state,cue,target,false); }

  return {generate,generateRecovery,escapeSeeds,approach,refine,roundRobin,routeKey,diverse,softContacts,targets,plantRoutes,doubleRoutes,attackRoutes,opportunity,clear,evaluate,positionSectors,transitionGraph,sectorCheck,shadowZones,visibleEdges,thinContact,returnPace};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLSearchGeometry;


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


/* Execution uncertainty calibrated against a fixed native-physics practice shot,
 * not a measured professional-player skill distribution.
 * describe is deterministic. perturb draws three uniform samples once and
 * returns a coherent native-compatible shot; search and delivery share it.
 */
const PCOLShotSkill = (() => {
  // Club's 9/100 target is an untested inverse-width estimate from the 5/100
  // calibration (.01026 * 5 / 9); it is not a measured pot probability.
  const profiles={club:{angle:.0057,power:.01728,vertical:.0324},strong:{angle:.0010098,power:.00972,vertical:.0216},expert:{angle:.00053568,power:.0054,vertical:.01296}};
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
  const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
  function range(state,candidate) {
    const cue=state.balls?.find(b=>b.n===0&&b.active!==false),target=state.balls?.find(b=>b.i===candidate.targetIndex);
    const pocket=state.pockets?.[candidate.pocketIndex],b=state.bounds;
    const scale=b?Math.hypot(b.maxX-b.minX,b.maxZ-b.minZ):4;
    const travel=candidate.travel??(cue&&target?distance(cue,target)+(pocket?distance(target,pocket):0):0);
    return travel>scale*.5?'long':'standard';
  }
  function forPlayer(state,actor=state.rules?.playerIndex) {
    if(state.opponentModel?.playerIndex===actor)return state.opponentModel;
    return actor===(state.skillPlayerIndex??state.rootPlayerIndex??state.rules?.playerIndex)?state.skill:state.opponentSkill;
  }
  function describe(state,candidate,level='strong') {
    const profile=typeof level==='object'&&level?level:profiles[level]||profiles.strong;
    const cue=state.balls?.find(b=>b.n===0&&b.active!==false);
    const target=state.balls?.find(b=>b.i===candidate.targetIndex);
    const pocket=state.pockets?.[candidate.pocketIndex];
    const bounds=state.bounds;
    const scale=bounds?Math.max(.1,Math.hypot(bounds.maxX-bounds.minX,bounds.maxZ-bounds.minZ)):3.6;
    const travel=cue&&target?distance(cue,target)/scale:.3;
    let cut=0;
    if(target&&pocket) {
      const d=distance(target,pocket),direction=candidate.shot.direction;
      if(d>1e-9)cut=1-clamp((direction.x*(pocket.x-target.x)+direction.z*(pocket.z-target.z))/d,0,1);
    }
    const railGap=cue&&bounds?Math.min(cue.x-bounds.minX,bounds.maxX-cue.x,cue.z-bounds.minZ,bounds.maxZ-cue.z):Infinity;
    const rail=Number.isFinite(railGap)?clamp(1-railGap/Math.max(.06,(cue.r||.026)*4),0,1):0;
    const power=clamp(candidate.shot.power,0,1),difficulty=clamp(travel*.65+cut*.7+power*.2+rail*.3,0,1);
    const angle=range(state,candidate)==='long'?(profile.longAngle??profile.angle):profile.angle;
    return {level:typeof level==='object'?(profile.kind||'human-estimate'):profiles[level]?level:'strong',difficulty,distance:travel,cut,rail,
      angleSigma:angle*(1+travel*2+cut*2+rail),
      powerSigma:profile.power*(1+travel+power+rail*.5),
      verticalSigma:profile.vertical*(1+power+rail)};
  }
  function perturb(shot,descriptor,random=Math.random) {
    // Uniform zero-mean error with the requested standard deviation.
    // Angular accuracy is independent of the power and spin error profiles.
    const sample=sigma=>(clamp(random(),0,1)*2-1)*Math.sqrt(3)*sigma;
    const angle=Math.atan2(shot.direction.z,shot.direction.x)+sample(descriptor.angleSigma);
    const power=clamp(shot.power+sample(descriptor.powerSigma),0,1);
    const vertical=clamp((shot.vertical||0)+sample(descriptor.verticalSigma),-1,1);
    return {...shot,direction:{x:Math.cos(angle),z:Math.sin(angle)},power,vertical,side:shot.side||0,
      elevation:vertical<0?.025*Math.PI:0};
  }
  // Common, stratified coordinates for comparisons. Each new pair changes all
  // three axes; actual delivery still draws independent uniform errors.
  function coordinates(index) {
    const pairs=[[.25,.25,.75],[1/12,7/12,5/12],[5/12,1/12,1/12]];
    const row=pairs[Math.floor(index/2)%pairs.length];
    return index%2?row.map(v=>1-v):row;
  }
  return {describe,perturb,coordinates,forPlayer,range};
})();

/* Geometric development intentions only; the native trial must prove the cannon and continuation. */
const PCOLDevelopment = (() => {
  const active=b=>b.active!==false&&Number.isFinite(b.x)&&Number.isFinite(b.z);
  const r=b=>Number.isFinite(b.r)&&b.r>0?b.r:.026;
  const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
  const unit=v=>{const d=Math.hypot(v.x,v.z);return d>1e-8?{x:v.x/d,z:v.z/d}:null;};
  function generate(state,geometry) {
    const balls=(state.balls||[]).filter(active),cue=balls.find(b=>b.n===0);
    if(!cue||!geometry?.attackRoutes||!geometry?.targets||!geometry?.clear)return [];
    const reds=balls.filter(b=>b.n===1),remaining=new Set(reds),clusters=[];
    while(remaining.size){
      const first=remaining.values().next().value,group=[first];remaining.delete(first);
      for(let i=0;i<group.length;i++)for(const b of remaining)if(dist(group[i],b)<=1.55*(r(group[i])+r(b))){group.push(b);remaining.delete(b);}
      if(group.length>=2)clusters.push(group);
    }
    if(!clusters.length)return [];
    const routes=geometry.attackRoutes(state,cue,geometry.targets(state));
    const insuranceRoutes=geometry.attackRoutes(state,cue,reds),result=[];
    for(const route of routes){
      const target=balls.find(b=>b.i===route.targetIndex),pocket=state.pockets?.[route.pocketIndex];
      if(!target||!pocket)continue;
      const normal=unit({x:pocket.x-target.x,z:pocket.z-target.z}),incoming=unit(route.direction);
      if(!normal||!incoming)continue;
      const projection=incoming.x*normal.x+incoming.z*normal.z;
      const tangent={x:incoming.x-projection*normal.x,z:incoming.z-projection*normal.z};
      const contact={x:target.x-normal.x*(r(cue)+r(target)),z:target.z-normal.z*(r(cue)+r(target))};
      const {direction,...meta}=route;
      const explicit=state.rules?.nominatedColour;
      const nomination=state.rules?.ballOn===252?{nominatedColour:explicit>=2&&explicit<=7?explicit:target.n>=2&&target.n<=7?target.n:2}:{};
      const label=target.n>=2?'借彩球轻拆':'进攻轻拆';
      for(const cluster of clusters){
        if(cluster.some(b=>b.i===target.i))continue;
        const ids=cluster.map(b=>b.i),centre={x:cluster.reduce((s,b)=>s+b.x,0)/cluster.length,z:cluster.reduce((s,b)=>s+b.z,0)/cluster.length};
        const insuranceIds=[...new Set(insuranceRoutes.filter(a=>!ids.includes(a.targetIndex)&&a.targetIndex!==target.i).map(a=>a.targetIndex))];
        let delicateAdded=0;
        for(const vertical of [0,.3,-.3]){
          // Modest axial component is an alignment heuristic, not a spin/trajectory solver.
          const outgoing=unit({x:tangent.x+normal.x*vertical*.35,z:tangent.z+normal.z*vertical*.35});
          if(!outgoing)continue;
          const entries=cluster.map(b=>{const dx=b.x-contact.x,dz=b.z-contact.z,t=dx*outgoing.x+dz*outgoing.z;
            return {b,t,offset:Math.abs(dx*outgoing.z-dz*outgoing.x)};
          }).filter(e=>e.t>r(cue)+r(e.b)&&e.t<1.5&&e.offset<r(cue)+r(e.b)*.8&&e.offset>r(e.b)*.3).sort((a,b)=>a.t-b.t);
          const entry=entries[0];if(!entry)continue;
          // Approach an exposed edge: reject a line aimed deeply through the cluster centre.
          const centreOffset=Math.abs((centre.x-contact.x)*outgoing.z-(centre.z-contact.z)*outgoing.x);
          if(centreOffset<r(entry.b)*.65)continue;
          const endpoint={x:contact.x+outgoing.x*Math.max(0,entry.t-(r(cue)+r(entry.b))),z:contact.z+outgoing.z*Math.max(0,entry.t-(r(cue)+r(entry.b)))};
          if(!geometry.clear(state,contact,endpoint,r(cue),[cue.i,target.i,entry.b.i]))continue;
          const base=Math.max(.24,Math.min(.62,.23+.045*route.travel+.10*(1-route.cut)+.08*entry.t));
          for(const delta of [0,.07]){
            result.push({...meta,...nomination,label,development:{clusterIds:ids.slice(),entryIndex:entry.b.i,insuranceIds:insuranceIds.slice()},
              shot:{direction:{...route.direction},power:Math.min(.85,base+delta),side:0,vertical,elevation:vertical<0?.025*Math.PI:0}});
            delicateAdded++;
          }
        }
        if((cluster.length>=3||!delicateAdded)&&(route.cut||0)>=.38){
          for(const vertical of [0,-.45,.45,-.3,.3]){
            const outgoing=unit({x:tangent.x+normal.x*vertical*.45,z:tangent.z+normal.z*vertical*.45});
            if(!outgoing)continue;
            const entries=cluster.map(b=>{const dx=b.x-contact.x,dz=b.z-contact.z,t=dx*outgoing.x+dz*outgoing.z;
              return {b,t,offset:Math.abs(dx*outgoing.z-dz*outgoing.x)};
            }).filter(e=>e.t>r(cue)+r(e.b)&&e.t<1.65&&e.offset<r(cue)+r(e.b)*.95).sort((a,b)=>a.t-b.t);
            const entry=entries[0];if(!entry)continue;
            const endpoint={x:contact.x+outgoing.x*Math.max(0,entry.t-(r(cue)+r(entry.b))),z:contact.z+outgoing.z*Math.max(0,entry.t-(r(cue)+r(entry.b)))};
            if(!geometry.clear(state,contact,endpoint,r(cue),[cue.i,target.i,entry.b.i]))continue;
            const powerBase=Math.max(.66,Math.min(.82,.58+.06*route.travel+.08*entry.t));
            for(const delta of [0,.07]){
              result.push({...meta,...nomination,powerSplit:true,label,development:{clusterIds:ids.slice(),entryIndex:entry.b.i,insuranceIds:insuranceIds.slice(),powerSplit:true},
                shot:{direction:{...route.direction},power:Math.min(.85,powerBase+delta),side:0,vertical,elevation:vertical<0?.025*Math.PI:0}});
            }
          }
        }
      }
    }
    return (geometry.diverse?geometry.diverse(result):result).slice(0,16);
  }
  return {generate};
})();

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

/* Compact legal turn options. Geometry scores are proxies; native trials rank shots. */
const PCOLTurnOptions = (() => {
  const active=b=>b.active!==false&&Number.isFinite(b.x)&&Number.isFinite(b.z);
  const radius=b=>b.r>0?b.r:.026;
  const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
  const copy=s=>({...s,balls:(s.balls||[]).map(b=>({...b})),rules:{...s.rules},scores:[...(s.scores||s.rules?.scores||[0,0])]});
  function create({geometry,core}) {
    function placements(state,dArea=state.dArea) {
      if(!dArea)return [];
      const {center,arcDir,diameterDir,radius:R}=dArea;
      const cue=(state.balls||[]).find(b=>b.n===0),r=radius(cue||{}),bounds=state.bounds;
      const positions=[[.72,.12],[-.72,.12],[0,.30],[0,0],[.42,.42],[-.42,.42],[0,.75],[.82,0],[-.82,0]];
      return positions.map(([side,back],i)=>({id:`d-${i}`,x:center.x+R*(side*diameterDir.x+back*arcDir.x),y:center.y??cue?.y??0,z:center.z+R*(side*diameterDir.z+back*arcDir.z)})).filter(p=>{
        const dx=p.x-center.x,dz=p.z-center.z;
        return dx*dx+dz*dz<=R*R+1e-9&&dx*arcDir.x+dz*arcDir.z>=-1e-9&&
          (!bounds||(p.x>=bounds.minX+r&&p.x<=bounds.maxX-r&&p.z>=bounds.minZ+r&&p.z<=bounds.maxZ-r))&&
          !(state.balls||[]).some(b=>b.n>0&&active(b)&&dist(p,b)<r+radius(b)+1e-5);
      });
    }
    function isOpening(state) {
      const rules=state.rules||{},reds=(state.balls||[]).filter(b=>b.n===1&&active(b));
      if(!(rules.inHand>0)||rules.ballOn!==2||!(Number.isFinite(rules.nRounds)&&rules.nRounds<=1)||reds.length!==15)return false;
      const seen=new Set([reds[0].i]);let changed=true;
      while(changed){changed=false;for(const b of reds)if(!seen.has(b.i)&&reds.some(a=>seen.has(a.i)&&dist(a,b)<=1.14*(radius(a)+radius(b)))){seen.add(b.i);changed=true;}}
      return seen.size===15;
    }
    function openingShots(state) {
      if(!isOpening(state))return [];
      const cue=(state.balls||[]).find(b=>b.n===0&&active(b));if(!cue)return [];
      const reds=geometry.targets(state),mean=reds.reduce((p,b)=>({x:p.x+b.x/reds.length,z:p.z+b.z/reds.length}),{x:0,z:0});
      const axis={x:mean.x-cue.x,z:mean.z-cue.z},length=Math.hypot(axis.x,axis.z);if(!length)return [];
      const transverse=b=>(b.x-mean.x)*(-axis.z/length)+(b.z-mean.z)*(axis.x/length);
      const sorted=[...reds].sort((a,b)=>transverse(a)-transverse(b)),result=[];
      for(const power of [.48,.53,.58,.63,.68])for(const thin of [.72,.80,.88])for(const [target,sign] of [[sorted[0],-1],[sorted.at(-1),1]]){
        const d=dist(cue,target),ux=(target.x-cue.x)/d,uz=(target.z-cue.z)/d,offset=(radius(cue)+radius(target))*thin*sign;
        const aim={x:target.x-uz*offset,z:target.z+ux*offset},travel=dist(cue,aim);
        if(!geometry.clear(state,cue,aim,radius(cue),[cue.i,target.i]))continue;
        result.push({kind:'safety',opening:true,targetIndex:target.i,label:'标准薄红球开球',priority:1,shot:{direction:{x:(aim.x-cue.x)/travel,z:(aim.z-cue.z)/travel},power,side:0,vertical:.25,elevation:0}});
      }
      return result;
    }
    function summarize(state) {
      const cue=(state.balls||[]).find(b=>b.n===0&&active(b)),on=geometry.targets(state);
      const bounds=state.bounds,scale=bounds?Math.hypot(bounds.maxX-bounds.minX,bounds.maxZ-bounds.minZ):2;
      const routes=cue?geometry.attackRoutes(state,cue,on):[];
      const qualities=routes.map(r=>Math.max(0,r.cut||0)**1.5/(1+2*(r.travel||0)/scale));
      const nominee=(state.balls||[]).find(b=>b.i===state.rules?.freeBallNominee&&active(b));
      const directMask=nominee?1<<nominee.n:state.rules?.ballOn===252&&state.rules?.nominatedColour?1<<state.rules.nominatedColour:state.rules?.ballOn;
      const direct=cue?core.hasDirectHit(state.balls,directMask,cue):{hasDirectHit:null};
      return {bestPotQuality:Math.max(0,...qualities),possibleTargets:on.length,potRoutes:routes.length,blocked:direct.hasDirectHit===false,directHit:direct.hasDirectHit,
        targetDistance:cue&&on.length?Math.min(...on.map(b=>dist(cue,b)))/scale:0,inHand:state.rules?.inHand>0};
    }
    function nominations(state) {
      const rules=state.rules||{},decline={id:'free-decline',nominee:null,rulesOverride:{freeBallNominee:null}};
      if(!rules.freeBallAvailable)return [decline];
      const on=new Set(geometry.targets({...state,rules:{...rules,freeBallNominee:null}}).map(b=>b.i));
      const candidates=(state.balls||[]).filter(b=>b.n>0&&active(b)&&!on.has(b.i)).map(b=>{
        const rulesOverride={freeBallNominee:b.i};
        const features=summarize({...state,rules:{...rules,...rulesOverride}});
        return {id:`free-${b.i}`,nominee:b.i,rulesOverride,features,preorder:features.bestPotQuality};
      }).sort((a,b)=>b.preorder-a.preorder);
      return [decline,...candidates.slice(0,6)];
    }
    function foulChoices(state,pending) {
      if(!pending)return [];
      const incoming=1-pending.offender,before=pending.before.context||pending.before.rules||{};
      return ['continue','again',...(pending.miss?['restore']:[])].map(action=>{
        const next=copy(state),rules=next.rules;
        if(action==='restore')next.balls=pending.before.balls.map(b=>({...b}));
        rules.playerIndex=action==='continue'?incoming:pending.offender;
        // At the position left, either player starts a fresh turn. Only a
        // replacement after a miss restores the pre-stroke ball on.
        rules.ballOn=action==='restore'?before.ballOn:pending.result.nextBallOn;
        // A replacement fixes the cue-ball at the point actually struck, even on a break-off.
        rules.inHand=action==='restore'?0:(pending.result.requiresInHand?2:state.rules?.inHand||0);
        rules.freeBallAvailable=action==='continue'&&Boolean(state.rules?.freeBallAvailable);
        rules.freeBallNominee=null;rules.nominatedColour=null;rules.nominationSource=null;
        rules.freeBallReview=action==='continue'&&Boolean(state.rules?.freeBallReview);
        rules.freeBallDeclined=false;rules.scores=[...next.scores];
        next.remainingPoints=core.remainingPoints(next.balls,rules.ballOn,{freeBall:rules.freeBallAvailable});
        const features=summarize(next);
        return {id:action,action,state:next,features,score:null};
      });
    }
    return {placements,isOpening,openingShots,nominations,foulChoices,summarize};
  }
  return {create};
})();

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

const PCOLDecisionWorkerSource = "/* Per-stroke Float64 trajectory. Native ball identity/radius are immutable;\n * every physics/contact sample retains position and active state unchanged.\n * Object rows are materialized only for explicit external trace exports. */\nconst PCOLShotTrace = (() => {\n  function createPool({maxBytes=8*1024*1024,maxChunks=128}={}) {\n    maxBytes=Number.isFinite(maxBytes)?Math.max(0,Math.floor(maxBytes)):8*1024*1024;\n    maxChunks=Number.isFinite(maxChunks)?Math.max(0,Math.floor(maxChunks)):128;\n    const buckets=new Map(),leased=new WeakSet();\n    let pooledBytes=0,pooledChunks=0,activeBytes=0,activeChunks=0,allocations=0,reuses=0;\n    function acquire(size) {\n      const bucket=buckets.get(size);\n      let data=bucket?.pop();\n      if(data){pooledBytes-=data.byteLength;pooledChunks--;reuses++;if(!bucket.length)buckets.delete(size);}\n      else{data=new Float64Array(size);allocations++;}\n      leased.add(data);activeBytes+=data.byteLength;activeChunks++;\n      return data;\n    }\n    function release(data) {\n      if(!leased.delete(data))return false;\n      activeBytes-=data.byteLength;activeChunks--;\n      if(pooledChunks<maxChunks&&pooledBytes+data.byteLength<=maxBytes){\n        let bucket=buckets.get(data.length);if(!bucket)buckets.set(data.length,bucket=[]);\n        bucket.push(data);pooledBytes+=data.byteLength;pooledChunks++;\n      }\n      return true;\n    }\n    return {acquire,release,clear(){buckets.clear();pooledBytes=0;pooledChunks=0;},\n      stats:()=>({maxBytes,maxChunks,pooledBytes,pooledChunks,activeBytes,activeChunks,allocations,reuses})};\n  }\n  const pool=createPool();\n  function create(nativeBalls, {cap = 15000, seconds = false, chunkSize = 128, pool:owner=pool} = {}) {\n    const metadata = nativeBalls.map(b => ({i:b.index,n:b.number,r:b.radius}));\n    const slots = new Map();\n    for(let i=0;i<metadata.length;i++)if(!slots.has(metadata[i].i))slots.set(metadata[i].i,i);\n    const stride = 1 + 4*metadata.length, chunks = [];\n    const last = {t:0,x:0,y:0,z:0};\n    let length = 0,released=false;\n    function assertOwned(){if(released)throw new Error('Shot trace has been released');}\n    function sample(balls, time) {\n      assertOwned();\n      if(length >= cap)return null;\n      const chunkIndex = Math.floor(length/chunkSize), offset = (length%chunkSize)*stride;\n      let data = chunks[chunkIndex];\n      if(!data)data=chunks[chunkIndex]=owner.acquire(Math.min(chunkSize,cap-chunkIndex*chunkSize)*stride);\n      data[offset]=time;\n      for(let i=0;i<metadata.length;i++) {\n        const b=balls[i],p=b.position,k=offset+1+i*4;\n        data[k]=p.x;data[k+1]=p.y;data[k+2]=p.z;data[k+3]=b.active===false?0:1;\n      }\n      last.t=length++;last.x=data[offset+1];last.y=data[offset+2];last.z=data[offset+3];\n      return last;\n    }\n    function readCue(index, out = {}) {\n      assertOwned();\n      const data=chunks[Math.floor(index/chunkSize)],offset=(index%chunkSize)*stride;\n      out.t=index;out.x=data[offset+1];out.y=data[offset+2];out.z=data[offset+3];\n      if(seconds)out.seconds=data[offset];\n      return out;\n    }\n    function readBall(index, fallback, out = {}) {\n      assertOwned();\n      const slot=slots.get(fallback.i);\n      if(slot===undefined){Object.assign(out,fallback);out.active=false;return out;}\n      const data=chunks[Math.floor(index/chunkSize)],offset=(index%chunkSize)*stride+1+slot*4;\n      const m=metadata[slot];\n      out.i=m.i;out.n=m.n;out.r=m.r;\n      out.x=data[offset];out.y=data[offset+1];out.z=data[offset+2];out.active=data[offset+3]!==0;\n      return out;\n    }\n    // Segment ranges whose endpoints are not both on the cloth. Scan the cue\n    // height directly once; jump adjudication then visits every sample in\n    // these ranges without decoding each ball throughout the grounded path.\n    function airborneSpans(floor) {\n      assertOwned();\n      const spans=[];\n      let previousY=0,start=-1,index=0;\n      for(const data of chunks) {\n        const count=Math.min(chunkSize,length-index);\n        for(let k=0;k<count;k++,index++) {\n          const y=data[k*stride+2];\n          if(index>0) {\n            if(!(previousY<=floor&&y<=floor)){if(start<0)start=index-1;}\n            else if(start>=0){spans.push(start,index-1);start=-1;}\n          }\n          previousY=y;\n        }\n      }\n      if(start>=0)spans.push(start,length-1);\n      return spans;\n    }\n    function toArray() {\n      assertOwned();\n      const rows=new Array(length);\n      for(let i=0;i<length;i++) {\n        const row=readCue(i);\n        row.balls=metadata.map(b=>readBall(i,b));rows[i]=row;\n      }\n      return rows;\n    }\n    function toCueArray() {\n      assertOwned();\n      const rows=new Array(length),point={};\n      for(let i=0;i<length;i++) {\n        readCue(i,point);rows[i]={t:point.t,x:point.x,z:point.z};\n      }\n      return rows;\n    }\n    function release() {\n      if(released)return false;\n      released=true;for(const data of chunks)if(data)owner.release(data);\n      chunks.length=0;length=0;return true;\n    }\n    return {get length(){return length;},get released(){return released;},sample,readCue,readBall,airborneSpans,toArray,toCueArray,toJSON:toArray,release};\n  }\n  return {create,createPool,poolStats:pool.stats};\n})();\n\n/* PCOL rule helpers. x/z are cloth coordinates; y is height. No game mutation.\n * WPBSA 2024-25: definitions 17/20/21, play 3/4/7/8/11/12/14.\n * https://wpbsa.com/wp-content/uploads/2198_WPBSA-Rulebook-2024-25.pdf\n */\nconst PCOLCore = (() => {\n  'use strict';\n  const RADIUS = 0.02625;\n  const RED = 2, COLOUR_ALL = 252;\n  const FOUL = Object.freeze({MISS:1, FIRST_HIT:2, POTTING:4, CUE_POTTED:8, OFF_TABLE:16, JUMP:32, FREE_BALL_SNOOKER:64, PUSH:128, DOUBLE_HIT:256});\n  // Referee tolerance: the observed 0.188 mm resting gap counts as touching.\n  // Keep physical spotting clearance independent of this judgement tolerance.\n  const CONTACT_EPS = 1e-5, TOUCH_EPS = 2e-4;\n  const unique = a => [...new Set(a)];\n  const radius = (b, fallback = RADIUS) => b.r > 0 ? b.r : fallback;\n  const hypot2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);\n  const active = b => b.active !== false;\n  const ballOnNumbers = mask => [1,2,3,4,5,6,7].filter(n => (mask & (1 << n)) !== 0);\n\n  // PCOL's x axis runs from Baulk to the black end. Leave a small gap beyond\n  // the touching tolerance, and only consider Baulk after the top side is full.\n  function pinkRespotX(balls, pink, minX, maxX) {\n    const intervals=[];\n    for(const b of balls){\n      if(!active(b)||b.i===pink.i)continue;\n      const rr=radius(pink)+radius(b)+2*CONTACT_EPS;\n      const across=(b.y-pink.y)**2+(b.z-pink.z)**2;\n      if(across>=rr*rr)continue;\n      const half=Math.sqrt(rr*rr-across);\n      intervals.push([b.x-half,b.x+half]);\n    }\n    intervals.sort((a,b)=>a[0]-b[0]);\n    const blocked=[];\n    for(const range of intervals){\n      const last=blocked[blocked.length-1];\n      if(last&&range[0]<last[1])last[1]=Math.max(last[1],range[1]);\n      else blocked.push(range);\n    }\n    let x=pink.x;\n    for(const [left,right] of blocked){\n      if(x<=left)break;\n      if(x<right)x=right;\n    }\n    if(x<=maxX)return x;\n    x=pink.x;\n    for(let i=blocked.length-1;i>=0;i--){\n      const [left,right]=blocked[i];\n      if(x>=right)break;\n      if(x>left)x=left;\n    }\n    return x>=minX?x:null;\n  }\n\n  function touchingStatus({balls,ballOn,nominatedColour=null,freeBallNominee=null}) {\n    const cue=balls.find(b=>b.n===0 && active(b));\n    const touched=cue?balls.filter(b=>b.n>0 && active(b) && Math.hypot(cue.x-b.x,cue.y-b.y,cue.z-b.z)<=radius(cue)+radius(b)+TOUCH_EPS):[];\n    const on=ballOn===COLOUR_ALL?(nominatedColour?[nominatedColour]:[]):ballOnNumbers(ballOn);\n    const eligible=freeBallNominee!=null?touched.filter(b=>b.i===freeBallNominee):touched.filter(b=>on.includes(b.n));\n    return {indices:touched.map(b=>b.i),eligibleIndices:eligible.map(b=>b.i),deemedHit:eligible.length>0,requiresColourDeclaration:ballOn===COLOUR_ALL && touched.some(b=>b.n>=2),tolerance:TOUCH_EPS};\n  }\n\n  function remainingPoints(balls, ballOn, {freeBall = false} = {}) {\n    if (!ballOn || ballOn === 65535) return 0;\n    const live = balls.filter(b => active(b) && b.n > 0);\n    const reds = live.filter(b => b.n === 1).length;\n    let maximum = reds || ballOn === COLOUR_ALL ? reds * 8 + 27 + (ballOn === COLOUR_ALL ? 7 : 0) : live.filter(b => b.n >= 2).reduce((sum,b) => sum+b.n,0);\n    if (freeBall) maximum += ballOn === RED ? 8 : ballOn === COLOUR_ALL ? 7 : ballOnNumbers(ballOn)[0] || 0;\n    return maximum;\n  }\n\n  // User-requested optional concession threshold, not a mandatory match rule.\n  function concessionStatus({balls, ballOn, scores, playerIndex, freeBall = false, threshold = 1}) {\n    const maximum = remainingPoints(balls,ballOn,{freeBall});\n    const valid = scores.length === 2 && (playerIndex === 0 || playerIndex === 1) && ballOn > 0 && ballOn !== 65535;\n    const deficit = valid ? scores[1-playerIndex]-scores[playerIndex] : 0;\n    const excess = deficit-maximum;\n    return {eligible:valid && excess >= threshold,playerIndex,remaining:maximum,deficit,excess,threshold};\n  }\n\n  /** User-customised early finish, separate from the official final-black rule.\n   * Supply settled post-stroke balls/scores, including foul penalties and respots.\n   * A known free-ball opportunity adds its possible points; unresolved review\n   * cannot establish an early finish. Omit actor/continueBreak for a stable turn.\n   * At 17 over only the leader's legal scoring break may continue. The separate\n   * blackLeadThreshold is a score lead (default 8), not points over the table.\n   * On the last Black, playerIndex is the incoming player: the leader keeps\n   * their shot, including after potting Pink; the trailing player's turn ends it.\n   */\n  function earlyFrameOutcome({balls,ballOn,scores,playerIndex=null,actor=null,continueBreak=false,freeBall=false,freeBallReview=false,threshold=17,blackLeadThreshold=8}) {\n    if(!Array.isArray(balls)||!Array.isArray(scores)||scores.length!==2||!scores.every(Number.isFinite)||\n      !ballOn||ballOn===65535||freeBallReview||freeBall==null||scores[0]===scores[1])return null;\n    const winner=scores[0]>scores[1]?0:1,loser=1-winner;\n    const deficit=scores[winner]-scores[loser],remaining=remainingPoints(balls,ballOn,{freeBall}),excess=deficit-remaining;\n    const live=balls.filter(b=>b.n>0&&active(b));\n    if(ballOn===128&&live.length===1&&live[0].n===7&&Number.isFinite(blackLeadThreshold)&&deficit>=blackLeadThreshold)\n      return playerIndex===loser?{winner,loser,deficit,remaining,excess,threshold:blackLeadThreshold,reason:'black-lead'}:null;\n    if(Number.isFinite(threshold)&&excess>=threshold&&!(actor===winner&&continueBreak===true))\n      return {winner,loser,deficit,remaining,excess,threshold,reason:'excess-threshold'};\n    return null;\n  }\n\n  // Earliest intersection of a cue-centre ray with a ball's expanded disc.\n  function rayBlocker(cue, direction, length, b, cueRadius, eps) {\n    const dx = b.x - cue.x, dz = b.z - cue.z;\n    const projection = dx * direction.x + dz * direction.z;\n    const rr = cueRadius + radius(b);\n    const perpendicular2 = dx * dx + dz * dz - projection * projection;\n    if (perpendicular2 >= rr * rr - eps || projection + rr < 0) return false;\n    const enter = projection - Math.sqrt(Math.max(0, rr * rr - perpendicular2));\n    return enter < length - eps && projection + Math.sqrt(Math.max(0, rr * rr - perpendicular2)) > eps;\n  }\n\n  /** Both extreme physical contacts must be available on at least one ball on.\n   * Cushions and other balls on cannot cause a snooker under definition 17.\n   * options.inHand requires an all-positions proof which this helper does not\n   * attempt: it returns null, never true based on a finite sample of the D.\n   * Effective blockers are returned for the free-ball safety restriction.\n   */\n  function isSnookered(balls, ballOn, cuePosition, options = {}) {\n    if (options.inHand) return {snookered:null, indeterminate:true, clearTargets:[], details:[], effectiveSnookeringBalls:[], reason:'All legal cue positions in the D must be considered.'};\n    const cue = cuePosition || balls.find(b => b.n === 0 && active(b));\n    const on = ballOnNumbers(ballOn);\n    const targets = balls.filter(b => active(b) && on.includes(b.n));\n    if (!cue || targets.length === 0) return {snookered:null, indeterminate:true, clearTargets:[], details:[], effectiveSnookeringBalls:[], reason:'Cue position or ball on unavailable.'};\n    const rc = radius(cue, options.radius || RADIUS), eps = options.epsilon || 1e-8;\n    const byIndex = new Map(balls.map(b => [b.i, b]));\n    const blockers = balls.filter(b => active(b) && b.n > 0 && !on.includes(b.n));\n    const nearest = ids => {\n      if (!ids.length) return [];\n      const distances = ids.map(i => hypot2(cue, byIndex.get(i)));\n      const min = Math.min(...distances);\n      return ids.filter((_, k) => Math.abs(distances[k] - min) <= eps);\n    };\n    const details = targets.map(target => {\n      const distance = hypot2(cue, target), rr = rc + radius(target);\n      if (distance <= rr + eps) return {target:target.i, indeterminate:true, leftBlockedBy:[], rightBlockedBy:[], effective:[]};\n      const angle = Math.atan2(target.z - cue.z, target.x - cue.x);\n      const halfAngle = Math.asin(Math.min(1, rr / distance));\n      const travel = Math.sqrt(distance * distance - rr * rr);\n      const edge = sign => {\n        const theta = angle + sign * halfAngle;\n        const direction = {x:Math.cos(theta), z:Math.sin(theta)};\n        return blockers.filter(b => rayBlocker(cue, direction, travel, b, rc, eps)).map(b => b.i);\n      };\n      const leftBlockedBy = edge(1), rightBlockedBy = edge(-1);\n      const effective = unique([...nearest(leftBlockedBy), ...nearest(rightBlockedBy)]);\n      return {target:target.i, leftBlockedBy, rightBlockedBy, effective, clear:leftBlockedBy.length === 0 && rightBlockedBy.length === 0};\n    });\n    const clearTargets = details.filter(d => d.clear).map(d => d.target);\n    const indeterminate = !clearTargets.length && details.some(d => d.indeterminate);\n    const snookered = clearTargets.length ? false : indeterminate ? null : true;\n    let effectiveSnookeringBalls = snookered ? details[0].effective.slice() : [];\n    for (const d of details) effectiveSnookeringBalls = effectiveSnookeringBalls.filter(i => d.effective.includes(i));\n    return {snookered, indeterminate, clearTargets, details, effectiveSnookeringBalls};\n  }\n\n  /** Proves visibility of any part of a legal ball, not both extreme edges.\n   * Ray collision order can only change at disc tangent angles or the angles\n   * of expanded-disc intersections. Test each angular cell plus its boundaries.\n   * This handles arbitrarily narrow positive gaps without a fixed angle grid.\n   */\n  function hasDirectHit(balls, ballOn, cuePosition, options = {}) {\n    const unknown=reason=>({hasDirectHit:null,indeterminate:true,target:null,direction:null,reason});\n    if(options.inHand) return unknown('All legal cue positions in the D must be considered.');\n    const cue=cuePosition || balls.find(b=>b.n===0 && active(b));\n    if(!cue) return unknown('Cue position unavailable.');\n    const on=ballOnNumbers(ballOn), rc=radius(cue,options.radius || RADIUS),eps=options.epsilon || 1e-9;\n    const objects=balls.filter(b=>b.n>0 && active(b));\n    const canHit=b=>options.targetIndex==null?on.includes(b.n):b.i===options.targetIndex;\n    if(!objects.some(canHit)) return unknown('Ball on unavailable.');\n    const circles=objects.map(b=>({b,x:b.x-cue.x,z:b.z-cue.z,r:rc+radius(b)}));\n    const tau=2*Math.PI,normal=a=>(a%tau+tau)%tau;\n    const angles=[];\n    let touching=false;\n    for(const c of circles) {\n      const d=Math.hypot(c.x,c.z);\n      if(d<=c.r+eps){touching=true;continue;}\n      const angle=Math.atan2(c.z,c.x),h=Math.asin(c.r/d);\n      angles.push(normal(angle-h),normal(angle+h),normal(angle));\n    }\n    for(let i=0;i<circles.length;i++) for(let j=i+1;j<circles.length;j++) {\n      const a=circles[i],b=circles[j],dx=b.x-a.x,dz=b.z-a.z,d=Math.hypot(dx,dz);\n      if(d<=eps || d>a.r+b.r+eps || d<Math.abs(a.r-b.r)-eps)continue;\n      const along=(a.r*a.r-b.r*b.r+d*d)/(2*d),height=Math.sqrt(Math.max(0,a.r*a.r-along*along));\n      const x=a.x+along*dx/d,z=a.z+along*dz/d;\n      angles.push(normal(Math.atan2(z+height*dx/d,x-height*dz/d)),normal(Math.atan2(z-height*dx/d,x+height*dz/d)));\n    }\n    angles.sort((a,b)=>a-b);\n    const candidates=angles.slice();\n    for(let i=0;i<angles.length;i++)candidates.push(normal((angles[i]+(i+1<angles.length?angles[i+1]:angles[0]+tau))/2));\n    for(const angle of candidates) {\n      const direction={x:Math.cos(angle),z:Math.sin(angle)};\n      const entries=[];\n      for(const c of circles) {\n        const projection=c.x*direction.x+c.z*direction.z;\n        const discriminant=c.r*c.r-(c.x*c.x+c.z*c.z-projection*projection);\n        if(discriminant < -eps) continue;\n        const root=Math.sqrt(Math.max(0,discriminant)),near=projection-root,far=projection+root;\n        if(far<eps)continue;\n        entries.push({i:c.b.i,n:c.b.n,t:Math.max(0,near)});\n      }\n      if(!entries.length)continue;\n      const nearest=Math.min(...entries.map(e=>e.t));\n      const first=entries.filter(e=>Math.abs(e.t-nearest)<=eps);\n      if(first.every(canHit) && nearest>eps) {\n        const point={x:cue.x+direction.x*nearest,y:cue.y,z:cue.z+direction.z*nearest};\n        if(options.isPathClear && !options.isPathClear(cue,point))continue;\n        return {hasDirectHit:true,indeterminate:false,target:first[0].i,direction,contactPoint:point,reason:'Direct first contact with a ball on is available.'};\n      }\n    }\n    if(touching) return unknown('Cue is touching or overlapping an object; touching-ball ruling required.');\n    return {hasDirectHit:false,indeterminate:false,target:null,direction:null,reason:'Every straight ray to a ball on first meets a ball not on.'};\n  }\n\n  // Rule 14(d) asks for a straight *central* contact. When Reds are on,\n  // other Reds do not conceal a Red's diameter for the purpose of this test.\n  function centralContact(balls,mask,targetIndex,touched,isPathClear) {\n    const cue=balls.find(b=>b.n===0&&active(b));\n    if(!cue)return false;\n    const targets=balls.filter(b=>active(b)&&b.n>0&&(targetIndex!=null?b.i===targetIndex:!!(mask&(1<<b.n))));\n    return targets.some(t=>{\n      if(touched.includes(t.i))return true;\n      const d=hypot2(t,cue),travel=d-radius(cue)-radius(t);\n      if(travel<=TOUCH_EPS)return false;\n      const dx=(t.x-cue.x)/d,dz=(t.z-cue.z)/d;\n      if(isPathClear&&!isPathClear(cue,{x:cue.x+dx*travel,y:cue.y,z:cue.z+dz*travel}))return false;\n      return !balls.some(b=>{\n        if(!active(b)||b.n===0||b.i===t.i||(targetIndex==null&&mask===RED&&b.n===1))return false;\n        const x=b.x-cue.x,z=b.z-cue.z,along=x*dx+z*dz;\n        if(along<=0)return false; // a touching ball behind the ray is played away from\n        const nearest=Math.min(along,travel);\n        return Math.hypot(x-nearest*dx,z-nearest*dz)<=radius(cue)+radius(b)+1e-9;\n      });\n    });\n  }\n\n  function assessMiss({before,result,needsSnookers=false,repeat=false,isPathClear}) {\n    const ordinary={miss:false,reviewMiss:false,fullBall:false};\n    if(!(result.foulCode&(FOUL.MISS|FOUL.FIRST_HIT))||result.touching?.deemedHit)return ordinary;\n    const {balls,context,freeBallNominee}=before,mask=context.ballOn;\n    const on=mask===COLOUR_ALL?before.nominatedColour??result.ballOnUsed:ballOnNumbers(mask)[0];\n    const touched=before.touching||touchingStatus({balls,ballOn:mask,nominatedColour:on,freeBallNominee});\n    const actual=b=>freeBallNominee!=null?b.i===freeBallNominee:b.n===on;\n    if(touched.deemedHit||balls.some(b=>actual(b)&&result.firstHits?.includes(b.i)))return ordinary;\n    // The previous 14(d) call and replacement already established this layout.\n    if(repeat)return {miss:true,reviewMiss:false,fullBall:true};\n    // In ordinary play assume the striker attempted the escape in good faith.\n    if(needsSnookers)return ordinary;\n    const nominee=freeBallNominee!=null?balls.find(b=>b.i===freeBallNominee):null;\n    const eligible=nominee?1<<nominee.n:mask;\n    const fullBall=centralContact(balls,eligible,nominee?.i,touched.indices,isPathClear);\n    const direct=fullBall||hasDirectHit(balls,eligible,undefined,{targetIndex:nominee?.i,isPathClear}).hasDirectHit===true;\n    if(direct)return {miss:true,reviewMiss:false,fullBall};\n    // Failure from the chosen in-hand position cannot prove every point of the D blocked;\n    // bank-shot feasibility, best effort and strength in an impossible escape are referee decisions.\n    return {miss:false,reviewMiss:true,fullBall:false,reviewReason:context.inHand?'in-hand':'effort'};\n  }\n\n  // Nominate BEFORE the stroke from the current horizontal aim, never from its\n  // eventual outcome. A farther ball on the same ray cannot obscure the intent\n  // to hit the nearer ball. Touching/tangent/tied contacts need a declaration.\n  function inferColour(balls, direction) {\n    const unknown = reason => ({colour:null,ballIndex:null,reason});\n    const cue = balls.find(b => b.n === 0 && active(b));\n    const length = Math.hypot(direction?.x, direction?.z);\n    if (!cue || !Number.isFinite(length) || length < 1e-9) return unknown('invalid-aim');\n    const dx = direction.x / length, dz = direction.z / length, entries = [];\n    for (const b of balls) {\n      if (!active(b) || b.n < 1) continue;\n      const x = b.x-cue.x, z = b.z-cue.z, rr = radius(cue)+radius(b);\n      if (Math.hypot(x,z) <= rr+1e-8) return unknown('touching');\n      const projection = x*dx+z*dz;\n      const disc = rr*rr-(x*x+z*z-projection*projection);\n      if (projection <= 0 || disc < -1e-12) continue;\n      entries.push({b,t:projection-Math.sqrt(Math.max(0,disc)),tangent:disc <= 1e-12});\n    }\n    entries.sort((a,b) => a.t-b.t);\n    if (!entries.length) return unknown('no-direct-target');\n    const first = entries[0];\n    if (first.tangent || entries[1] && entries[1].t-first.t < 1e-7) return unknown('ambiguous');\n    if (first.b.n < 2) return unknown('blocked-by-red');\n    return {colour:first.b.n,ballIndex:first.b.i,reason:'direct'};\n  }\n\n  function lerp(a, b, u) { return {x:a.x+(b.x-a.x)*u, y:a.y+(b.y-a.y)*u, z:a.z+(b.z-a.z)*u}; }\n  function sampleBall(sample, b, indexed) {\n    if (!sample.balls) return b;\n    // Only rows whose IDs exactly match every array index may bypass find.\n    // Other rows retain its first-match behavior, including duplicate IDs.\n    const found = indexed && Number.isInteger(b.i) && b.i>=0 && b.i<sample.balls.length ? sample.balls[b.i] : sample.balls.find(v => v.i === b.i);\n    return found || {...b,active:false};\n  }\n  function traceReader(trace) {\n    if(typeof trace.readCue==='function' && typeof trace.readBall==='function')\n      return {length:trace.length,cue:(k,out)=>trace.readCue(k,out),ball:(k,b,out)=>trace.readBall(k,b,out),hasBalls:()=>true,\n        airborneSpans:typeof trace.airborneSpans==='function'?floor=>trace.airborneSpans(floor):null};\n    // Validate only legacy rows actually used by the airborne ranges.\n    // Non-indexed/duplicate IDs retain first-match and missing-ball behavior.\n    const indexedRows=new Uint8Array(trace.length);\n    function ball(k,b) {\n      if(!indexedRows[k]) {\n        const row=trace[k].balls;\n        let indexed=!!row;\n        if(row)for(let i=0;i<row.length;i++)if(!row[i]||row[i].i!==i){indexed=false;break;}\n        indexedRows[k]=indexed?2:1;\n      }\n      return sampleBall(trace[k],b,indexedRows[k]===2);\n    }\n    return {length:trace.length,cue:k=>trace[k],ball,hasBalls:k=>!!trace[k].balls};\n  }\n  function airborneSpans(reader,floor) {\n    if(reader.airborneSpans)return reader.airborneSpans(floor);\n    const spans=[],point={};\n    let previousY=reader.cue(0,point).y,start=-1;\n    for(let k=1;k<reader.length;k++) {\n      const y=reader.cue(k,point).y;\n      if(!(previousY<=floor&&y<=floor)){if(start<0)start=k-1;}\n      else if(start>=0){spans.push(start,k-1);start=-1;}\n      previousY=y;\n    }\n    if(start>=0)spans.push(start,reader.length-1);\n    return spans;\n  }\n  function ballAt(reader, b, t) {\n    const a={},next={},objectA={},objectB={};\n    let j = 0;\n    while (j + 1 < reader.length && reader.cue(j+1,next).t < t) j++;\n    if (j + 1 === reader.length) return reader.ball(j,b,objectA);\n    const current=reader.cue(j,a),following=reader.cue(j+1,next);\n    const u = Math.max(0, Math.min(1, (t-current.t) / (following.t-current.t || 1)));\n    return lerp(reader.ball(j,b,objectA),reader.ball(j+1,b,objectB),u);\n  }\n\n  // Relative swept-disc overlap, retaining only points with the cue above\n  // the object's surface. Merely lifting the cue/using masse is not a foul.\n  function sweptOver(a, b, objectA, objectB, rr, eps, floor=-Infinity) {\n    const py=a.y-objectA.y,vy=b.y-objectB.y-py,endY=py+vy;\n    // Use the same relative-height interpolation as below, including its\n    // rounded endpoint. A finite linear segment cannot rise above both ends.\n    // Non-finite inputs retain the original conservative geometry path.\n    if(Number.isFinite(py)&&Number.isFinite(vy)&&Number.isFinite(endY)&&py<=eps&&endY<=eps)return null;\n    const px=a.x-objectA.x,pz=a.z-objectA.z;\n    const vx=b.x-objectB.x-px,vz=b.z-objectB.z-pz;\n    const limit2=(rr-eps)*(rr-eps);\n    const A = vx*vx+vz*vz, B = 2*(px*vx+pz*vz), C = px*px+pz*pz-limit2;\n    let lo = 0, hi = 1;\n    if (A < eps*eps) { if (C >= 0) return null; }\n    else {\n      const D = B*B-4*A*C;\n      if (D <= 0) return null;\n      lo = Math.max(0,(-B-Math.sqrt(D))/(2*A));\n      hi = Math.min(1,(-B+Math.sqrt(D))/(2*A));\n      if (lo > hi) return null;\n    }\n    if(a.y<=floor&&b.y<=floor)return null;\n    if(a.y<=floor)lo=Math.max(lo,(floor-a.y)/(b.y-a.y));\n    if(b.y<=floor)hi=Math.min(hi,(floor-a.y)/(b.y-a.y));\n    if(lo>=hi)return null;\n    // Total distance squared is convex. Endpoints and horizontal closest\n    // approach catch above-surface passage without treating overlap caused\n    // by the collision solver's penetration tolerance as an illegal jump.\n    const near = A > 0 ? Math.max(lo,Math.min(hi,-B/(2*A))) : (lo+hi)/2;\n    for (let i=0;i<4;i++) {\n      const u=i===0?near:i===1?(lo+hi)/2:i===2?lo+(hi-lo)*1e-4:hi-(hi-lo)*1e-4;\n      const qx=px+u*vx, qy=py+u*vy, qz=pz+u*vz;\n      const horizontal2 = qx*qx+qz*qz;\n      if (qy > eps && horizontal2 < limit2 && horizontal2+qy*qy >= limit2) return {u,position:lerp(a,b,u)};\n    }\n    return null;\n  }\n\n  /** Physics-step trace; optional trace[k].balls records moving object centres.\n   * contactEvents: {t,ballIndex,legal?}; cushions: {t,kind:'cushion'}.\n   * legal is only needed for exception 20(c). Missing legal metadata is treated\n   * conservatively; other rule checks still reject an illegal first hit.\n   * Borderline/unfinished airborne paths are indeterminate, not auto-penalised.\n   */\n  function evaluateJump(trace, ballsAtStart, contactEvents = [], fallbackRadius = RADIUS) {\n    if (!trace || trace.length < 2) return {foul:false, offendingBalls:[], reason:'Insufficient trajectory.', indeterminate:true, details:[]};\n    const reader=traceReader(trace);\n    const cue = ballsAtStart.find(b => b.n === 0) || {r:fallbackRadius,...reader.cue(0,{})};\n    const rc = radius(cue,fallbackRadius), eps = Math.max(1e-6,rc*0.002);\n    const groundY = cue.y;\n    // A cue on the cloth can sit above a potted ball descending below it.\n    // The original endpoint comparison excludes exactly those grounded\n    // segments before examining any target, once for the entire stroke.\n    const spans=airborneSpans(reader,groundY+eps);\n    if(!spans.length)return {foul:false,offendingBalls:[],reason:'No illegal jump found.',indeterminate:false,details:[]};\n    const events = contactEvents.slice().sort((a,b) => a.t-b.t);\n    const objects = ballsAtStart.filter(b => b.n > 0 && active(b));\n    const touching = new Set(objects.filter(b => Math.hypot(cue.x-b.x,cue.y-b.y,cue.z-b.z) <= rc+radius(b,fallbackRadius)+eps).map(b => b.i));\n    const contacts = events.filter(e => e.ballIndex != null && objects.some(b => b.i === e.ballIndex));\n    const first = contacts[0];\n    const offendingBalls = [], details = [];\n    let indeterminate = false;\n    const cueA={},cueB={},objectA={},objectB={},takeoff={},landing={};\n    for (const object of objects) {\n      const passages=[];\n      for(let span=0;span<spans.length;span+=2) {\n      let wasOver=false;\n      const begin=spans[span],end=spans[span+1];\n      let previous=reader.ball(begin,object,begin%2?objectB:objectA);\n      for (let k=begin;k<end;k++) {\n        const a=reader.cue(k,cueA),b=reader.cue(k+1,cueB),oa=previous,ob=reader.ball(k+1,object,k%2?objectA:objectB);\n        previous=ob;\n        if (oa.active === false || ob.active === false) {wasOver=false;continue;}\n        const over=sweptOver(a,b,oa,ob,rc+radius(object,fallbackRadius),eps,groundY+eps);\n        if (over && !wasOver) passages.push({k,t:a.t+(b.t-a.t)*over.u,position:over.position});\n        wasOver=!!over;\n      }\n      }\n      for(const passage of passages) {\n      const detail = {ballIndex:object.i,t:passage.t};\n      if (first && first.t <= passage.t && first.ballIndex !== object.i && !touching.has(first.ballIndex)) {\n        details.push({...detail,exception:'20(a): first hit another non-touching object ball.'});\n        continue;\n      }\n      const prior = contacts.find(e => e.ballIndex===object.i && e.t<=passage.t && !touching.has(e.ballIndex));\n      if (prior && prior.legal !== false && events.some(e => e.t > prior.t && e.t < passage.t && (e.kind==='cushion' || (e.ballIndex!=null && e.ballIndex!==object.i)))) {\n        details.push({...detail,exception:'20(c): returned after object/cushion contact.'});\n        continue;\n      }\n      // Find the takeoff and landing belonging to this airborne passage.\n      let start=passage.k;\n      while(start>0 && reader.cue(start,takeoff).y>groundY+eps) start--;\n      let land=passage.k+1;\n      while(land<trace.length && reader.cue(land,landing).y>groundY+eps) land++;\n      const startPoint=reader.cue(start,takeoff),landPoint=land<trace.length?reader.cue(land,landing):null;\n      const hitDuringFlight = contacts.find(e => e.ballIndex===object.i && e.t>=startPoint.t && (!landPoint || e.t<=landPoint.t));\n      if (hitDuringFlight && !touching.has(object.i)) {\n        if (land===trace.length) {indeterminate=true;details.push({...detail,indeterminate:true,reason:'Contacted ball; landing not yet recorded.'});continue;}\n        if(!reader.hasBalls(land)) {indeterminate=true;details.push({...detail,indeterminate:true,reason:'Contacted ball current position at landing is unavailable.'});continue;}\n        const objectAtLanding=ballAt(reader,object,landPoint.t);\n        const approach=ballAt(reader,object,passage.t);\n        const vx=approach.x-startPoint.x,vz=approach.z-startPoint.z;\n        const length=Math.hypot(vx,vz);\n        const far=length ? ((landPoint.x-objectAtLanding.x)*vx+(landPoint.z-objectAtLanding.z)*vz)/length : 0;\n        if (far <= eps) {details.push({...detail,exception:'20(b): hit airborne, landed on near side of the ball current position.'});continue;}\n        if (far < rc+radius(object,fallbackRadius)+eps) {indeterminate=true;details.push({...detail,indeterminate:true,reason:'Landing close to dividing plane; manual decision required.'});continue;}\n      }\n      offendingBalls.push(object.i);\n      details.push({...detail,foul:true,reason:'Cue passed above an object ball without a recorded exception.'});\n      }\n    }\n    return {foul:offendingBalls.length>0,offendingBalls:unique(offendingBalls),reason:offendingBalls.length?'Illegal jump over an object ball.':indeterminate?'Some airborne contact needs review.':'No illegal jump found.',indeterminate,details};\n  }\n\n  // Section 3.4: assess the scores after the final Black's pot or foul.\n  function blackFrameOutcome({ballOn,balls,score,scores,respottedBlack=false}) {\n    if(ballOn!==128 || score===0 || scores.length!==2)return null;\n    const remaining=balls.filter(b=>b.n>0 && active(b));\n    if(remaining.length!==1 || remaining[0].n!==7)return null;\n    return !respottedBlack && scores[0]===scores[1]?'respot':'end';\n  }\n\n  /** Indices identify firstHits (simultaneous), potted, outOfBounds and nominee.\n   * nominatedColour is a number 2..7. balls contains final positions and all\n   * objects including inactive entries. Removed indices are also excluded when\n   * callers supply pre-stroke active flags. Colours to respot are indices.\n   * This pure function does not decide discretionary Foul and a Miss, restore\n   * positions, choose colour spot geometry, or decide a tied-frame re-spot.\n   */\n  function adjudicate({ballOn,nominatedColour=null,freeBallNominee=null,balls,firstHits=[],potted=[],outOfBounds=[],jumpFoul=false,touchingAtStart=[],pushedTouching=[],cueStrikes=1}) {\n    const byIndex=new Map(balls.map(b=>[b.i,b]));\n    const hits=unique(firstHits).map(i=>byIndex.get(i)).filter(b=>b && b.n>0);\n    const pots=unique(potted).map(i=>byIndex.get(i)).filter(Boolean);\n    const outs=unique(outOfBounds).map(i=>byIndex.get(i)).filter(Boolean);\n    const removed=new Set([...potted,...outOfBounds]);\n    const onNumbers=ballOnNumbers(ballOn), colourChoice=ballOn===COLOUR_ALL;\n    const nominee=freeBallNominee==null?null:byIndex.get(freeBallNominee);\n    let on=onNumbers.length===1?onNumbers[0]:null;\n    if(colourChoice) on=nominatedColour>=2 && nominatedColour<=7?nominatedColour:(hits.length===1 && hits[0].n>=2?hits[0].n:null);\n    let foulCode=0,penalty=0;\n    const reasons=[];\n    const penalise=(code,value,reason)=>{foulCode|=code;penalty=Math.max(penalty,4,value||0);reasons.push(reason);};\n    const baseValue=on || (colourChoice?7:4);\n    const validNominee=nominee && nominee.n>0 && nominee.n!==on;\n    const value=b=>validNominee && b.i===nominee.i?baseValue:b.n;\n    const touching=unique(touchingAtStart).map(i=>byIndex.get(i)).filter(b=>b && b.n>0);\n    const deemedHit=validNominee?touching.some(b=>b.i===nominee.i):on!=null && touching.some(b=>b.n===on);\n    if(freeBallNominee!=null && !validNominee) penalise(FOUL.FIRST_HIT,baseValue,'Invalid free-ball nomination.');\n    if(!deemedHit && hits.length===0) penalise(FOUL.MISS,baseValue,'No object ball contacted.');\n    else if(!deemedHit) {\n      const firstLegal=validNominee?hits.some(b=>b.i===nominee.i) && hits.every(b=>b.i===nominee.i || b.n===on):on!=null && hits.every(b=>b.n===on);\n      if(!firstLegal) penalise(FOUL.FIRST_HIT,Math.max(baseValue,...hits.map(value)),'First contact was not on.');\n    }\n    for(const i of unique(pushedTouching)) {\n      const b=touching.find(b=>b.i===i);\n      if(b) penalise(FOUL.PUSH,Math.max(baseValue,value(b)),'Striking the cue caused an initially touching ball to move before playing away.');\n    }\n    if(cueStrikes>1)penalise(FOUL.DOUBLE_HIT,baseValue,'The cue tip struck the cue ball more than once in this stroke.');\n    for(const b of pots) {\n      if(b.n===0) penalise(FOUL.CUE_POTTED,baseValue,'Cue ball pocketed.');\n      else if(b.n!==on && !(validNominee && b.i===nominee.i)) penalise(FOUL.POTTING,Math.max(baseValue,value(b)),'Ball not on pocketed.');\n    }\n    for(const b of outs) penalise(FOUL.OFF_TABLE,Math.max(baseValue,value(b)),'Ball forced off the table.');\n    if(jumpFoul===true || jumpFoul && jumpFoul.foul) penalise(FOUL.JUMP,baseValue,'Illegal jump.');\n    let points=on===1?pots.filter(b=>b.n===1 || validNominee && b.i===nominee.i).length:pots.some(b=>b.n===on || validNominee && b.i===nominee.i)?(on||0):0;\n    const finalBalls=balls.map(b=>removed.has(b.i)?{...b,active:false}:b);\n    let freeBallSafety=null;\n    if(validNominee && !foulCode && points===0) {\n      const remaining=finalBalls.filter(b=>b.n>0 && active(b));\n      const twoColoursWithBlack=remaining.length===2 && remaining.every(b=>b.n>=2) && remaining.some(b=>b.n===7);\n      if(!twoColoursWithBlack) {\n        freeBallSafety=isSnookered(finalBalls,1<<on);\n        if(freeBallSafety.snookered && freeBallSafety.effectiveSnookeringBalls.includes(nominee.i)) penalise(FOUL.FREE_BALL_SNOOKER,baseValue,'Nominated free ball left an effective snooker after a non-scoring stroke.');\n      }\n    }\n    const score=foulCode?-penalty:points;\n    const redsRemain=finalBalls.some(b=>b.n===1 && active(b));\n    const canonicalPotted=pots.some(b=>b.n===on && !(validNominee && b.i===nominee.i));\n    let nextBallOn=ballOn;\n    if(score>0) {\n      if(ballOn===RED) nextBallOn=COLOUR_ALL;\n      else if(colourChoice) nextBallOn=redsRemain?RED:4;\n      else if(canonicalPotted) nextBallOn=on===7?0:1<<(on+1);\n    } else if(ballOn===RED || colourChoice) nextBallOn=redsRemain?RED:4;\n    // The host retains responsibility for tied scores and re-spotted black.\n    if(on===7 && !colourChoice && score<0 && !validNominee) nextBallOn=0;\n    const respots=unique([...pots,...outs].filter(b=>b.n>=2 && (foulCode || ballOn===RED || colourChoice || validNominee && b.i===nominee.i)).map(b=>b.i)).sort((a,b)=>byIndex.get(b).n-byIndex.get(a).n);\n    const cueBall=balls.find(b=>b.n===0);\n    const requiresInHand=!!cueBall && (removed.has(cueBall.i) || !active(cueBall));\n    return {score,foulCode,nextBallOn,respots,requiresInHand,ballOnUsed:on,penalty:foulCode?penalty:0,freeBallNominee:validNominee?nominee.i:null,reasons,freeBallSafety,canonicalPotted,continueBreak:score>0,cueStrikes,touching:{indices:touching.map(b=>b.i),deemedHit,pushedIndices:unique(pushedTouching)}};\n  }\n  return Object.freeze({RADIUS,RED,COLOUR_ALL,FOUL,CONTACT_EPS,TOUCH_EPS,ballOnNumbers,pinkRespotX,touchingStatus,remainingPoints,concessionStatus,earlyFrameOutcome,isSnookered,hasDirectHit,assessMiss,inferColour,evaluateJump,blackFrameOutcome,adjudicate});\n})();\n\n/* Compile a native stroke without touching the live controller or physics world. */\nconst PCOLTrialShot = (() => {\n  const finite = (value, name) => {\n    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${name} must be finite`);\n    return value;\n  };\n  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));\n  // Public main-thread compilation owns one detached cushion graph. The\n  // decision worker reconstructs the native cushion once from exported bounds.\n  function clone(value, seen = new Map()) {\n    if (value === null || typeof value !== 'object') return value;\n    if (seen.has(value)) return seen.get(value);\n    if (ArrayBuffer.isView(value)) {\n      const buffer = clone(value.buffer, seen);\n      const copy = value instanceof DataView\n        ? new DataView(buffer, value.byteOffset, value.byteLength)\n        : new value.constructor(buffer, value.byteOffset, value.length);\n      seen.set(value, copy);\n      return copy;\n    }\n    if (value instanceof ArrayBuffer) {\n      const copy = value.slice(0);\n      seen.set(value, copy);\n      return copy;\n    }\n    const copy = Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value));\n    seen.set(value, copy);\n    for (const key of Reflect.ownKeys(value)) {\n      if (Array.isArray(value) && key === 'length') continue;\n      const descriptor = Object.getOwnPropertyDescriptor(value, key);\n      if (!('value' in descriptor)) throw new Error('Unsupported accessor in native geometry');\n      descriptor.value = clone(descriptor.value, seen);\n      Object.defineProperty(copy, key, descriptor);\n    }\n    return copy;\n  }\n  function resetCushion(cushion) {\n    if(Array.isArray(cushion.actives))cushion.actives.length=0;\n    cushion.crtCushion=null;\n    for(let segment=cushion.head;segment;segment=segment.next) {\n      segment.toi=0;\n      const point=segment.tp;\n      if(point) {\n        point.x=point.y=point.z=0;\n        // Native near-plane detection calls copyFrom on a physics Vec3.\n        if(typeof point.copyFrom!=='function' && typeof point.copy==='function')point.copyFrom=point.copy;\n      }\n    }\n  }\n  const contexts=new WeakMap();\n  function compile(game, shot, overrideBalls) {\n    const live=game?._fpc?._stickCtl,props=live?._state1?._cachedProps;\n    const sourceBalls=game?._simulator?.getBalls?.();\n    if(!props || !sourceBalls?.length || typeof live.getStrokeSpdWithPower!=='function')throw new Error('Native PCOL shot controller is unavailable');\n    const source=live._state1._cushionBody;\n    if(!source)throw new Error('Native cushion geometry is unavailable');\n    let context=contexts.get(live);\n    if(!context || context.source!==source) {\n      context={source,cushion:clone(source)};contexts.set(live,context);\n    }\n    const balls=overrideBalls==null\n      ? sourceBalls.map(b=>({number:b.number,radius:b.radius,active:b.active,position:clone(b.position)}))\n      : overrideBalls.map(b=>{\n        const original=sourceBalls.find(source=>source.index===b.i);\n        if(!original || original.number!==b.n || !(b.r>0))throw new Error('Invalid detached ball configuration');\n        const position=clone(original.position);\n        for(const key of ['x','y','z'])position[key]=finite(b[key],`ball.${key}`);\n        return {number:b.n,radius:b.r,active:b.active,position};\n      });\n    return compilePrepared({Stick:live.constructor,props,cushion:context.cushion},shot,balls);\n  }\n\n  function compilePrepared({Stick,props,cushion}, { direction, power, side = 0, vertical = 0, elevation = 0 } = {}, balls) {\n    const x = finite(direction?.x, 'direction.x'), z = finite(direction?.z, 'direction.z');\n    const length = Math.hypot(x, z);\n    if (!Number.isFinite(length) || length === 0) throw new RangeError('direction must have nonzero finite length');\n    const requested = { direction: { x, z }, power: finite(power, 'power'),\n      side: finite(side, 'side'), vertical: finite(vertical, 'vertical'), elevation: finite(elevation, 'elevation') };\n    for (const key of ['ballRadius', 'tipRadius', 'midRadius', 'stickLen']) finite(props[key], `stick.${key}`);\n    if (!props.stickName || props.tipRadius <= 0 || props.stickLen <= 0) throw new Error('Native stick is not bound');\n    const cue = balls.find(b => b.number === 0 && b.active);\n    if (!cue) throw new Error('Active cue ball is unavailable');\n    // These are all native Cushion filter/detect caches. A fresh Stick keeps\n    // every aim, dirty flag and potential-touch cache private to this shot.\n    resetCushion(cushion);\n    const stick = new Stick(), state = stick._state1;\n    if (!state || typeof state.bind !== 'function') throw new Error('Unsupported native stick constructor');\n    state.onKissPropsChanged = () => {};\n    state.bind({ stickName: props.stickName, specs: { tipRadius: props.tipRadius,\n      buttRadius: 2 * props.midRadius - props.tipRadius, len: props.stickLen } }, balls, cushion);\n    const dx = x / length, dz = z / length;\n    state.resetAimPoint(cue.position);\n    state.setCtlPoint(cue.position.x - dx, cue.position.z - dz);\n    // The native initial slope sentinel (999) can skip exact matching slopes.\n    // Initialize only this detached state, also handling opposite azimuths.\n    const cx = state._worCtlPoint.x - cue.position.x, cz = state._worCtlPoint.z - cue.position.z;\n    state._angleH = Math.atan2(-cz, cx) + Math.PI;\n    state._cachedSlopeH = Number.isFinite(cz / cx) ? Infinity : 0;\n    const radial = Math.max(1, Math.hypot(side, vertical));\n    state.setLocTip(side / radial * state.maxTipOffset, vertical / radial * state.maxTipOffset, false);\n    const normalizedPower = clamp(power, 0, 1);\n    state.setAngleV(clamp(elevation, 0, Math.PI / 4));\n    const point = state.getKissPoint(), dir = state.getKissDir();\n    const stroke = Array.from(new Float32Array([point.x, point.y, point.z, dir.x, dir.y, dir.z,\n      stick.getStrokeSpdWithPower(normalizedPower), props.tipRadius]));\n    if (!stroke.every(Number.isFinite)) throw new Error('Native stroke geometry is non-finite');\n    return { stroke, requested, actual: {\n      direction: { x: stroke[3], y: stroke[4], z: stroke[5] },\n      contactPoint: { x: stroke[0], y: stroke[1], z: stroke[2] },\n      elevation: Math.asin(clamp(-stroke[4] / Math.hypot(...stroke.slice(3, 6)), -1, 1)),\n      power: normalizedPower, side: state._locTipPoint.z / state.maxTipOffset,\n      vertical: state._locTipPoint.y / state.maxTipOffset, speed: stroke[6], tipRadius: stroke[7],\n      maxTipOffset: state.maxTipOffset\n    } };\n  }\n  function exportCompiler(game, source) {\n    const live=game?._fpc?._stickCtl,state=live?._state1,cushion=state?._cushionBody;\n    if(!state || !live._state0 || !cushion || typeof source!=='string')throw new Error('Native compiler source is unavailable');\n    // PCOL 1.0.0 inlines these classes in module 10. Preserve their complete\n    // original closure, without executing its renderer, DOM or game startup.\n    const section=(start,end)=>{\n      const from=source.indexOf(start),to=from<0?-1:source.indexOf(end,from+start.length);\n      if(from<0 || to<0)throw new Error('Unsupported native compiler closure: '+start);\n      return source.slice(from,to);\n    };\n    if(live.constructor.name!=='Ei' || state.constructor.name!=='Ci' || live._state0.constructor.name!=='hi' || cushion.constructor.name!=='E')throw new Error('Unsupported native compiler classes');\n    const native=section('const E=function(t,e){',';var w=E;')+';'+\n      section('const G=1e-6,q=','class W extends')+\n      section('class hi{','const wi=-.9');\n    if(!native.includes(live.constructor.toString()) || !native.includes(state.constructor.toString()))throw new Error('Native compiler source does not match the live controller');\n    const Vector=state._worTargetPoint.constructor,methods={},statics={};\n    for(const key of ['equals','copyFrom','copyFromFloats','subtractToRef','normalize','length','lengthSquared']) {\n      if(typeof Vector.prototype[key]!=='function')throw new Error('Missing native Vector3.'+key);\n      methods[key]=Vector.prototype[key].toString();\n    }\n    for(const key of ['Dot','DistanceSquared']) {\n      if(typeof Vector[key]!=='function')throw new Error('Missing native Vector3.'+key);\n      statics[key]=Vector[key].toString();\n    }\n    const props={};\n    for(const key of ['stickName','ballRadius','tipRadius','midRadius','stickLen'])props[key]=state._cachedProps[key];\n    const bounds=[];\n    for(let segment=cushion.head;segment;segment=segment.next)bounds.push(segment.a.x,segment.a.z);\n    if(bounds.length<6 || !bounds.every(Number.isFinite) || !Number.isFinite(cushion.boundsY))throw new Error('Invalid native cushion bounds');\n    return {native,vector:{constructor:Vector.toString(),methods,statics},props,cushion:{id:cushion.id,y:cushion.boundsY,bounds}};\n  }\n\n  function createCompiler(payload,req) {\n    if(!payload?.vector || typeof payload.native!=='string' || typeof req!=='function')throw new Error('Invalid native compiler payload');\n    const restore=source=>new Function('return ('+source+')')();\n    const Vector=restore(payload.vector.constructor);\n    for(const [key,source] of Object.entries(payload.vector.methods))Vector.prototype[key]=restore(source);\n    for(const [key,source] of Object.entries(payload.vector.statics))Vector[key]=restore(source);\n    const native=new Function('req','Vector','const A={a:req(13)},I={a:req(18)},s={Vector3:Vector};'+payload.native+';return {Stick:Ei,Cushion:E};')(req,Vector);\n    const data=payload.cushion,cushion=new native.Cushion(data.id,{y:data.y,bounds:data.bounds});\n    const context={Stick:native.Stick,props:{...payload.props},cushion};\n    return {compile(shot,sourceBalls) {\n      if(!Array.isArray(sourceBalls) || !sourceBalls.length)throw new Error('Detached compiler balls are required');\n      const balls=sourceBalls.map(b=>{\n        if(!Number.isInteger(b.i) || !Number.isInteger(b.n) || !(b.r>0))throw new Error('Invalid detached ball configuration');\n        const position=new Vector(finite(b.x,'ball.x'),finite(b.y,'ball.y'),finite(b.z,'ball.z'));\n        return {number:b.n,radius:b.r,active:b.active,position};\n      });\n      return compilePrepared(context,shot,balls);\n    }};\n  }\n  return { compile,exportCompiler,createCompiler };\n})();\n\n/* Isolated full-shot runner. This function is stringified into a dedicated worker. */\nfunction PCOLTrialWorker(options) {\n  'use strict';\n  const listen=options?.listen!==false;\n  const scheduler=options?.scheduler||(typeof PCOLComputeScheduler!=='undefined'?PCOLComputeScheduler.create():null);\n  let active=null;\n  let setup = null;\n  const requireModules = sources => {\n    const cache = Object.create(null);\n    function req(id) {\n      if (cache[id]) return cache[id].exports;\n      if (typeof sources[id] !== 'string') throw new Error('Missing physics module ' + id);\n      const mod = cache[id] = {exports:{}};\n      new Function('return (' + sources[id] + ')')()(mod, mod.exports, req);\n      return mod.exports;\n    }\n    req.o = (object, key) => Object.prototype.hasOwnProperty.call(object, key);\n    req.d = (exports, key, getter) => {\n      if (!req.o(exports,key)) Object.defineProperty(exports,key,{enumerable:true,get:getter});\n    };\n    req.r = exports => {\n      if (typeof Symbol !== 'undefined' && Symbol.toStringTag) Object.defineProperty(exports,Symbol.toStringTag,{value:'Module'});\n      Object.defineProperty(exports,'__esModule',{value:true});\n    };\n    req.n = mod => {\n      const getter = mod && mod.__esModule ? () => mod.default : () => mod;\n      req.d(getter,'a',getter); return getter;\n    };\n    return req;\n  };\n  const clock = () => performance.now();\n  const centres = world => world.balls.map(b => ({i:b.index,n:b.number,active:b.active,x:b.position.x,y:b.position.y,z:b.position.z,r:b.radius}));\n\n  function init(message) {\n    if(active)throw Object.assign(new Error('A trial is already running'),{code:'busy'});\n    if(!message.modules || !message.geometry || !message.geometry.data || !(message.stepSize>0) || !Number.isFinite(message.stepSize) || !Number.isInteger(message.maxIter) || message.maxIter<1 || message.maxIter>100)throw new Error('Invalid worker initialization');\n    const req=requireModules(message.modules),MeshBody=req(84),mesh=new MeshBody(message.geometry.data);\n    mesh.id=message.geometry.id;\n    for(const group of mesh.groups) {\n      const nt=message.geometry.data[group.name].nt;\n      if(nt) {\n        const uv=req(80),table=uv.createNTableWithImgData({width:0,height:0,data:[]});\n        Object.assign(table,nt);uv.extendPolyGroup(group,table);\n      }\n    }\n    // Native collision/contact state belongs to each World, not MeshBody.\n    // Polygon._size is only a deterministic lazy geometry cache. Reuse this\n    // worker-owned geometry, but keep balls, solver and all contacts per shot.\n    setup={req,mesh,compiler:message.compiler,stepSize:message.stepSize,maxIter:message.maxIter};\n    return {ready:true};\n  }\n\n  function createCompiler() {\n    if(!setup || !setup.compiler)throw new Error('Native trial compiler is not initialized');\n    return PCOLTrialShot.createCompiler(setup.compiler,setup.req);\n  }\n\n  function preservePinkRespot(ref) {\n    const original=ref._liveRespotColorBalls;\n    ref._liveRespotColorBalls=function(list,sim) {\n      if(!list.some(b=>b.number===6))return original.call(this,list,sim);\n      const clearance=1.05*sim.ballRadius,reserved=new Set();\n      for(let i=list.length-1;i>=0;i--) {\n        const b=list[i];reserved.add(b.number);\n        if(!sim.touchBalls(b.index,b.spot,clearance)){list.splice(i,1);sim.respotIndexDefault(b.index);}\n      }\n      list.sort((a,b)=>a.number-b.number);\n      const colours=sim.getBalls().filter(b=>b.number>=2).sort((a,b)=>b.number-a.number);\n      for(const spotBall of colours) {\n        if(!list.length)break;\n        const b=list[list.length-1];\n        if(!reserved.has(spotBall.number)&&!sim.touchBalls(b.index,spotBall.spot,clearance))sim.resetBallPosition(list.pop(),spotBall.spot);\n      }\n      while(list.length) {\n        const b=list.pop();\n        if(b.number!==6){original.call(this,[b],sim);continue;}\n        const ground=sim.ground,margin=sim.ballRadius+2*PCOLCore.CONTACT_EPS;\n        const minX=ground.centerPosition.x-ground.size.x/2+margin,maxX=ground.centerPosition.x+ground.size.x/2-margin;\n        const bs=sim.getBalls().map(b=>({i:b.index,active:b.active,x:b.position.x,y:b.position.y,z:b.position.z,r:b.radius}));\n        const x=PCOLCore.pinkRespotX(bs,{i:b.index,...b.spot,r:b.radius},minX,maxX);\n        if(x===null)throw new Error('No legal pink-ball respot position');\n        sim.resetBallXYZ(b,x,b.spot.y,b.spot.z);\n      }\n    };\n  }\n\n  function createSimulation(message,workClock=clock) {\n    if (!setup) throw new Error('Worker is not initialized');\n    const {snapshot,stroke} = message, options = message.options || {};\n    if (!snapshot || !snapshot.serial || !Array.isArray(snapshot.balls) || !snapshot.rules) throw new Error('Invalid trial snapshot');\n    if ((!Array.isArray(stroke) && !ArrayBuffer.isView(stroke)) || stroke.length !== 8 || !Array.from(stroke).every(Number.isFinite)) throw new Error('Invalid trial stroke');\n    const started = clock(),workStarted=workClock(),req = setup.req;\n    const World=req(39), Ball=req(49), Simulator=req(50), Solver=req(21);\n    const world = new World();\n    world.stepSize=setup.stepSize;\n    world.solver=new Solver();\n    world.solver.maxIter=setup.maxIter;\n    world.setMeshBody(setup.mesh);\n    for (const b of snapshot.balls) {\n      if (b.i !== world.balls.length || !(b.r>0) || !(b.mass>0) || !b.spot) throw new Error('Invalid ball configuration');\n      world.addBall(new Ball(b.n,b.r,b.mass,b.spot.x,b.spot.y,b.spot.z,b.i));\n    }\n    world.reset();\n    world.deserialize(snapshot.serial);\n    for(const source of snapshot.balls) {\n      const transient=source.transient;\n      if(!transient)continue;\n      const ball=world.balls[source.i];\n      for(const key of ['rfPower','penetration','collisionMask']) {\n        if(transient[key]!==undefined)ball[key]=transient[key];\n      }\n      for(const key of ['rfDir','peneOffset']) {\n        if(transient[key])ball[key].copy(transient[key]);\n      }\n    }\n    const sim=new Simulator('trial',world,null);\n    sim._syncList.ballRadius=world.balls[0].radius;\n    sim._sceneId=snapshot.sceneId || 'tigerClubSno';\n    sim._spotY=sim.ground.centerPosition.y+sim.ballRadius;\n    if(options.scenarioBalls)for(const b of options.scenarioBalls){\n      const ball=world.balls[b.i];\n      if(b.active!==false)sim.respotIndexXYZ(b.i,b.x,b.y,b.z);\n      else ball.active=false;\n    }\n    if (options.cuePosition != null) {\n      const position=options.cuePosition;\n      if (!['x','y','z'].every(key=>Number.isFinite(position[key]))) throw new Error('Invalid trial cue position');\n      sim.respotIndexXYZ(0,position.x,position.y,position.z);\n    }\n    const before=centres(world), rules={...snapshot.rules},custom=rules.ballOn===65535;\n    // A banked colour shot must declare its target before physics, rather than\n    // trying to infer a colour from the initial ray toward a cushion.\n    if (options.nominatedColour != null) {\n      const colour=options.nominatedColour;\n      if(rules.ballOn!==252 || !Number.isInteger(colour) || colour<2 || colour>7 ||\n        (rules.nominatedColour && rules.nominatedColour!==colour) ||\n        !before.some(b=>b.active && b.n===colour)) throw new Error('Invalid trial colour nomination');\n      rules.nominatedColour=colour;rules.nominationSource='manual';\n    }\n    const reviewReasons=[];\n    let touching=PCOLCore.touchingStatus({balls:before,...rules});\n    if(!custom) {\n      if(rules.freeBallReview)reviewReasons.push('Free-ball decision requires review.');\n      if(rules.freeBallAvailable && rules.freeBallNominee==null && !rules.freeBallDeclined)reviewReasons.push('Nominate or decline the available free ball.');\n      if(touching.requiresColourDeclaration && rules.nominationSource!=='manual')reviewReasons.push('Touching colour requires manual nomination.');\n      if(rules.ballOn===252 && !rules.nominatedColour && !touching.requiresColourDeclaration) {\n        const inferred=PCOLCore.inferColour(before,{x:stroke[3],z:stroke[5]});\n        if(inferred.colour) {\n          rules.nominatedColour=inferred.colour;rules.nominationSource='auto';\n          touching=PCOLCore.touchingStatus({balls:before,...rules});\n        } else reviewReasons.push('Colour nomination is ambiguous.');\n      }\n    }\n    const watches=new Map(touching.indices.map(i=>[i,{initial:true}]));\n    const trace=PCOLShotTrace.create(world.balls,{cap:15000,seconds:true}), contacts=[], pushedTouching=[];\n    try {\n    let overflow=false,recording=false,steps=0,simulatedSeconds=0,cueStrikes=0;\n    function sample() {\n      const row=trace.sample(world.balls,simulatedSeconds);\n      if(!row){overflow=true;return null;}\n      const cue=world.balls[0],q=cue.position;\n      for(const [i,watch] of watches) {\n        const b=world.balls[i],p=b.position;\n        if(watch.initial && (!b.active || Math.hypot(q.x-p.x,q.y-p.y,q.z-p.z)>cue.radius+b.radius+PCOLCore.TOUCH_EPS*2)) watch.initial=false;\n      }\n      return row;\n    }\n    function record(contact,vix,viy,viz,vjx,vjy,vjz,closeSpeed) {\n      if (!(closeSpeed < -1e-6)) return;\n      const q=contact.bi.number===0?contact.bi:contact.isSS && contact.bj.number===0?contact.bj:null;\n      if (!contact.isSS) {\n        const normal=contact.normal || contact.bj.normal;\n        if(!q || contact.bj.end || contact.bj.tunnel || !normal || Math.abs(normal.y)>=.7)return;\n        if(!((q.v.x-vix)*normal.x+(q.v.y-viy)*normal.y+(q.v.z-viz)*normal.z>1e-7))return;\n        const row=sample();if(!row)return;\n        contacts.push({t:row.t,kind:'cushion',evolution:world.evolution,x:row.x,y:row.y,z:row.z});\n        for(const watch of watches.values())watch.initial=false;\n        return;\n      }\n      if(!q) {\n        if(!watches.size)return;\n        const bi=contact.bi,bj=contact.bj;\n        if(Math.hypot(bi.v.x-vix,bi.v.y-viy,bi.v.z-viz)>1e-7) {\n          const watch=watches.get(bi.index);if(watch)watch.initial=false;\n        }\n        if(Math.hypot(bj.v.x-vjx,bj.v.y-vjy,bj.v.z-vjz)>1e-7) {\n          const watch=watches.get(bj.index);if(watch)watch.initial=false;\n        }\n        return;\n      }\n      const cueIsI=q===contact.bi,obj=cueIsI?contact.bj:contact.bi;\n      const vx=cueIsI?vjx:vix,vy=cueIsI?vjy:viy,vz=cueIsI?vjz:viz;\n      const dx=obj.position.x-q.position.x,dy=obj.position.y-q.position.y,dz=obj.position.z-q.position.z;\n      const distance=Math.hypot(dx,dy,dz);\n      if(!distance || !(((obj.v.x-vx)*dx+(obj.v.y-vy)*dy+(obj.v.z-vz)*dz)/distance>1e-7))return;\n      const row=sample();if(!row)return;\n      const initialPush=watches.get(obj.index)?.initial;\n      if(initialPush && !pushedTouching.includes(obj.index))pushedTouching.push(obj.index);\n      const target=rules.ballOn===252 && rules.nominatedColour?2**rules.nominatedColour:rules.ballOn;\n      const allowed=touching.deemedHit || obj.index===rules.freeBallNominee || PCOLCore.ballOnNumbers(target).includes(obj.number);\n      const firstLegal=!contacts.some(c=>c.ballIndex!=null && c.legal===false);\n      contacts.push({t:row.t,ballIndex:obj.index,evolution:world.evolution,x:row.x,y:row.y,z:row.z,legal:allowed && firstLegal});\n      if(!initialPush)for(const watch of watches.values())watch.initial=false;\n    }\n    const solve=world.solver.solveContact;\n    world.solver.solveContact=function(contact) {\n      if(contact===world.tipContact&&contact.getCloseSpeed() < -1e-6)cueStrikes++;\n      const capture=recording && (contact.isSS || contact.bi.number===0);\n      // These pre-solve values are used only by this synchronous call. Scalars\n      // avoid temporary vector objects without sharing mutable contact state.\n      let vix,viy,viz,vjx,vjy,vjz;\n      if(capture) {\n        vix=contact.bi.v.x;viy=contact.bi.v.y;viz=contact.bi.v.z;\n        if(contact.isSS){vjx=contact.bj.v.x;vjy=contact.bj.v.y;vjz=contact.bj.v.z;}\n      }\n      const speed=capture?contact.getCloseSpeed():0;\n      const result=solve.call(this,contact);\n      if(capture)record(contact,vix,viy,viz,vjx,vjy,vjz,speed);\n      return result;\n    };\n    const internal=world.internalStep;\n    world.internalStep=function(){const result=internal.call(this);sample();return result;};\n    sim.stroke(Array.from(stroke));\n    recording=true;\n    const cue=world.balls[0];\n    for(const [i,watch] of watches) {\n      const obj=world.balls[i],dx=obj.position.x-cue.position.x,dy=obj.position.y-cue.position.y,dz=obj.position.z-cue.position.z;\n      const distance=Math.hypot(dx,dy,dz);\n      if(distance && (cue.v.x*dx+cue.v.y*dy+cue.v.z*dz)/distance < -1e-6)watch.initial=false;\n    }\n    sample();\n    const maxSteps=Number.isFinite(options.maxSteps)?Math.max(1,Math.min(100000,Math.floor(options.maxSteps))):12000;\n    const maxWallMs=Number.isFinite(options.maxWallMs)?Math.max(1,Math.min(60000,options.maxWallMs)):5000;\n    const wallTimeoutMs=Number.isFinite(options.wallTimeoutMs)?Math.max(1,Math.min(600000,options.wallTimeoutMs)):600000;\n    let reason=null,limitKind=null,done=false;\n    function step() {\n      if(done)return false;\n      if(clock()-started>=wallTimeoutMs)limitKind='wall';\n      else if(workClock()-workStarted>=maxWallMs)limitKind='compute';\n      if(limitKind){reason='wall-time limit';done=true;return false;}\n      // The native Simulator owns the complete physical/contact step. Yielding\n      // happens only after it returns, with this same World retained by this job.\n      simulatedSeconds+=sim.step(setup.stepSize);steps++;\n      if(overflow)reason='trajectory limit';\n      else if(!world.balls.some(b=>b.active && !b.asleep))done=true;\n      else if(steps>=maxSteps)reason='step limit';\n      if(reason)done=true;\n      return !done;\n    }\n    function finish() {\n      try {\n    const balls=centres(world),status=reason?'incomplete':'complete';\n    const first=contacts.find(c=>c.ballIndex!=null);\n    const firstHits=first?[...new Set(contacts.filter(c=>c.ballIndex!=null && c.evolution===first.evolution && Math.hypot(c.x-first.x,c.y-first.y,c.z-first.z)<1e-5).map(c=>c.ballIndex))]:[];\n    const jump=PCOLCore.evaluateJump(trace,before,contacts,sim.ballRadius);\n    if(reason) {jump.indeterminate=true;jump.reason=reason;}\n    const potted=[...sim.result.pottedIndices],outOfBounds=[...sim.result.outOfBoundsIndices];\n    if(!custom && jump.indeterminate)reviewReasons.push('Jump assessment requires review.');\n    const adjudication=!custom && status==='complete' && !reviewReasons.length?PCOLCore.adjudicate({...rules,balls,firstHits,potted,outOfBounds,jumpFoul:jump.foul,touchingAtStart:touching.indices,pushedTouching,cueStrikes}):null;\n    const afterScores=(rules.scores||[]).map((score,index)=>score+(adjudication?.score>0 && index===rules.playerIndex?adjudication.score:adjudication?.score<0 && index!==rules.playerIndex?-adjudication.score:0));\n    const blackFrame=adjudication?PCOLCore.blackFrameOutcome({ballOn:rules.ballOn,balls:before,score:adjudication.score,scores:afterScores,respottedBlack:rules.respottedBlack}):null;\n    if(blackFrame){adjudication.frameOutcome=blackFrame;adjudication.continueBreak=false;}\n    const elapsedMs=clock()-started,budgetElapsedMs=workClock()-workStarted;\n    const result={status,completion:reason?'partial':'complete',steps,simulatedSeconds,elapsedMs,budgetElapsedMs,waitMs:Math.max(0,elapsedMs-budgetElapsedMs),balls,potted,outOfBounds,firstHits,contacts,stroke:Array.from(stroke),adjudication,jump};\n    if(reviewReasons.length)result.reviewReasons=reviewReasons;\n    if(status==='complete' && (custom || adjudication)) {\n      const Ref=req(54),ref=new Ref();\n      ref.syncAreaWithSimulator(sim);\n      preservePinkRespot(ref);\n      if(custom) {\n        if(!world.balls[0].active)ref._liveRespotCueBall(sim);\n      } else {\n        ref._liveRespot(adjudication.respots,[],sim);\n        if(adjudication.requiresInHand)ref._liveRespotCueBall(sim);\n        if(blackFrame==='respot'){\n          ref._liveRespotCueBall(sim);\n          sim.respotIndexDefault(world.balls.find(b=>b.number===7).index);\n        }\n      }\n      result.nextBalls=centres(world);\n      result.nextContext={ballOn:custom?65535:adjudication.nextBallOn,inHand:custom?1:adjudication.requiresInHand?2:0};\n      if(blackFrame==='respot')Object.assign(result.nextContext,{ballOn:128,inHand:2,respottedBlack:true,requiresDraw:true});\n      if(blackFrame==='end')Object.assign(result.nextContext,{ballOn:0,inHand:0});\n      // Only adjudicated legal continuations have an automatic next player/state.\n      // Fouls, cue placement and a drawn black decider require human decisions.\n      if(!custom && !adjudication.foulCode && !adjudication.requiresInHand && !result.nextContext.requiresDraw) {\n        const nextRules={...rules,...result.nextContext,scores:afterScores,\n          nRounds:(rules.nRounds || 0)+1,\n          playerIndex:adjudication.continueBreak?rules.playerIndex:(rules.playerIndex+1)%Math.max(1,afterScores.length),\n          nominatedColour:null,nominationSource:null,freeBallNominee:null,\n          freeBallAvailable:false,freeBallReview:false,freeBallDeclined:false,\n          respottedBlack:blackFrame==='end'?false:!!rules.respottedBlack};\n        result.nextSnapshot={sceneId:snapshot.sceneId,serial:world.serialize({balls:[]}),rules:nextRules,\n          balls:snapshot.balls.map(source=>{\n            const b=world.balls[source.i];\n            return {...source,active:b.active,x:b.position.x,y:b.position.y,z:b.position.z,spot:{...source.spot},transient:{rfPower:b.rfPower,\n              rfDir:{x:b.rfDir.x,y:b.rfDir.y,z:b.rfDir.z},penetration:b.penetration,\n              peneOffset:{x:b.peneOffset.x,y:b.peneOffset.y,z:b.peneOffset.z},collisionMask:b.collisionMask}};\n          })};\n      }\n    }\n    if(reason)result.reason=reason;\n    if(limitKind)result.limitKind=limitKind;\n    if(limitKind==='wall')result.stopReason='trial-wall';\n    if(options.trace)result.trace=options.trace==='cue'?trace.toCueArray():trace.toArray();\n    return result;\n      } finally {trace.release();}\n    }\n    return {step,finish,release:()=>trace.release()};\n    } catch(error) {trace.release();throw error;}\n  }\n  const cancelled=()=>Object.assign(new Error('Trial cancelled'),{code:'cancelled'});\n  function simulate(message) {\n    if(active)throw Object.assign(new Error('A trial is already running'),{code:'busy'});\n    const job=createSimulation(message);\n    try {while(job.step()){}return job.finish();}\n    finally {job.release();}\n  }\n  async function simulateAsync(message,{schedulerSession,isCancelled,signal}={}) {\n    if(active)throw Object.assign(new Error('A trial is already running'),{code:'busy'});\n    const schedule=schedulerSession||scheduler?.start({cooperativeYield:message.options?.cooperativeYield});\n    if(!schedule)throw new Error('Trial scheduler is unavailable');\n    const control=active={schedule,cancelled:false};let job;\n    const check=()=>{if(control.cancelled||signal?.aborted||isCancelled?.())throw cancelled();};\n    try {\n      check();job=createSimulation(message,schedule.now);\n      do {\n        check();\n        if(!await schedule.checkpoint())throw cancelled();\n        check();\n      } while(job.step());\n      check();return job.finish();\n    } finally {job?.release();if(!schedulerSession)schedule.close();if(active===control)active=null;}\n  }\n  function cancel() {if(active){active.cancelled=true;active.schedule.cancel();}}\n  let responseId=null;\n  if(listen)scheduler?.onProgress?.(progress=>{if(responseId!==null)self.postMessage({id:responseId,type:'progress',progress});});\n  if(listen)self.onmessage = async event => {\n    const message=event.data;\n    if(message.type==='control') {\n      if(message.method==='setPacing')scheduler?.setPacing(message.args?.[0]||{});\n      else if(message.method==='cancel')cancel();\n      return;\n    }\n    if(responseId!==null){self.postMessage({id:message.id,error:'A trial is already running'});return;}\n    responseId=message.id;\n    try {\n      let result;\n      if(message.type==='init') result=init(message);\n      else if(message.type==='simulate') result=await simulateAsync(message);\n      else throw new Error('Unknown worker request');\n      self.postMessage({id:message.id,result});\n    } catch(error) {self.postMessage({id:message && message.id,error:String(error && error.message || error)});}\n    finally{responseId=null;}\n  };\n  return {init,simulate,simulateAsync,cancel,createCompiler};\n}\n\n// Propose escapes even when no ideal centre-to-centre mirror line is clear.\n// The native trial or Stillroom simulation always makes the final ruling.\nconst SnookerEscapes = (() => {\n  const tau = 2 * Math.PI\n  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)\n  const live = b => b.active !== false && Number.isFinite(b.x) && Number.isFinite(b.z)\n  const radius = b => Number.isFinite(b.r) && b.r > 0 ? b.r : .02625\n  const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle))\n\n  // A cheap ray sweep preserves narrow tangential paths between blockers.\n  // Propagate the cue centre and stop at the first ball, not at its centre.\n  function propose({balls, bounds, pockets = []}, targets, options = {}) {\n    const cue = balls.find(b => live(b) && b.n === 0)\n    const on = targets.filter(live)\n    if (!cue || !on.length) return []\n    const objects = balls.filter(b => b.n && live(b))\n    const allowed = new Set(on.map(b => b.i)), r = radius(cue)\n    const marked = objects.map(b => ({b, on: allowed.has(b.i), size: r + radius(b)}))\n    const touching = marked.filter(({b, size}) => distance(b, cue) <= size + .0001)\n    const frozen = touching.find(v => v.on)\n    const angles = [], samples = 1440\n    for (const {b, size} of marked) {\n      const d = distance(b, cue)\n      const centre = Math.atan2(b.z - cue.z, b.x - cue.x)\n      if (allowed.has(b.i)) angles.push(centre)\n      if (d <= size) continue\n      const tangent = Math.asin(size / d)\n      for (const side of [-1, 1]) {\n        angles.push(centre + side * (tangent + .0004), centre + side * (tangent - .0004))\n      }\n    }\n    for (let i = 0; i < samples; i++) angles.push(tau * i / samples)\n    const loX = bounds ? bounds.minX + r : -Infinity, hiX = bounds ? bounds.maxX - r : Infinity\n    const loZ = bounds ? bounds.minZ + r : -Infinity, hiZ = bounds ? bounds.maxZ - r : Infinity\n    const maxRails = bounds ? 4 : 0\n    const plans = []\n    for (const angle of angles) {\n      let dx = Math.cos(angle), dz = Math.sin(angle), x = cue.x, z = cue.z\n      let travelled = 0, effort = 0, loss = 1, route = '', danger = 0\n      const pushes = touching.some(({b}) => (b.x - x) * dx + (b.z - z) * dz > -1e-6)\n      let best = Infinity, aim = null\n      for (let rails = 0; rails <= maxRails; rails++) {\n        const tx = Math.abs(dx) < 1e-9 ? Infinity : ((dx > 0 ? hiX : loX) - x) / dx\n        const tz = Math.abs(dz) < 1e-9 ? Infinity : ((dz > 0 ? hiZ : loZ) - z) / dz\n        let span = Math.max(0, Math.min(tx, tz, 8))\n        let hit = null\n        for (const v of marked) {\n          const bx = v.b.x - x, bz = v.b.z - z\n          const along = bx * dx + bz * dz\n          if (along <= 0 || along > span + v.size) continue\n          const offset = bx * dz - bz * dx\n          const disc = v.size * v.size - offset * offset\n          if (disc < 0) continue\n          const t = Math.max(0, along - Math.sqrt(disc))\n          if (t <= span) { span = t; hit = v }\n        }\n        for (const b of on) {\n          const bx = b.x - x, bz = b.z - z\n          const along = bx * dx + bz * dz\n          const t = Math.min(span, Math.max(0, along))\n          const direct = hit?.b === b\n          const residual = direct ? Math.abs(bx * dz - bz * dx) :\n            Math.hypot(bx - t * dx, bz - t * dz)\n          const progress = Math.max(0, distance(cue, b) - residual)\n          const cost = residual + .009 * (travelled + t) + .009 * rails + danger\n            + (direct ? -1 : 0) + (pushes ? 4 : 0) - .03 * progress\n          if (cost < best) {\n            best = cost\n            aim = {target: b, angle, rails, route, direct, length: travelled + t,\n              effort: effort + t * loss, cost, residual}\n          }\n        }\n        if (frozen && !pushes && !rails && span > .08) {\n          const cost = -2 - .2 * Math.min(1, span)\n          aim = {target: frozen.b, angle, rails: 0, route: 'away', direct: true,\n            length: .56, effort: .56, cost, residual: 0}\n          break\n        }\n        if (hit || rails === maxRails || travelled + span > 8 || !Number.isFinite(span)) break\n        x += dx * span; z += dz * span\n        travelled += span; effort += span * loss\n        if (pockets.some(p => Math.hypot(x - p.x, z - p.z) < (p.r || .055) + r * 1.25)) break\n        const axisX = tx < tz, normal = Math.abs(axisX ? dx : dz)\n        // The outgoing angle varies with incidence, cloth and cushion.\n        // Callers supply a model for their own physics.\n        const ratio = options.rebound ? options.rebound(normal) : .86 + .38 * normal\n        route += axisX ? (dx < 0 ? 'L' : 'R') : (dz < 0 ? 'N' : 'S')\n        if (axisX) dx *= -ratio\n        else dz *= -ratio\n        const norm = Math.hypot(dx, dz)\n        dx /= norm; dz /= norm\n        loss *= 1.1 + .74 * normal * normal\n        danger += .003 * Math.max(0, loss - 2)\n      }\n      if (aim) plans.push(aim)\n    }\n    plans.sort((a, b) => a.cost - b.cost)\n    const chosen = [], seen = new Set(), limit = options.limit || 18\n    // Cover independent routes before spending on variations of the same one.\n    for (let pass = 0; pass < 2; pass++) {\n      for (const plan of plans) {\n        const key = plan.target.i + ':' + plan.route\n        if (!pass && seen.has(key)) continue\n        const spacing = plan.direct ? .012 : .099\n        if (chosen.some(q => Math.abs(wrap(plan.angle - q.angle)) < spacing)) continue\n        chosen.push(plan); seen.add(key)\n        if (chosen.length >= limit) return chosen\n      }\n    }\n    return chosen\n  }\n\n  // Measure only the white's approach BEFORE its first object contact.\n  // A lucky rebound off the wrong colour is not progress towards an escape.\n  function approach(cue, target, contacts, end) {\n    let start = cue, travelled = 0, rails = 0\n    let best = {gap: distance(cue, target), rails, travelled, correction: 0}\n    for (const point of [...contacts, end]) {\n      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.z)) continue\n      const len = distance(start, point)\n      if (len > 1e-7) {\n        const dx = (point.x - start.x) / len, dz = (point.z - start.z) / len\n        const x = target.x - start.x, z = target.z - start.z\n        const along = x * dx + z * dz\n        const t = Math.max(0, Math.min(along, len))\n        const gap = Math.hypot(x - t * dx, z - t * dz)\n        if (gap < best.gap) {\n          const error = dx * z - dz * x\n          const correction = along > 0 && along <= len + .2\n            ? (rails % 2 ? -1 : 1) * Math.atan2(error, Math.max(.08, travelled + along)) : 0\n          best = {gap, rails, travelled: travelled + t, correction}\n        }\n        travelled += len\n      }\n      if (point.kind !== 'cushion') break\n      start = point; rails++\n    }\n    return best\n  }\n  return {propose, approach}\n})()\n\n/* Bounded geometric seeds and terminal-position heuristics; legality belongs to the trial. */\nconst PCOLSearchGeometry = (() => {\n  const escapes=typeof SnookerEscapes!=='undefined'?SnookerEscapes:require('./escape-lines');\n  const distance = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);\n  const unit = (a,b) => { const d=distance(a,b); return d>1e-9?{x:(b.x-a.x)/d,z:(b.z-a.z)/d}:null; };\n  const radius = b => Number.isFinite(b.r)&&b.r>0?b.r:.026;\n  const active = b => b.active!==false && Number.isFinite(b.x) && Number.isFinite(b.z);\n  function targets(state, mask=state.rules?.ballOn, nominee=state.rules?.freeBallNominee) {\n    const nomination=mask===252?state.rules?.nominatedColour:null;\n    const effectiveMask=Number.isInteger(nomination)&&nomination>=2&&nomination<=7?1<<nomination:mask;\n    return (state.balls||[]).filter(b=>active(b)&&b.n>0&&(nominee!=null?b.i===nominee:((effectiveMask||0)&(1<<b.n))));\n  }\n  function clear(state,a,b,movingRadius,excluded=[]) {\n    const dx=b.x-a.x,dz=b.z-a.z,l2=dx*dx+dz*dz;\n    if(l2<1e-12)return false;\n    for(const ball of state.balls||[]){\n      if(!active(ball)||excluded.includes(ball.i))continue;\n      const t=Math.max(0,Math.min(1,((ball.x-a.x)*dx+(ball.z-a.z)*dz)/l2));\n      const x=ball.x-a.x-t*dx,z=ball.z-a.z-t*dz,limit=movingRadius+radius(ball)-1e-5;\n      // Component bounds reject distant balls without changing the contact comparison.\n      if(Math.abs(x)>=limit||Math.abs(z)>=limit)continue;\n      if(Math.hypot(x,z)<limit)return false;\n    }\n    return true;\n  }\n  function pocketAccepts(target,pocket) {\n    const d=unit(target,pocket),n=pocket.normal;\n    if(!d)return false;\n    if(!n||!Number.isFinite(n.x)||!Number.isFinite(n.z))return true;\n    // Native normals face into the table; maxHalfOpen is a dot threshold.\n    const dot=d.x*n.x+d.z*n.z;\n    return !Number.isFinite(pocket.maxHalfOpen)||dot<=pocket.maxHalfOpen;\n  }\n  function plantRoutes(state,cue,on=targets(state)) {\n    if(!cue||!Array.isArray(on)||on.length<2)return [];\n    const routes=[],pockets=state.pockets||[];\n    for(const potBall of on)for(let p=0;p<pockets.length;p++){\n      const pocket=pockets[p],d2=unit(potBall,pocket);\n      if(!d2||!pocketAccepts(potBall,pocket)||!clear(state,potBall,pocket,radius(potBall),[cue.i,potBall.i]))continue;\n      const g2={x:potBall.x-d2.x*(radius(potBall)*2),z:potBall.z-d2.z*(radius(potBall)*2)};\n      for(const hitBall of on){\n        if(hitBall.i===potBall.i)continue;\n        const pairDist=distance(hitBall,potBall);if(pairDist>.42)continue;\n        const d12=unit(hitBall,g2);if(!d12)continue;\n        const plantCut=d12.x*d2.x+d12.z*d2.z;if(plantCut<.45)continue;\n        if(!clear(state,hitBall,g2,radius(hitBall),[cue.i,hitBall.i,potBall.i]))continue;\n        const g1={x:hitBall.x-d12.x*(radius(cue)+radius(hitBall)),z:hitBall.z-d12.z*(radius(cue)+radius(hitBall))};\n        const direction=unit(cue,g1);if(!direction)continue;\n        const cueCut=direction.x*d12.x+direction.z*d12.z;if(cueCut<.25)continue;\n        if(!clear(state,cue,g1,radius(cue),[cue.i,hitBall.i,potBall.i]))continue;\n        const gap=distance(hitBall,g2),travel=distance(cue,g1)+gap+distance(potBall,pocket);\n        const deadPlant=plantCut>=.96&&pairDist<=.14;\n        const cut=Math.min(.95,cueCut*(plantCut**1.15)*(deadPlant?1.08:1/(1+gap*1.1)));\n        routes.push({kind:'attack',targetIndex:hitBall.i,potTargetIndex:potBall.i,pocketIndex:p,\n          priority:(deadPlant?1.15:.92)/(.1+travel),label:deadPlant?'死传球进攻':'组合传球进攻',\n          direction,travel,cut,plant:true,deadPlant,plantCut,cueCut});\n      }\n    }\n    return routes.sort((a,b)=>b.priority-a.priority);\n  }\n  function doubleRoutes(state,cue,on=targets(state)) {\n    const b=state.bounds,pockets=state.pockets||[];\n    if(!cue||!b||pockets.length<2||!Array.isArray(on)||!on.length)return [];\n    const routes=[];\n    for(const target of on){\n      const r=radius(target),walls=[\n        ['z',b.minZ+r,pk=>pk.z>0],\n        ['z',b.maxZ-r,pk=>pk.z<0],\n        ['x',b.minX+r,pk=>pk.x>-.2],\n        ['x',b.maxX-r,pk=>pk.x<.2]\n      ];\n      for(let p=0;p<pockets.length;p++){\n        const pocket=pockets[p];\n        for(const [axis,value,validPocket] of walls){\n          if(!validPocket(pocket))continue;\n          const other=axis==='x'?'z':'x';\n          const denom=Math.abs(target[axis]-value)+Math.abs(pocket[axis]-value);\n          if(denom<=1e-5)continue;\n          const tRatio=Math.abs(target[axis]-value)/denom;\n          const bounceNominal={x:target.x,z:target.z};\n          bounceNominal[axis]=value;\n          bounceNominal[other]=target[other]+(pocket[other]-target[other])*tRatio;\n          if(pockets.some(q=>distance(bounceNominal,q)<.14))continue;\n          const d1=distance(target,bounceNominal),d2=distance(bounceNominal,pocket);\n          if(d1<=.08||d2<=.08)continue;\n          const incidenceCos=Math.abs(bounceNominal[axis]-target[axis])/d1;\n          if(incidenceCos<.35||!pocketAccepts(bounceNominal,pocket))continue;\n          if(!clear(state,target,bounceNominal,r,[cue.i,target.i])||!clear(state,bounceNominal,pocket,r,[cue.i,target.i]))continue;\n          const makeVariant=comp=>{\n            const bounce={...bounceNominal};\n            bounce[other]=bounceNominal[other]+(pocket[other]-bounceNominal[other])*comp;\n            const d1Vec=unit(target,bounce);if(!d1Vec)return null;\n            const ghost={x:target.x-d1Vec.x*(radius(cue)+r),z:target.z-d1Vec.z*(radius(cue)+r)};\n            const direction=unit(cue,ghost);if(!direction)return null;\n            const cueCut=direction.x*d1Vec.x+direction.z*d1Vec.z;\n            return {bounce,ghost,direction,cueCut,travel:distance(cue,ghost)+d1+d2};\n          };\n          const primary=makeVariant(.05);\n          if(!primary||primary.cueCut<.32||!clear(state,cue,primary.ghost,radius(cue),[cue.i,target.i]))continue;\n          const aimVariants=[0,.05,.1].map(makeVariant).filter(v=>v&&v.cueCut>=.28&&clear(state,cue,v.ghost,radius(cue),[cue.i,target.i]));\n          const cut=Math.min(.78,primary.cueCut*incidenceCos*.68);\n          routes.push({kind:'attack',targetIndex:target.i,pocketIndex:p,priority:.72/(.1+primary.travel),\n            label:'翻袋进攻',direction:primary.direction,aimVariants,travel:primary.travel,cut,doubleShot:true,cushionAxis:axis});\n        }\n      }\n    }\n    return routes.sort((a,b)=>b.priority-a.priority);\n  }\n  function attackRoutes(state,cue,on,{directOnly=false}={}) {\n    const routes=[];\n    for(const target of on)for(let p=0;p<(state.pockets||[]).length;p++){\n      const pocket=state.pockets[p],d=unit(target,pocket);\n      if(!d||!pocketAccepts(target,pocket))continue;\n      const ghost={x:target.x-d.x*(radius(cue)+radius(target)),z:target.z-d.z*(radius(cue)+radius(target))};\n      const direction=unit(cue,ghost);\n      const cut=direction?direction.x*d.x+direction.z*d.z:0;\n      if(!direction||cut<.15)continue;\n      if(!clear(state,target,pocket,radius(target),[cue.i,target.i])||!clear(state,cue,ghost,radius(cue),[cue.i,target.i]))continue;\n      const travel=distance(cue,ghost)+distance(target,pocket);\n      routes.push({kind:'attack',targetIndex:target.i,pocketIndex:p,priority:1/(.1+travel),label:'直线进攻',direction,travel,cut});\n    }\n    if(!directOnly&&Array.isArray(on)&&on.length>=2)routes.push(...plantRoutes(state,cue,on));\n    return routes.sort((a,b)=>b.priority-a.priority);\n  }\n  function banks(state,cue,target) {\n    const b=state.bounds;if(!b)return [];\n    const r=radius(cue),routes=[];\n    const walls=[['x',b.minX+r],['x',b.maxX-r],['z',b.minZ+r],['z',b.maxZ-r]];\n    for(const [axis,value] of walls){\n      const other=axis==='x'?'z':'x',mirror={x:target.x,z:target.z};mirror[axis]=2*value-target[axis];\n      const denom=mirror[axis]-cue[axis],t=(value-cue[axis])/denom;\n      if(!Number.isFinite(t)||t<=0||t>=1)continue;\n      const contact={x:cue.x+t*(mirror.x-cue.x),z:cue.z+t*(mirror.z-cue.z)};\n      const lo=other==='x'?b.minX+r:b.minZ+r,hi=other==='x'?b.maxX-r:b.maxZ-r;\n      if(contact[other]<lo||contact[other]>hi)continue;\n      if(!clear(state,cue,contact,r,[cue.i])||!clear(state,contact,target,r,[cue.i,target.i]))continue;\n      routes.push({kind:'escape',targetIndex:target.i,priority:.5/(.1+distance(cue,contact)+distance(contact,target)),label:'一库解球',direction:unit(cue,contact)});\n    }\n    return routes;\n  }\n  function roundRobin(items,key) {\n    const groups=new Map();for(const item of items){const k=key(item);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(item);}\n    const out=[];for(let i=0;out.length<items.length;i++)for(const group of groups.values())if(group[i])out.push(group[i]);\n    return out;\n  }\n  const routeKey=c=>[c.kind,c.targetIndex,c.potTargetIndex??c.targetIndex,c.pocketIndex??null,c.development?'development':c.doubleShot?'double':c.plant?'plant':'direct'].join(':');\n  function diverse(items) { return roundRobin(roundRobin(items,routeKey),c=>c.targetIndex); }\n  function softContacts(state) {\n    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);if(!cue)return [];\n    return targets(state).filter(t=>clear(state,cue,t,radius(cue),[cue.i,t.i])).sort((a,b)=>distance(cue,a)-distance(cue,b)).slice(0,2).map(t=>({\n      kind:'safety',targetIndex:t.i,...nomination(state,t.i),softContact:true,label:'物理校准轻贴',\n      shot:{direction:unit(cue,t),power:.14,vertical:0,side:0,elevation:0}}));\n  }\n  // Signed k is the transverse distance of the target from the ray in ball\n  // diameters. Stop the clearance test at first contact, not past the red.\n  function thinContact(state,cue,target,k){\n    const d=distance(cue,target),r=radius(cue)+radius(target);\n    if(!(d>r)||!(Math.abs(k)<1))return null;\n    const delta=Math.asin(k*r/d),angle=Math.atan2(target.z-cue.z,target.x-cue.x)+delta;\n    const direction={x:Math.cos(angle),z:Math.sin(angle)};\n    const travel=d*Math.cos(delta)-r*Math.sqrt(1-k*k);\n    const contact={x:cue.x+travel*direction.x,z:cue.z+travel*direction.z};\n    if(!clear(state,cue,contact,radius(cue),[cue.i,target.i]))return null;\n    return {direction,contact};\n  }\n  function baulkProbes(state,cue,on,direct){\n    const b=state.bounds,rules=state.rules||{};\n    if(!b||rules.ballOn!==2||rules.inHand||rules.freeBallNominee!=null)return [];\n    const length=b.maxX-b.minX,width=b.maxZ-b.minZ;\n    if(!(width>0&&length>1.5*width))return [];\n    const reds=on.filter(t=>t.n===1&&t.x>b.minX+.55*length&&t.x-cue.x>.18*length);\n    if(!reds.length)return [];\n    const probes=[],centre=reds.reduce((sum,t)=>sum+t.z,0)/reds.length;\n    // Prefer the exposed edge on each side. An approximate tangent only\n    // orders proposals. Native trials decide the rebounds and the leave.\n    const edges=new Map();\n    function edge(sign,thin){\n      const key=sign*thin;\n      if(edges.has(key))return edges.get(key);\n      let best=null;\n      for(const target of reds){\n        const ray=thinContact(state,cue,target,key);if(!ray)continue;\n        const {direction,contact}=ray,normal=unit(contact,target),cut=Math.sqrt(1-key*key);\n        const end={x:contact.x+.15*(direction.x-cut*normal.x),z:contact.z+.15*(direction.z-cut*normal.z)};\n        const free=clear(state,contact,end,radius(cue),[cue.i,target.i]);\n        const priority=sign*(target.z-centre)/width+(free?.5:0);\n        if(!best||priority>best.priority)best={kind:'safety',targetIndex:target.i,priority,direction,baulkProbe:'thin',thin:key,label:'薄红回开球区'};\n      }\n      edges.set(key,best);return best;\n    }\n    function add(route,power,vertical=0){\n      if(!route)return;\n      const {direction,...meta}=route;\n      probes.push({...meta,shot:{direction,power,side:0,vertical,elevation:vertical<0?.025*Math.PI:0}});\n    }\n    // Centre-ball pace was bracketed on the native table. Extra side can\n    // turn an outside clip into a complete miss, especially across the pack.\n    for(const sign of [-1,1])add(edge(sign,.82),.54);\n    const attacks=diverse(direct.filter(r=>!r.plant&&reds.some(t=>t.i===r.targetIndex))).slice(0,2);\n    for(const r of attacks){\n      // Keep the exact pot line and also try pace for the cue to get away.\n      // A full contact needs draw, a fine cut can run off the far cushions.\n      const full=r.cut>.72;\n      add({...r,baulkProbe:'pot',label:'进攻带防守'},full?.57:.47+.12*r.cut,full?-.5:0);\n    }\n    for(const [thin,power] of [[.82,.61],[.945,.46],[.89,.54],[.945,.54]])\n      for(const sign of [-1,1])add(edge(sign,thin),power);\n    return probes;\n  }\n  function returnPace(state,accepted){\n    const b=state.bounds;if(!b)return [];\n    const length=b.maxX-b.minX,baulk=state.dArea?.center?.x??(b.minX+.21*length);\n    const goal=baulk-.04*length,probes=[],lines=new Map();\n    // The same edge may meet a side cushion first or catch another ball.\n    // Only bracket the pace on one observed line with two legal contacts.\n    for(const c of accepted){\n      if(c.baulkProbe!=='thin'||c.shot.side||c.shot.vertical||c.outcome?.score!==0||c.outcome.foulCode||\n          c.outcome.firstHits?.[0]!==c.targetIndex||!Number.isFinite(c.outcome.cue?.x))continue;\n      const key=[c.targetIndex,c.thin,c.shot.direction.x,c.shot.direction.z].join(':');\n      const other=lines.get(key);if(!other){lines.set(key,c);continue;}\n      const [lo,hi]=other.shot.power<c.shot.power?[other,c]:[c,other];\n      const x=lo.outcome.cue.x,y=hi.outcome.cue.x;\n      if(x<=goal||x-y<.08*length||y>b.minX+.62*length)continue;\n      const estimate=lo.shot.power+(hi.shot.power-lo.shot.power)*(x-goal)/(x-y);\n      const power=Math.min(.72,hi.shot.power+.10,estimate);\n      if(Math.min(Math.abs(power-lo.shot.power),Math.abs(power-hi.shot.power))<.012)continue;\n      probes.push({kind:'safety',baulkProbe:'pace',thin:c.thin,targetIndex:c.targetIndex,\n        label:'回程力度校准',parentCandidateId:hi.id,shot:{...hi.shot,power}});\n      if(probes.length===2)break;\n    }\n    return probes;\n  }\n  function generate(state) {\n    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);if(!cue)return [];\n    const on=targets(state),direct=attackRoutes(state,cue,on),doubles=doubleRoutes(state,cue,on).slice(0,4);\n    const doubleExpanded=doubles.flatMap(r=>(r.aimVariants?.length?r.aimVariants:[{direction:r.direction,travel:r.travel}]).map(v=>({...r,direction:v.direction,travel:v.travel,aimVariants:undefined})));\n    const groups={attack:direct.concat(doubleExpanded),safety:[],escape:[]};\n    for(const target of on){\n      const d=unit(cue,target);if(!d)continue;\n      if(clear(state,cue,target,radius(cue),[cue.i,target.i])){\n        groups.escape.push({kind:'escape',targetIndex:target.i,priority:1/(.1+distance(cue,target)),label:'直接解球',direction:d});\n      }\n        for(const thin of [0,-.45,.45,-.8,.8,-.94,.94]){\n          const aim={x:target.x-d.z*thin*(radius(cue)+radius(target)),z:target.z+d.x*thin*(radius(cue)+radius(target))};\n          if(clear(state,cue,aim,radius(cue),[cue.i,target.i]))groups.safety.push({kind:'safety',targetIndex:target.i,priority:1/(.1+distance(cue,target)),label:thin?'薄球防守':'直接防守',direction:unit(cue,aim)});\n        }\n      groups.escape.push(...banks(state,cue,target));\n    }\n    // Rotate target balls before thickness variants; obstruction decides escape allocation.\n    groups.attack=diverse(groups.attack);groups.safety=roundRobin(groups.safety,c=>c.targetIndex);\n    const blocked=!groups.escape.some(c=>c.label==='直接解球');\n    groups.escape=roundRobin(groups.escape,c=>c.targetIndex);\n    if(!blocked)groups.escape=groups.escape.filter(c=>c.label!=='直接解球').slice(0,2);\n    // Explore independent routes before parameter variants.\n    const result=[],kinds=['attack','safety','escape'];\n    const longest=Math.max(...kinds.map(k=>groups[k].length));\n    for(let variant=0;variant<5&&result.length<96;variant++){\n      for(let i=0;i<longest&&result.length<96;i++)for(const kind of kinds){\n        const route=groups[kind][i];if(!route||result.length>=96)continue;\n        const base=kind==='attack'?Math.max(.20,Math.min(.55,.20+.045*route.travel+.10*(1-route.cut))):kind==='safety'?.28:.48;\n        const {direction,...meta}=route;\n        const draw=kind==='attack'&&variant===1;\n        const vertical=draw?-.35:[0,-.35,.3,-.5,.5][variant];\n        result.push({...meta,...nomination(state,route.targetIndex),shot:{direction,power:Math.max(.08,Math.min(.85,draw?base*.9:base+[0,-.1,.1,.2,.04][variant])),side:0,vertical,elevation:vertical<0?.025*Math.PI:0}});\n      }\n    }\n    // Keep the original opening proposals and ordinary pot lanes first.\n    // At most twelve probes share the existing 36-trial coverage window.\n    const probes=baulkProbes(state,cue,on,direct);\n    for(let i=0;i<probes.length;i++)result.splice(2+3*i,0,probes[i]);\n    return result.slice(0,96);\n  }\n  function nomination(state,index) {\n    if(state.rules?.ballOn!==252)return {};\n    const explicit=state.rules?.nominatedColour;\n    const target=(state.balls||[]).find(b=>b.i===index);\n    // A free ball may stand for an explicitly nominated colour; never overwrite it.\n    return {nominatedColour:explicit>=2&&explicit<=7?explicit:target?.n>=2&&target.n<=7?target.n:2};\n  }\n  function refine(state,candidate) {\n    if(!candidate.shot)return [];\n    const boundary=candidate.executionBoundary,repairPower=boundary?.repairPower;\n    if(candidate.kind!=='attack')return Number.isFinite(repairPower)?[{...candidate,parentCandidateId:candidate.id,label:'到球力度修正',\n      executionRepair:{...boundary,referenceReachedPower:boundary.reachedPower},shot:{...candidate.shot,power:repairPower}}]:[];\n    // Compare adequate speed with stun, a modest draw and a deeper draw before\n    // reducing speed for position. Native outcomes decide which spin is useful.\n    const minimumDelta=Number.isFinite(repairPower)?Math.max(0,repairPower-candidate.shot.power):0,seen=new Set();\n    return [[Math.max(.06,minimumDelta),0],[Math.max(.10,minimumDelta),-.2],[Math.max(.12,minimumDelta),-.5],\n      [-.06,0],[.06,0],[-.03,-.5],[.04,-.5],[-.03,.5],[.04,.5]].flatMap(([delta,vertical],index)=>{\n      const power=Math.max(.08,Math.min(.85,candidate.shot.power+delta)),signature=[power,vertical].join(':');\n      if(seen.has(signature))return [];seen.add(signature);\n      return [{...candidate,...nomination(state,candidate.targetIndex),parentCandidateId:candidate.id,label:'进攻走位微调',\n        executionRepair:index<3&&boundary?{...boundary,referenceReachedPower:boundary.reachedPower}:undefined,\n        shot:{...candidate.shot,power,side:0,vertical,elevation:vertical<0?.025*Math.PI:0}}];\n    });\n  }\n  function multiBanks(state,cue,on) {\n    const b=state.bounds;if(!b)return [];\n    const r=radius(cue),walls=[['x',b.minX+r],['x',b.maxX-r],['z',b.minZ+r],['z',b.maxZ-r]],routes=[];\n    function trace(target,sequence) {\n      const mirror={x:target.x,z:target.z};\n      for(const index of sequence.slice().reverse()){const [axis,value]=walls[index];mirror[axis]=2*value-mirror[axis];}\n      const direction=unit(cue,mirror);if(!direction)return;\n      let point=cue,ray={...direction},travel=0;\n      for(const index of sequence){\n        const [axis,value]=walls[index],other=axis==='x'?'z':'x';\n        const t=(value-point[axis])/ray[axis];if(!Number.isFinite(t)||t<=1e-6)return;\n        const contact={x:point.x+t*ray.x,z:point.z+t*ray.z};\n        const lo=other==='x'?b.minX+r:b.minZ+r,hi=other==='x'?b.maxX-r:b.maxZ-r;\n        if(contact[other]<=lo+1e-5||contact[other]>=hi-1e-5||!clear(state,point,contact,r,[cue.i]))return;\n        travel+=t;point=contact;ray[axis]*=-1;\n      }\n      if(!clear(state,point,target,r,[cue.i,target.i]))return;\n      travel+=distance(point,target);\n      routes.push({kind:'escape',targetIndex:target.i,label:sequence.length===2?'两库解球':'三库解球',direction,travel,priority:1/(.1+travel)});\n    }\n    for(const depth of [2,3]){\n      function enumerate(sequence){\n        if(sequence.length===depth){for(const target of on)trace(target,sequence);return;}\n        for(let w=0;w<4;w++)if(w!==sequence[sequence.length-1])enumerate([...sequence,w]);\n      }\n      enumerate([]);\n    }\n    return roundRobin(routes.sort((a,b)=>b.priority-a.priority),r=>r.label).slice(0,32);\n  }\n  function escapeSeeds(state) {\n    const paths=escapes.propose(state,targets(state));\n    const trapped=paths.length>0&&paths.every(p=>!p.direct&&p.length<.08);\n    // If completely enclosed, try several genuine lines to the ball on.\n    // More speed cannot open a corridor before the first contact.\n    const lines=paths.slice(0,trapped?6:18);\n    const seeds=lines.map(({angle,target,rails,route,effort})=>({\n      kind:'escape',targetIndex:target.i,...nomination(state,target.i),label:route==='away'?'贴球打离':'解球路线',\n      route,rails,shot:{direction:{x:Math.cos(angle),z:Math.sin(angle)},\n        power:Math.min(.82,.185+.039*effort+.011*rails),side:0,vertical:0,elevation:0}\n    }));\n    if(!trapped)for(const c of seeds.slice(0,5))for(const side of [-.32,.32])\n      seeds.push({...c,shot:{...c.shot,side}});\n    return seeds;\n  }\n  function approach(state,seed,r) {\n    const cue=state.balls.find(b=>active(b)&&b.n===0);\n    const target=targets(state).find(b=>b.i===seed.targetIndex);\n    if(!cue||!target)return null;\n    const end=r.balls?.find(b=>b.n===0)??r.nextBalls?.find(b=>b.n===0);\n    const path=escapes.approach(cue,target,r.contacts||[],end);\n    return {...path,miss:Math.max(0,path.gap-radius(cue)-radius(target))};\n  }\n  function generateRecovery(state,options={}) {\n    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);if(!cue)return [];\n    const routes=options.multiCushion?multiBanks(state,cue,targets(state)):[];\n    for(const target of options.multiCushion?[]:targets(state)){\n      const d=unit(cue,target);if(!d)continue;\n      for(const thin of [0,-.92,.92]){\n        const aim={x:target.x-d.z*thin*(radius(cue)+radius(target)),z:target.z+d.x*thin*(radius(cue)+radius(target))};\n        if(clear(state,cue,aim,radius(cue),[cue.i,target.i]))routes.push({kind:'escape',targetIndex:target.i,label:thin?'薄球解球微调':'直接解球微调',direction:unit(cue,aim)});\n      }\n      routes.push(...banks(state,cue,target));\n    }\n    const result=[],seen=new Set();\n    const variants=options.multiCushion?[.67,.85,.39].flatMap(power=>routes.map(route=>({route,power}))):routes.flatMap(route=>[.19,.39,.67].map(power=>({route,power})));\n    for(const offset of [0,-.003,.003])for(const {route,power} of variants){\n      if(result.length>=96)return result;\n      const a=Math.atan2(route.direction.z,route.direction.x)+offset;\n      const key=[a.toFixed(5),power,route.targetIndex].join(':');if(seen.has(key))continue;seen.add(key);\n      const {direction,...meta}=route;\n      result.push({...meta,...nomination(state,route.targetIndex),shot:{direction:{x:Math.cos(a),z:Math.sin(a)},power,side:0,vertical:0,elevation:0}});\n    }\n    return result;\n  }\n  function opportunity(state,mask) {\n    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);\n    if(!cue||!mask)return {chance:0,lanes:0};\n    const routes=attackRoutes(state,cue,targets(state,mask,null));\n    return {chance:routes.length?Math.max(...routes.map(r=>r.priority)):0,lanes:routes.length};\n  }\n  function evaluate(state,candidate,trialResult) {\n    const adjudication=trialResult.adjudication;\n    const scoreDelta=Number.isFinite(adjudication.score)?adjudication.score:0;\n    const next={...state,balls:trialResult.nextBalls||[],rules:{ballOn:adjudication.nextBallOn}};\n    const cue=next.balls.find(b=>active(b)&&b.n===0),on=targets(next,adjudication.nextBallOn,null);\n    const scale=state.bounds?Math.hypot(state.bounds.maxX-state.bounds.minX,state.bounds.maxZ-state.bounds.minZ):1;\n    const separation=cue&&on.length?Math.min(...on.map(b=>distance(cue,b)))/Math.max(scale,1e-9):0;\n    const incoming=opportunity(next,adjudication.nextBallOn);\n    const root=state.rootPlayerIndex??state.rules?.playerIndex??0,actor=state.rules?.playerIndex??0;\n    const nextActor=trialResult.nextContext?.playerIndex??trialResult.nextSnapshot?.rules?.playerIndex??(adjudication.continueBreak?actor:1-actor);\n    const stays=nextActor===root;\n    const features={scoreDelta,cueSafety:separation,targetSeparation:separation,\n      opponentChance:stays?0:incoming.chance,nextChance:stays?incoming.chance:0,\n      laneAvailability:incoming.lanes};\n    const netPoints=scoreDelta*(actor===root?1:-1),futureValue=Math.min(7,incoming.chance*3)*(stays?1:-1);\n    Object.assign(features,{netPoints,futureValue,nextPlayerIndex:nextActor});\n    return {score:netPoints+futureValue,netPoints,futureValue,terminalValue:0,features};\n  }\n  function positionSectors(state,target,limit=4,ignoredIds=[]) {\n    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);if(!cue||!target)return [];\n    const out=[],b=state.bounds;\n    for(let p=0;p<(state.pockets||[]).length;p++){\n      const pocket=state.pockets[p],toward=unit(target,pocket);if(!toward||!pocketAccepts(target,pocket)||!clear(state,target,pocket,radius(target),[cue.i,target.i,...ignoredIds]))continue;\n      for(const offset of [0,-.35,.35])for(const length of [.24,.42]){\n        const angle=Math.atan2(-toward.z,-toward.x)+offset,axis={x:Math.cos(angle),z:Math.sin(angle)};\n        const centre={x:target.x+axis.x*length,z:target.z+axis.z*length};\n        if(b&&(centre.x<b.minX+radius(cue)||centre.x>b.maxX-radius(cue)||centre.z<b.minZ+radius(cue)||centre.z>b.maxZ-radius(cue)))continue;\n        const ghost={x:target.x+axis.x*(radius(cue)+radius(target)),z:target.z+axis.z*(radius(cue)+radius(target))};\n        if(!clear(state,centre,ghost,radius(cue),[cue.i,target.i,...ignoredIds]))continue;\n        out.push({id:`sector-${target.i}-${p}-${length}-${offset}`,targetId:target.i,pocketIndex:p,origin:{x:target.x,z:target.z},axis,centre,distance:length,minDistance:Math.max(.09,length-.12),maxDistance:length+.12,angleTolerance:.15,arrivalTolerance:.75,priority:1/(.2+distance(target,pocket)+length+Math.abs(offset)*.15)});\n      }\n    }\n    return out.sort((a,b)=>b.priority-a.priority).slice(0,limit);\n  }\n  function sectorCheck(cue,sector,trace) {\n    if(!cue||!sector)return {met:false,distance:null,angle:null,arrivalAligned:false};\n    const dx=cue.x-sector.origin.x,dz=cue.z-sector.origin.z,length=Math.hypot(dx,dz);\n    const angle=length>1e-9?Math.acos(Math.max(-1,Math.min(1,(dx*sector.axis.x+dz*sector.axis.z)/length))):Math.PI;\n    let arrivalAngle=null;\n    if(Array.isArray(trace))for(let j=trace.length-2;j>=0;j--){const a=trace[j];if(!Number.isFinite(a.x)||!Number.isFinite(a.z))continue;const d=Math.hypot(cue.x-a.x,cue.z-a.z);if(d<.015)continue;\n      arrivalAngle=Math.acos(Math.max(-1,Math.min(1,Math.abs(((cue.x-a.x)*sector.axis.x+(cue.z-a.z)*sector.axis.z)/d))));break;}\n    const inSector=length>=sector.minDistance&&length<=sector.maxDistance&&angle<=sector.angleTolerance;\n    const arrivalAligned=arrivalAngle!==null&&arrivalAngle<=sector.arrivalTolerance;\n    return {met:inSector,inSector,distance:length,angle,arrivalAngle,arrivalAligned};\n  }\n  function transitionGraph(state,limit=12) {\n    const balls=(state.balls||[]).filter(active),cue=balls.find(b=>b.n===0),allReds=balls.filter(b=>b.n===1),colours=balls.filter(b=>b.n>=2),edges=[];\n    const open=cue?attackRoutes(state,cue,allReds):[],openIds=new Set(open.map(r=>r.targetIndex));\n    const pocketableReds=allReds.filter(b=>(state.pockets||[]).some(p=>pocketAccepts(b,p)&&clear(state,b,p,radius(b),[cue?.i,b.i]))||openIds.has(b.i))\n      .sort((a,b)=>Number(openIds.has(b.i))-Number(openIds.has(a.i))||\n        Math.min(...(state.pockets||[{x:0,z:0}]).map(p=>distance(a,p)))-Math.min(...(state.pockets||[{x:0,z:0}]).map(p=>distance(b,p))));\n    const toReds=(pocketableReds.length?pocketableReds:allReds).slice(0,6);\n    const fromReds=state.rules?.ballOn===2&&openIds.size?allReds.filter(b=>openIds.has(b.i)).slice(0,5):toReds;\n    const poolReds=[...new Map([...fromReds,...toReds].map(b=>[b.i,b])).values()];\n    const sectorTargets=[...poolReds,...colours],ignoredIds=sectorTargets.map(b=>b.i);\n    const sectorsById=new Map(sectorTargets.map(b=>[b.i,positionSectors(state,b,24,ignoredIds)]));\n    // All sectors aimed at one pocket share this geometry; keep caches private to this call.\n    const pocketGeometry=new Map();\n    for(const from of [...fromReds,...colours])for(const to of from.n===1?colours:toReds){\n      const sectors=sectorsById.get(to.i);if(!sectors?.length)continue;\n      let byPocket=pocketGeometry.get(to);if(!byPocket){byPocket=new Map();pocketGeometry.set(to,byPocket);}\n      const pocketClear=new Map(),excluded=[cue.i,to.i,from.i];\n      for(const sector of sectors){\n        const p=sector.pocketIndex;let path=byPocket.get(p);\n        if(!path){const pocket=state.pockets[p],toward=unit(to,pocket);\n          path={pocket,ghost:{x:to.x-toward.x*(radius(cue)+radius(to)),z:to.z-toward.z*(radius(cue)+radius(to))}};byPocket.set(p,path);}\n        const {pocket,ghost}=path;\n        let laneClear=pocketClear.get(p);\n        if(laneClear===undefined){laneClear=clear(state,to,pocket,radius(to),excluded);pocketClear.set(p,laneClear);}\n        if(!laneClear||!clear(state,sector.centre,ghost,radius(cue),excluded))continue;\n        const travel=distance(from,sector.centre);edges.push({fromId:from.i,toId:to.i,sectorId:sector.id,sector,priority:sector.priority/(.2+travel)});}}\n    const ranked=edges.sort((a,b)=>b.priority-a.priority),out=[];\n    for(const from of [...fromReds,...colours])out.push(...ranked.filter(e=>e.fromId===from.i).slice(0,2));\n    for(const edge of out.filter(e=>fromReds.some(b=>b.i===e.fromId))){const successor=out.find(e=>e.fromId===edge.toId&&e.toId!==edge.fromId);edge.successor=successor?{fromId:successor.fromId,toId:successor.toId,sectorId:successor.sectorId}:null;}\n    return out.sort((a,b)=>b.priority-a.priority).slice(0,limit);\n  }\n  function shadowZones(state,on=targets(state)) {\n    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0),out=[],bounds=state.bounds;if(!cue)return out;\n    for(const blocker of (state.balls||[]).filter(b=>active(b)&&b.n>0&&!on.some(t=>t.i===b.i)))for(const target of on){\n      const axis=unit(target,blocker);if(!axis)continue;\n      let visibleTarget=null;\n      for(const length of [.10,.22,.36]){const centre={x:blocker.x+axis.x*length,z:blocker.z+axis.z*length};\n        if(bounds&&(centre.x<bounds.minX+radius(cue)||centre.x>bounds.maxX-radius(cue)||centre.z<bounds.minZ+radius(cue)||centre.z>bounds.maxZ-radius(cue)))continue;\n        const shadowCue={...cue,...centre};\n        let hidden=true;\n        if(visibleTarget&&edgeVisibility(state,shadowCue,visibleTarget,true)!==0)hidden=false;\n        else for(const t of on){if(t===visibleTarget)continue;if(edgeVisibility(state,shadowCue,t,true)!==0){visibleTarget=t;hidden=false;break;}}\n        if(hidden){out.push({id:`shadow-${blocker.i}-${target.i}-${length}`,hideBehindBallId:blocker.i,centre,radius:.045});if(out.length===12)return out;}}}\n    return out;\n  }\n  function edgeVisibility(state,cue,target,stopAtFirst) {\n    const length=distance(cue,target);if(!(length>1e-9))return 0;\n    const cueRadius=radius(cue),r=cueRadius+radius(target),excluded=[cue.i,target.i];\n    if(length<=r)return clear(state,cue,target,cueRadius,excluded)?2:0;\n    const tangent=Math.asin(Math.min(1,r/length)),angle=Math.atan2((target.z-cue.z)/length,(target.x-cue.x)/length),travel=Math.sqrt(length*length-r*r);\n    let visible=0;\n    for(let sign=-1;sign<=1;sign+=2){const a=angle+sign*tangent,contact={x:cue.x+Math.cos(a)*travel,z:cue.z+Math.sin(a)*travel};if(clear(state,cue,contact,cueRadius,excluded)){visible++;if(stopAtFirst)return visible;}}\n    return visible;\n  }\n  function visibleEdges(state,cue,target) { return edgeVisibility(state,cue,target,false); }\n\n  return {generate,generateRecovery,escapeSeeds,approach,refine,roundRobin,routeKey,diverse,softContacts,targets,plantRoutes,doubleRoutes,attackRoutes,opportunity,clear,evaluate,positionSectors,transitionGraph,sectorCheck,shadowZones,visibleEdges,thinContact,returnPace};\n})();\nif(typeof module!=='undefined'&&module.exports)module.exports=PCOLSearchGeometry;\n\n\n/* Bounded geometric proxies, not calibrated pot probabilities or opponent trials. */\nconst PCOLTacticalPolicy = (() => {\n  const core=typeof PCOLCore!=='undefined'?PCOLCore:typeof require==='function'?require('./rules-core'):null;\n  const skill=()=>typeof PCOLShotSkill!=='undefined'?PCOLShotSkill:require('./shot-skill');\n  const active=b=>b.active!==false;\n  const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);\n  const clamp=n=>Math.max(0,Math.min(1,n));\n  function analyze(state) {\n    const scores=state.scores||state.rules?.scores||[0,0],actor=state.rootPlayerIndex??state.rules?.playerIndex??0;\n    const deficit=(scores[1-actor]||0)-(scores[actor]||0);\n    const remaining=Number.isFinite(state.remainingPoints)?state.remainingPoints:null;\n    const liveReds=(state.balls||[]).filter(b=>active(b)&&b.n===1).length;\n    const snookersInHand=remaining!==null&&-deficit>remaining;\n    const shallowNeedSnookers=remaining!==null&&deficit>remaining&&(deficit-remaining)<=12&&liveReds>=3;\n    return {objective:remaining!==null&&deficit>remaining?'need-snookers':deficit<0&&remaining!==null&&-deficit>remaining*.55?'contain':'build',\n      style:'unified',deficit,remainingPoints:remaining,\n      snookersInHand,shallowNeedSnookers};\n  }\n  function routeQuality(route,scale) {\n    return clamp((route.cut||.15)**1.5/(1+2*(route.travel||0)/scale));\n  }\n  function potQuality(state,route,cue,target,scale){\n    const base=routeQuality(route,scale),pocket=state.pockets?.[route.pocketIndex];\n    const level=skill().forPlayer(state);\n    if(!level||!target||!pocket?.r||!route.direction||route.plant||route.doubleShot)return base;\n    const shot={direction:route.direction,power:.3,vertical:0};\n    const sigma=skill().describe(state,{...route,shot},level).angleSigma;\n    const object=dist(target,pocket),travel=route.travel||dist(cue,target)+object;\n    const diameter=(cue.r||.026)+(target.r||.026);\n    // Across both legs a cue error displaces contact by Lcue * error.\n    // The red then magnifies it by Lobject / (diameter * cut). Retain\n    // the previous distance bound on hangers and very short approaches.\n    const lever=Math.max(0,travel-object)*object/diameter;\n    const tolerance=Math.atan2(Math.max(0,pocket.r-(target.r||.026))*(route.cut||.15),Math.max(.01,travel,lever));\n    return base*clamp(tolerance/(Math.sqrt(3)*sigma));\n  }\n  function aggregate(state,values) {\n    const context=analyze(state),mean=values.reduce((a,b)=>a+b,0)/values.length;\n    const downside=Math.max(0,mean-Math.min(...values));\n    const lead=-(context.deficit||0),remaining=Math.max(1,context.remainingPoints||1);\n    const riskPreference=.12+.18*clamp(lead/remaining);\n    return {score:mean-riskPreference*downside,mean,downside,riskPreference};\n  }\n  function layout(state,geometry) {\n    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0),on=geometry.targets(state,state.rules?.ballOn,null);\n    const b=state.bounds,scale=b?Math.hypot(b.maxX-b.minX,b.maxZ-b.minZ):2;\n    if(!cue)return {best:0,lanes:0,edgeVisibility:0,rail:1,access:0,buried:1,mobility:0};\n    const routes=geometry.attackRoutes(state,cue,on).map(r=>{\n      const potId=r.potTargetIndex??r.targetIndex;\n      const target=on.find(b=>b.i===potId)||on.find(b=>b.i===r.targetIndex),nominee=state.rules?.freeBallNominee===r.targetIndex;\n      const mask=state.rules?.ballOn||0,nominated=state.rules?.nominatedColour;\n      const points=nominee?(mask===2?1:mask===252?(nominated||target?.n||2):Math.max(0,...[2,3,4,5,6,7].filter(n=>mask&(1<<n)))):target?.n||0;\n      const quality=potQuality(state,r,cue,target,scale);\n      return {...r,quality,pointValue:quality*points};\n    }).sort((a,b)=>b.pointValue-a.pointValue);\n    const best=routes[0],alternative=routes.find(r=>r.targetIndex!==best?.targetIndex);\n    const third=routes.find(r=>r.targetIndex!==best?.targetIndex&&r.targetIndex!==alternative?.targetIndex);\n    const mobility=clamp((best?.quality||0)+.45*(alternative?.quality||0)+.2*(third?.quality||0));\n    let visible=0,total=0;\n    for(const target of on){\n      const d=dist(cue,target);if(!d)continue;\n      const dx=(target.x-cue.x)/d,dz=(target.z-cue.z)/d,offset=(cue.r||.026)+(target.r||.026);\n      for(const edge of [-.8,0,.8]){\n        total++;\n        if(geometry.clear(state,cue,{x:target.x-dz*offset*edge,z:target.z+dx*offset*edge},cue.r||.026,[cue.i,target.i]))visible++;\n      }\n    }\n    const rail=b?clamp(1-Math.min(cue.x-b.minX,b.maxX-cue.x,cue.z-b.minZ,b.maxZ-cue.z)/(.12*scale)):0;\n    const neighbours=(state.balls||[]).filter(ball=>active(ball)&&ball.n>0&&dist(cue,ball)<.13).length;\n    // Accessibility counts target/pocket lanes independently of the cue path.\n    let accessible=0;\n    for(const target of on)if((state.pockets||[]).some(p=>geometry.clear(state,target,p,target.r||.026,[cue.i,target.i])))accessible++;\n    const effectiveMask=state.rules?.ballOn===252&&state.rules?.nominatedColour?1<<state.rules.nominatedColour:state.rules?.ballOn;\n    const snooker=geometry.visibleEdges?null:core?.isSnookered(state.balls||[],effectiveMask,undefined,{inHand:!!state.rules?.inHand});\n    const direct=core?.hasDirectHit(state.balls||[],effectiveMask,undefined,{inHand:!!state.rules?.inHand});\n    return {best:best?.quality||0,pointValue:best?.pointValue||0,bestQuality:Math.max(0,...routes.map(r=>r.quality)),\n      snookered:geometry.visibleEdges?on.length>0&&on.every(target=>geometry.visibleEdges(state,cue,target)===0):snooker?.snookered??null,hasDirectHit:direct?.hasDirectHit??null,\n      bestTargetIndex:best?.targetIndex??null,alternative:alternative?.quality||0,\n      alternativeTargets:Math.max(0,new Set(routes.map(r=>r.targetIndex)).size-1),targets:on.length,mobility,\n      lanes:routes.length,edgeVisibility:total?visible/total:0,\n      rail,access:on.length?accessible/on.length:0,buried:clamp(neighbours/3)};\n  }\n  function accessibleReds(state,ids,geometry) {\n    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);\n    return new Set((state.balls||[]).filter(b=>active(b)&&b.n===1&&ids.has(b.i)&&\n      (state.pockets||[]).some(p=>geometry.clear(state,b,p,b.r||.026,[cue?.i,b.i]))).map(b=>b.i));\n  }\n  function blockerResources(state) {\n    const live=(state.balls||[]).filter(b=>active(b)&&b.n>0),on=core?.ballOnNumbers(state.rules?.ballOn||0)||[];\n    return live.filter(b=>!on.includes(b.n)).length;\n  }\n  function classify(state,candidate,result,geometry,prepared) {\n    const verdict=result.adjudication||{};\n    if(verdict.foulCode)return 'escape';\n    if(verdict.score>0)return 'attack';\n    const rules={...state.rules,...result.nextSnapshot?.rules,...result.nextContext};\n    rules.ballOn=result.nextContext?.ballOn??result.nextSnapshot?.rules?.ballOn??verdict.nextBallOn??state.rules?.ballOn;\n    const next={...state,balls:result.nextBalls||state.balls,rules};\n    const before=prepared?(prepared.root.before??=(prepared.root.layout?prepared.root.layout(state):layout(state,geometry))):layout(state,geometry);\n    // Classification retains declarations; evaluation clears them for the next turn.\n    const sameNext=prepared&&next.balls===prepared.next.balls&&\n      Object.keys(rules).every(k=>rules[k]===prepared.next.rules[k])&&\n      Object.keys(prepared.next.rules).every(k=>rules[k]===prepared.next.rules[k]);\n    const after=sameNext?prepared.after:prepared?.root.layout?prepared.root.layout(next):layout(next,geometry);\n    if(before.hasDirectHit===false&&after.hasDirectHit!==false)return 'escape';\n    if(after.snookered===true)return 'snooker';\n    if(after.bestQuality<.2&&after.pointValue<1)return 'contain';\n    return 'exposure';\n  }\n  function prepareRoot(state,geometry) {\n    const redIds=new Set((state.balls||[]).filter(b=>active(b)&&b.n===1).map(b=>b.i));\n    return {context:analyze(state),redIds,oldAccess:accessibleReds(state,redIds,geometry),\n      scale:state.bounds?Math.hypot(state.bounds.maxX-state.bounds.minX,state.bounds.maxZ-state.bounds.minZ):2,\n      blockersBefore:blockerResources(state),shadowBefore:geometry.shadowZones?geometry.shadowZones(state).length:0};\n  }\n  // A session belongs to one bounded search. Ordinary evaluate calls still accept mutable inputs.\n  function createSession(geometry) {\n    const roots=new WeakMap(),layouts=new WeakMap();\n    // Both unset declaration forms are geometric equivalents; an actual nomination is distinct.\n    const sameRules=(a={},b={})=>[...new Set([...Object.keys(a),...Object.keys(b)])].every(k=>\n      a[k]===b[k]||['nominatedColour','freeBallNominee'].includes(k)&&a[k]==null&&b[k]==null);\n    function cachedLayout(state) {\n      const balls=state.balls;\n      if(!balls||typeof balls!=='object')return layout(state,geometry);\n      let entries=layouts.get(balls);\n      const cached=entries?.find(e=>e.bounds===state.bounds&&e.pockets===state.pockets&&e.skill===state.skill&&e.opponentSkill===state.opponentSkill&&e.opponentModel===state.opponentModel&&e.skillPlayerIndex===state.skillPlayerIndex&&e.rootPlayerIndex===state.rootPlayerIndex&&sameRules(e.rules,state.rules));\n      if(cached)return cached.value;\n      const value=layout(state,geometry);\n      if(!entries){entries=[];layouts.set(balls,entries);}\n      entries.push({bounds:state.bounds,pockets:state.pockets,rules:state.rules,skill:state.skill,opponentSkill:state.opponentSkill,opponentModel:state.opponentModel,skillPlayerIndex:state.skillPlayerIndex,rootPlayerIndex:state.rootPlayerIndex,value});\n      return value;\n    }\n    return {layout:cachedLayout,evaluate(state,candidate,result){\n      let root=roots.get(state);\n      if(!root){root={...prepareRoot(state,geometry),layout:cachedLayout,results:new WeakMap()};roots.set(state,root);}\n      return evaluate(state,candidate,result,geometry,root);\n    }};\n  }\n  function createEvaluator(state,geometry) {\n    const session=createSession(geometry);\n    return (candidate,result)=>session.evaluate(state,candidate,result);\n  }\n  function evaluate(state,candidate,result,geometry,preparedRoot) {\n    const verdict=result.adjudication||{},points=Number.isFinite(verdict.score)?verdict.score:0;\n    const root=state.rootPlayerIndex??state.rules?.playerIndex??0,actor=state.rules?.playerIndex??0;\n    const nextRules={...state.rules,...result.nextSnapshot?.rules,...result.nextContext};\n    nextRules.ballOn=result.nextContext?.ballOn??result.nextSnapshot?.rules?.ballOn??verdict.nextBallOn;\n    nextRules.playerIndex=result.nextContext?.playerIndex??result.nextSnapshot?.rules?.playerIndex??(verdict.continueBreak?actor:1-actor);\n    const stays=nextRules.playerIndex===root;\n    const next={...state,balls:result.nextBalls||[],rules:{...nextRules,nominatedColour:null,freeBallNominee:null}};\n    const rootData=preparedRoot||prepareRoot(state,geometry),facts=rootData.results?.get(result)||{};\n    if(rootData.results)rootData.results.set(result,facts);\n    const after=facts.after??=(rootData.layout?rootData.layout(next):layout(next,geometry));\n    const {context,redIds,oldAccess,scale,blockersBefore,shadowBefore}=rootData;\n    const newAccess=facts.newAccess??=accessibleReds(next,redIds,geometry);\n    const freedRedIds=[...newAccess].filter(i=>!oldAccess.has(i));\n    // Fixed original-red denominator: a pot or red/colour phase change cannot inflate development.\n    const development=(redIds.size?freedRedIds.length/redIds.size:0)*(1-after.buried)*(1-after.rail);\n    const effect=facts.effect??=classify(state,candidate,result,geometry,{root:rootData,next,after,newAccess});\n    const difficulty=effect==='attack'?1-routeQuality(candidate,scale):0;\n    const features={scoreDelta:points,objective:context.objective,style:context.style,routeDifficulty:difficulty,\n      nextChance:stays?after.best:0,nextTargetIndex:stays?after.bestTargetIndex:null,\n      alternativeLanes:stays?after.alternative||0:0,alternativeTargets:stays?after.alternativeTargets||0:0,\n      opponentChance:stays?0:after.best,opponentTargetIndex:stays?null:after.bestTargetIndex,\n      visibleTargetEdges:after.edgeVisibility,cueRailRestriction:after.rail,cueBuried:after.buried,\n      clusterAccessibility:redIds.size?newAccess.size/redIds.size:0,freedRedIds,\n      development,laneAvailability:after.lanes};\n    const netPoints=points*(actor===root?1:-1);\n    // All values use points. Route quality is a bounded proxy for short-horizon value.\n    const incomingProfile=skill().forPlayer(next),position=incomingProfile?.dimensions?.position;\n    // Only the continuation proxy changes. Scored points, fouls and verified\n    // physics outcomes remain untouched; sparse evidence shrinks toward zero.\n    const positionAdjustment=position?Math.max(-.2,Math.min(.2,position.adjustment)):0;\n    const alternative=after.alternative||0;\n    const leaf=(after.pointValue||0)*(1+positionAdjustment)+.6*alternative+\n      Math.min(.25,alternative)*Math.min(2,after.alternativeTargets||0);\n    let futureValue=stays?leaf:-leaf;\n    const baseScores=state.scores||state.rules?.scores||[0,0];\n    const derivedScores=baseScores.map((score,index)=>score+(points>0&&index===actor?points:points<0&&index!==actor?-points:0));\n    const scores=result.nextContext?.scores||result.nextSnapshot?.rules?.scores||derivedScores;\n    const early=!verdict.foulCode&&core?.earlyFrameOutcome({balls:next.balls,ballOn:next.rules.ballOn,scores,playerIndex:nextRules.playerIndex,\n      actor,continueBreak:!!verdict.continueBreak,freeBall:!!nextRules.freeBallAvailable,freeBallReview:!!nextRules.freeBallReview});\n    const terminal=verdict.frameOutcome==='end'||nextRules.ballOn===0||!!early;\n    const margin=(scores[root]||0)-(scores[1-root]||0);\n    const remaining=core?.remainingPoints(next.balls,next.rules.ballOn);\n    const removed=Number.isFinite(state.remainingPoints)&&Number.isFinite(remaining)?Math.max(0,state.remainingPoints-remaining):0;\n    const blockersAfter=blockerResources(next);\n    const blockerDelta=blockersAfter-blockersBefore;\n    const live=(next.balls||[]).filter(b=>active(b)&&b.n>0);\n    const liveRedsAfter=live.filter(b=>b.n===1).length;\n    const mathematicallyDead=margin< -7&&live.length===1&&live[0].n===7;\n    const cue=next.balls.find(b=>active(b)&&b.n===0),bounds=next.bounds;\n    const cueBaulk=bounds&&cue?clamp(1-(cue.x-bounds.minX)/(bounds.maxX-bounds.minX)):0;\n    const displaced=facts.displaced??=(next.balls||[]).filter(b=>active(b)&&b.n>0&&state.balls.some(old=>old.i===b.i&&dist(old,b)>.02));\n    const objectBallLeak=facts.objectBallLeak??=(()=>{\n      const legalIds=new Set(geometry.targets(next,next.rules.ballOn,null).map(b=>b.i));\n      const displacedLegal=displaced.filter(b=>legalIds.has(b.i));\n      const leakRoutes=!stays&&cue?geometry.attackRoutes(next,cue,displacedLegal):[];\n      return stays?0:leakRoutes.reduce((best,route)=>{\n        const target=displacedLegal.find(b=>b.i===route.targetIndex);\n        const proximity=target?Math.max(0,...(next.pockets||[]).map(p=>clamp(1-dist(target,p)/(.18*scale)))):0;\n        return Math.max(best,potQuality(next,route,cue,target,scale)*(1+proximity));\n      },0);\n    })();\n    const stillNeedsSnookers=Number.isFinite(remaining)&&-margin>remaining;\n    const snookerGap=Number.isFinite(remaining)?Math.max(0,-margin-remaining):0;\n    const shallowComeback=stillNeedsSnookers&&liveRedsAfter>=2&&snookerGap<=12&&(points>=5||(points===1&&stays&&after.best>=.25));\n    const clinchAfter=Number.isFinite(remaining)&&margin>remaining;\n    const clinchBonus=!verdict.foulCode&&clinchAfter&&netPoints>0?(context.snookersInHand?1.5:3.5):0;\n    const recoveryCost=context.objective==='need-snookers'&&margin<0&&!shallowComeback?Math.max(0,removed-Math.max(0,netPoints)):0;\n    const shadowAfter=facts.shadowAfter??=(geometry.shadowZones?geometry.shadowZones(next).length:0);\n    const shadowDelta=clamp(shadowAfter/6)-clamp(shadowBefore/6);\n    const lostObjects=(state.balls||[]).filter(b=>active(b)&&b.n>0&&!live.some(n=>n.i===b.i)).length;\n    const resourceValue=stillNeedsSnookers&&!shallowComeback?(2*blockerDelta-4*lostObjects+6*shadowDelta)+(!stays&&after.snookered?6:0):\n      stillNeedsSnookers&&!stays&&after.snookered?6:0;\n    const scoringDiscount=stillNeedsSnookers&&netPoints>0?(shallowComeback?-.15*netPoints:-.85*netPoints):0;\n    if(stillNeedsSnookers&&futureValue>0)futureValue*=shallowComeback?.75:.15;\n    const incomingSign=nextRules.playerIndex===root?1:-1;\n    // Compare the actual leave, including a pot on an untouched red. A cue\n    // in baulk beside a loose red is not a long safety. A genuine block at\n    // the black end can be stronger than any open-table return to baulk.\n    const redSafety=!candidate?.opening&&!terminal&&!verdict.foulCode&&points===0&&\n      nextRules.ballOn===2&&cue&&bounds&&liveRedsAfter>0;\n    const nearestRed=redSafety?Math.min(...live.filter(b=>b.n===1).map(b=>dist(cue,b))):0;\n    const separation=redSafety?clamp((nearestRed/scale-.15)/.4):0;\n    const deep=clamp((cueBaulk-.54)/.26);\n    const danger=Math.max(after.bestQuality||0,objectBallLeak);\n    // Only the excess above an easy chance counts as exposure here. The\n    // ordinary value of an untouched target is already in the next visit.\n    const exposure=redSafety?.5*Math.max(0,danger-.35):0;\n    const effectiveLeak=Math.max(exposure,objectBallLeak)*(clinchAfter?.2:1);\n    const longReturn=!!redSafety&&deep>.45&&separation>.5;\n    const protectedReturn=longReturn&&danger<.22;\n    let control=cueBaulk+after.rail;\n    if(redSafety){\n      const blocked=after.hasDirectHit===false?.97:after.snookered?.72:0;\n      const restricted=.12*cueBaulk+.20*after.rail+.20*after.buried+.12*separation+.44*deep*separation;\n      // Keep every ordinary red safety below a red scored, and remove the\n      // positional credit by the existing costly-miss threshold.\n      control=Math.max(blocked,Math.min(.89,restricted))*(1-clamp((danger-.12)/.23));\n    }\n    const defensiveValue=verdict.continueBreak?0:-incomingSign*(control*(1-Math.min(1,effectiveLeak))-3*effectiveLeak);\n    const openingBonus=candidate?.opening&&!verdict.foulCode&&!stays&&bounds&&cue?\n      (cueBaulk>=.68?2.5*cueBaulk*(1-Math.min(1,after.best*2)):-5*Math.max(0,.6-cueBaulk)):0;\n    const safeMiss=!verdict.foulCode&&points===0&&!stays&&after.best<.22&&objectBallLeak<.25&&\n      (redSafety?protectedReturn||after.snookered===true||after.hasDirectHit===false||after.rail>=.5&&separation>.25:\n        cueBaulk>=.55||after.rail>=.5||after.snookered===true);\n    const costlyMiss=!verdict.foulCode&&points===0&&!stays&&(after.best>=.35||objectBallLeak>=.35);\n    const twoWayPotential=!verdict.foulCode&&points>0&&stays&&(cueBaulk>=.58||after.rail>=.55);\n    const immediateCost=-recoveryCost+resourceValue+defensiveValue+scoringDiscount+clinchBonus+openingBonus;\n    const terminalValue=terminal?(margin>0?100000:margin<0?-100000:0):0;\n    if(terminal)futureValue=0;\n    Object.assign(features,{netPoints,immediateCost,futureValue,terminalValue,nextPlayerIndex:nextRules.playerIndex,routeQualityProxy:1-difficulty,\n      snookered:after.snookered,opponentSnookered:!stays&&after.snookered===true,selfSnookered:stays&&after.snookered===true,\n      hasDirectHit:after.hasDirectHit,remainingPoints:remaining,recoveryCost,effect,blockersBefore,blockersAfter,blockerDelta,resourceValue,stillNeedsSnookers,shallowComeback,clinchAfter,scoringDiscount,shadowBefore,shadowAfter,shadowDelta,lostObjects,earlyFrameReason:early?.reason||null,\n      cueBaulk,objectBallLeak,longReturn,protectedReturn,nearestRed,mobility:stays?after.mobility||0:0,safeMiss,costlyMiss,twoWayPotential,displacedObjectBallIds:displaced.map(b=>b.i),mathematicallyDead});\n    return {score:netPoints+immediateCost+futureValue+terminalValue,netPoints,immediateCost,futureValue,terminalValue,features};\n  }\n  function estimate(state,geometry) {\n    const after=layout(state,geometry);\n    return {value:after.pointValue||0,layout:after};\n  }\n  // Optional concession reuses the finished local search; it never runs another trial.\n  // Poor bounded observations support a practical choice, never a claim of impossibility.\n  function concession(state,decision,geometry) {\n    const rules=state.rules||{},actor=rules.playerIndex,scores=state.scores||rules.scores;\n    const evidence={policy:'position-and-local-evidence-v1',actor,\n      interpretation:'execution observations, not calibrated win probabilities'};\n    const finish=(action,reason)=>({action,reason,evidence});\n    if(!core||!Array.isArray(state.balls)||!Array.isArray(scores)||scores.length!==2||!scores.every(Number.isFinite)||\n      ![0,1].includes(actor)||!rules.ballOn||rules.ballOn===65535)\n      return finish('continue','incomplete-position');\n    if(state.pending||rules.freeBallReview||rules.freeBallAvailable&&!rules.freeBallDeclined&&rules.freeBallNominee==null)\n      return finish('continue','unresolved-turn-options');\n    const status=core.concessionStatus({balls:state.balls,ballOn:rules.ballOn,scores,playerIndex:actor,\n      freeBall:!!rules.freeBallAvailable&&!rules.freeBallDeclined});\n    Object.assign(evidence,{deficit:status.deficit,remaining:status.remaining,excess:status.excess,\n      minimumFoulEvents:Math.ceil(Math.max(0,status.excess)/7)});\n    if(!status.eligible)return finish('continue','not-beyond-table-points');\n    const search=decision?.search||decision||{},selected=decision?.candidate||decision?.selected;\n    const candidates=[...new Map([selected,...(decision?.shortlist||decision?.candidates||[])].filter(Boolean)\n      .map(c=>[c.id||c,c])).values()];\n    const categories=search.categoryBest||{};\n    if(categories.snooker?.snookered===true||candidates.some(c=>c.evidence?.nominal?.legal===true&&\n      (c.features?.opponentSnookered===true||(c.evidence.samples||[]).some(r=>r.legal&&r.nextActor!==actor&&r.opponentSnookered))))\n      return finish('continue','verified-snooker-available');\n    if(categories.contain?.points===0&&Number.isFinite(categories.contain.opponentChance)&&categories.contain.opponentChance<.2||\n      candidates.some(c=>c.evidence?.nominal?.legal===true&&(c.features?.safeMiss===true||c.risk?.safeMissRate>0||\n        c.evidence.nominal.nextActor!==actor&&c.features?.effect==='contain'&&c.features.opponentChance<.2)))\n      return finish('continue','verified-safe-defense-available');\n    if(candidates.some(c=>c.evidence?.nominal?.legal===true&&(c.features?.shallowComeback===true||\n      c.features?.shadowAfter>c.features?.shadowBefore||c.features?.blockerDelta>0)))\n      return finish('continue','recovery-resources-can-improve');\n    if(!['complete','candidate-limit','budget-exhausted'].includes(search.status)||!geometry?.shadowZones)\n      return finish('continue','incomplete-search-evidence');\n    // Two distinct routes and their existing paired execution samples are a minimum\n    // safeguard against conceding from one failed seed or an interrupted risk check.\n    const routes=new Set(candidates.map(c=>geometry.routeKey?geometry.routeKey(c):[c.kind,c.targetIndex,c.pocketIndex].join(':')));\n    const complete=c=>{\n      const f=c.features,r=c.risk,rows=c.evidence?.samples,n=c.evidence?.nominal;\n      return n?.legal===true&&f&&Number.isFinite(f.opponentChance)&&Number.isFinite(f.objectBallLeak)&&\n        r?.coverage==='complete'&&r.samples>=2&&!r.incomplete&&Array.isArray(rows)&&rows.length===r.samples&&\n        Number.isFinite(r.costlyMissRate)&&rows.every(row=>typeof row.legal==='boolean'&&Number.isFinite(row.points)&&\n          [0,1].includes(row.nextActor)&&typeof row.opponentSnookered==='boolean');\n    };\n    if(routes.size<2||!candidates.every(complete))return finish('continue','incomplete-recovery-evidence');\n    const shadows=geometry.shadowZones(state),usefulBlockers=new Set(shadows.map(s=>s.hideBehindBallId)).size;\n    const liveReds=state.balls.filter(b=>active(b)&&b.n===1).length;\n    Object.assign(evidence,{blockers:blockerResources(state),usefulBlockers,shadowZones:shadows.length,liveReds,\n      routes:routes.size,candidates:candidates.map(c=>{\n        const n=c.risk.samples,fouls=c.evidence.samples.filter(r=>!r.legal).length;\n        return {id:c.id,samples:n,fouls,costlyMisses:Math.round(c.risk.costlyMissRate*n),\n          opponentChanceProxy:c.features.opponentChance,mathematicallyDead:!!c.features.mathematicallyDead};\n      })});\n    // A blocker can be reused; these counts express scarce resources, not a limit\n    // on how many fouls a position can ever produce. Several reds keep options open.\n    const scarce=usefulBlockers===0||evidence.minimumFoulEvents>=2&&usefulBlockers===1&&shadows.length<=3;\n    if(!scarce||liveReds>=3)return finish('continue','defensive-resources-remain');\n    const poor=c=>{\n      const f=c.features,n=c.evidence.nominal,observed=evidence.candidates.find(row=>row.id===c.id);\n      const poorNominal=f.mathematicallyDead===true||f.costlyMiss===true||\n        n.nextActor!==actor&&(f.opponentChance>=.35||f.objectBallLeak>=.35)||\n        f.stillNeedsSnookers===true&&f.blockerDelta<0&&f.shadowAfter<=f.shadowBefore;\n      const minimumBad=evidence.minimumFoulEvents>=2?Math.ceil(observed.samples/2):observed.samples;\n      return poorNominal&&(f.mathematicallyDead===true||observed.fouls+observed.costlyMisses>=minimumBad);\n    };\n    return candidates.every(poor)?finish('concede','weak-tested-recovery-and-scarce-blockers'):\n      finish('continue','recovery-evidence-not-poor-enough');\n  }\n  return {analyze,aggregate,evaluate,createEvaluator,createSession,layout,estimate,classify,concession};\n})();\n\n/* Local geometric intentions; native trials establish achievement. */\nconst PCOLTacticalBrain=(()=>{\n const live=b=>b.active!==false&&Number.isFinite(b.x)&&Number.isFinite(b.z),dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z),tasks=['position','build','contain','need-snookers','escape','develop'];\n function analyze(state,g){\n  const balls=(state.balls||[]).filter(live),cue=balls.find(b=>b.n===0),on=g.targets(state),routes=cue?g.attackRoutes(state,cue,on):[],reds=balls.filter(b=>b.n===1);\n  const graph=g.transitionGraph(state,24),sectors=[...new Map(graph.map(e=>[e.sector.id,e.sector])).values()];\n  const clusters=reds.filter(b=>reds.some(c=>c.i!==b.i&&dist(b,c)<2.5*(b.r||.026))).map(b=>b.i);\n  const pockets=state.pockets||[],hangingIds=reds.filter(b=>pockets.some(p=>dist(b,p)<=.22)).map(b=>b.i);\n  const preserveIds=[...new Set(graph.map(e=>e.toId))].filter(i=>!clusters.includes(i)&&!hangingIds.includes(i)).slice(0,4);\n  const actor=state.rules?.playerIndex||0,scores=state.scores||state.rules?.scores||[0,0],deficit=(scores[1-actor]||0)-(scores[actor]||0),remainingPoints=state.remainingPoints??reds.length*8+balls.filter(b=>b.n>=2).reduce((n,b)=>n+b.n,0);\n  const hasGoodPot=routes.some(r=>(r.cut||0)>=.38);\n  const shallowComeback=deficit>remainingPoints&&(deficit-remainingPoints)<=12&&reds.length>=3&&hasGoodPot;\n  const directlyReachable=cue&&on.some(t=>g.clear(state,cue,t,cue.r||.026,[cue.i,t.i])||g.visibleEdges(state,cue,t)>0);\n  const task=deficit>remainingPoints?(shallowComeback?'position':'need-snookers'):!routes.length?(directlyReachable?'contain':'escape'):-deficit>remainingPoints*.55&&!hasGoodPot?'contain':'position';\n  const edge=graph.find(e=>routes.some(r=>r.targetIndex===e.fromId)),targetId=edge?.fromId??routes[0]?.targetIndex??on[0]?.i??null;\n  const primary={task,targetId,nextBallId:edge?.toId??null,sectorId:edge?.sectorId??null,preserveIds:preserveIds.filter(i=>i!==targetId)};\n  const fallback={task:deficit>remainingPoints?'need-snookers':routes.length||directlyReachable?'contain':'escape',targetId,nextBallId:null,sectorId:null,preserveIds:primary.preserveIds};\n  return {task,allowedTasks:tasks.slice(),tasks:tasks.slice(),ballIds:balls.filter(b=>b.n>0).map(b=>b.i),targetIds:on.map(b=>b.i),sectors,transitionGraph:graph,defaultPrimary:primary,defaultFallback:fallback,primaryIntent:primary,fallbackIntent:fallback,preserveIds,problemOrder:clusters,roles:{problemIds:clusters,insuranceIds:preserveIds,keyColourIds:balls.filter(b=>b.n>=5).map(b=>b.i),transitionIds:graph.map(e=>e.toId),hangingIds},shadowZones:g.shadowZones(state,on),scoreboard:{scores,deficit,remainingPoints}};\n }\n function normalizePlan(raw,brief){\n  raw=raw&&typeof raw==='object'?raw:{};\n  const normalize=(input,base)=>{input=input&&typeof input==='object'?input:{};const targetId=brief.targetIds.includes(input.targetId)?input.targetId:base.targetId;\n   const edge=brief.transitionGraph.find(e=>e.fromId===targetId&&e.toId===input.nextBallId&&(input.sectorId==null||e.sectorId===input.sectorId))||brief.transitionGraph.find(e=>e.fromId===targetId);\n   const sector=brief.sectors.find(s=>s.id===input.sectorId&&s.targetId===(input.nextBallId??edge?.toId));\n   return {task:tasks.includes(input.task)?input.task:base.task,targetId,nextBallId:sector?.targetId??edge?.toId??null,sectorId:sector?.id??edge?.sectorId??null,preserveIds:[...new Set((Array.isArray(input.preserveIds)?input.preserveIds:base.preserveIds||[]).filter(i=>brief.ballIds.includes(i)&&i!==targetId&&!(brief.roles?.hangingIds||[]).includes(i)))].slice(0,4),...(brief.ballIds.includes(input.hideBehindBallId)?{hideBehindBallId:input.hideBehindBallId}:{}),reason:typeof input.reason==='string'?input.reason.slice(0,180):undefined};};\n  return {primaryIntent:normalize(raw.primaryIntent||raw,brief.defaultPrimary),fallbackIntent:normalize(raw.fallbackIntent,brief.defaultFallback),reason:typeof raw.reason==='string'?raw.reason.slice(0,180):'局部几何路线与下一杆走位'};\n }\n function directed(state,seeds,intent,g,brief=analyze(state,g)){\n  const sector=brief.sectors.find(s=>s.id===intent.sectorId),shadow=brief.shadowZones.find(z=>intent.hideBehindBallId==null||z.hideBehindBallId===intent.hideBehindBallId),zone=['contain','need-snookers'].includes(intent.task)?shadow?.centre:sector?.centre;\n  const attacking=['position','build','develop'].includes(intent.task),defensive=['contain','need-snookers'].includes(intent.task);\n  const eligible=seeds.filter(c=>c.shot&&(intent.targetId==null||c.targetIndex===intent.targetId)&&(!attacking||c.kind==='attack')&&(!defensive||c.kind==='safety'));\n  // Choose independent pot lanes before spending trials on spin; generator order interleaves safety and escape.\n  const lanes=new Map();for(const c of eligible){const key=[c.targetIndex,c.pocketIndex,Math.atan2(c.shot.direction.z,c.shot.direction.x).toFixed(5)].join(':');if(!lanes.has(key))lanes.set(key,c);}\n  const picked=[...lanes.values()].slice(0,defensive?7:4),out=[],groups=[];\n  for(const c of picked){const target=state.balls.find(b=>b.i===c.targetIndex);if(!target)continue;\n   const pocket=state.pockets[c.pocketIndex],length=pocket?dist(target,pocket):0,normal=length?{x:(pocket.x-target.x)/length,z:(pocket.z-target.z)/length}:c.shot.direction;\n   const incoming=c.shot.direction,dot=incoming.x*normal.x+incoming.z*normal.z,tangent={x:incoming.x-dot*normal.x,z:incoming.z-dot*normal.z},want=zone?{x:zone.x-target.x,z:zone.z-target.z}:{x:0,z:0},wantLength=Math.hypot(want.x,want.z),along=want.x*normal.x+want.z*normal.z;\n   const spin=Math.max(-.55,Math.min(.55,along/Math.max(.08,wantLength)*.55)),delta=zone?Math.min(.12,wantLength*.10):0,group=[];\n   for(const [powerDelta,vertical] of [[0,0],[delta,spin],[delta+.06,spin*.65],[-.04,spin],[delta*.5,-spin*.5],[delta+.03,0]]){\n    const outgoing={x:tangent.x+vertical*normal.x,z:tangent.z+vertical*normal.z},alignment=(outgoing.x*want.x+outgoing.z*want.z)/(Math.hypot(outgoing.x,outgoing.z)*wantLength||1);\n    group.push({...c,directed:true,requiresTrace:true,intentTask:intent.task,destinationAlignment:alignment,label:'任务几何走位',shot:{...c.shot,power:Math.max(.08,Math.min(.85,c.shot.power+powerDelta)),vertical,side:0,elevation:vertical<0?.025*Math.PI:0}});}\n   // Preserve a plain pot reference, then try the best predicted outgoing direction on each pocket.\n   group.splice(1,group.length-1,...group.slice(1).sort((a,b)=>b.destinationAlignment-a.destinationAlignment));\n   if(defensive){const originalVariant=eligible.find(s=>s.shot.power!==c.shot.power&&Math.abs(s.shot.direction.x-c.shot.direction.x)<1e-8&&Math.abs(s.shot.direction.z-c.shot.direction.z)<1e-8);\n    if(originalVariant)group.unshift(originalVariant);}\n   groups.push(group);\n   if((c.kind==='escape'&&/库|cushion|bank/i.test(c.label||''))||c.contacts?.some(e=>e.kind==='cushion'))group.push(...[-.18,.18].map(side=>({...c,directed:true,requiresTrace:true,label:'库边适度侧旋走位',shot:{...c.shot,side,vertical:0,elevation:0}})));\n  }\n  for(let variant=0;variant<8;variant++)for(const group of groups)if(group[variant])out.push(group[variant]);\n  if(zone&&['contain','need-snookers'].includes(intent.task)){\n   const cue=state.balls.find(b=>live(b)&&b.n===0),target=state.balls.find(b=>b.i===intent.targetId);if(cue&&target){const d=dist(cue,target),axis={x:(target.x-cue.x)/d,z:(target.z-cue.z)/d};\n    const variants=[];for(const thin of [-.94,-.8,-.55,.55,.8,.94]){const sum=(cue.r||.026)+(target.r||.026),aim={x:target.x-axis.z*thin*sum,z:target.z+axis.x*thin*sum},length=dist(cue,aim),direction={x:(aim.x-cue.x)/length,z:(aim.z-cue.z)/length};\n     if(!g.clear(state,cue,aim,cue.r||.026,[cue.i,target.i]))continue;const n={x:(aim.x-target.x)/sum,z:(aim.z-target.z)/sum},dot=direction.x*n.x+direction.z*n.z,outgoing={x:direction.x-dot*n.x,z:direction.z-dot*n.z},want={x:zone.x-aim.x,z:zone.z-aim.z},alignment=(outgoing.x*want.x+outgoing.z*want.z)/(Math.hypot(outgoing.x,outgoing.z)*Math.hypot(want.x,want.z)||1);\n     for(const power of [.18,.3,.45])variants.push({kind:'safety',targetIndex:target.i,hideBehindBallId:shadow?.hideBehindBallId,directed:true,requiresTrace:true,priority:alignment,label:'遮挡阴影薄球种子',shot:{direction,power,vertical:0,side:0,elevation:0}});}\n    const shadows=variants.sort((a,b)=>b.priority-a.priority).slice(0,12),plain=out.splice(0);\n    for(let i=0;i<Math.max(plain.length,shadows.length);i++){if(plain[i])out.push(plain[i]);if(shadows[i])out.push(shadows[i]);}}}\n  return out.slice(0,28);\n }\n function destination(state,intent,brief){return ['contain','need-snookers'].includes(intent.task)?brief.shadowZones.find(z=>intent.hideBehindBallId==null||z.hideBehindBallId===intent.hideBehindBallId)?.centre:brief.sectors.find(s=>s.id===intent.sectorId)?.centre;}\n function refineIntent(state,candidate,result,intent,g,brief=analyze(state,g)){\n  const zone=destination(state,intent,brief),cue=(result.nextBalls||result.balls||[]).find(b=>live(b)&&b.n===0),start=state.balls.find(b=>live(b)&&b.n===0);if(!zone||!cue||!start||!candidate.shot)return [];\n  const distance=dist(cue,zone),travel=dist(start,cue),dx=cue.x-start.x,dz=cue.z-start.z,projection=travel>1e-6?((zone.x-cue.x)*dx+(zone.z-cue.z)*dz)/travel:distance;\n  const correction=Math.max(-.12,Math.min(.12,projection/(Math.max(.1,travel)*2)*candidate.shot.power)),cushion=result.contacts?.some(c=>c.kind==='cushion'),base=candidate.shot;\n  const target=state.balls.find(b=>b.i===candidate.targetIndex),direction=base.direction,forward=target?(zone.x-cue.x)*direction.x+(zone.z-cue.z)*direction.z:projection,spinCorrection=Math.sign(forward)*Math.min(.2,distance*.4);\n  const specs=[[correction,0,0],[correction*.5,spinCorrection,0],[correction*1.4,-spinCorrection*.5,0],[-correction*.35,spinCorrection,0]];\n  if(cushion)specs.push([correction*.5,0,-.16],[correction*.5,0,.16]);else specs.push([0,spinCorrection*1.25,0],[correction*.8,0,0]);\n  return specs.map(([powerDelta,verticalDelta,side])=>({...candidate,parentCandidateId:candidate.id,directed:true,requiresTrace:true,destinationDistance:distance,refinement:'actual-destination-miss',shot:{...base,power:Math.max(.08,Math.min(.85,base.power+powerDelta)),vertical:Math.max(-.6,Math.min(.6,(base.vertical||0)+verticalDelta)),side:cushion?side:0,elevation:(base.vertical||0)+verticalDelta<0?.025*Math.PI:0}}));\n }\n function nextState(state,result){return {...state,balls:result.nextBalls||result.balls||[],rules:{...state.rules,...result.nextSnapshot?.rules,ballOn:result.adjudication?.nextBallOn??state.rules?.ballOn,freeBallNominee:null,nominatedColour:null}};}\n function compliance(state,expected,g){\n  if(!expected)return {met:false,reason:'missing expectation'};const cue=state.balls?.find(b=>live(b)&&b.n===0),target=state.balls?.find(b=>live(b)&&b.i===expected.targetId);\n  if(!cue||!target||!g.targets(state).some(b=>b.i===target.i))return {met:false,reason:'next target unavailable'};\n  const position=g.sectorCheck(cue,expected.sector),route=g.attackRoutes(state,cue,[target]).some(r=>expected.sector?.pocketIndex==null||r.pocketIndex===expected.sector.pocketIndex);\n  return {...position,routeAvailable:route,met:route,reason:route?'next route available':'next route blocked'};\n }\n function assess(state,candidate,result,intent,g,brief=analyze(state,g),options){\n  const next=nextState(state,result),cue=next.balls.find(b=>live(b)&&b.n===0),sector=brief.sectors.find(s=>s.id===intent.sectorId),position=g.sectorCheck(cue,sector,result.trace),foul=!!(result.adjudication?.foul||result.adjudication?.foulCode),potted=result.potted||[];\n  const expectedPotId=candidate?.potTargetIndex??intent.targetId;\n  const scored=(result.adjudication?.score||0)>0&&(potted.includes(intent.targetId)||potted.includes(expectedPotId)),continues=result.adjudication?.continueBreak===true;\n  const nextTargets=g.targets(next),nextRoutes=cue?g.attackRoutes(next,cue,nextTargets):[];\n  const pockets=state.pockets||[],hasReds=(state.balls||[]).some(b=>live(b)&&b.n===1);\n  let hasAlternative;\n  const preserveConsumed=(intent.preserveIds||[]).filter(i=>{\n   if(!potted.includes(i))return false;\n   const obj=(state.balls||[]).find(b=>b.i===i);\n   if(obj&&obj.n>=2&&(hasReds||(result.adjudication?.respots||[]).includes(i)))return false;\n   if(obj&&pockets.some(p=>dist(obj,p)<=.22))return false;\n   if(i===expectedPotId&&!foul&&continues){\n    if(nextRoutes.length>0)return false;\n    if(hasAlternative===undefined){const startCue=(state.balls||[]).find(b=>live(b)&&b.n===0);hasAlternative=!!startCue&&g.attackRoutes(state,startCue,g.targets(state)).some(r=>r.targetIndex!==expectedPotId&&(r.cut||0)>=.45);}\n    if(!hasAlternative)return false;\n   }\n   return true;\n  }).length;\n  const nextTarget=next.balls.find(b=>live(b)&&b.i===intent.nextBallId),targetPositionChanged=!!(sector&&nextTarget&&dist(nextTarget,sector.origin)>(nextTarget.r||.026));\n  const route=sector&&cue&&!targetPositionChanged?g.attackRoutes(next,cue,nextTargets.filter(b=>b.i===intent.nextBallId)).some(r=>r.pocketIndex===sector.pocketIndex):false;\n  const hidden=cue&&nextTargets.length>0&&nextTargets.every(t=>g.visibleEdges(next,cue,t)===0);\n  let developed=false;\n  if(!foul&&scored&&continues&&cue){\n   const clusterIds=candidate?.development?.clusterIds||brief.problemOrder||[],contact=result.contacts?.some(c=>clusterIds.includes(c.ballIndex));\n   if(contact&&clusterIds.some(i=>{const a=state.balls.find(b=>b.i===i),b=next.balls.find(b=>live(b)&&b.i===i);return a&&b&&dist(a,b)>(a.r||.026)*2;})){\n    const baseline={...state,balls:state.balls.filter(b=>!potted.includes(b.i))},beforeOpen=new Set(g.attackRoutes(baseline,cue,baseline.balls.filter(b=>live(b)&&b.n===1)).map(r=>r.targetIndex)),afterOpen=new Set(g.attackRoutes(next,cue,next.balls.filter(b=>live(b)&&b.n===1)).map(r=>r.targetIndex));\n    const freed=clusterIds.some(i=>afterOpen.has(i)&&!beforeOpen.has(i)),insuranceIds=candidate?.development?.insuranceIds||intent.preserveIds||[];\n    developed=freed&&(insuranceIds.some(i=>afterOpen.has(i)&&!clusterIds.includes(i))||(!!candidate?.development?.powerSplit&&!insuranceIds.length));\n   }\n  }\n  const defensive=['contain','need-snookers'].includes(intent.task);\n  const actor=state.rules?.playerIndex??0,nextActor=result.nextContext?.playerIndex??result.nextSnapshot?.rules?.playerIndex??(continues?actor:1-actor),handedOver=nextActor!==actor&&!continues&&(result.adjudication?.score||0)<=0&&potted.length===0;\n  const zone=destination(state,intent,brief),destinationDistance=cue&&zone?dist(cue,zone):null;\n  const b=state.bounds,fullTable=b&&(b.maxX-b.minX)>2.5,scale=b?Math.hypot(b.maxX-b.minX,b.maxZ-b.minZ):2;\n  const cueBaulk=b&&cue?Math.max(0,Math.min(1,1-(cue.x-b.minX)/(b.maxX-b.minX))):0;\n  const rail=b&&cue?Math.max(0,Math.min(1,1-Math.min(cue.x-b.minX,b.maxX-cue.x,cue.z-b.minZ,b.maxZ-cue.z)/(.12*scale))):0;\n  const containSafe=!fullTable||cueBaulk>=.52||rail>=.45||hidden||(destinationDistance!==null&&destinationDistance<=.28);\n  const met=!foul&&(defensive?(handedOver&&(intent.task==='need-snookers'?hidden:nextRoutes.length===0&&containSafe)):intent.task==='escape'?(result.firstHits||[]).some(i=>g.targets(state).some(b=>b.i===i)):intent.task==='develop'?!!developed:scored&&continues&&nextRoutes.length>0);\n  const qFn=r=>Math.max(0,Math.min(1,((r.cut||.15)**1.4)/(1+(r.travel||0)/1.8)));\n  const distinctNext=[],seenNext=new Set();for(const r of nextRoutes.slice().sort((a,b)=>qFn(b)-qFn(a)))if(!seenNext.has(r.targetIndex)){distinctNext.push(r);seenNext.add(r.targetIndex);if(distinctNext.length===3)break;}\n  const mobilityBonus=scored&&continues&&!foul?Math.min(4.5,2.8*(distinctNext[0]?qFn(distinctNext[0]):0)+1.1*(distinctNext[1]?qFn(distinctNext[1]):0)+.5*(distinctNext[2]?qFn(distinctNext[2]):0)):0;\n  const sectorProx=scored&&continues&&!foul&&sector&&cue?Math.max(0,1-dist(cue,sector.centre)/.55)*(route?1.8:.6):0;\n  let expectedNext=null;\n  if(options?.expectedNext!==false&&scored&&continues&&sector&&route&&(position.met||!distinctNext.length)){\n   const edge=g.transitionGraph(next,24).find(e=>e.fromId===intent.nextBallId);\n   expectedNext={targetId:intent.nextBallId,sector:{...sector,axis:{...sector.axis},origin:{...sector.origin},centre:{...sector.centre}},preserveIds:(intent.preserveIds||[]).filter(i=>next.balls.some(b=>live(b)&&b.i===i)),intent:edge?{task:'position',targetId:edge.fromId,nextBallId:edge.toId,sectorId:edge.sectorId,preserveIds:(intent.preserveIds||[]).filter(i=>i!==edge.fromId)}:undefined};\n  }else if(options?.expectedNext!==false&&scored&&continues&&!foul&&cue&&distinctNext.length){\n   const graph=g.transitionGraph(next,24),bestR=distinctNext[0],nb=next.balls.find(x=>live(x)&&x.i===bestR.targetIndex);\n   const edge=graph.find(e=>e.fromId===bestR.targetIndex)||graph[0];\n   if(nb&&edge){\n    const d=Math.max(.08,dist(nb,cue)),ax={x:(cue.x-nb.x)/d,z:(cue.z-nb.z)/d};\n    expectedNext={targetId:nb.i,sector:{id:`opportunistic-${nb.i}-${bestR.pocketIndex}`,targetId:nb.i,pocketIndex:bestR.pocketIndex,origin:{x:nb.x,z:nb.z},axis:ax,centre:{x:cue.x,z:cue.z},distance:d,minDistance:Math.max(.05,d-.18),maxDistance:d+.18,angleTolerance:.32,arrivalTolerance:.85},preserveIds:(intent.preserveIds||[]).filter(i=>next.balls.some(x=>live(x)&&x.i===i)),intent:{task:'position',targetId:edge.fromId,nextBallId:edge.toId,sectorId:edge.sectorId,preserveIds:(intent.preserveIds||[]).filter(i=>i!==edge.fromId)}};\n   }\n  }\n  // Intent is planning metadata. Value is assigned once, in the shared points-based policy.\n  const scoreDelta=0;\n  return {met,destinationDistance,scoreDelta,features:{visitTask:intent.task,intentMet:met,destinationDistance,cueSectorReached:position.met,arrivalAligned:position.arrivalAligned,arrivalAngle:position.arrivalAngle,cueSectorAngle:position.angle,cueSectorDistance:position.distance,nextRouteAvailable:!!route,targetPositionChanged,snookerAchieved:!!hidden,handedOver,problemHandled:!!developed,preserveConsumed,mobilityBonus},expectedNext};\n }\n function rank(state,candidate,result,intent,g,brief){return assess(state,candidate,result,intent,g,brief);}\n return {analyze,normalizePlan,directed,refineIntent,assess,compliance,rank};\n})();\nif(typeof module!=='undefined'&&module.exports)module.exports=PCOLTacticalBrain;\n\n\n/* Execution uncertainty calibrated against a fixed native-physics practice shot,\n * not a measured professional-player skill distribution.\n * describe is deterministic. perturb draws three uniform samples once and\n * returns a coherent native-compatible shot; search and delivery share it.\n */\nconst PCOLShotSkill = (() => {\n  // Club's 9/100 target is an untested inverse-width estimate from the 5/100\n  // calibration (.01026 * 5 / 9); it is not a measured pot probability.\n  const profiles={club:{angle:.0057,power:.01728,vertical:.0324},strong:{angle:.0010098,power:.00972,vertical:.0216},expert:{angle:.00053568,power:.0054,vertical:.01296}};\n  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));\n  const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);\n  function range(state,candidate) {\n    const cue=state.balls?.find(b=>b.n===0&&b.active!==false),target=state.balls?.find(b=>b.i===candidate.targetIndex);\n    const pocket=state.pockets?.[candidate.pocketIndex],b=state.bounds;\n    const scale=b?Math.hypot(b.maxX-b.minX,b.maxZ-b.minZ):4;\n    const travel=candidate.travel??(cue&&target?distance(cue,target)+(pocket?distance(target,pocket):0):0);\n    return travel>scale*.5?'long':'standard';\n  }\n  function forPlayer(state,actor=state.rules?.playerIndex) {\n    if(state.opponentModel?.playerIndex===actor)return state.opponentModel;\n    return actor===(state.skillPlayerIndex??state.rootPlayerIndex??state.rules?.playerIndex)?state.skill:state.opponentSkill;\n  }\n  function describe(state,candidate,level='strong') {\n    const profile=typeof level==='object'&&level?level:profiles[level]||profiles.strong;\n    const cue=state.balls?.find(b=>b.n===0&&b.active!==false);\n    const target=state.balls?.find(b=>b.i===candidate.targetIndex);\n    const pocket=state.pockets?.[candidate.pocketIndex];\n    const bounds=state.bounds;\n    const scale=bounds?Math.max(.1,Math.hypot(bounds.maxX-bounds.minX,bounds.maxZ-bounds.minZ)):3.6;\n    const travel=cue&&target?distance(cue,target)/scale:.3;\n    let cut=0;\n    if(target&&pocket) {\n      const d=distance(target,pocket),direction=candidate.shot.direction;\n      if(d>1e-9)cut=1-clamp((direction.x*(pocket.x-target.x)+direction.z*(pocket.z-target.z))/d,0,1);\n    }\n    const railGap=cue&&bounds?Math.min(cue.x-bounds.minX,bounds.maxX-cue.x,cue.z-bounds.minZ,bounds.maxZ-cue.z):Infinity;\n    const rail=Number.isFinite(railGap)?clamp(1-railGap/Math.max(.06,(cue.r||.026)*4),0,1):0;\n    const power=clamp(candidate.shot.power,0,1),difficulty=clamp(travel*.65+cut*.7+power*.2+rail*.3,0,1);\n    const angle=range(state,candidate)==='long'?(profile.longAngle??profile.angle):profile.angle;\n    return {level:typeof level==='object'?(profile.kind||'human-estimate'):profiles[level]?level:'strong',difficulty,distance:travel,cut,rail,\n      angleSigma:angle*(1+travel*2+cut*2+rail),\n      powerSigma:profile.power*(1+travel+power+rail*.5),\n      verticalSigma:profile.vertical*(1+power+rail)};\n  }\n  function perturb(shot,descriptor,random=Math.random) {\n    // Uniform zero-mean error with the requested standard deviation.\n    // Angular accuracy is independent of the power and spin error profiles.\n    const sample=sigma=>(clamp(random(),0,1)*2-1)*Math.sqrt(3)*sigma;\n    const angle=Math.atan2(shot.direction.z,shot.direction.x)+sample(descriptor.angleSigma);\n    const power=clamp(shot.power+sample(descriptor.powerSigma),0,1);\n    const vertical=clamp((shot.vertical||0)+sample(descriptor.verticalSigma),-1,1);\n    return {...shot,direction:{x:Math.cos(angle),z:Math.sin(angle)},power,vertical,side:shot.side||0,\n      elevation:vertical<0?.025*Math.PI:0};\n  }\n  // Common, stratified coordinates for comparisons. Each new pair changes all\n  // three axes; actual delivery still draws independent uniform errors.\n  function coordinates(index) {\n    const pairs=[[.25,.25,.75],[1/12,7/12,5/12],[5/12,1/12,1/12]];\n    const row=pairs[Math.floor(index/2)%pairs.length];\n    return index%2?row.map(v=>1-v):row;\n  }\n  return {describe,perturb,coordinates,forPlayer,range};\n})();\n\n/* Outcome-blind direct-attack inference shared by player profiles and frame stats. */\nconst PCOLShotIntent=(()=>{\n  const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);\n    function classify(observation,table,geometry,skill) {\n      const {before,stroke,power}=observation,cue=before.balls.find(b=>b.n===0&&b.active!==false);\n      if(!cue||!Array.isArray(stroke)||stroke.length!==8)return {reason:'missing-stroke'};\n      const state={...table,balls:before.balls,rules:before.rules},dx=stroke[3],dz=stroke[5],length=Math.hypot(dx,dz);\n      if(!length)return {reason:'missing-direction'};\n      const side=Math.abs((stroke[0]-cue.x)*(-dz/length)+(stroke[2]-cue.z)*(dx/length));\n      if(Math.abs(stroke[4])>.20||side>(cue.r||.02625)*.45)return {reason:'spin-or-elevation-ambiguous'};\n      if(Number.isFinite(power)?power<.16:stroke[6]<10)return {reason:'soft-control-or-insufficient-power'};\n      const routes=geometry.attackRoutes(state,cue,geometry.targets(state),{directOnly:true}).map(route=>{\n        const target=state.balls.find(b=>b.i===route.targetIndex),error=Math.abs(Math.atan2(dx*route.direction.z-dz*route.direction.x,dx*route.direction.x+dz*route.direction.z));\n        const cone=Math.min(.08,Math.atan2(.65*((cue.r||.02625)+(target.r||.02625)),Math.max(.01,distance(cue,target))));\n        return {...route,error,cone};\n      }).filter(r=>r.error<r.cone).sort((a,b)=>a.error-b.error);\n      const route=routes[0];\n      if(!route)return {reason:'no-clear-direct-attack'};\n      if(routes[1]&&routes[1].error<route.error*1.8+.003)return {reason:'ambiguous-target-or-pocket'};\n      const target=state.balls.find(b=>b.i===route.targetIndex),pocket=state.pockets[route.pocketIndex];\n      const candidate={...route,shot:{direction:route.direction,power:Number.isFinite(power)?power:.3,vertical:0}};\n      const unit=skill.describe(state,candidate,{angle:1,power:0,vertical:0});\n      const tolerance=Math.atan2(Math.max(0,pocket.r-(target.r||.02625))*route.cut,Math.max(.01,route.travel));\n      return {reason:'direct-attack',route,candidate,range:skill.range(state,candidate),factor:unit.angleSigma,tolerance};\n    }\n  return {classify};\n})();\n\n/* Post-stroke bookkeeping uses the same evaluators as decisions, without physics. */\nconst PCOLStrokeAnalysis=(()=>{\n  const intent=typeof PCOLShotIntent!=='undefined'?PCOLShotIntent:require('./shot-intent');\n  const core=typeof PCOLCore!=='undefined'?PCOLCore:require('./rules-core');\n  const geometry=typeof PCOLSearchGeometry!=='undefined'?PCOLSearchGeometry:require('./search-geometry');\n  const skill=typeof PCOLShotSkill!=='undefined'?PCOLShotSkill:require('./shot-skill');\n  const brain=typeof PCOLTacticalBrain!=='undefined'?PCOLTacticalBrain:require('./tactical-brain');\n  function analyze({observation,table,after,result,expectedNext},detailed=true){\n    const evidence=observation.practice?{reason:'practice'}:intent.classify(observation,table,geometry,skill);\n    if(!detailed)return {intent:evidence};\n    const potSuccess=evidence.route?!result.foulCode&&observation.potted.includes(evidence.route.targetIndex):null;\n    const snookered=after.rules.ballOn?core.isSnookered(after.balls,after.rules.ballOn,null,{inHand:after.rules.inHand>0}).snookered:null;\n    const planCompliance=expectedNext?brain.compliance({...table,balls:after.balls,rules:after.rules},expectedNext,geometry):null;\n    return {intent:evidence,potSuccess,snookered,planCompliance};\n  }\n  return {analyze};\n})();\n\n/* Human-only, opportunity-conditioned observations in the decision worker.\n * Bayesian execution hypotheses + separate evidence-weighted outcome dimensions.\n * No arbitrary weighted total masquerades as a validated skill rating.\n * Design: TrueSkill2 (2018), EDM2025 multidimensional Elo comparison (paper 99).\n * Geometric baselines are explicitly proxies, not calibrated pot probabilities. */\nconst PCOLOpponentModel=(()=>{\n  const angles=[.0004,.0008,.0016,.0032,.0064],prior=[.1,.35,.35,.15,.05];\n  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));\n  const intent=typeof PCOLShotIntent!=='undefined'?PCOLShotIntent:require('./shot-intent');\n  // The old clipped uniform window made every hypothesis return exactly\n  // .97 on short shots. A smooth tail lets a routine pot say very little\n  // while a miss can still distinguish a loose stroke from a steady one.\n  function potLikelihood(angle,{tolerance,factor}){\n    return .03+.94*tolerance/Math.hypot(tolerance,Math.sqrt(3)*angle*factor);\n  }\n  function aimEvidence(observation,evidence){\n    const made=observation.potted.includes(evidence.route.targetIndex);\n    const success=made&&!observation.foulCode;\n    // An in-off can ruin a well-aimed pot. Count the foul on the scorecard,\n    // but don't infer an angular error (or a successful attack) from it.\n    const logs=angles.map(angle=>{\n      if(made&&!success)return 0;\n      const p=potLikelihood(angle,evidence);\n      return Math.log(success?p:1-p);\n    });\n    // Credit at most one bit of likelihood contrast per observation.\n    // The log update itself retains the original tempered likelihood.\n    const bits=Math.abs(logs[0]-logs.at(-1))/Math.LN2;\n    return {success,logs,weight:.65*Math.min(1,bits)};\n  }\n  function cachedIntent(observation,table){\n    const value=observation.intent;\n    if(observation.intentSchema!==1||!value||typeof value.reason!=='string')return null;\n    if(!value.route)return ['missing-stroke','missing-direction','spin-or-elevation-ambiguous',\n      'soft-control-or-insufficient-power','no-clear-direct-attack','ambiguous-target-or-pocket','practice'].includes(value.reason)?value:null;\n    return value.reason==='direct-attack'&&['standard','long'].includes(value.range)&&\n      Number.isFinite(value.factor)&&value.factor>0&&Number.isFinite(value.tolerance)&&value.tolerance>=0&&\n      Number.isInteger(value.route.pocketIndex)&&!!table.pockets?.[value.route.pocketIndex]&&\n      observation.before.balls.some(ball=>ball.i===value.route.targetIndex&&ball.n>0&&ball.active!==false)?value:null;\n  }\n  const validLayout=state=>!!state?.rules&&Array.isArray(state.balls)&&state.balls.every(b=>\n    b&&(b.active===false||[b.i,b.n,b.x,b.z].every(Number.isFinite)));\n  const cell=()=>({slow:angles.map(()=>0),recent:angles.map(()=>0),weight:0,attempts:0,pots:0,fouls:0});\n  function create({checkpoint,playerIndex,guideMode,geometry,skill,policy}) {\n    const saved=checkpoint?.schema===2&&checkpoint.playerIndex===playerIndex&&checkpoint.guideMode===guideMode;\n    const data=saved?structuredClone(checkpoint):{schema:2,playerIndex,guideMode,revision:0,lastId:0,\n      seen:0,ignored:0,global:cell(),standard:cell(),long:cell(),dimensions:{},tempo:[]};\n    function learn(key,outcome,reference,weight){\n      if(!Number.isFinite(outcome)||!Number.isFinite(reference))return;\n      const d=data.dimensions[key]||={sum:0,weight:0,recent:0,attempts:0};\n      d.sum=.995*d.sum+weight*(outcome-reference);d.weight=.995*d.weight+weight;\n      d.recent=.85*d.recent+.15*(outcome-reference);d.attempts++;\n    }\n    function estimate(c) {\n      const logits=angles.map((_,i)=>Math.log(prior[i])+.7*c.slow[i]+.3*c.recent[i]);\n      const peak=Math.max(...logits),weights=logits.map(v=>Math.exp(v-peak)),sum=weights.reduce((a,b)=>a+b,0);\n      const mean=weights.reduce((a,w,i)=>a+w*Math.log(angles[i])/sum,0);\n      const variance=weights.reduce((a,w,i)=>a+w*(Math.log(angles[i])-mean)**2/sum,0);\n      // Retain a stronger plausible opponent while evidence is uncertain.\n      return Math.exp(mean-.5*Math.sqrt(variance));\n    }\n    function profile() {\n      const global=estimate(data.global),angleFor=key=>{\n        const c=data[key],trust=c.weight/(c.weight+8);\n        return clamp(Math.exp((1-trust)*Math.log(global)+trust*Math.log(estimate(c))),angles[0],angles.at(-1));\n      };\n      const dimensions=Object.fromEntries(Object.entries(data.dimensions).map(([key,d])=>[key,\n        {adjustment:d.sum/(8+d.weight),recent:d.recent,confidence:d.weight/(12+d.weight),samples:d.attempts}]));\n      const times=[...data.tempo].sort((a,b)=>a-b),trim=Math.floor(times.length*.1),middle=times.slice(trim,times.length-trim);\n      const thinkMs=middle.length?middle.reduce((a,b)=>a+b,0)/middle.length:9000;\n      return {kind:'player-profile',playerIndex,guideMode,revision:data.revision,\n        angle:angleFor('standard'),longAngle:angleFor('long'),power:.00972,vertical:.0216,\n        attempts:data.global.attempts,longAttempts:data.long.attempts,confidence:data.global.weight/(data.global.weight+12),\n        dimensions,tempo:{samples:times.length,trimmedMeanMs:thinkMs,targetMs:clamp(thinkMs,3000,25000)},\n        interpretation:'difficulty-conditioned execution estimate; dimension adjustments are geometric residuals, not a validated overall rating'};\n    }\n    const classify=(observation,table)=>intent.classify(observation,table,geometry,skill);\n    function observe(observation,table) {\n      if(!observation||observation.actor!==playerIndex||observation.controller!=='human'||observation.practice||\n        observation.guideMode!==guideMode)return null;\n      if(!Number.isSafeInteger(observation.id)||observation.id<=data.lastId||\n        !Array.isArray(observation.potted)||!observation.potted.every(Number.isSafeInteger)||\n        !validLayout(observation.before)||!observation.before.balls.some(b=>b.n===0&&b.active!==false)||\n        (observation.stroke!=null&&(!Array.isArray(observation.stroke)||!observation.stroke.every(Number.isFinite))))return null;\n      const evidence=cachedIntent(observation,table)||classify(observation,table);\n      if(evidence.route&&(!Number.isFinite(evidence.factor)||!Number.isFinite(evidence.tolerance)))return null;\n      data.lastId=observation.id;data.seen++;\n      if(Number.isFinite(observation.thinkMs)&&observation.thinkMs>=500&&observation.thinkMs<=120000){\n        data.tempo.push(observation.thinkMs);if(data.tempo.length>64)data.tempo.shift();\n      }\n      // All dimensions use before/after opportunity, never the opponent's eventual miss.\n      if(policy&&validLayout(observation.after)){\n        const state={...table,...observation.before,skill:'strong',skillPlayerIndex:playerIndex,opponentModel:null,opponentSkill:'strong'};\n        const after={...state,...observation.after};\n        const a=policy.layout(state,geometry),b=policy.layout(after,geometry),legal=!observation.foulCode;\n        if(a.hasDirectHit===false)learn('escape',Number(legal),.5,.65);\n        else if(!(observation.foulCode&32))learn('discipline',Number(legal),.95,.65);\n        if(legal&&observation.points>0&&observation.after.rules.ballOn)\n          learn('position',b.bestQuality,clamp(a.access*.5,0,1),.35);\n        const soft=Number.isFinite(observation.power)&&observation.power<.16;\n        if(!evidence.route&&soft&&a.hasDirectHit!==false)\n          learn('safety',legal?1-b.bestQuality:0,1-a.bestQuality,.35);\n        if(a.bestQuality>.25&&(evidence.route||soft))learn('attackChoice',Number(!!evidence.route),.5,.5);\n      }\n      data.revision++;\n      if(!evidence.route){data.ignored++;return {id:observation.id,used:false,reason:evidence.reason};}\n      const {success,logs,weight}=aimEvidence(observation,evidence);\n      for(const c of [data.global,data[evidence.range]]){\n        for(let i=0;i<angles.length;i++){\n          const likelihood=.65*logs[i];\n          c.slow[i]=.98*c.slow[i]+likelihood;c.recent[i]=.80*c.recent[i]+likelihood;\n        }\n        c.weight=.98*c.weight+weight;c.attempts++;c.pots+=Number(success);c.fouls+=Number(!!observation.foulCode);\n      }\n      return {id:observation.id,used:true,range:evidence.range,targetIndex:evidence.route.targetIndex,\n        pocketIndex:evidence.route.pocketIndex,potted:success,foulCode:observation.foulCode,weight,\n        reason:evidence.reason,intent:'inferred before inspecting outcome'};\n    }\n    return {observe,profile,checkpoint:()=>structuredClone(data)};\n  }\n  function execution(profile,difficulty,balance=0){\n    const confidence=Number.isFinite(profile.confidence)?clamp(profile.confidence,0,1):0;\n    const base=.0010098,factor={easy:1.5,matched:1,challenge:2/3}[difficulty]||1;\n    const offset=Number.isFinite(balance)?clamp(balance,-Math.LN2,Math.LN2):0;\n    const aim=value=>{\n      const angle=Number.isFinite(value)&&value>0?clamp(value,angles[0],angles.at(-1)):base;\n      return clamp(Math.exp((1-confidence)*Math.log(base)+confidence*Math.log(angle)+offset)*factor,.0002,.0128);\n    };\n    return {kind:'adaptive-ai',angle:aim(profile.angle),longAngle:aim(profile.longAngle),power:.00972,vertical:.0216,\n      difficulty,profileRevision:profile.revision,confidence};\n  }\n  return {create,execution,potLikelihood};\n})();\n\n/* Review an immutable delivered stroke, never a new aim or execution-error draw.\n * Two native replays are corroboration, not independent votes. Incomplete or\n * physically divergent replays cannot replace what happened on the live table. */\nconst PCOLRulingReview=(()=>{\n  const setKey=xs=>[...new Set(xs)].sort((a,b)=>a-b).join(',');\n  const verdictKey=r=>JSON.stringify([r.foulCode,r.score,r.nextBallOn,setKey(r.respots),r.requiresInHand]);\n  function samePhysical(a,b){\n    return setKey(a.potted)===setKey(b.potted)&&setKey(a.outOfBounds)===setKey(b.outOfBounds)&&\n      a.balls.every(ball=>{const other=b.balls.find(v=>v.i===ball.i);\n        return other&&ball.active===other.active&&(!ball.active||Math.hypot(ball.x-other.x,ball.y-other.y,ball.z-other.z)<1e-5);});\n  }\n  async function review(evidence,simulate){\n    const passes=[];\n    for(let i=0;i<2;i++){\n      const r=await simulate({snapshot:evidence.snapshot,stroke:evidence.stroke,\n        options:{maxWallMs:2500,maxSteps:15000,trace:false}});\n      passes.push({status:r.status,elapsedMs:r.elapsedMs,steps:r.steps,firstHits:r.firstHits,potted:r.potted,\n        jump:r.jump,adjudication:r.adjudication,physicalMatch:samePhysical(evidence,r)});\n      if(r.status!=='complete'||!r.adjudication||r.jump.indeterminate||!passes[i].physicalMatch)\n        return {status:'inconclusive',reason:'Replay evidence did not match the live table; original ruling stands.',passes};\n      if(evidence.original.cueStrikes>1&&r.adjudication.cueStrikes!==evidence.original.cueStrikes)\n        return {status:'inconclusive',reason:'Multiple tip contacts cannot be reconstructed from a single replay; original ruling stands.',passes};\n    }\n    if(verdictKey(passes[0].adjudication)!==verdictKey(passes[1].adjudication))\n      return {status:'inconclusive',reason:'Replay passes were inconclusive; original ruling stands.',passes};\n    const result=passes[0].adjudication,changed=verdictKey(result)!==verdictKey(evidence.original);\n    return {status:changed?'corrected':'upheld',result,jump:passes[0].jump,firstHits:passes[0].firstHits,passes,\n      reason:changed?'Both physics replays matched; ruling updated.':'Both physics replays confirmed the original ruling.'};\n  }\n  return {review,samePhysical};\n})();\n\n/* Geometric development intentions only; the native trial must prove the cannon and continuation. */\nconst PCOLDevelopment = (() => {\n  const active=b=>b.active!==false&&Number.isFinite(b.x)&&Number.isFinite(b.z);\n  const r=b=>Number.isFinite(b.r)&&b.r>0?b.r:.026;\n  const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);\n  const unit=v=>{const d=Math.hypot(v.x,v.z);return d>1e-8?{x:v.x/d,z:v.z/d}:null;};\n  function generate(state,geometry) {\n    const balls=(state.balls||[]).filter(active),cue=balls.find(b=>b.n===0);\n    if(!cue||!geometry?.attackRoutes||!geometry?.targets||!geometry?.clear)return [];\n    const reds=balls.filter(b=>b.n===1),remaining=new Set(reds),clusters=[];\n    while(remaining.size){\n      const first=remaining.values().next().value,group=[first];remaining.delete(first);\n      for(let i=0;i<group.length;i++)for(const b of remaining)if(dist(group[i],b)<=1.55*(r(group[i])+r(b))){group.push(b);remaining.delete(b);}\n      if(group.length>=2)clusters.push(group);\n    }\n    if(!clusters.length)return [];\n    const routes=geometry.attackRoutes(state,cue,geometry.targets(state));\n    const insuranceRoutes=geometry.attackRoutes(state,cue,reds),result=[];\n    for(const route of routes){\n      const target=balls.find(b=>b.i===route.targetIndex),pocket=state.pockets?.[route.pocketIndex];\n      if(!target||!pocket)continue;\n      const normal=unit({x:pocket.x-target.x,z:pocket.z-target.z}),incoming=unit(route.direction);\n      if(!normal||!incoming)continue;\n      const projection=incoming.x*normal.x+incoming.z*normal.z;\n      const tangent={x:incoming.x-projection*normal.x,z:incoming.z-projection*normal.z};\n      const contact={x:target.x-normal.x*(r(cue)+r(target)),z:target.z-normal.z*(r(cue)+r(target))};\n      const {direction,...meta}=route;\n      const explicit=state.rules?.nominatedColour;\n      const nomination=state.rules?.ballOn===252?{nominatedColour:explicit>=2&&explicit<=7?explicit:target.n>=2&&target.n<=7?target.n:2}:{};\n      const label=target.n>=2?'借彩球轻拆':'进攻轻拆';\n      for(const cluster of clusters){\n        if(cluster.some(b=>b.i===target.i))continue;\n        const ids=cluster.map(b=>b.i),centre={x:cluster.reduce((s,b)=>s+b.x,0)/cluster.length,z:cluster.reduce((s,b)=>s+b.z,0)/cluster.length};\n        const insuranceIds=[...new Set(insuranceRoutes.filter(a=>!ids.includes(a.targetIndex)&&a.targetIndex!==target.i).map(a=>a.targetIndex))];\n        let delicateAdded=0;\n        for(const vertical of [0,.3,-.3]){\n          // Modest axial component is an alignment heuristic, not a spin/trajectory solver.\n          const outgoing=unit({x:tangent.x+normal.x*vertical*.35,z:tangent.z+normal.z*vertical*.35});\n          if(!outgoing)continue;\n          const entries=cluster.map(b=>{const dx=b.x-contact.x,dz=b.z-contact.z,t=dx*outgoing.x+dz*outgoing.z;\n            return {b,t,offset:Math.abs(dx*outgoing.z-dz*outgoing.x)};\n          }).filter(e=>e.t>r(cue)+r(e.b)&&e.t<1.5&&e.offset<r(cue)+r(e.b)*.8&&e.offset>r(e.b)*.3).sort((a,b)=>a.t-b.t);\n          const entry=entries[0];if(!entry)continue;\n          // Approach an exposed edge: reject a line aimed deeply through the cluster centre.\n          const centreOffset=Math.abs((centre.x-contact.x)*outgoing.z-(centre.z-contact.z)*outgoing.x);\n          if(centreOffset<r(entry.b)*.65)continue;\n          const endpoint={x:contact.x+outgoing.x*Math.max(0,entry.t-(r(cue)+r(entry.b))),z:contact.z+outgoing.z*Math.max(0,entry.t-(r(cue)+r(entry.b)))};\n          if(!geometry.clear(state,contact,endpoint,r(cue),[cue.i,target.i,entry.b.i]))continue;\n          const base=Math.max(.24,Math.min(.62,.23+.045*route.travel+.10*(1-route.cut)+.08*entry.t));\n          for(const delta of [0,.07]){\n            result.push({...meta,...nomination,label,development:{clusterIds:ids.slice(),entryIndex:entry.b.i,insuranceIds:insuranceIds.slice()},\n              shot:{direction:{...route.direction},power:Math.min(.85,base+delta),side:0,vertical,elevation:vertical<0?.025*Math.PI:0}});\n            delicateAdded++;\n          }\n        }\n        if((cluster.length>=3||!delicateAdded)&&(route.cut||0)>=.38){\n          for(const vertical of [0,-.45,.45,-.3,.3]){\n            const outgoing=unit({x:tangent.x+normal.x*vertical*.45,z:tangent.z+normal.z*vertical*.45});\n            if(!outgoing)continue;\n            const entries=cluster.map(b=>{const dx=b.x-contact.x,dz=b.z-contact.z,t=dx*outgoing.x+dz*outgoing.z;\n              return {b,t,offset:Math.abs(dx*outgoing.z-dz*outgoing.x)};\n            }).filter(e=>e.t>r(cue)+r(e.b)&&e.t<1.65&&e.offset<r(cue)+r(e.b)*.95).sort((a,b)=>a.t-b.t);\n            const entry=entries[0];if(!entry)continue;\n            const endpoint={x:contact.x+outgoing.x*Math.max(0,entry.t-(r(cue)+r(entry.b))),z:contact.z+outgoing.z*Math.max(0,entry.t-(r(cue)+r(entry.b)))};\n            if(!geometry.clear(state,contact,endpoint,r(cue),[cue.i,target.i,entry.b.i]))continue;\n            const powerBase=Math.max(.66,Math.min(.82,.58+.06*route.travel+.08*entry.t));\n            for(const delta of [0,.07]){\n              result.push({...meta,...nomination,powerSplit:true,label,development:{clusterIds:ids.slice(),entryIndex:entry.b.i,insuranceIds:insuranceIds.slice(),powerSplit:true},\n                shot:{direction:{...route.direction},power:Math.min(.85,powerBase+delta),side:0,vertical,elevation:vertical<0?.025*Math.PI:0}});\n            }\n          }\n        }\n      }\n    }\n    return (geometry.diverse?geometry.diverse(result):result).slice(0,16);\n  }\n  return {generate};\n})();\n\n/* Bounded minimax replaces a leaf estimate with adjudicated points and a new leaf. */\nconst PCOLContinuation=(()=>{\n  function create({geometry,policy,core,development,skill}) {\n    function settled(base,result) {\n      if(!result.nextSnapshot||!result.nextBalls||result.adjudication?.foulCode)return null;\n      const rules={...base.rules,...result.nextSnapshot.rules,...result.nextContext};\n      const next={...base,balls:result.nextBalls,rules,scores:rules.scores,touching:null};\n      if(core?.remainingPoints)next.remainingPoints=core.remainingPoints(next.balls,rules.ballOn);\n      if(!rules.ballOn||rules.requiresDraw||rules.inHand||rules.freeBallAvailable||rules.freeBallReview)return null;\n      if(core?.touchingStatus){next.touching=core.touchingStatus({balls:next.balls,...rules});if(next.touching?.requiresColourDeclaration)return null;}\n      return next;\n    }\n    function orderedSeeds(state,layout) {\n      const blocked=layout(state).hasDirectHit===false;\n      const developed=development?.generate(state,geometry)||[];\n      const pool=geometry.generate(state),attacks=pool.filter(c=>c.kind==='attack'&&!c.development);\n      const merit=c=>((c.cut??1)**1.5)/(1+(c.travel||0))*(state.balls?.find(b=>b.i===(c.potTargetIndex??c.targetIndex))?.n||1);\n      attacks.sort((a,b)=>merit(b)-merit(a));\n      const diverse=geometry.diverse||((items)=>items),objective=policy.analyze?.(state).objective;\n      const safety=diverse(pool.filter(c=>c.kind==='safety')),escape=diverse(pool.filter(c=>c.kind==='escape'));\n      const ordered=blocked?escape.concat(safety,attacks,developed):objective==='need-snookers'?safety.concat(attacks,developed,escape):\n        attacks.length?[attacks[0],...(developed.length?diverse(developed):diverse(attacks.slice(1))),...diverse(attacks.slice(1)),...safety,...escape]:safety.concat(escape,developed);\n      const seen=new Set(),first=[],rest=[];\n      for(const seed of ordered){const key=geometry.routeKey?geometry.routeKey(seed):[seed.kind,seed.targetIndex,seed.pocketIndex,!!seed.development].join(':');\n        if(seen.has(key))rest.push(seed);else{seen.add(key);first.push(seed);}}\n      return first.concat(rest);\n    }\n    // Revisited first layers share immutable nodes and seed order within this search only.\n    function createSession({policySession}={}) {\n      const sharedPolicy=policySession||policy.createSession?.(geometry);\n      const nodes=new WeakMap(),seedLists=new WeakMap(),evaluators=new WeakMap(),rootStates=new WeakMap();\n      const layout=state=>sharedPolicy?sharedPolicy.layout(state):policy.layout(state,geometry);\n      function nextState(base,result) {\n        let children=nodes.get(base);\n        if(!children){children=new WeakMap();nodes.set(base,children);}\n        if(!children.has(result))children.set(result,settled(base,result));\n        return children.get(result);\n      }\n      function seeds(state,count) {\n        let list=seedLists.get(state);\n        if(!list){list=orderedSeeds(state,layout);seedLists.set(state,list);}\n        return list.slice(0,count);\n      }\n      function evaluatePolicy(state,candidate,result) {\n        if(sharedPolicy)return sharedPolicy.evaluate(state,candidate,result);\n        let evaluator=evaluators.get(state);\n        if(!evaluator){evaluator=policy.createEvaluator?.(state,geometry)||((c,r)=>policy.evaluate(state,c,r,geometry));evaluators.set(state,evaluator);}\n        return evaluator(candidate,result);\n      }\n    async function evaluate({state,candidate,result,preparedEvaluation,simulateFrom,canContinue=()=>true,maxTrials=6,depth:requestedDepth,breadth:requestedBreadth}) {\n      const root=state.rootPlayerIndex??state.rules.playerIndex;\n      if(state.rootPlayerIndex==null){\n        let rooted=rootStates.get(state);\n        if(!rooted){rooted={...state,rootPlayerIndex:root};rootStates.set(state,rooted);}\n        state=rooted;\n      }\n      const original=preparedEvaluation||evaluatePolicy(state,candidate,result);\n      const summary={mode:'unassessed',status:'unassessed',trials:0,completed:0,verifiedPath:[],coverage:'unknown',chainVerified:false,insuranceVerified:false,provenTerminalLoss:false,rootTerminalLoss:original.terminalValue<0,\n        assessment:'bounded sampled branch; not evidence for every execution outcome'};\n      let interrupted=false;\n      const cap=Math.max(0,Math.min(12,Math.floor(maxTrials)));\n      const levelFor=s=>skill?.forPlayer?skill.forPlayer(s):s.rules.playerIndex===root?s.skill:s.opponentSkill;\n      const checkExecution=!!skill&&!!levelFor(nextState(state,result)||state);\n      const width=checkExecution?3:1;\n      const horizon=requestedDepth??(cap>=(checkExecution?12:6)?2:cap>0?1:0);\n      const requestedWidth=requestedBreadth??(checkExecution&&horizon>1?1:2);\n      summary.depth=horizon;\n      summary.execution=checkExecution?'nominal-and-common-error-pair':'geometric-proxy; opponent skill may be unknown';\n      async function visit(base,parent,depth) {\n        const next=nextState(base,parent);if(!next||depth<=0)return null;\n        const maximise=next.rules.playerIndex===root,branches=[];\n        const available=cap-summary.trials;\n        // Compare siblings before spending the same bounded cap below a single route.\n        const level=levelFor(next),sampleCount=skill&&level?2:0,unit=1+sampleCount;\n        const breadth=Math.min(requestedWidth,Math.floor(cap/unit));\n        if(!breadth||available<breadth*unit){interrupted=true;return null;}\n        for(const seed of seeds(next,breadth)) {\n          const executions=[seed],uncertainty=sampleCount?skill.describe(next,seed,level):null;\n          for(let i=0;i<sampleCount;i++){let k=0;const values=skill.coordinates(i);\n            executions.push({...seed,shot:skill.perturb(seed.shot,uncertainty,()=>values[k++])});}\n          const observations=[];\n          for(let sample=0;sample<executions.length;sample++){\n          if(summary.trials>=cap||!canContinue()){interrupted=true;break;}\n          summary.trials++;\n          const r=await simulateFrom(parent,executions[sample]);\n          if(r?.status!=='complete'||!r.adjudication||!r.nextBalls){interrupted=true;continue;}\n          summary.completed++;\n          const e=evaluatePolicy(next,seed,r);\n          if(!e.terminalValue&&!nextState(next,r)){interrupted=true;summary.adjudicationPending=true;}\n          const potted=!r.adjudication.foulCode&&r.adjudication.score>0&&(r.potted||[]).some(i=>i===seed.targetIndex||i===seed.potTargetIndex);\n          const cluster=seed.development?.clusterIds||[];\n          const opened=cluster.some(i=>(e.features?.freedRedIds||[]).includes(i)&&(r.contacts||[]).some(c=>c.ballIndex===i));\n          const entry={actor:next.rules.playerIndex,ballPhase:next.rules.ballOn,targetIndex:seed.targetIndex,execution:sample===0?'nominal':'sample-'+(sample-1),\n            nominatedColour:seed.nominatedColour??null,points:r.adjudication.score||0,potted,\n            nextActor:e.features?.nextPlayerIndex??r.nextContext?.playerIndex??r.nextSnapshot?.rules?.playerIndex,\n            foulCode:r.adjudication.foulCode||0,development:!!seed.development,developmentOpened:opened,clusterIds:cluster,components:{netPoints:e.netPoints,immediateCost:e.immediateCost||0,futureValue:e.futureValue,terminalValue:e.terminalValue}};\n          observations.push({value:e.score,path:[entry],r,e,terminalLoss:e.terminalValue<0});\n          }\n          const nominal=observations.find(row=>row.path[0].execution==='nominal');\n          if(!nominal)continue;\n          const errors=observations.filter(row=>row!==nominal);\n          const value=errors.length===sampleCount&&sampleCount?policy.aggregate({...next,rootPlayerIndex:next.rules.playerIndex},errors.map(row=>maximise?row.value:-row.value)).score*(maximise?1:-1):nominal.value;\n          if(observations.length!==executions.length)interrupted=true;\n          branches.push({...nominal,value,observations,sampleCount});\n        }\n        branches.sort((a,b)=>maximise?b.value-a.value:a.value-b.value);\n        const expandable=branches.flatMap(branch=>branch.observations.filter(row=>!row.e.terminalValue&&nextState(next,row.r)));\n        if(depth>1&&cap-summary.trials<expandable.length*requestedWidth*width){interrupted=true;return branches[0]||null;}\n        if(depth>1)for(const branch of expandable) {\n          if(summary.trials>=cap||!canContinue()){interrupted=true;break;}\n          if(branch.e.terminalValue)continue;\n          const child=await visit(next,branch.r,depth-1);\n          if(child){branch.value=branch.e.netPoints+(branch.e.immediateCost||0)+branch.e.terminalValue+child.value;branch.path=branch.path.concat(child.path);branch.terminalLoss=child.terminalLoss;}\n        }\n        if(depth>1)for(const branch of branches){\n          const errors=branch.observations.slice(1),nominal=branch.observations[0];\n          branch.value=errors.length===branch.sampleCount&&errors.length?policy.aggregate({...next,rootPlayerIndex:next.rules.playerIndex},errors.map(row=>maximise?row.value:-row.value)).score*(maximise?1:-1):nominal.value;\n          branch.path=nominal.path;branch.terminalLoss=nominal.terminalLoss;\n        }\n        branches.sort((a,b)=>maximise?b.value-a.value:a.value-b.value);\n        return branches[0]||null;\n      }\n      const next=nextState(state,result);\n      if(next&&result.adjudication&&!original.terminalValue) {\n        summary.mode=next.rules.playerIndex===root?'continuation':'opponent-reply';\n        const best=await visit(state,result,horizon);\n        if(best){\n          summary.sampledPath=best.path;\n          summary.executionOutcomes=best.observations.map(row=>({value:row.value,path:row.path}));\n          if(summary.mode==='continuation'&&!result.adjudication.foulCode&&result.adjudication.score>0)\n            for(const entry of best.path){if(entry.actor!==root||!entry.potted)break;summary.verifiedPath.push(entry);}\n          summary.provenContinuation=summary.verifiedPath.length>0;\n          summary.chainVerified=summary.verifiedPath.length>=2;\n          const cluster=candidate.development?.clusterIds||summary.verifiedPath.find(e=>e.development)?.clusterIds||[];\n          const developedAt=summary.verifiedPath.findIndex(e=>e.development);\n          summary.insuranceVerified=summary.chainVerified&&cluster.length>0&&summary.verifiedPath.some((e,i)=>\n            i>developedAt&&e.ballPhase===2&&!cluster.includes(e.targetIndex));\n          if(summary.verifiedPath.some(e=>e.development)&&(!summary.verifiedPath.some(e=>e.developmentOpened)||!summary.insuranceVerified))summary.chainVerified=false;\n          if(summary.mode==='opponent-reply')summary.opponentBestReply=best.path[0];\n          summary.status=interrupted?'partial':'complete';summary.coverage=interrupted?'partial':'covered';\n          summary.sampledTerminalLoss=!!best.terminalLoss;\n          // A terminal leaf proves that sampled execution lost, not a forced minimax loss.\n          summary.provenTerminalLoss=false;\n          return {futureValue:best.value,scoreDelta:best.value-original.futureValue,shallowScore:original.score,comparableScore:original.score,horizonScore:original.score+best.value-original.futureValue,summary};\n        }\n      }\n      if(summary.trials){summary.status='partial';summary.coverage='partial';}\n      if(result.adjudication?.foulCode)summary.adjudicationPending=true;\n      if(original.terminalValue){summary.status='complete';summary.coverage='covered';summary.provenTerminalLoss=original.terminalValue<0;}\n      return {futureValue:original.futureValue,scoreDelta:0,shallowScore:original.score,comparableScore:original.score,horizonScore:original.terminalValue?original.score:null,summary};\n    }\n      return {evaluate};\n    }\n    return {evaluate:options=>createSession({policySession:options.policySession}).evaluate(options),createSession};\n  }\n  return {create};\n})();\n\n/* All nested jobs share one effective clock. Only explicit cooperative rests\n * stop that clock; independent wall guards continue to use performance.now(). */\nconst PCOLComputeScheduler=(()=>{\n  const bounded=(value,fallback,max)=>Number.isFinite(value)?Math.max(0,Math.min(max,value)):fallback;\n  function create({now=()=>performance.now(),setTimer=setTimeout,clearTimer=clearTimeout}={}) {\n    let pacing={sliceMs:8,delayMs:2},waitMs=0,pause=null,yieldCount=0;\n    const sessions=new Set(),listeners=new Set();\n    const wallStarted=now();let lastNotification=-Infinity;\n    const pausedMs=()=>waitMs+(pause?now()-pause.started:0);\n    const clock=()=>now()-pausedMs();\n    function progress() {\n      const wallNow=now();\n      for(const session of sessions)session.checkWatchdogs(wallNow);\n      for(const session of sessions)session.progress(wallNow);\n      if(wallNow-lastNotification>=1000){\n        lastNotification=wallNow;\n        const stats={wallElapsedMs:wallNow-wallStarted,budgetElapsedMs:clock()-wallStarted,waitMs:pausedMs(),yields:yieldCount};\n        for(const listener of listeners)try{listener(stats);}catch(_){}\n      }\n    }\n    function setPacing(settings={}) {\n      pacing={sliceMs:bounded(settings.sliceMs,pacing.sliceMs,16),delayMs:bounded(settings.delayMs,pacing.delayMs,64)};\n    }\n    function resume() {\n      if(!pause)return;\n      const current=pause;pause=null;clearTimer(current.timer);\n      waitMs+=now()-current.started;\n      for(const session of sessions)session.resume();\n      current.resolve();\n    }\n    function rest(delayMs) {\n      if(pause)return pause.promise;\n      yieldCount++;\n      for(const session of sessions)session.suspend();\n      const current={started:now()};pause=current;\n      current.promise=new Promise(resolve=>{current.resolve=resolve;current.timer=setTimer(resume,delayMs);});\n      return current.promise;\n    }\n    function start({cooperativeYield}={}) {\n      const enabled=cooperativeYield!==false,settings=cooperativeYield||{},started=clock(),waitStarted=pausedMs(),yieldStarted=yieldCount;\n      let sliceStarted=now(),cancelled=false,closed=false;\n      const deadlines=new Set(),watchdogs=new Set();\n      function checkWatchdogs(wallNow=now()) {\n        for(const entry of watchdogs)if(wallNow-entry.progressAt>=entry.timeoutMs){\n          watchdogs.delete(entry);clearTimer(entry.timer);entry.callback();\n        }\n      }\n      function armWatchdog(entry) {\n        entry.timer=setTimer(()=>{\n          checkWatchdogs();\n          if(watchdogs.has(entry))armWatchdog(entry);\n        },Math.max(0,entry.progressAt+entry.timeoutMs-now()));\n      }\n      function setWatchdog(timeoutMs,callback) {\n        const entry={timeoutMs,callback,progressAt:now()};watchdogs.add(entry);armWatchdog(entry);\n        return ()=>{clearTimer(entry.timer);watchdogs.delete(entry);};\n      }\n      function arm(entry) {\n        clearTimer(entry.timer);\n        if(!pause&&!closed&&!cancelled)entry.timer=setTimer(()=>{\n          if(!deadlines.delete(entry))return;\n          entry.callback();\n        },Math.max(0,entry.deadline-clock()));\n      }\n      const session={\n        checkWatchdogs,\n        progress(wallNow){if(!closed&&!cancelled)for(const entry of watchdogs)entry.progressAt=wallNow;},\n        suspend(){for(const entry of deadlines)clearTimer(entry.timer);},\n        resume(){sliceStarted=now();for(const entry of deadlines)arm(entry);}\n      };\n      sessions.add(session);\n      function setDeadline(deadline,callback) {\n        const entry={deadline,callback};deadlines.add(entry);arm(entry);\n        return ()=>{clearTimer(entry.timer);deadlines.delete(entry);};\n      }\n      async function checkpoint() {\n        if(cancelled||closed)return false;\n        progress();if(cancelled||closed)return false;\n        const sliceMs=bounded(settings.sliceMs,pacing.sliceMs,16),delayMs=bounded(settings.delayMs,pacing.delayMs,64);\n        if(!enabled||!pause&&now()-sliceStarted<sliceMs)return true;\n        await rest(delayMs);\n        if(!cancelled&&!closed)progress();\n        return !cancelled&&!closed;\n      }\n      // External waits do not fill this session's CPU slice. They still count\n      // as work time unless a child explicitly rests on this shared scheduler.\n      async function wait(promise) {\n        const waiting=now();try{return await promise;}finally{sliceStarted=Math.min(now(),sliceStarted+now()-waiting);}\n      }\n      function cancel() {cancelled=true;session.suspend();for(const entry of watchdogs)clearTimer(entry.timer);watchdogs.clear();resume();}\n      function close() {closed=true;session.suspend();deadlines.clear();for(const entry of watchdogs)clearTimer(entry.timer);watchdogs.clear();sessions.delete(session);resume();}\n      return {now:clock,checkpoint,wait,setDeadline,setWatchdog,checkWatchdogs,cancel,close,\n        stats:()=>({enabled,yields:yieldCount-yieldStarted,waitMs:pausedMs()-waitStarted,budgetElapsedMs:clock()-started})};\n    }\n    return {start,setPacing,onProgress(listener){listeners.add(listener);return ()=>listeners.delete(listener);}};\n  }\n  return {create};\n})();\n\n/* Compact legal turn options. Geometry scores are proxies; native trials rank shots. */\nconst PCOLTurnOptions = (() => {\n  const active=b=>b.active!==false&&Number.isFinite(b.x)&&Number.isFinite(b.z);\n  const radius=b=>b.r>0?b.r:.026;\n  const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);\n  const copy=s=>({...s,balls:(s.balls||[]).map(b=>({...b})),rules:{...s.rules},scores:[...(s.scores||s.rules?.scores||[0,0])]});\n  function create({geometry,core}) {\n    function placements(state,dArea=state.dArea) {\n      if(!dArea)return [];\n      const {center,arcDir,diameterDir,radius:R}=dArea;\n      const cue=(state.balls||[]).find(b=>b.n===0),r=radius(cue||{}),bounds=state.bounds;\n      const positions=[[.72,.12],[-.72,.12],[0,.30],[0,0],[.42,.42],[-.42,.42],[0,.75],[.82,0],[-.82,0]];\n      return positions.map(([side,back],i)=>({id:`d-${i}`,x:center.x+R*(side*diameterDir.x+back*arcDir.x),y:center.y??cue?.y??0,z:center.z+R*(side*diameterDir.z+back*arcDir.z)})).filter(p=>{\n        const dx=p.x-center.x,dz=p.z-center.z;\n        return dx*dx+dz*dz<=R*R+1e-9&&dx*arcDir.x+dz*arcDir.z>=-1e-9&&\n          (!bounds||(p.x>=bounds.minX+r&&p.x<=bounds.maxX-r&&p.z>=bounds.minZ+r&&p.z<=bounds.maxZ-r))&&\n          !(state.balls||[]).some(b=>b.n>0&&active(b)&&dist(p,b)<r+radius(b)+1e-5);\n      });\n    }\n    function isOpening(state) {\n      const rules=state.rules||{},reds=(state.balls||[]).filter(b=>b.n===1&&active(b));\n      if(!(rules.inHand>0)||rules.ballOn!==2||!(Number.isFinite(rules.nRounds)&&rules.nRounds<=1)||reds.length!==15)return false;\n      const seen=new Set([reds[0].i]);let changed=true;\n      while(changed){changed=false;for(const b of reds)if(!seen.has(b.i)&&reds.some(a=>seen.has(a.i)&&dist(a,b)<=1.14*(radius(a)+radius(b)))){seen.add(b.i);changed=true;}}\n      return seen.size===15;\n    }\n    function openingShots(state) {\n      if(!isOpening(state))return [];\n      const cue=(state.balls||[]).find(b=>b.n===0&&active(b));if(!cue)return [];\n      const reds=geometry.targets(state),mean=reds.reduce((p,b)=>({x:p.x+b.x/reds.length,z:p.z+b.z/reds.length}),{x:0,z:0});\n      const axis={x:mean.x-cue.x,z:mean.z-cue.z},length=Math.hypot(axis.x,axis.z);if(!length)return [];\n      const transverse=b=>(b.x-mean.x)*(-axis.z/length)+(b.z-mean.z)*(axis.x/length);\n      const sorted=[...reds].sort((a,b)=>transverse(a)-transverse(b)),result=[];\n      for(const power of [.48,.53,.58,.63,.68])for(const thin of [.72,.80,.88])for(const [target,sign] of [[sorted[0],-1],[sorted.at(-1),1]]){\n        const d=dist(cue,target),ux=(target.x-cue.x)/d,uz=(target.z-cue.z)/d,offset=(radius(cue)+radius(target))*thin*sign;\n        const aim={x:target.x-uz*offset,z:target.z+ux*offset},travel=dist(cue,aim);\n        if(!geometry.clear(state,cue,aim,radius(cue),[cue.i,target.i]))continue;\n        result.push({kind:'safety',opening:true,targetIndex:target.i,label:'标准薄红球开球',priority:1,shot:{direction:{x:(aim.x-cue.x)/travel,z:(aim.z-cue.z)/travel},power,side:0,vertical:.25,elevation:0}});\n      }\n      return result;\n    }\n    function summarize(state) {\n      const cue=(state.balls||[]).find(b=>b.n===0&&active(b)),on=geometry.targets(state);\n      const bounds=state.bounds,scale=bounds?Math.hypot(bounds.maxX-bounds.minX,bounds.maxZ-bounds.minZ):2;\n      const routes=cue?geometry.attackRoutes(state,cue,on):[];\n      const qualities=routes.map(r=>Math.max(0,r.cut||0)**1.5/(1+2*(r.travel||0)/scale));\n      const nominee=(state.balls||[]).find(b=>b.i===state.rules?.freeBallNominee&&active(b));\n      const directMask=nominee?1<<nominee.n:state.rules?.ballOn===252&&state.rules?.nominatedColour?1<<state.rules.nominatedColour:state.rules?.ballOn;\n      const direct=cue?core.hasDirectHit(state.balls,directMask,cue):{hasDirectHit:null};\n      return {bestPotQuality:Math.max(0,...qualities),possibleTargets:on.length,potRoutes:routes.length,blocked:direct.hasDirectHit===false,directHit:direct.hasDirectHit,\n        targetDistance:cue&&on.length?Math.min(...on.map(b=>dist(cue,b)))/scale:0,inHand:state.rules?.inHand>0};\n    }\n    function nominations(state) {\n      const rules=state.rules||{},decline={id:'free-decline',nominee:null,rulesOverride:{freeBallNominee:null}};\n      if(!rules.freeBallAvailable)return [decline];\n      const on=new Set(geometry.targets({...state,rules:{...rules,freeBallNominee:null}}).map(b=>b.i));\n      const candidates=(state.balls||[]).filter(b=>b.n>0&&active(b)&&!on.has(b.i)).map(b=>{\n        const rulesOverride={freeBallNominee:b.i};\n        const features=summarize({...state,rules:{...rules,...rulesOverride}});\n        return {id:`free-${b.i}`,nominee:b.i,rulesOverride,features,preorder:features.bestPotQuality};\n      }).sort((a,b)=>b.preorder-a.preorder);\n      return [decline,...candidates.slice(0,6)];\n    }\n    function foulChoices(state,pending) {\n      if(!pending)return [];\n      const incoming=1-pending.offender,before=pending.before.context||pending.before.rules||{};\n      return ['continue','again',...(pending.miss?['restore']:[])].map(action=>{\n        const next=copy(state),rules=next.rules;\n        if(action==='restore')next.balls=pending.before.balls.map(b=>({...b}));\n        rules.playerIndex=action==='continue'?incoming:pending.offender;\n        // At the position left, either player starts a fresh turn. Only a\n        // replacement after a miss restores the pre-stroke ball on.\n        rules.ballOn=action==='restore'?before.ballOn:pending.result.nextBallOn;\n        // A replacement fixes the cue-ball at the point actually struck, even on a break-off.\n        rules.inHand=action==='restore'?0:(pending.result.requiresInHand?2:state.rules?.inHand||0);\n        rules.freeBallAvailable=action==='continue'&&Boolean(state.rules?.freeBallAvailable);\n        rules.freeBallNominee=null;rules.nominatedColour=null;rules.nominationSource=null;\n        rules.freeBallReview=action==='continue'&&Boolean(state.rules?.freeBallReview);\n        rules.freeBallDeclined=false;rules.scores=[...next.scores];\n        next.remainingPoints=core.remainingPoints(next.balls,rules.ballOn,{freeBall:rules.freeBallAvailable});\n        const features=summarize(next);\n        return {id:action,action,state:next,features,score:null};\n      });\n    }\n    return {placements,isOpening,openingShots,nominations,foulChoices,summarize};\n  }\n  return {create};\n})();\n\n/* One pre-shot decision: adjudicated foul options, nomination and legal D placement. */\nconst PCOLTurnManager = (() => {\n  function create({getState,getPending,getTrial,options,geometry,policy,skill,choose,commit,onError,onChange=()=>{},onEvent,scheduler,cooperativeYield}) {\n    const scheduling=scheduler||(typeof PCOLComputeScheduler!=='undefined'?PCOLComputeScheduler:require('./compute-scheduler')).create();\n    let active=null,epoch=0,failed=false,lastResult=null;\n    const status=()=>({busy:!!active,failed,phase:active?.phase||'idle',lastResult});\n    const changed=()=>onChange(status());\n    function cancel(){epoch++;if(active){active.schedule.cancel();getTrial().cancel();}active=null;failed=false;changed();}\n    const available=(job,deadline=job.deadline)=>epoch===job.epoch&&!job.control.expired&&job.schedule.now()<deadline;\n    async function simulate(job,trial,scenario,shot,nomination,deadline,maxWallMs,kind='nominal') {\n      if(!available(job,deadline)||!await job.schedule.checkpoint()||!available(job,deadline))return null;\n      job.control.inFlight=true;\n      job.counts[kind+'Tried']++;\n      try{const result=await job.schedule.wait(trial.simulateScenario(scenario,shot,{nominatedColour:nomination,\n        maxWallMs:Math.min(maxWallMs,Math.max(1,deadline-job.schedule.now())),trace:false}));\n        if(result.limitKind)job.counts.trialLimits[result.limitKind]=(job.counts.trialLimits[result.limitKind]||0)+1;\n        if(result.limitKind==='wall')throw Object.assign(new Error('Turn trial wall-time safety limit exceeded'),{code:'wall-limit',limitKind:'wall',stopReason:'trial-wall'});\n        if(result.status==='complete')job.counts[kind+'Completed']++;\n        return result;}\n      catch(error){if(epoch!==job.epoch||job.control.expired)return null;throw error;}\n      finally{job.control.inFlight=false;}\n    }\n    function variants(state) {\n      const positions=state.rules.inHand>0?options.placements(state):[null];\n      const result=[];\n      for(const position of positions)for(const nomination of options.nominations(state)) {\n        const balls=state.balls.map(b=>b.n===0&&position?{...b,...position,active:true}:{...b});\n        const rules={...state.rules,...nomination.rulesOverride,freeBallReview:false,\n          freeBallDeclined:nomination.nominee==null,nominationSource:state.rules.nominationSource};\n        const next={...state,balls,rules},features=options.summarize(next);\n        result.push({id:(position?.id||'current')+'-'+nomination.id,position,nominee:nomination.nominee,state:next,\n          features,score:null,preorder:features.bestPotQuality});\n      }\n      return result.sort((a,b)=>b.preorder-a.preorder).slice(0,options.isOpening(state)?9:8);\n    }\n    function seeds(state) {\n      const pool=options.isOpening(state)?options.openingShots(state):geometry.generate(state),picked=[],used=new Set();\n      // Cycle kinds and spread targets/powers before revisiting a route family.\n      for(let i=0;i<3;i++)for(const kind of ['attack','safety','escape']){\n        const candidates=pool.filter(s=>s.kind===kind&&!picked.includes(s));\n        const seed=candidates.find(s=>!used.has(s.targetIndex+'_'+s.shot.power))||candidates[0];\n        if(seed){picked.push(seed);used.add(seed.targetIndex+'_'+seed.shot.power);}\n      }\n      if(options.isOpening(state))return pool.filter((_,i)=>[0,3,8,11,14,17,20,25,28].includes(i));\n      return picked;\n    }\n    async function evaluateOption(option,trial,job,serial) {\n      const state=option.state;\n      const evaluate=policy.createEvaluator?policy.createEvaluator(state,geometry):(c,r)=>policy.evaluate(state,c,r,geometry);\n      const nominalDeadline=job.schedule.now()+Math.max(0,job.deadline-job.schedule.now())*.65;\n      const scenario={balls:state.balls,rules:state.rules,cuePosition:option.position};\n      if(serial)scenario.serial=serial;\n      let best=null,tested=0,legal=0,fouls=0;const finalists=[];\n      const routes=seeds(state);\n      job.counts.optionsTried++;job.counts.nominalPlanned+=routes.length;\n      for(const seed of routes) {\n        if(!available(job,nominalDeadline))break;\n        const r=await simulate(job,trial,scenario,seed.shot,seed.nominatedColour,nominalDeadline,2200);\n        if(!r)break;tested++;\n        if(r.stale)throw new Error('Position changed; AI decision is stale');\n        if(r.status!=='complete'||!r.adjudication)continue;\n        const evaluated=evaluate(seed,r);\n        if(r.adjudication.foulCode){fouls++;continue;}\n        legal++;\n        const score=evaluated.score;\n        finalists.push({score,seed,result:r,features:evaluated.features});\n      }\n      const testedFinalists=finalists.sort((a,b)=>b.score-a.score).slice(0,2);\n      job.counts.riskPlanned+=testedFinalists.length*2;\n      for(const candidate of testedFinalists) {\n        const level=skill.forPlayer?skill.forPlayer(state):state.skill;\n        const uncertainty=skill.describe(state,candidate.seed,level);\n        candidate.samples=[];\n        for(let index=0;index<2;index++) {\n          const values=skill.coordinates(index);\n          if(!available(job))break;\n          let i=0;const shot=skill.perturb(candidate.seed.shot,uncertainty,()=>values[i++]);\n          const r=await simulate(job,trial,scenario,shot,candidate.seed.nominatedColour,job.deadline,2000,'risk');\n          if(!r)break;\n          if(r.stale)throw new Error('Position changed; AI decision is stale');\n          if(r.status==='complete'&&r.adjudication){\n            candidate.samples.push({index,value:evaluate(candidate.seed,r).score,foul:!!r.adjudication.foulCode});\n          }\n        }\n      }\n      const indices=[0,1].filter(i=>testedFinalists.every(c=>c.samples.some(row=>row.index===i)));\n      for(const candidate of testedFinalists){\n        const rows=candidate.samples.filter(row=>indices.includes(row.index));\n        candidate.nominalScore=candidate.score;\n        candidate.features={...candidate.features,executionSamples:rows.length,sampledFoulRate:rows.length?rows.filter(r=>r.foul).length/rows.length:null};\n        if(rows.length){const value=policy.aggregate(state,rows.map(r=>r.value));candidate.score=value.score;\n          candidate.features={...candidate.features,executionMean:value.mean,executionDownside:value.downside};}\n        if(!best||candidate.score>best.score)best=candidate;\n      }\n      option.features={...option.features,tested,legal,fouls,verified:!!best,freeBallNominee:option.nominee,\n        cuePosition:option.position&&{x:option.position.x,z:option.position.z}};\n      if(best) {\n        const r=best.result,v=r.adjudication,cue=r.nextBalls.find(b=>b.n===0);\n        option.score=best.score;option.features={...option.features,...best.features,\n          executionProfile:state.opponentModel?.playerIndex===state.rules.playerIndex?state.opponentModel.kind:(state.skill?.kind||state.skill),\n          opponentRevision:state.opponentModel?.revision??null};\n        option.nominalScore=best.nominalScore;option.executionScores=best.samples;\n        option.outcome={score:v.score,foulCode:0,nextBallOn:v.nextBallOn,cue:{x:cue.x,z:cue.z}};\n        option.candidate={...best.seed,score:best.score,features:best.features,stroke:r.stroke,actual:r.compiled.actual,\n          skill:skill.describe(state,best.seed,skill.forPlayer?skill.forPlayer(state):state.skill),outcome:{...option.outcome,nominatedColour:v.ballOnUsed}};\n      } else {option.score=null;option.features.assessment='unknown';}\n      return option;\n    }\n    async function run() {\n      if(active||failed)return;\n      const started=performance.now(),schedule=scheduling.start({cooperativeYield}),workStarted=schedule.now();\n      const wallLimitMs=600000,stallLimitMs=60000,counts={optionsPlanned:0,optionsTried:0,nominalPlanned:0,nominalTried:0,nominalCompleted:0,riskPlanned:0,riskTried:0,riskCompleted:0,trialLimits:{}};\n      const job=active={epoch,schedule,counts,phase:'turn-search',deadline:workStarted+18000,control:{expired:false,inFlight:false,limitKind:null}};changed();\n      const expire=(limitKind,stopReason=null)=>{if(job.control.expired)return;job.control.expired=true;job.control.limitKind=limitKind;job.control.stopReason=stopReason;schedule.cancel();if(job.control.inFlight)getTrial().cancel();};\n      const clearDeadline=schedule.setDeadline(job.deadline,()=>expire('compute'));\n      const clearWatchdog=schedule.setWatchdog(stallLimitMs,()=>expire('wall','no-progress')),wallTimer=setTimeout(()=>expire('wall','hard-wall'),wallLimitMs);\n      try {\n        const trial=getTrial(),before=JSON.stringify(trial.snapshot()),state=getState(),pending=getPending();\n        let choices=[],kind;\n        if(pending) {\n          kind='foul';\n          const actions=options.foulChoices(state,pending);\n          for(let actionIndex=0;actionIndex<actions.length;actionIndex++) {\n            const action=actions[actionIndex];let best=null;\n            const actionDeadline=schedule.now()+Math.max(0,job.deadline-schedule.now())/(actions.length-actionIndex);\n            const places=variants(action.state).slice(0,3);\n            counts.optionsPlanned+=places.length;\n            for(let i=0;i<places.length;i++) {\n              const deadline=schedule.now()+Math.max(0,actionDeadline-schedule.now())/(places.length-i);\n              const tested=await evaluateOption(places[i],trial,{...job,deadline},action.action==='restore'?pending.before.serial:null);\n              if(tested.candidate&&(!best||tested.score>best.score))best=tested;\n            }\n            action.features={...action.features,verified:!!best,assessment:best?'trial':'unknown',actingPlayer:action.state.rules.playerIndex};\n            action.score=null;\n            if(best){action.features={...action.features,...best.features};\n              const sign=action.action==='continue'?1:-1;\n              action.score=sign*best.score;action.nominalScore=sign*best.nominalScore;\n              action.executionScores=best.executionScores.map(row=>({...row,value:sign*row.value}));action.outcome=best.outcome;}\n            choices.push({...action,label:{continue:'接手当前球形',again:'让对手从现位再打',restore:'复位后让对手重打'}[action.action]});\n          }\n          const verified=choices.filter(c=>c.features.verified);\n          choices=verified.length?verified:choices.filter(c=>c.action==='continue');\n        } else {\n          kind=options.isOpening(state)?'opening':state.rules.freeBallAvailable?'free-ball':state.rules.inHand>0?'placement':'colour';\n          let places=variants(state);\n          // Touching colours need an explicit declaration, even for a play-away.\n          if(state.touching?.requiresColourDeclaration)places=state.balls.filter(b=>b.active&&b.n>1).map(b=>({\n            id:'colour-'+b.n,nominee:null,state:{...state,rules:{...state.rules,nominatedColour:b.n,nominationSource:'manual'}},\n            score:null,features:{nominatedColour:b.n}}));\n          counts.optionsPlanned+=places.length;\n          for(let i=0;i<places.length;i++) {\n            const place=places[i];\n            if(!available(job))break;\n            const deadline=schedule.now()+Math.max(0,job.deadline-schedule.now())/(places.length-i);\n            await evaluateOption(place,trial,{...job,deadline});\n            place.label=kind==='opening'?'D区薄红球开球':kind==='free-ball'?(place.nominee==null?'不选自由球':'指定自由球'):'安排本杆球位与目标';\n            choices.push(place);\n          }\n          const verified=choices.filter(c=>c.candidate);\n          choices=verified.length?verified:choices.slice(0,1);\n        }\n        if(epoch!==job.epoch)return;\n        schedule.checkWatchdogs();\n        if(job.control.limitKind==='wall'||performance.now()-started>=wallLimitMs)throw Object.assign(new Error('Turn search wall-time safety limit exceeded'),{code:'wall-limit',limitKind:'wall',stopReason:job.control.stopReason||'hard-wall'});\n        if(!choices.length)throw new Error('No legal turn choices available for AI');\n        const shared=[0,1].filter(i=>choices.every(c=>c.executionScores?.some(row=>row.index===i)));\n        for(const choice of choices){\n          if(choice.nominalScore==null)continue;\n          choice.score=shared.length?policy.aggregate(state,choice.executionScores.filter(row=>shared.includes(row.index)).map(row=>row.value)).score:choice.nominalScore;\n          choice.features.comparisonBasis=shared.length?'common-execution':'common-nominal';choice.features.comparedSampleIndices=shared;\n        }\n        choices.sort((a,b)=>b.score-a.score);choices=choices.slice(0,6);\n        clearDeadline();clearWatchdog();clearTimeout(wallTimer);\n        const limitKind=job.control.limitKind||(schedule.now()>=job.deadline?'compute':null);\n        const completion=limitKind||counts.optionsTried<counts.optionsPlanned||counts.nominalCompleted<counts.nominalPlanned||counts.riskCompleted<counts.riskPlanned?'partial':'complete';\n        try {onEvent?.('turn.search',{kind,completion,limitKind,stopReason:job.control.stopReason||null,counts,elapsedMs:performance.now()-started,budgetMs:18000,scheduling:{...schedule.stats(),stallLimitMs,wallLimitMs},choices:choices.map(c=>({id:c.id,action:c.action,score:c.score,features:c.features,outcome:c.outcome,position:c.position,nominee:c.nominee}))});}catch(_){}\n        job.phase='turn-selection';changed();\n        const selected=await choose({kind,state:{ballOn:state.rules.ballOn,playerIndex:state.rules.playerIndex,\n          scores:state.scores,remainingPoints:state.remainingPoints,skill:state.skill},choices,\n          timeoutMs:Math.max(1000,90000-(schedule.now()-workStarted)),wallTimeoutMs:Math.max(1,wallLimitMs-(performance.now()-started)),schedulerSession:schedule});\n        if(epoch!==job.epoch)return;\n        if(JSON.stringify(trial.snapshot())!==before)throw new Error('Position changed; AI decision is stale');\n        lastResult={kind,completion,limitKind,stopReason:job.control.stopReason||null,counts,choiceId:selected.choice.id,reason:selected.reason,...(onEvent?{options:choices.map(c=>({id:c.id,score:c.score,features:c.features}))}:{})};\n        commit(selected.choice,kind,selected.reason,selected.source);\n      } catch(error) {if(epoch===job.epoch){failed=true;\n        try{onEvent?.('turn.search',{status:error.code||'error',completion:'failed',limitKind:error.limitKind||job.control.limitKind,stopReason:error.stopReason||job.control.stopReason||null,counts,elapsedMs:performance.now()-started,scheduling:{...schedule.stats(),stallLimitMs,wallLimitMs},choices:[],error:error.message});}catch(_){}\n        onError(error);}}\n      finally {clearDeadline();clearWatchdog();clearTimeout(wallTimer);schedule.close();if(active===job)active=null;changed();}\n    }\n    return {run,cancel,getStatus:status};\n  }\n  return {create};\n})();\n\n/* Local search shares one work budget; a stalled search fails independently. */\nconst PCOLSearch=(()=>{\n  const limit=(v,d,a,b)=>Number.isFinite(v)?Math.max(a,Math.min(b,v)):d;\n  const key=s=>[s.nominatedColour||0,Math.atan2(s.shot.direction.z,s.shot.direction.x),s.shot.power,s.shot.vertical||0,s.shot.side||0,s.shot.elevation||0].map(x=>Math.round(x*100000)).join(':');\n  function create({getTrial,getState,geometry,policy,skill,continuation,development,brain,scheduler}) {\n    const scheduling=scheduler||(typeof PCOLComputeScheduler!=='undefined'?PCOLComputeScheduler:require('./compute-scheduler')).create();\n    let active=null,lastResult=null;\n    const stop=(reason,stopReason=null)=>{if(active&&!active.reason){active.reason=reason;active.stopReason=stopReason;active.schedule.cancel();if(active.inFlight)active.trial.cancel();}};\n    function preparePlan(previous,context={}) {\n      const snapshot=getTrial().snapshot(),state=getState(snapshot),brief=brain.analyze(state,geometry),actor=state.rules.playerIndex;\n      const planCompliance=brain.compliance(state,previous?.expectedNext,geometry),last=context.lastOutcome;\n      let reason=!previous?'new-visit':previous.actor!==actor?'actor-changed':\n        !last||last.actor!==actor||!(last.score>0)||last.foulCode?'turn-changed':\n        previous.objective!=='need-snookers'&&brief.task==='need-snookers'?'need-snookers':\n        previous.lastWasDevelopment?'after-development':\n        previous.coverageInsufficient&&(!planCompliance.met||!previous.expectedNext?.intent)?'coverage-insufficient':\n        !planCompliance.met?'position-lost':!previous.expectedNext?.intent?'transition-not-covered':null;\n      const continuedPlan=reason?null:{...previous,...brain.normalizePlan({primaryIntent:previous.expectedNext.intent,\n        fallbackIntent:previous.fallbackIntent,reason:previous.reason},brief)};\n      if(continuedPlan?.primaryIntent.task==='develop')reason='prepare-development';\n      return {brief,preparedRoot:{fingerprint:JSON.stringify(snapshot),brief,style:state.style},needsReplan:!!reason,reason,planCompliance,continuedPlan};\n    }\n    async function run(options={}) {\n      if(active)throw new Error('A candidate search is already running');\n      const started=performance.now(),trial=options.trial||getTrial();\n      if(trial.getStatus?.().busy)throw new Error('Wait for the current trial before searching');\n      const before=options.snapshot||trial.snapshot(),fingerprint=JSON.stringify(before);\n      const liveFingerprint=trial.fingerprint?.(),checkedRoots=new WeakSet();\n      const state={...(options.state||getState(before))};state.rules={...state.rules};\n      state.rootPlayerIndex=state.rules.playerIndex??0;state.style='unified';\n      if(options.skill)state.skill=options.skill;\n      const rules=state.rules,reviewReasons=[];\n      if(!rules.ballOn||rules.ballOn===65535)reviewReasons.push('Search requires standard snooker rules');\n      if(rules.freeBallReview||(rules.freeBallAvailable&&rules.freeBallNominee==null&&!rules.freeBallDeclined))reviewReasons.push('Resolve the free-ball choice first');\n      if(state.touching?.requiresColourDeclaration&&rules.nominationSource!=='manual')reviewReasons.push('Declare the touching colour first');\n      if(reviewReasons.length)return {status:'needs-ruling',reviewReasons,candidates:[],elapsedMs:performance.now()-started};\n      const budgetMs=limit(options.budgetMs,45000,100,90000);\n      const maxCandidates=Math.floor(limit(options.maxCandidates,96,1,288)),maxResults=Math.floor(limit(options.maxResults,4,1,4));\n      const samples=Math.floor(limit(options.riskSamples,2,0,6)),branchCap=Math.floor(limit(options.continuationTrials,6,0,12));\n      const riskCap=samples*8;\n      const schedule=options.schedulerSession||scheduling.start({cooperativeYield:options.cooperativeYield});\n      const initialScheduling=schedule.stats(),workStarted=schedule.now()-(performance.now()-started),deadline=workStarted+budgetMs;\n      const job=active={trial,schedule,inFlight:false,reason:null,phase:'routes'};\n      // Total cooperative rest is unbounded here. The decision owns the hard\n      // wall limit; this guard detects a lack of progress, not slow pacing.\n      const stallLimitMs=60000;\n      const clearDeadline=schedule.setDeadline(deadline,()=>stop('budget-exhausted'));\n      const clearWatchdog=schedule.setWatchdog(stallLimitMs,()=>stop('wall-limit','no-progress'));\n      const cooperate=()=>job.reason?false:schedule.checkpoint();\n      const accepted=[],cache=new Map(),outcomes=new Map(),evaluations=new Map(),sampled=new Map(),durations=[],stages=[];\n      const plannedSamples=new Set(),missedLines=new Map();\n      const counts={generated:0,tried:0,completed:0,incomplete:0,rejected:0,reused:0,recovery:0,refined:0,development:0,riskTrials:0,riskPlanned:0,riskCompleted:0,boundaryTrials:0,branchTrials:0,branchCompleted:0,branchRootsPlanned:0,branchRootsTried:0,branchRootsCompleted:0,trialLimits:{},reasons:{ruling:0,foul:0,miss:0}};\n      const current=()=>{try{return liveFingerprint!==undefined?trial.fingerprint()===liveFingerprint:JSON.stringify(trial.snapshot())===fingerprint;}catch(_){return false;}};\n      const available=(reserve=0)=>!job.reason&&deadline-schedule.now()>reserve;\n      const prepared=options.preparedRoot;\n      const brief=brain&&(prepared&&!options.state&&prepared.fingerprint===fingerprint?prepared.brief:brain.analyze(state,geometry)),plan=brain?brain.normalizePlan(options.plan||{},brief):null;\n      const searchIntent={primaryIntent:plan?.primaryIntent,fallbackIntent:plan?.fallbackIntent,used:'unified',fallbackTriggered:false,reason:'compare-independent-opportunities'};\n      const intentFor=seed=>{\n        if(!plan)return null;\n        const edge=brief.transitionGraph?.find(e=>e.fromId===seed.targetIndex);\n        return {task:seed.development?'develop':seed.kind==='attack'?'position':seed.kind==='escape'?'escape':brief.task==='need-snookers'?'need-snookers':'contain',\n          targetId:seed.targetIndex,nextBallId:edge?.toId??null,sectorId:edge?.sectorId??null,preserveIds:(brief.preserveIds||[]).filter(i=>i!==seed.targetIndex)};\n      };\n      const intentWorks=c=>c.intentMet&&\n        (!skill||!samples||(sampled.get(c.id)?.length||0)>=samples)&&\n        !(sampled.get(c.id)||[]).some(row=>!row.evidence.legal||row.evidence.planCompliance?.intentMet===false);\n      const policySession=policy?.createSession?.(geometry);\n      const evaluatePolicy=policySession?((candidate,r)=>policySession.evaluate(state,candidate,r)):policy?.createEvaluator?.(state,geometry);\n      const evaluate=(candidate,r,expectedNext=false)=>{\n        const e=evaluatePolicy?evaluatePolicy(candidate,r):policy?policy.evaluate(state,candidate,r,geometry):geometry.evaluate(state,candidate,r);\n        const assessment=brain&&candidate.intent?brain.assess(state,candidate,r,candidate.intent,geometry,brief,{expectedNext}):null;\n        return {...e,score:e.score,features:{...e.features,...assessment?.features},assessment};\n      };\n      function evidence(r,e) {\n        const v=r.adjudication,actor=state.rules.playerIndex??0;\n        return {actor,nextActor:e.features?.nextPlayerIndex??r.nextContext?.playerIndex??r.nextSnapshot?.rules?.playerIndex??(v.continueBreak?actor:1-actor),\n          legal:!v.foulCode,potted:r.potted||[],foulCode:v.foulCode||0,penalty:v.foulCode?Math.max(0,-(v.score||0)):0,\n          points:v.score||0,components:{netPoints:e.netPoints??e.features?.netPoints??null,immediateCost:e.immediateCost??e.features?.immediateCost??null,\n            futureValue:e.futureValue??e.features?.futureValue??null,terminalValue:e.terminalValue??e.features?.terminalValue??null},\n          opponentSnookered:e.features?.opponentSnookered??null,selfSnookered:e.features?.selfSnookered??null,\n          safeMiss:!!e.features?.safeMiss,costlyMiss:!!e.features?.costlyMiss,protectedReturn:!!e.features?.protectedReturn,\n          scoreBeforeBranches:e.score,branchDelta:0,scoreAfterBranches:e.score,continuation:{status:'unassessed',trials:0}};\n      }\n      const context=policy?.analyze(state);\n      const aggregate=values=>policy?.aggregate?policy.aggregate(state,values):{score:values.reduce((a,b)=>a+b,0)/values.length,mean:values.reduce((a,b)=>a+b,0)/values.length,downside:0,riskPreference:0};\n      const descriptor=c=>skill?.describe(state,c,options.skill||state.skill||'strong');\n      const powerWindow=c=>Math.sqrt(3)*(c.skill||descriptor(c))?.powerSigma||0;\n      const bufferedPower=(c,reachedPower,observedShortfall=0)=>{\n        let power=reachedPower;\n        for(let i=0;i<4;i++)power=reachedPower+Math.max(observedShortfall,powerWindow({...c,skill:null,shot:{...c.shot,power}}));\n        return Math.min(.85,power+1e-5);\n      };\n      const sameDirection=(a,b)=>a&&b&&Math.abs(Math.atan2(a.x*b.z-a.z*b.x,a.x*b.x+a.z*b.z))<=.006;\n      // The caller supplies only failures from this exact restored layout. Match the\n      // stroke as well, so a failure cannot contaminate another ball, pocket or spin.\n      const failuresFor=c=>(options.failureEvidence||[]).filter(f=>f.targetIndex===c.targetIndex&&\n        (f.nominatedColour||0)===(c.nominatedColour||0)&&\n        (c.kind!=='attack'||f.pocketIndex===c.pocketIndex)&&f.shot&&sameDirection(f.shot.direction,c.shot.direction)&&\n        Math.abs((f.shot.vertical||0)-(c.shot.vertical||0))<=.08&&\n        Math.abs(f.shot.power-c.shot.power)<=Math.max(.025,powerWindow(c))&&\n        ((f.result?.firstHits?.length===0)||(c.kind==='attack'&&!(f.result?.score>0))));\n      async function simulate(shot,nomination,parent=null) {\n        if(!available())return null;\n        if(!await cooperate()||!available())return null;\n        if(!current()){job.reason='stale';return null;}\n        job.inFlight=true;const t=performance.now();\n        try {\n          const opts={nominatedColour:nomination,maxWallMs:Math.min(5000,Math.max(1,deadline-schedule.now())),trace:brain?'cue':false};\n          const pending=parent?trial.simulateFrom(parent,shot,opts):trial.simulate(shot,opts);\n          const r=await schedule.wait(pending);\n          if(r.limitKind)counts.trialLimits[r.limitKind]=(counts.trialLimits[r.limitKind]||0)+1;\n          if(r.limitKind==='wall'){stop('wall-limit','trial-wall');return null;}\n          if(r.stale||r.snapshot&&!checkedRoots.has(r.snapshot)&&JSON.stringify(r.snapshot)!==fingerprint){job.reason='stale';return null;}\n          if(r.snapshot)checkedRoots.add(r.snapshot);\n          return r;\n        }catch(error){if(!current())job.reason='stale';if(job.reason)return null;throw error;}\n        finally{durations.push(performance.now()-t);job.inFlight=false;}\n      }\n      async function stage(name,work) {\n        job.phase=name;const t=performance.now(),n=durations.length,r=counts.rejected;\n        await work();await cooperate();stages.push({name,elapsedMs:Math.round(performance.now()-t),trials:durations.length-n,rejected:counts.rejected-r});\n      }\n      async function explore(seeds,cap,reserve=0,stopAfterLegal=false) {\n        counts.generated+=seeds.length;let used=0;\n        for(const input of seeds) {\n          const seedIntent=input.intent||intentFor(input);\n          const seed=seedIntent?{...input,intent:seedIntent,intentSource:job.phase}:input;\n          if(!available(reserve)||used>=cap||counts.tried>=maxCandidates)break;\n          const k=key(seed);let r=cache.get(k);\n          if(r){counts.reused++;if(accepted.some(c=>key(c)===k))continue;}\n          else {used++;counts.tried++;r=await simulate(seed.shot,seed.nominatedColour);if(!r)break;}\n          if(r.status!=='complete'){counts.incomplete++;continue;}\n          counts.completed++;cache.set(k,r);\n          if(!r.adjudication||!r.nextBalls){counts.rejected++;counts.reasons.ruling++;continue;}\n          // Fouls never enter the legal pool or continuation tree. Retain\n          // settled attempts separately in case a snooker defeats every line.\n          if(r.adjudication.foulCode){\n            counts.rejected++;counts.reasons.foul++;\n            if(!accepted.length&&!missedLines.has(k)&&geometry.approach&&Array.isArray(r.nextBalls)&&\n                Number.isFinite(r.adjudication.score)&&r.adjudication.score<0&&Array.isArray(r.stroke)&&\n                r.stroke.length===8&&r.stroke.every(Number.isFinite)&&!r.reviewReasons?.length){\n              const path=geometry.approach(state,seed,r);\n              if(path&&Number.isFinite(path.miss))missedLines.set(k,{seed,r,path});\n            }\n            continue;\n          }\n          if(seed.kind==='attack'&&!r.potted?.some(i=>i===seed.targetIndex||i===seed.potTargetIndex))counts.reasons.miss++;\n          const e=evaluate(seed,r),cue=r.nextBalls.find(b=>b.n===0),v=r.adjudication;\n          let effect=e.features?.effect||policy?.classify?.(state,seed,r,geometry)||(v.score>0?'attack':'contain');\n          if(e.assessment?.features.problemHandled)effect='development';\n          else if(v.score>0&&e.assessment?.features.cueSectorReached&&e.assessment?.features.nextRouteAvailable)\n            effect=e.assessment.features.arrivalAligned?'position':'attack';\n          const c={...seed,id:'shot-'+accepted.length,effect,expectedNext:e.assessment?.expectedNext,\n            intentMet:e.assessment?.met??false,score:e.score,nominalScore:e.score,features:e.features,evidence:{nominal:{...evidence(r,e),planCompliance:e.assessment?.features},samples:[]},\n            skill:descriptor(seed),stroke:r.stroke,actual:r.compiled?.actual,\n            outcome:{score:v.score,foulCode:v.foulCode,potted:r.potted,firstHits:r.firstHits,nextBallOn:v.nextBallOn,\n              continueBreak:v.continueBreak,nominatedColour:rules.ballOn===252?v.ballOnUsed:rules.nominatedColour,\n              cue:cue&&{x:cue.x,y:cue.y,z:cue.z},simulatedSeconds:r.simulatedSeconds}};\n          c.evidence.nominal.delivery={firstContactMade:r.firstHits?.includes(seed.targetIndex)??false,\n            targetPotted:!!r.potted?.some(i=>i===seed.targetIndex||i===seed.potTargetIndex)};\n          if(c.executionRepair)c.executionRepair={...c.executionRepair,lowErrorPower:Math.max(0,c.shot.power-powerWindow(c)),\n            goalVerified:c.kind==='attack'?c.evidence.nominal.delivery.targetPotted:c.evidence.nominal.delivery.firstContactMade};\n          accepted.push(c);outcomes.set(c.id,r);evaluations.set(c.id,e);\n          if(stopAfterLegal)break;\n        }\n      }\n      function rankedAttempts(){\n        const cost=({r,path,seed})=>{\n          // Prefer a good-faith near hit to an arbitrary low-penalty foul.\n          const code=r.adjudication.foulCode;\n          const repeated=(options.failureEvidence||[]).filter(f=>f.shot&&f.targetIndex===seed.targetIndex&&\n            sameDirection(f.shot.direction,seed.shot.direction)&&Math.abs(f.shot.power-seed.shot.power)<.04).length;\n          return path.miss + .04*Math.max(4,-r.adjudication.score) + .08*repeated +\n            (code&(8|16|32|128|256)?1:0) + ((code&2) ? .045 : 0);\n        };\n        return [...missedLines.values()].sort((a,b)=>cost(a)-cost(b));\n      }\n      function corrections(){\n        const result=[];\n        for(const {seed,path} of rankedAttempts().slice(0,6)){\n          const {direction}=seed.shot;\n          if(!path.correction||Math.abs(path.correction)>.17||path.travelled<.1)continue;\n          for(const fraction of [1,.65,1.3]){\n            const a=Math.atan2(direction.z,direction.x)+fraction*path.correction;\n            result.push({kind:'escape',targetIndex:seed.targetIndex,nominatedColour:seed.nominatedColour,\n              label:'解球偏差修正',shot:{...seed.shot,direction:{x:Math.cos(a),z:Math.sin(a)}}});\n          }\n        }\n        return result;\n      }\n      function bestAttempt(){\n        const {seed,r,path}=rankedAttempts()[0],v=r.adjudication;\n        const cue=r.nextBalls.find(b=>b.n===0),score=v.score;\n        // The execution layer still applies exactly one independent skill\n        // sample. Never turn a failed trial into a legal result on paper.\n        return {id:'escape-attempt',kind:'escape',effect:'escape',label:'尽力解球',forcedEscape:true,\n          shot:seed.shot,targetIndex:seed.targetIndex,nominatedColour:seed.nominatedColour,\n          stroke:r.stroke,actual:r.compiled?.actual,skill:descriptor(seed),intentMet:false,\n          score,nominalScore:score,features:{attempt:true,closestApproach:path.miss,rails:path.rails},\n          risk:{samples:0,coverage:'unassessed'},evidence:{nominal:evidence(r,{score}),samples:[]},\n          outcome:{score,foulCode:v.foulCode,potted:r.potted,firstHits:r.firstHits,nextBallOn:v.nextBallOn,\n            continueBreak:false,nominatedColour:rules.ballOn===252?v.ballOnUsed:rules.nominatedColour,\n            cue:cue&&{x:cue.x,y:cue.y,z:cue.z},simulatedSeconds:r.simulatedSeconds}};\n      }\n      const routeKey=c=>geometry.routeKey?geometry.routeKey(c):[c.kind,c.targetIndex,c.pocketIndex,c.nominatedColour].join(':');\n      function shortlist(count,fresh=false) {\n        // This is a proposal queue, not a ranking of sampled and nominal values.\n        const sorted=accepted.filter(c=>!fresh||(sampled.get(c.id)?.length||0)<samples).sort((a,b)=>b.nominalScore-a.nominalScore);\n        const preferred=new Map();\n        for(const c of sorted)if(c.executionRepair?.goalVerified&&!preferred.has(routeKey(c)))preferred.set(routeKey(c),c);\n        const proposed=[...new Set(sorted.map(c=>preferred.get(routeKey(c))||c))];\n        const chosen=[],routes=new Set(),targets=new Set();\n        const add=(c,differentLeave=false)=>{if(c&&chosen.length<count&&!chosen.includes(c)&&(differentLeave||!routes.has(routeKey(c)))){\n          chosen.push(c);routes.add(routeKey(c));targets.add(c.targetIndex);}};\n        add(proposed[0]);add(proposed.find(c=>c.outcome.score>0));\n        // A different pace on the same pot lane can hand over a very\n        // different table. Reserve paired trials for contrasting leaves,\n        // never score a shot for the way its seed was generated.\n        const longReturn=c=>c.features?.longReturn&&!c.features.costlyMiss;\n        const runningPot=c=>c.kind==='attack'&&c.outcome.score>0&&c.features?.twoWayPotential&&c.features.cueBaulk>=.58;\n        if(count>=4)add(proposed.find(c=>c.features?.opponentSnookered&&c.features.hasDirectHit===false));\n        add(proposed.find(c=>['snooker','contain'].includes(c.effect)));\n        if(count>=4||fresh){\n          if(!chosen.some(longReturn))add(sorted.find(longReturn),true);\n          if(!chosen.some(runningPot))add(sorted.find(runningPot),true);\n          // When a pack-edge return is the best defence, also test a\n          // different edge or pace. A scratch on one line must not rule\n          // out every leave on the same red.\n          const other=sorted.filter(c=>longReturn(c)&&!chosen.includes(c));\n          if(chosen.some(longReturn)&&!chosen.some(c=>c.outcome.score>0))\n            add(other.find(c=>!targets.has(c.targetIndex))||other[0],true);\n        }\n        for(const c of proposed)if(!targets.has(c.targetIndex))add(c);\n        for(const c of proposed)add(c);\n        // Once independent routes are covered, a refinement can challenge its parent.\n        for(const c of sorted)if(chosen.length<count&&!chosen.includes(c))chosen.push(c);\n        return chosen;\n      }\n      function updateRisk(c,indices=null) {\n        const rows=(sampled.get(c.id)||[]).filter(row=>!indices||indices.includes(row.evidence.sampleIndex)),values=rows.map(r=>r.value),n=values.length;\n        if(!n)return;\n        const combined=aggregate(values),{mean,downside,riskPreference}=combined;\n        const safeMisses=rows.filter(r=>r.features?.safeMiss===true).length;\n        const costlyMisses=rows.filter(r=>r.features?.costlyMiss===true).length;\n        const hasFoul=rows.some(r=>r.result.adjudication.foulCode);\n        const pots=rows.filter(row=>row.result.adjudication.score>0).length;\n        const twoWay=pots>0&&!hasFoul&&costlyMisses===0&&safeMisses>0&&safeMisses+pots===n;\n        const effectiveDownside=downside,twoWayBonus=0;\n        c.score=combined.score;\n        c.features={...c.features,twoWay,safeMissRate:safeMisses/n,costlyMissRate:costlyMisses/n,twoWayBonus};\n        c.evidence.samples=(sampled.get(c.id)||[]).map(r=>r.evidence);\n        c.evidence[indices?'comparisonExecution':'execution']={score:c.score,sampleCount:n,sampleIndices:rows.map(row=>row.evidence.sampleIndex),availableSamples:sampled.get(c.id).length,coverage:n>=samples?'complete':'partial',sampleDesign:'common stratified three-axis pairs; additional pairs change error direction'};\n        c.evidence.aggregation={source:'execution-samples',mean,downside,effectiveDownside,twoWayBonus,riskPreference,finalScore:c.score};\n        c.risk={...c.risk,samples:n,incomplete:sampled.get(c.id).incomplete||0,legalRate:rows.filter(r=>!r.result.adjudication.foulCode).length/n,\n          potRate:pots/n,foulRate:rows.filter(r=>r.result.adjudication.foulCode).length/n,\n          safeMissRate:safeMisses/n,costlyMissRate:costlyMisses/n,twoWay,\n          meanScore:mean,downside,confidence:'limited',interpretation:'execution samples, not calibrated probabilities'};\n      }\n      async function risk(finalists,reserve,targetSamples=samples) {\n        if(!skill||!samples)return;\n        for(const c of finalists)for(let n=0;n<targetSamples;n++)plannedSamples.add(c.id+':'+n);\n        counts.riskPlanned=plannedSamples.size;\n        for(let n=0;n<targetSamples&&available(reserve);n++) {\n          const values=skill.coordinates?skill.coordinates(n):(n%2?[.75,.75,.25]:[.25,.25,.75]);\n          for(const c of finalists){if(!available(reserve)||counts.riskTrials>=riskCap)break;if(sampled.get(c.id)?.some(row=>row.evidence.sampleIndex===n))continue;let i=0;counts.riskTrials++;\n            const r=await simulate(skill.perturb(c.shot,c.skill,()=>values[i++%3]),c.nominatedColour);\n            const rows=sampled.get(c.id)||[];sampled.set(c.id,rows);\n            if(r?.status!=='complete'||!r.adjudication||!r.nextBalls){rows.incomplete=(rows.incomplete||0)+1;continue;}\n            counts.riskCompleted++;\n            const e=evaluate(c,r,false);rows.push({result:r,evaluated:e,value:e.score,features:e.features,evidence:{sampleIndex:n,powerUniformCoordinate:values[1],...evidence(r,e),\n              delivery:{firstContactMade:r.firstHits?.includes(c.targetIndex)??false,targetPotted:!!r.potted?.some(i=>i===c.targetIndex||i===c.potTargetIndex)},planCompliance:e.assessment?.features}});\n            if(values[1]<.5&&(!r.firstHits?.includes(c.targetIndex)||c.kind==='attack'&&!r.potted?.some(i=>i===c.targetIndex||i===c.potTargetIndex)))c.executionConcern={source:'sampled-low-power-failure'};\n            updateRisk(c);\n          }\n        }\n      }\n      async function continuations(finalists,commonIndices) {\n        if(!continuation||typeof trial.simulateFrom!=='function'||!branchCap)return;\n        // Preserve the old total ceiling (four finalists times branchCap), shared by the entire verified pool.\n        const commonSamples=commonIndices.length,continuationSession=continuation.createSession?.({policySession})||continuation;\n        let remaining=4*branchCap;\n        const branchCache=new Map();\n        const trialBranch=async(parent,seed)=>{let hits=branchCache.get(parent);if(!hits){hits=new Map();branchCache.set(parent,hits);}const k=key(seed);if(hits.has(k))return hits.get(k);if(remaining<=0)return null;counts.branchTrials++;remaining--;const r=await simulate(seed.shot,seed.nominatedColour,parent);if(r?.status==='complete')counts.branchCompleted++;hits.set(k,r);return r;};\n        const assessed=finalists.slice().sort((a,b)=>b.score-a.score).slice(0,4);\n        for(const c of finalists)if(!assessed.includes(c)){\n          c.horizon='unknown';c.evidence.continuation={score:null,coverage:'unknown',depth:0,samples:0};\n        }\n        const roots=assessed.reduce((n,c)=>n+(commonSamples||1),0);\n        counts.branchRootsPlanned+=roots;\n        const capPerRoot=Math.min(branchCap,Math.floor(remaining/Math.max(1,roots)));\n        for(const c of assessed) {\n          c.shallowScore=c.score;\n          const rows=sampled.get(c.id),branches=commonSamples?rows.filter(row=>commonIndices.includes(row.evidence.sampleIndex)):[{result:outcomes.get(c.id),evaluated:evaluations.get(c.id),value:c.score,evidence:c.evidence.nominal}];\n          for(let i=0;i<branches.length&&remaining>0&&available();i++) {\n            const row=branches[i];\n            counts.branchRootsTried++;\n            const planned=await continuationSession.evaluate({state,candidate:c,result:row.result,policySession,preparedEvaluation:row.evaluated,maxTrials:Math.min(capPerRoot,remaining),canContinue:()=>available(),\n              simulateFrom:trialBranch});\n            if(planned.summary.coverage==='covered')counts.branchRootsCompleted++;\n            Object.assign(row.evidence,{branchDelta:planned.scoreDelta,scoreAfterBranches:row.value+planned.scoreDelta,continuation:planned.summary});\n            if(i===0)c.plan={...planned.summary,source:commonSamples?'execution-sample':'nominal',sampleIndex:commonSamples?row.evidence.sampleIndex:null};\n          }\n          const depth=branches[0]?.evidence.continuation.depth;\n          const covered=branches.every(row=>row.evidence.continuation.coverage==='covered'&&row.evidence.continuation.depth===depth);\n          c.horizon=covered?'covered':'unknown';\n          if(covered){\n            c.continuationScore=aggregate(branches.map(row=>row.evidence.scoreAfterBranches)).score;\n          }\n          c.evidence.continuation={score:c.continuationScore??null,coverage:covered?'complete':branches.some(row=>row.evidence.continuation.trials>0)?'partial':'unknown',depth,samples:branches.length};\n          c.evidence.comparison={...c.evidence.comparison,horizon:c.horizon};\n        }\n        // With one child per error endpoint, selectively extend two leading independent routes.\n        // Reuse their first layer and deepen every sample, including misses; no best-sample cherry-picking.\n        if(capPerRoot===1&&remaining>0){\n          const ordered=finalists.filter(c=>c.horizon==='covered').sort((a,b)=>b.continuationScore-a.continuationScore),seen=new Set();let probed=0;\n          for(const c of ordered){\n            if(probed>=2||remaining<(commonSamples||1)||!available())break;\n            if(c.horizon!=='covered'||seen.has(routeKey(c)))continue;seen.add(routeKey(c));probed++;\n            const rows=sampled.get(c.id),branches=commonSamples?rows.filter(row=>commonIndices.includes(row.evidence.sampleIndex)):[{result:outcomes.get(c.id),evaluated:evaluations.get(c.id),value:c.score,evidence:c.evidence.nominal}];\n            const probes=[];counts.branchRootsPlanned+=branches.length;\n            for(const row of branches){counts.branchRootsTried++;const p=await continuationSession.evaluate({state,candidate:c,result:row.result,policySession,preparedEvaluation:row.evaluated,maxTrials:2,depth:2,breadth:1,canContinue:()=>available(),simulateFrom:trialBranch});\n              if(p.summary.coverage==='covered')counts.branchRootsCompleted++;\n              probes.push({...p,score:row.value+p.scoreDelta});}\n            c.evidence.secondLayer=probes.map(p=>({score:p.score,summary:p.summary}));\n            c.evidence.secondLayerComparison={basis:'diagnostic-only',reason:'second layer is not shared by the comparison pool'};\n          }\n        }\n      }\n      async function softControls(reserveMs) {\n        for(const seed of geometry.softContacts?.(state)||[]) {\n          let low=0,high=.28,reached=false;\n          // Native contact, not a distance-to-power guess, brackets the least force that reaches this ball.\n          for(let i=0;i<3&&available(reserveMs)&&counts.tried<maxCandidates;i++) {\n            const candidate={...seed,shot:{...seed.shot,power:(low+high)/2}};\n            await explore([candidate],1,reserveMs);\n            const r=cache.get(key(candidate));\n            if(r?.firstHits?.includes(seed.targetIndex)){high=candidate.shot.power;reached=true;}\n            else low=candidate.shot.power;\n          }\n          if(reached&&skill&&available(reserveMs)&&counts.tried<maxCandidates){\n            const power=bufferedPower(seed,high),candidate={...seed,shot:{...seed.shot,power},\n              executionRepair:{source:'native-contact-bracket',failedPower:low,reachedPower:high,\n                lowErrorPower:power-powerWindow({...seed,shot:{...seed.shot,power}})}};\n            await explore([candidate],1,reserveMs);\n          }\n        }\n      }\n      async function boundaryProbe(c,reserveMs) {\n        const window=powerWindow(c);if(!window||!available(reserveMs)||counts.tried>=maxCandidates)return;\n        const candidate={...c,shot:{...c.shot,power:Math.max(0,c.shot.power-window)}},k=key(candidate);\n        let r=cache.get(k);\n        if(r)counts.reused++;\n        else {counts.tried++;counts.generated++;counts.boundaryTrials++;r=await simulate(candidate.shot,c.nominatedColour);if(r?.status==='complete')cache.set(k,r);}\n        const settled=r?.status==='complete'&&r.adjudication&&r.nextBalls;\n        if(settled)counts.completed++;else counts.incomplete++;\n        const goal=settled&&!r.adjudication.foulCode&&(c.kind==='attack'?r.potted?.some(i=>i===c.targetIndex||i===c.potTargetIndex):r.firstHits?.includes(c.targetIndex));\n        c.evidence.robustness={basis:'isolated-power-support-boundary',status:settled?'complete':'incomplete',\n          testedPower:candidate.shot.power,goalVerified:!!goal,score:r?.adjudication?.score,foulCode:r?.adjudication?.foulCode,\n          firstHits:r?.firstHits,potted:r?.potted,interpretation:'boundary diagnostic, excluded from execution mean'};\n        if(settled&&!goal&&c.evidence.nominal.delivery[c.kind==='attack'?'targetPotted':'firstContactMade'])\n          c.executionBoundary={source:'native-power-boundary',failedPower:candidate.shot.power,reachedPower:c.shot.power,\n            repairPower:bufferedPower(c,c.shot.power)};\n      }\n      try {\n        const useFixedReserve=budgetMs>=4000&&(skill&&samples>0||continuation);\n        const finalReserveMs=useFixedReserve?Math.min(9000,budgetMs*.20):0;\n        const coverageReserveMs=useFixedReserve?Math.min(15000,budgetMs*.32):0;\n        const fallbackReserveMs=useFixedReserve?Math.min(24000,budgetMs*.46):0;\n        const reserve=(phase='default')=>{\n          const dynamic=Math.min(12000,Math.max(0,deadline-schedule.now())*.3);\n          if(!useFixedReserve)return dynamic;\n          if(phase==='primary')return Math.max(fallbackReserveMs,dynamic);\n          if(phase==='fallback')return Math.max(coverageReserveMs,dynamic*.8);\n          return finalReserveMs;\n        };\n        const baseSeeds=geometry.generate(state);\n        const intentSeeds=intent=>{\n          const developed=intent.task==='develop'&&development?development.generate(state,geometry):[];\n          const directed=brain.directed(state,developed.length?developed:baseSeeds,intent,geometry,brief);\n          return directed.concat(developed,baseSeeds.filter(c=>c.targetIndex===intent.targetId));\n        };\n        // Cover real opportunities before spending on a visit plan's refinements.\n        await stage('coverage',()=>explore(baseSeeds,Math.min(36,maxCandidates),reserve('primary')));\n        if(!accepted.length&&geometry.escapeSeeds&&available()&&counts.tried<maxCandidates){\n          // Try real cushion angles and narrow exits before investing in\n          // position or break-building. Corrections use pre-contact error.\n          const lines=geometry.escapeSeeds(state);\n          counts.recovery+=lines.length;\n          await stage('escape-lines',()=>explore(lines.slice(0,8),8,0,true));\n          if(!accepted.length&&available())await stage('escape-correction',()=>explore(corrections(),10,0,true));\n          if(!accepted.length&&available())await stage('escape-variants',()=>explore(lines.slice(8),20,0,true));\n          if(!accepted.length&&available())await stage('escape-fine',()=>explore(corrections(),10,0,true));\n        }\n        const pace=geometry.returnPace?.(state,accepted)||[];\n        if(plan&&available(reserve('fallback'))){\n          const intents=[plan.primaryIntent,plan.fallbackIntent];\n          for(const c of shortlist(3))if(c.intent&&!intents.some(i=>i.task===c.intent.task&&i.targetId===c.intent.targetId))intents.push(c.intent);\n          const groups=intents.map(intent=>intentSeeds(intent).map(c=>({...c,intent:{...intent,targetId:c.targetIndex}})));\n          const directed=[];\n          for(let i=0;i<Math.max(0,...groups.map(g=>g.length));i++)for(const group of groups)if(group[i])directed.push(group[i]);\n          directed.splice(4,0,...pace);\n          await stage('position-options',()=>explore(directed,18,reserve('fallback')));\n        }else if(pace.length&&available(reserve('fallback')))\n          await stage('return-pace',()=>explore(pace,2,reserve('fallback')));\n        // Validate early proposals before refinement; their evidence stays eligible.\n        await stage('route-evidence',()=>risk(shortlist(4),reserve('coverage')));\n        if(development&&available(reserve()))await stage('development',async()=>{const seeds=development.generate(state,geometry);counts.development=seeds.length;await explore(geometry.diverse?geometry.diverse(seeds):seeds,8,reserve());});\n        if(geometry.softContacts&&available(reserve()))await stage('soft-control',()=>softControls(reserve()));\n        if(!accepted.length&&geometry.generateRecovery&&available(reserve()))await stage('recovery',async()=>{const seeds=geometry.generateRecovery(state);counts.recovery+=seeds.length;await explore(seeds,18,reserve());});\n        if(!accepted.length&&geometry.generateRecovery&&available())await stage('multi-cushion-recovery',async()=>{const seeds=geometry.generateRecovery(state,{multiCushion:true});counts.recovery+=seeds.length;await explore(seeds,maxCandidates-counts.tried,0,true);});\n        if(geometry.refine&&available(reserve('coverage')))await stage('refinement',async()=>{\n          const parents=[],routes=new Set();\n          for(const c of accepted.filter(c=>failuresFor(c).length).concat(shortlist(3))){\n            if(parents.length===3)break;if(routes.has(routeKey(c)))continue;parents.push(c);routes.add(routeKey(c));\n          }\n          for(const c of parents){\n            const failures=failuresFor(c),count=failures.reduce((sum,f)=>sum+Math.max(1,f.count||1),0);\n            if(count)c.evidence.restoredFailures={count,source:'same-layout-delivery',matching:'target, nomination, pocket and stroke'};\n            if(c.evidence.nominal.delivery[c.kind==='attack'?'targetPotted':'firstContactMade']&&\n              (c.kind==='attack'||c.softContact||count||c.executionConcern)&&!c.executionRepair)await boundaryProbe(c,reserve('coverage'));\n            const shortfall=Math.max(0,...failures.map(f=>f.shot.power-(f.actualShot?.power??f.shot.power)));\n            if(count>=2&&shortfall>0&&c.evidence.nominal.delivery[c.kind==='attack'?'targetPotted':'firstContactMade'])\n              c.executionBoundary={...c.executionBoundary,source:c.executionBoundary?.source||'repeated-delivery-failure',\n                reachedPower:c.shot.power,repairPower:bufferedPower(c,c.shot.power,shortfall),failureCount:count};\n          }\n          const groups=parents.map(c=>geometry.refine(state,{...c,contacts:outcomes.get(c.id)?.contacts})),seeds=[];\n          // Spend the existing twelve refinements across routes before second variants.\n          for(let i=0;i<Math.max(0,...groups.map(g=>g.length));i++)for(const group of groups)if(group[i])seeds.push(group[i]);\n          counts.refined=seeds.length;await explore(seeds,12,reserve('coverage'));});\n        const riskReserve=continuation?Math.min(5000,Math.max(0,deadline-schedule.now())*.2):0;\n        let contenders=accepted.filter(c=>(sampled.get(c.id)?.length||0)>=samples&&samples>0).sort((a,b)=>b.score-a.score);\n        // A new independent route or repaired stroke may challenge the tested pool.\n        const fresh=shortlist(2,true).filter(c=>!contenders.length||c.nominalScore>=contenders[0].score||c.executionRepair?.goalVerified||\n          c.features.protectedReturn&&contenders[0].risk.potRate===0&&!contenders[0].risk.safeMissRate);\n        if(fresh.length)await stage('risk',()=>risk(fresh,riskReserve));\n        contenders=accepted.filter(c=>(sampled.get(c.id)?.length||0)>=samples&&samples>0).sort((a,b)=>b.score-a.score);\n        let comparedPair=[];\n        if(contenders.length>1&&available(riskReserve)){\n          const pair=contenders.slice(0,2),gap=pair[0].score-pair[1].score;\n          const spread=Math.max(...pair.map(c=>{const v=sampled.get(c.id).map(r=>r.value);return Math.max(...v)-Math.min(...v);}));\n          if(gap<=Math.max(1,spread)||pair.some(c=>c.executionConcern||c.development)){\n            const extra=2*Math.floor((riskCap-counts.riskTrials)/4),target=Math.min(6,samples+extra);\n            if(target>samples){comparedPair=pair;await stage('decision-evidence',()=>risk(pair,riskReserve,target));}\n          }\n        }\n        // A timed-out third line must not erase another stroke's measured\n        // foul by shrinking the shared comparison to its favourable half.\n        const tested=accepted.filter(c=>(sampled.get(c.id)?.length||0)>0);\n        const paired=tested.filter(c=>sampled.get(c.id).filter(r=>r.evidence.sampleIndex<samples).length===samples);\n        const verified=paired.length?paired:tested;\n        const comparable=verified.length?verified:shortlist(4);\n        const commonIndices=verified.length?sampled.get(verified[0].id).map(row=>row.evidence.sampleIndex).filter(i=>i<samples&&verified.every(c=>sampled.get(c.id).some(row=>row.evidence.sampleIndex===i))):[];\n        for(const c of comparable) {\n          if(commonIndices.length)updateRisk(c,commonIndices);else {c.score=c.nominalScore;c.evidence.aggregation={source:'common-nominal',finalScore:c.score};}\n          c.evidence.comparison={basis:commonIndices.length?'common-shallow':'common-nominal',sampleIndices:commonIndices,shallowScore:c.score};\n          const n=sampled.get(c.id)?.length||0;\n          c.risk={...c.risk,samples:commonIndices.length,availableSamples:n,comparedSamples:commonIndices.length,coverage:!samples||!skill?'disabled':n>=samples?'complete':n?'partial':'unassessed'};\n        }\n        await stage('continuations',()=>continuations(comparable,commonIndices));\n        for(const c of comparable)if(!c.evidence.aggregation)c.evidence.aggregation={source:'nominal',finalScore:c.score};\n        schedule.checkWatchdogs();\n        let status=job.reason||(schedule.now()>=deadline?'budget-exhausted':counts.tried>=maxCandidates?'candidate-limit':'complete');\n        if(!current())status='stale';\n        if(!comparable.length&&missedLines.size&&!['stale','cancelled','wall-limit'].includes(status)){\n          comparable.push(bestAttempt());\n          Object.assign(searchIntent,{fallbackTriggered:true,used:'escape',reason:'no-clean-contact',attempts:missedLines.size});\n        }\n        if(!comparable.length&&!['stale','cancelled','wall-limit'].includes(status))status='no-candidates';\n        const sorted=durations.slice().sort((a,b)=>a-b),quantile=q=>sorted.length?Math.round(sorted[Math.min(sorted.length-1,Math.floor((sorted.length-1)*q))]):null;\n        counts.trialMs={count:sorted.length,median:quantile(.5),p90:quantile(.9)};\n        const ranking=(a,b)=>Number(!!a.features?.mathematicallyDead)-Number(!!b.features?.mathematicallyDead)||b.score-a.score;\n        comparable.sort(ranking);\n        // Incomplete horizons are barriers, not zero-valued rivals. Reorder only adjacent\n        // fully covered peers at the same depth, preserving the common shallow order elsewhere.\n        for(let i=0;i<comparable.length;){\n          if(comparable[i].horizon!=='covered'){i++;continue;}\n          const depth=comparable[i].evidence.continuation.depth;let j=i+1;\n          while(j<comparable.length&&comparable[j].horizon==='covered'&&comparable[j].evidence.continuation.depth===depth&&\n            !!comparable[j].features?.mathematicallyDead===!!comparable[i].features?.mathematicallyDead)j++;\n          if(j-i>1){const peers=comparable.slice(i,j).sort((a,b)=>b.continuationScore-a.continuationScore);\n            for(const c of peers)c.evidence.comparison.basis='common-bounded-horizon';comparable.splice(i,j-i,...peers);}\n          i=j;\n        }\n        if(comparedPair.length===2&&comparedPair.every(c=>comparable.slice(0,2).includes(c))){\n          const indices=sampled.get(comparedPair[0].id).map(r=>r.evidence.sampleIndex).filter(i=>sampled.get(comparedPair[1].id).some(r=>r.evidence.sampleIndex===i));\n          // Do not replace a completed continuation comparison with a shallower one.\n          if(indices.length>commonIndices.length&&!comparedPair.every(c=>c.horizon==='covered')){\n            for(const c of comparedPair){const value=aggregate(sampled.get(c.id).filter(r=>indices.includes(r.evidence.sampleIndex)).map(r=>r.value));\n              c.evidence.pairedExecution={...value,sampleIndices:indices,peerId:comparedPair.find(p=>p!==c).id};}\n            const peers=comparedPair.slice().sort((a,b)=>Number(!!a.features?.mathematicallyDead)-Number(!!b.features?.mathematicallyDead)||b.evidence.pairedExecution.score-a.evidence.pairedExecution.score);\n            comparable.splice(0,2,...peers);for(const c of peers)c.evidence.comparison.basis='common-paired-execution';\n          }\n        }\n        const chosen=comparable[0],categoryBest={};\n        // Next-visit plans do not affect this shot's score, coverage or ranking.\n        // Build them only for the returned candidates, after comparison is complete.\n        const finalists=comparable.slice(0,maxResults);\n        if(brain)for(const c of finalists)if(c.intent)\n          c.expectedNext=brain.assess(state,c,outcomes.get(c.id),c.intent,geometry,brief,{expectedNext:true}).expectedNext;\n        searchIntent.selected=chosen?.intentSource||null;\n        searchIntent.achieved=!!chosen&&intentWorks(chosen);\n        for(const c of accepted.slice().sort((a,b)=>b.score-a.score))if(!categoryBest[c.effect])categoryBest[c.effect]={\n          id:c.id,effect:c.effect,targetIndex:c.targetIndex,score:c.score,selected:comparable.includes(c),\n          cue:c.outcome.cue,points:c.outcome.score,intentMet:c.intentMet,opponentChance:c.features.opponentChance,\n          nextRouteAvailable:c.features.nextRouteAvailable,snookered:c.features.opponentSnookered};\n        const activePlan=plan&&{...plan,actor:rules.playerIndex,round:rules.nRounds,objective:context?.objective,\n          expectedNext:chosen?.expectedNext,lastWasDevelopment:chosen?.effect==='development'||chosen?.intent?.task==='develop',\n          coverageInsufficient:!chosen||(!intentWorks(chosen)&&!(chosen.outcome?.score>0&&chosen.outcome?.continueBreak&&chosen.expectedNext?.intent)),\n          selectedIntent:chosen?.intent};\n        const elapsedMs=performance.now()-started,metrics=schedule.stats(),waitMs=metrics.waitMs-initialScheduling.waitMs;\n        const failed=['stale','cancelled','wall-limit'].includes(status);\n        const limitKind=status==='wall-limit'?'wall':job.reason==='budget-exhausted'||status==='budget-exhausted'?'compute':status==='candidate-limit'?'candidate':null;\n        const completion=failed?'failed':status!=='complete'||counts.incomplete||counts.riskCompleted<counts.riskPlanned||counts.branchRootsCompleted<counts.branchRootsPlanned?'partial':'complete';\n        lastResult={status,completion,limitKind,stopReason:job.stopReason||null,budgetMs,elapsedMs,scheduling:{enabled:metrics.enabled,yields:metrics.yields-initialScheduling.yields,waitMs,budgetElapsedMs:schedule.now()-workStarted,stallLimitMs},counts,stages,tactical:policy?.analyze(state),selected:failed?null:chosen,\n          plannedLimits:{candidates:maxCandidates,riskSamplesPerCandidate:samples,riskTrials:riskCap,branchTrials:4*branchCap},\n          activePlan,searchIntent,categoryBest,planCompliance:chosen?.evidence.nominal.planCompliance,\n          position:{evolution:before.serial?.evolution,round:rules.nRounds,playerIndex:rules.playerIndex},\n          riskCoverage:comparable.map(c=>({id:c.id,samples:c.risk.samples,coverage:c.risk.coverage})),\n          candidates:failed?[]:finalists};\n        lastResult.shortlist=lastResult.candidates.map(c=>({id:c.id,kind:c.kind,targetIndex:c.targetIndex,pocketIndex:c.pocketIndex,score:c.score,samples:c.risk?.samples||0,plan:c.plan?.status}));\n        // Opt-in complete local evidence. Never expose hidden ranking to the model player.\n        if(typeof options.onAudit==='function')options.onAudit(structuredClone({\n          selected:lastResult.selected||null,ranking:comparable,accepted,\n          outcomes:[...outcomes].map(([id,result])=>({id,result})),status,completion,limitKind,stopReason:lastResult.stopReason,counts,stages\n        }));\n        return lastResult;\n      }finally{clearDeadline();clearWatchdog();if(!options.schedulerSession)schedule.close();active=null;}\n    }\n    return {run,preparePlan,cancel:()=>stop('cancelled'),getStatus:()=>({busy:!!active,phase:active?.phase,lastResult:lastResult&&{status:lastResult.status,elapsedMs:lastResult.elapsedMs,count:lastResult.candidates.length,counts:lastResult.counts}})};\n  }\n  return {create};\n})();\n\nconst PCOLLocalAI = (() => {\n  const failure=(code,message,details={})=>Object.assign(new Error(message),{code},details);\n  const ballNames=['白球','红球','黄球','绿球','棕球','蓝球','粉球','黑球'];\n  const describeBall=b=>b&&({id:b.i,name:ballNames[b.n],points:b.n});\n  const round=value=>{\n    if(typeof value==='number')return Number.isFinite(value)?Math.round(value*1000)/1000:null;\n    if(Array.isArray(value))return value.map(round);\n    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,round(v)]));\n    return value;\n  };\n  function create({getSearch,getTrial,getContext,onEvent,onChange=()=>{},scheduler}) {\n    const scheduling=scheduler||(typeof PCOLComputeScheduler!=='undefined'?PCOLComputeScheduler:require('./compute-scheduler')).create();\n    let activePlan=null,active=null,state={busy:false,phase:'idle',lastDecision:null};\n    let delivery=null,failurePosition=null,failures=[];\n    // A restored table changes the round and scores, but retains its geometry and legal targets.\n    const positionKey=snapshot=>JSON.stringify([snapshot.sceneId||null,\n      ...['ballOn','playerIndex','inHand','nominatedColour','freeBallNominee','freeBallAvailable','freeBallDeclined','respottedBlack'].map(k=>snapshot.rules?.[k]??null),\n      (snapshot.balls||[]).filter(b=>b.active!==false).slice().sort((a,b)=>a.i-b.i).map(b=>[b.i,b.n,b.x,b.y,b.z,b.r])]);\n    const failureEvidence=snapshot=>failurePosition===positionKey(snapshot)?structuredClone(failures):[];\n    function rememberDelivery(snapshot,candidate,actualShot) {\n      const position=positionKey(snapshot);\n      if(position!==failurePosition){failures=[];failurePosition=position;}\n      delivery=structuredClone({shot:candidate.shot,kind:candidate.kind,targetIndex:candidate.targetIndex,\n        pocketIndex:candidate.pocketIndex,nominatedColour:candidate.nominatedColour,actualShot});\n    }\n    function recordOutcome(result) {\n      const played=delivery;delivery=null;if(!played)return;\n      if(!result.foulCode&&(result.score>0||played.kind!=='attack')){failures=[];return;}\n      const evidence={...played,result:{score:result.score,foulCode:result.foulCode,firstHits:result.firstHits||[]},count:1};\n      failures.push(evidence);if(failures.length>8)failures.shift();\n      emit?.('execution.feedback',{...evidence,retained:failures.length});\n    }\n    const emit=onEvent?(kind,data)=>{try{onEvent(kind,round(data));}catch(_){}}:null;\n    const update=patch=>{state={...state,...patch};try{onChange({...state});}catch(_){}};\n    const fingerprint=()=>JSON.stringify(getTrial().snapshot());\n    const compact=list=>[...list].sort((a,b)=>String(a.id).localeCompare(String(b.id))).slice(0,12).map(c=>round({id:c.id,kind:c.kind,label:c.label,targetIndex:c.targetIndex,\n      target:describeBall(getContext().balls?.find(b=>b.i===c.targetIndex)),score:c.score,features:c.features,risk:c.risk,plan:c.plan,evidence:c.evidence,outcome:c.outcome,action:c.action}));\n    const score=c=>Number.isFinite(c.score)?c.score:0;\n    function guard(job,before) {\n      if(job.cancelled)throw failure('cancelled','AI decision cancelled');\n      job.schedule?.checkWatchdogs();\n      const activeWait=(job.schedule?.stats().waitMs||0)-(job.waitStarted||0);\n      if(job.limitKind==='wall'||Date.now()>=job.wallDeadline)throw failure('wall-limit','AI decision wall-time safety limit exceeded',{limitKind:'wall',stopReason:job.stopReason||'hard-wall'});\n      if(job.timedOut||Date.now()-activeWait>=job.deadline)throw failure('timeout','AI decision deadline exceeded');\n      if(fingerprint()!==before)throw failure('stale','Position changed; AI decision is stale');\n    }\n    function cancellable(promise,signal) {\n      return new Promise((resolve,reject)=>{\n        const abort=()=>reject(failure('cancelled','AI decision cancelled'));\n        if(signal.aborted)return abort();signal.addEventListener('abort',abort,{once:true});\n        Promise.resolve(promise).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));\n      });\n    }\n    async function decide(options={}) {\n      if(active)throw failure('busy','An AI decision is already running');\n      const started=Date.now(),schedule=scheduling.start({cooperativeYield:options.cooperativeYield});\n      const job={controller:new AbortController(),search:getSearch(),schedule,deadline:started+90000,wallDeadline:started+600000,cancelled:false};\n      active=job;update({busy:true,phase:'search',lastDecision:null,error:null,errorClassification:null});\n      const timeout=(limitKind,stopReason=null)=>{if(job.timedOut)return;job.timedOut=true;job.limitKind=limitKind;job.stopReason=stopReason;job.controller.abort();job.search.cancel();schedule.cancel();};\n      const clearDeadline=schedule.setDeadline(schedule.now()+90000,()=>timeout('compute'));\n      const clearWatchdog=schedule.setWatchdog(60000,()=>timeout('wall','no-progress')),wallTimer=setTimeout(()=>timeout('wall','hard-wall'),600000);\n      let search;\n      try {\n        const before=fingerprint(),context=round(getContext());\n        const {plan:unusedPlan,...localOptions}=options;\n        const preparation=job.search.preparePlan\n          ?await cancellable(job.search.preparePlan(activePlan,{lastOutcome:context.lastOutcome}),job.controller.signal)\n          :{brief:{},needsReplan:true,reason:'missing-preparation'};\n        guard(job,before);\n        emit?.('plan.check',{needsReplan:preparation.needsReplan,reason:preparation.reason,planCompliance:preparation.planCompliance,previousPlan:activePlan});\n        const defaultPlan=preparation.brief?.defaultPlan||(preparation.brief?.defaultPrimary&&preparation.brief?.defaultFallback?{primaryIntent:preparation.brief.defaultPrimary,fallbackIntent:preparation.brief.defaultFallback}:null);\n        const continued=preparation.needsReplan===false;\n        const plan=continued?(preparation.continuedPlan||activePlan||defaultPlan):defaultPlan;\n        const source=continued?'continued-plan':'local-plan',reason=preparation.reason||'';\n        const planningElapsedMs=Date.now()-started;\n        const feedback=failureEvidence(getTrial().snapshot());\n        search=await cancellable(job.search.run({...localOptions,schedulerSession:schedule,fastPlan:continued,preparedRoot:preparation.preparedRoot,failureEvidence:feedback,\n          budgetMs:Math.max(1,Math.min(Number(options.budgetMs)||65000,65000,job.deadline-Date.now()+schedule.stats().waitMs-500)),plan}),job.controller.signal);\n        const shortlist=compact(search.candidates||[]);\n        emit?.('search.complete',{status:search.status,completion:search.completion,limitKind:search.limitKind,stopReason:search.stopReason,plannedLimits:search.plannedLimits,elapsedMs:search.elapsedMs,totalElapsedMs:Date.now()-started,budgetMs:search.budgetMs,scheduling:search.scheduling,counts:search.counts,stages:search.stages||search.counts,position:search.position,activePlan:search.activePlan,searchIntent:search.searchIntent,planCompliance:search.planCompliance,categoryBest:search.categoryBest,candidates:shortlist});\n        guard(job,before);\n        if(['stale','cancelled','needs-ruling','wall-limit'].includes(search.status))throw failure(search.status,'AI search '+search.status,{limitKind:search.limitKind||null,stopReason:search.stopReason||null});\n        if(!search.candidates?.length)throw failure('no-candidates','No legal AI candidates available');\n        const candidate=search.selected||search.candidates[0];\n        activePlan=search.activePlan||(plan?{...plan,actor:context.playerIndex,round:search.position?.round??context.nRounds,\n          objective:search.tactical?.objective,expectedNext:candidate.expectedNext||null,lastWasDevelopment:candidate.intent?.task==='develop',\n          coverageInsufficient:search.planCompliance?.coverageInsufficient===true}:null);\n        const result={candidate,reason,source,shortlist,activePlan,\n          search:{status:search.status,completion:search.completion,limitKind:search.limitKind,stopReason:search.stopReason,plannedLimits:search.plannedLimits,elapsedMs:search.elapsedMs,scheduling:search.scheduling,counts:search.counts,stages:search.stages,searchIntent:search.searchIntent,planCompliance:search.planCompliance,categoryBest:search.categoryBest}};\n        emit?.('selection.complete',{kind:'shot',id:candidate.id,source,reason,score:candidate.score,\n          elapsedMs:planningElapsedMs,totalElapsedMs:Date.now()-started});\n        update({phase:'ready',lastDecision:{candidateId:result.candidate.id,source:result.source,reason:result.reason}});return result;\n      }catch(error){\n        if(job.timedOut&&!job.cancelled)error=failure(job.limitKind==='wall'?'wall-limit':'timeout',job.limitKind==='wall'?'AI decision wall-time safety limit exceeded':'AI decision deadline exceeded',{limitKind:job.limitKind,stopReason:job.stopReason});\n        if(!search)emit?.('search.complete',{status:error.code||'error',completion:'failed',limitKind:error.limitKind||job.limitKind||null,stopReason:error.stopReason||job.stopReason||null,elapsedMs:Date.now()-started,scheduling:{...schedule.stats(),stallLimitMs:60000,wallLimitMs:600000},candidates:[],error:error.message});\n        update({phase:error.code==='cancelled'?'idle':'error',error:error.message,errorClassification:error.code||'search-failure'});\n        emit?.('decision.failure',{classification:error.code||'search-failure',limitKind:error.limitKind||job.limitKind||search?.limitKind||null,stopReason:error.stopReason||job.stopReason||search?.stopReason||null,error:error.message});throw error;\n      }finally{clearDeadline();clearWatchdog();clearTimeout(wallTimer);schedule.close();active=null;update({busy:false});}\n    }\n    async function chooseTurn({kind,choices,timeoutMs=90000,wallTimeoutMs=600000,schedulerSession}) {\n      if(active)throw failure('busy','An AI decision is already running');\n      if(!Array.isArray(choices)||!choices.length)throw failure('no-candidates','No legal turn choices available');\n      const started=Date.now(),job={controller:new AbortController(),schedule:schedulerSession,waitStarted:schedulerSession?.stats().waitMs||0,\n        deadline:started+Math.max(1,Math.min(90000,Number(timeoutMs)||90000)),wallDeadline:started+Math.max(1,Math.min(600000,Number(wallTimeoutMs)||600000)),cancelled:false};\n      activePlan=null;active=job;update({busy:true,phase:'selection',error:null,errorClassification:null,lastDecision:null});\n      try {\n        const before=fingerprint();\n        const choice=[...choices].sort((a,b)=>score(b)-score(a))[0];\n        await Promise.resolve();\n        guard(job,before);\n        const source='local',reason='Local search selected the highest-scoring legal option.';\n        emit?.('selection.complete',{kind,id:choice.id,source,reason,score:choice.score,localBestId:choice.id,\n          changedLocalChoice:false,elapsedMs:Date.now()-started,candidateIds:choices.map(c=>c.id)});\n        update({phase:'ready',lastDecision:{choiceId:choice.id,source,reason}});\n        return {choice,reason,source};\n      }catch(error){\n        update({phase:error.code==='cancelled'?'idle':'error',error:error.message,errorClassification:error.code||'turn-failure'});\n        emit?.('decision.failure',{kind,classification:error.code||'turn-failure',limitKind:error.limitKind||null,stopReason:error.stopReason||null,error:error.message});throw error;\n      }finally{active=null;update({busy:false});}\n    }\n    return {decide,chooseTurn,rememberDelivery,recordOutcome,failureEvidence,\n      resetExperience:()=>{delivery=null;failurePosition=null;failures=[];},\n      clearPlan:()=>{activePlan=null;},getPlan:()=>activePlan&&JSON.parse(JSON.stringify(activePlan)),setPlan:plan=>{activePlan=plan&&JSON.parse(JSON.stringify(plan));},cancel:()=>{\n      if(!active)return;active.cancelled=true;active.controller.abort();active.search?.cancel();active.schedule?.cancel();\n    },getStatus:()=>({...state,lastDecision:state.lastDecision&&{...state.lastDecision}})};\n  }\n  return {create};\n})();\n\n/* One persistent owner for local search, native compilation and detached physics.\n * Live controllers and rule commits never enter this worker. */\nfunction PCOLDecisionWorker() {\n  const scheduler=PCOLComputeScheduler.create(),engine=PCOLTrialWorker({listen:false,scheduler});\n  let compiler,client,session,payload,activeId=null,turnManager=null,pendingSearch=null,messageTiming=false;\n  const send=(type,data)=>{\n    const message={type,id:activeId,...data};\n    if(messageTiming)message.sentAt=performance.timeOrigin+performance.now();\n    self.postMessage(message);\n  };\n  scheduler.onProgress(progress=>{if(activeId!==null)send('progress',messageTiming?{progress}:{});});\n  class TrialSession {\n    constructor(snapshot,cooperativeYield){this.root=snapshot;this.key=JSON.stringify(snapshot);this.results=new WeakSet();this.cancelled=false;this.busy=false;this.cooperativeYield=cooperativeYield;}\n    snapshot(){return structuredClone(this.root);}\n    fingerprint(){return this.key;}\n    getStatus(){return {busy:this.busy};}\n    cancel(){this.cancelled=true;engine.cancel();}\n    dispose(){this.cancel();this.root=null;this.key=null;this.results=new WeakSet();}\n    compile(shot,balls=this.root.balls){return compiler.compile(shot,balls);}\n    async run(before,shot,options={},balls=before.balls){\n      if(this.cancelled)throw Object.assign(new Error('AI decision cancelled'),{code:'cancelled'});\n      if(this.busy)throw Object.assign(new Error('A trial is already running'),{code:'busy'});\n      this.busy=true;\n      try {\n        const compiled=Array.isArray(shot)||ArrayBuffer.isView(shot)\n          ?{stroke:Array.from(new Float32Array(shot))}:this.compile(shot,balls);\n        const result={...await engine.simulateAsync({snapshot:before,stroke:compiled.stroke,options:{cooperativeYield:this.cooperativeYield,...options}},{isCancelled:()=>this.cancelled}),compiled,snapshot:this.root,stale:false};\n        this.results.add(result);return result;\n      } finally {this.busy=false;}\n    }\n    async simulate(shot,options){return this.run(this.root,shot,options);}\n    async simulateFrom(parent,shot,options){\n      if(!this.results.has(parent)||!parent.nextSnapshot||!parent.nextBalls||parent.stale)\n        throw new Error('A settled legal trial continuation is required');\n      return this.run(parent.nextSnapshot,shot,options,parent.nextBalls);\n    }\n    async simulateScenario(scenario,shot,options={}){\n      const before=structuredClone(this.root),opts={...options};\n      if(scenario.serial!=null){before.serial=structuredClone(scenario.serial);for(const ball of before.balls)delete ball.transient;}\n      if(scenario.rules!=null)before.rules=structuredClone(scenario.rules);\n      const balls=structuredClone(scenario.balls||before.balls);\n      if(scenario.balls!=null)opts.scenarioBalls=balls;\n      if(scenario.cuePosition!=null){opts.cuePosition={...scenario.cuePosition};Object.assign(balls.find(b=>b.n===0),opts.cuePosition,{active:true});}\n      else delete opts.cuePosition;\n      return this.run(before,shot,opts,balls);\n    }\n  }\n  const getState=before=>{\n    const balls=before.balls.map(b=>({i:b.i,n:b.n,r:b.r,active:b.active,x:b.x,y:b.y,z:b.z}));\n    return {...payload.state,balls,rules:before.rules,scores:before.rules.scores,\n      touching:PCOLCore.touchingStatus({balls,...before.rules}),\n      remainingPoints:PCOLCore.remainingPoints(balls,before.rules.ballOn,{freeBall:!!before.rules.freeBallAvailable&&!before.rules.freeBallDeclined})};\n  };\n  const searchEngine=PCOLSearch.create({getTrial:()=>session,getState,geometry:PCOLSearchGeometry,\n    policy:PCOLTacticalPolicy,brain:PCOLTacticalBrain,skill:PCOLShotSkill,development:PCOLDevelopment,scheduler,\n    continuation:PCOLContinuation.create({geometry:PCOLSearchGeometry,policy:PCOLTacticalPolicy,core:PCOLCore,development:PCOLDevelopment,skill:PCOLShotSkill})});\n  const search={...searchEngine,run(...args){\n    const operation=searchEngine.run(...args);pendingSearch=operation;\n    return operation.finally(()=>{if(pendingSearch===operation)pendingSearch=null;});\n  }};\n  const forwardEvent=(kind,data)=>send('event',{kind,data});\n  const playerModel=(checkpoint,playerIndex,guideMode)=>PCOLOpponentModel.create({\n    checkpoint,playerIndex,guideMode,geometry:PCOLSearchGeometry,skill:PCOLShotSkill,policy:PCOLTacticalPolicy\n  });\n  async function runTurn(diagnostics){\n    let result,error;\n    turnManager=PCOLTurnManager.create({getState:()=>getState(session.root),getPending:()=>payload.pending,getTrial:()=>session,\n      options:PCOLTurnOptions.create({geometry:PCOLSearchGeometry,core:PCOLCore}),geometry:PCOLSearchGeometry,\n      policy:PCOLTacticalPolicy,skill:PCOLShotSkill,scheduler,choose:request=>client.chooseTurn(request),\n      onEvent:diagnostics?forwardEvent:undefined,onChange:state=>send('turn-state',{state}),\n      commit:(choice,kind,reason,source)=>{result={choice,kind,reason,source};},onError:e=>{error=e;}});\n    await turnManager.run();\n    if(error)throw error;\n    if(!result)throw Object.assign(new Error('AI turn cancelled'),{code:'cancelled'});\n    return result;\n  }\n  self.onmessage=async({data:message})=>{\n    const {type,id}=message;\n    if(type==='control'){\n      if(message.method==='setPacing'){scheduler.setPacing(message.args?.[0]||{});return;}\n      if(message.method==='cancel'){turnManager?.cancel();client?.cancel();session?.cancel();engine.cancel();return;}\n      // These commands arrive in order after real execution or a frame reset.\n      if(['clearPlan','resetExperience','recordOutcome','rememberDelivery'].includes(message.method))\n        client?.[message.method](...message.args);\n      return;\n    }\n    if(activeId!==null){self.postMessage({type:'error',id,error:{code:'busy',message:'An AI decision is already running'}});return;}\n    activeId=id;messageTiming=!!message.messageTiming;\n    const diagnostics=!!message.diagnostics;\n    try{\n      if(type==='init'){engine.init(message.runtime);compiler=engine.createCompiler();\n        client=PCOLLocalAI.create({getSearch:()=>search,getTrial:()=>session,getContext:()=>payload.context,scheduler,\n          onEvent:diagnostics?forwardEvent:undefined,onChange:state=>send('state',{state})});\n        send('result',{result:{ready:true}});return;}\n      if(type==='analyze-stroke'){\n        const {input,learn}=message,result=PCOLStrokeAnalysis.analyze(input,diagnostics);\n        if(!learn){send('result',{result});return;}\n        const shot=input.observation,model=playerModel(learn.checkpoint,shot.actor,shot.guideMode);\n        const frameProfile=learn.frameProfile||model.profile();\n        for(const previous of learn.previous)model.observe(previous,input.table);\n        model.observe({...shot,id:learn.id,after:input.after,foulCode:input.result.foulCode,points:input.result.score,\n          intent:result.intent,intentSchema:1},input.table);\n        send('result',{result,opponent:{checkpoint:model.checkpoint(),profile:model.profile(),throughId:learn.id,frameProfile}});return;\n      }\n      if(!compiler)throw new Error('Decision worker is not initialized');\n      if(type==='review'){\n        send('result',{result:await PCOLRulingReview.review(message.evidence,input=>engine.simulateAsync(input))});return;\n      }\n      payload=message.payload;session=new TrialSession(payload.snapshot,payload.options?.cooperativeYield);\n      if((type==='decide'||type==='turn')&&Number.isInteger(payload.state.opponentPlayerIndex)){\n        const started=diagnostics?performance.now():0,input=payload.humanOpponent||{},observations=diagnostics?[]:null;\n        const model=playerModel(input.checkpoint,payload.state.opponentPlayerIndex,payload.state.opponentGuideMode);\n        const frameProfile=input.frameProfile||model.profile();\n        for(const observation of input.observations||[]){const evidence=model.observe(observation,payload.state);if(evidence)observations?.push(evidence);}\n        payload.state.opponentModel=model.profile();\n        if(payload.state.difficulty)payload.state.skill=PCOLOpponentModel.execution(frameProfile,payload.state.difficulty,input.balance);\n        send('opponent',{profile:payload.state.opponentModel,frameProfile,checkpoint:model.checkpoint(),throughId:input.observations?.at(-1)?.id||0,\n          ...(diagnostics?{execution:payload.state.skill,observations,elapsedMs:performance.now()-started}:{})});\n      }\n      let result;\n      if(type==='decide')result=await client.decide(payload.options||{});\n      else if(type==='turn')result=await runTurn(diagnostics);\n      else if(type==='search')result=await search.run({...payload.options,snapshot:session.root,state:payload.state});\n      else if(type==='trial')result=await session.simulate(payload.shot,payload.options);\n      else throw new Error('Unknown decision operation');\n      if(type==='decide'&&diagnostics) {\n        const {shortlist,...compact}=result;\n        send('result',{result:compact,shortlistFromSearch:true});\n      } else send('result',{result});\n    }catch(error){\n      session?.cancel();\n      // A terminal reply also means the worker can accept the next request.\n      if(pendingSearch)await pendingSearch.catch(()=>{});\n      send('error',{error:{code:error.code||'worker-failure',message:error.message||String(error),limitKind:error.limitKind||null,stopReason:error.stopReason||null}});\n    }\n    finally{\n      session?.dispose();session=null;payload=null;activeId=null;turnManager=null;\n    }\n  };\n}\n\nPCOLDecisionWorker();";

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

/* Persistence only: no learning, physics or log replay on the game thread.
 * A versioned checkpoint lives in extension storage and an optional disk mirror. */
const PCOLPlayerProfileStore=(()=>{
  const KEY='pcol-player-profile-durable-v1',LEGACY='pcol-player-profile-v2';
  const counter=n=>Number.isSafeInteger(n)&&n>=0;
  function validValue(value){
    const c=value?.checkpoint,p=value?.profile;
    return c?.schema===2&&c.playerIndex===0&&c.guideMode==='native'&&
      ['revision','lastId','seen','ignored'].every(k=>counter(c[k]))&&
      ['global','standard','long'].every(k=>c[k]&&['slow','recent'].every(a=>Array.isArray(c[k][a])&&c[k][a].length===5&&c[k][a].every(Number.isFinite))&&
        Number.isFinite(c[k].weight)&&c[k].weight>=0&&['attempts','pots','fouls'].every(a=>counter(c[k][a]))&&
        c[k].pots<=c[k].attempts&&c[k].fouls<=c[k].attempts)&&
      Array.isArray(c.tempo)&&c.tempo.length<=64&&c.tempo.every(Number.isFinite)&&!!c.dimensions&&
      typeof c.dimensions==='object'&&!Array.isArray(c.dimensions)&&Object.values(c.dimensions).every(d=>
        d&&counter(d.attempts)&&Number.isFinite(d.weight)&&d.weight>=0&&Number.isFinite(d.sum)&&Number.isFinite(d.recent))&&
      p?.kind==='player-profile'&&p.playerIndex===c.playerIndex&&p.guideMode===c.guideMode&&p.revision===c.revision&&
      ['angle','longAngle'].every(k=>Number.isFinite(p[k])&&p[k]>0)&&
      Number.isFinite(p.confidence)&&p.confidence>=0&&p.confidence<=1&&Number.isFinite(value.balance);
  }
  const valid=r=>r?.schema===1&&Number.isFinite(r.updatedAt)&&validValue(r.value);
  function newer(a,b){
    if(!valid(a))return valid(b)?b:null;
    if(!valid(b))return a;
    // Learning revision never resets on new frames. A fresh/old browser cannot
    // erase a richer checkpoint merely by saving it at a later wall-clock time.
    const delta=a.value.checkpoint.revision-b.value.checkpoint.revision;
    return delta?delta>0?a:b:a.updatedAt>=b.updatedAt?a:b;
  }
  function createJournal({name='pcol-profile-journal',indexedDBImpl=globalThis.indexedDB}={}){
    let opening=null;
    function database(){
      if(!opening)opening=new Promise((resolve,reject)=>{
        const request=indexedDBImpl.open(name,1);
        request.onupgradeneeded=()=>request.result.createObjectStore('updates',{autoIncrement:true});
        request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
      }).catch(error=>{opening=null;throw error;});
      return opening;
    }
    async function transact(mode,run){
      const db=await database();
      return new Promise((resolve,reject)=>{
        const tx=db.transaction('updates',mode),result=run(tx.objectStore('updates'));
        tx.oncomplete=()=>resolve(result);tx.onabort=tx.onerror=()=>reject(tx.error);
      });
    }
    return {append:row=>transact('readwrite',store=>{store.add(row);}),
      lines:()=>transact('readonly',store=>{const lines=[],request=store.openCursor();
        request.onsuccess=()=>{const cursor=request.result;if(cursor){lines.push(JSON.stringify(cursor.value)+'\n');cursor.continue();}};
        return lines;}),close:async()=>{if(opening)(await opening).close();opening=null;}};
  }
  function create({readLocal,writeLocal,readLegacy=()=>null,exchange,syncEnabled=false,now=Date.now,journal,version='',
    schedule=(fn,ms)=>setTimeout(fn,ms),unschedule=clearTimeout,onChange=()=>{}}){
    let record=null,timer=null,inFlight=null,disposed=false,loaded=false;
    let status={local:false,disk:false,pending:false,syncEnabled,reloadRequired:false,error:null,journalError:null};
    const session=now().toString(36)+'_'+Math.random().toString(36).slice(2,10);
    let journalWrites=Promise.resolve();
    const notify=()=>onChange({...status});
    try{record=newer(readLocal(),null);}
    catch(_){status.error='local_read_failed';}
    if(!record){
      try{const value=readLegacy();if(validValue(value))record={schema:1,updatedAt:0,value};}
      catch(_){status.error='local_read_failed';}
    }
    function persist(){
      if(!record)return;
      try{writeLocal(record);status.local=true;status.error=null;}
      catch(_){status.local=false;status.error='local_write_failed';}
    }
    persist();
    function later(ms=1000){if(syncEnabled&&!disposed&&record&&!timer)timer=schedule(()=>{timer=null;void sync();},ms);}
    function sync(){
      if(disposed||!syncEnabled)return Promise.resolve(record?.value||null);
      if(inFlight)return inFlight;
      if(timer){unschedule(timer);timer=null;}
      const sent=record;
      inFlight=(async()=>{
        try{
          const result=await exchange(sent),incoming=result.record;
          if(incoming!==null&&!valid(incoming))throw new Error('invalid_profile');
          const chosen=newer(record,incoming);
          if(loaded&&chosen===incoming&&incoming?.value.checkpoint.revision>(record?.value.checkpoint.revision??0))status.reloadRequired=true;
          record=chosen;persist();status.disk=true;
          status.pending=!!record&&(!incoming||newer(record,incoming)===record&&
            (record.updatedAt!==incoming.updatedAt||record.value.checkpoint.revision!==incoming.value.checkpoint.revision));
        }catch(_){status.disk=false;status.pending=!!record;}
        finally{inFlight=null;notify();if(status.pending)later(status.disk?1000:30000);}
        return record?.value||null;
      })();
      return inFlight;
    }
    const ready=sync().then(value=>{loaded=true;return value;});
    function row(kind,data,r){return {schema:1,kind,id:session+'_'+r.updatedAt+'_'+kind,version,session,at:new Date(r.updatedAt).toISOString(),data};}
    async function exportLog(){
      await ready;await journalWrites;
      let lines=[];
      try{if(journal)lines=await journal.lines();}
      catch(error){status.journalError='journal_read_failed';notify();if(!record)throw error;}
      // The final row also works with the existing profile restore tool.
      let current=record;try{current=newer(record,readLocal());}catch(_){status.error='local_read_failed';notify();}
      if(current){const last=row('opponent.checkpoint',current.value,current);
        if(status.journalError)last.journalError=status.journalError;
        lines.push(JSON.stringify(last)+'\n');}
      return new Blob(lines,{type:'application/x-ndjson;charset=utf-8'});
    }
    return {ready,exportLog,get:()=>record?.value||null,getStatus:()=>({...status}),
      setSyncEnabled(value){
        syncEnabled=!!value;status.syncEnabled=syncEnabled;
        if(timer){unschedule(timer);timer=null;}notify();
        return sync();
      },
      save(value){
        if(!validValue(value)){status.error='invalid_profile';notify();return false;}
        // Re-read the small extension value to avoid overwriting a newer tab.
        try{record=newer(record,readLocal());}catch(_){}
        if(record&&record.value.checkpoint.revision>value.checkpoint.revision){status.reloadRequired=true;notify();return false;}
        const changed=record?record.value.checkpoint.revision!==value.checkpoint.revision||record.value.balance!==value.balance:
          value.checkpoint.revision>0||value.balance!==0;
        if(record&&status.local&&!status.error&&!changed)return true;
        record={schema:1,updatedAt:Math.max(now(),(record?.updatedAt||0)+1),value:structuredClone(value),
          ...(record?.recovery?{recovery:record.recovery}:{})};
        persist();
        if(journal&&changed){
          const {checkpoint:c,profile:p,balance}=record.value;
          const entry=row('opponent.update',{revision:c.revision,lastId:c.lastId,seen:c.seen,ignored:c.ignored,attempts:p.attempts,
            longAttempts:p.longAttempts,angle:p.angle,longAngle:p.longAngle,confidence:p.confidence,dimensions:p.dimensions,tempo:p.tempo,balance},record);
          journalWrites=journalWrites.then(()=>journal.append(entry)).catch(()=>{status.journalError='journal_write_failed';notify();});
        }
        status.pending=true;notify();later();return true;
      },flush:async()=>{await ready;if(inFlight)await inFlight;return sync();},
      dispose(){disposed=true;if(timer)unschedule(timer);timer=null;return journalWrites.then(()=>journal?.close?.());}};
  }
  function createBrowser({storage,onChange,syncEnabled=false,version=''}={}){
    const extension=typeof GM_getValue==='function'&&typeof GM_setValue==='function';
    return create({onChange,syncEnabled,version,journal:createJournal(),
      readLocal:()=>extension?GM_getValue(KEY,null):JSON.parse(storage?.getItem(KEY)||'null'),
      writeLocal:value=>{if(extension)GM_setValue(KEY,value);else if(storage)storage.setItem(KEY,JSON.stringify(value));else throw new Error('storage_unavailable');},
      readLegacy:()=>JSON.parse(storage?.getItem(LEGACY)||'null'),
      exchange:record=>{
        const url='http://127.0.0.1:18763/profile',body=JSON.stringify({record}),headers={'Content-Type':'application/json','X-PCOL-Client':'pcol-snooker'};
        if(typeof GM_xmlhttpRequest!=='function')return fetch(url,{method:'POST',headers,body,signal:AbortSignal.timeout(2500)}).then(r=>{if(!r.ok)throw new Error('profile_unavailable');return r.json();});
        return new Promise((resolve,reject)=>GM_xmlhttpRequest({url,method:'POST',headers,data:body,anonymous:true,timeout:2500,
          onload:r=>{try{if(r.status!==200)throw new Error('profile_unavailable');resolve(JSON.parse(r.responseText));}catch(error){reject(error);}},
          onerror:()=>reject(new Error('profile_unavailable')),ontimeout:()=>reject(new Error('profile_timeout'))}));
      }});
  }
  return {KEY,validValue,valid,newer,create,createBrowser};
})();

const PCOLLocalOpponent = (() => {
  function create({game,decide,getSnapshot,canThink,canDeliver = canThink,cancelDecision = () => {},onError = () => {},onChange = () => {},
    prepareCandidate = candidate => candidate,nominate = () => {}}) {
    let enabled = false, epoch = 0, pending = null, choice = null, expected = null, delivery = null;
    let phase = 'idle', error = null, reason = '';
    const fingerprint = () => JSON.stringify(getSnapshot());
    const getStatus = () => ({enabled,busy:!!pending,phase,error,reason});
    const changed = () => { try { onChange(getStatus()); } catch (_) {} };
    // Keep unexpected exception details out of the opponent status.
    function messageOf(error,fallback) {
      const message=error?.message;
      const known={stale:'Position changed; AI decision is stale',cancelled:'AI decision cancelled',
        'no-candidates':'No legal AI candidates available','needs-ruling':'Resolve the pending ruling before using AI',timeout:'AI decision deadline exceeded'};
      if(known[error?.code])return known[error.code];
      return typeof message==='string' && /^(AI opponent (position changed|stroke verification failed)|Unsupported AI shot|An AI decision is already running)$/.test(message) ? message : fallback;
    }
    function fail(message) {
      choice = null; expected = null; delivery = null; phase = 'error'; error = message; changed();
      try { onError(new Error(message)); } catch (_) {}
    }
    function reset() {
      epoch++; pending = null; choice = null; expected = null; delivery = null;
      phase = 'idle'; error = null; reason = '';
      cancelDecision(); changed();
    }
    function route(candidate) {
      const shot = candidate?.shot, vertical = shot?.vertical || 0;
      const elevation = vertical < 0 ? .025 * Math.PI : 0;
      if (!shot || !Number.isFinite(shot.direction?.x) || !Number.isFinite(shot.direction?.z) ||
          !Number.isFinite(shot.power) || !Number.isFinite(vertical) ||
          !Number.isFinite(shot.side||0) || Math.abs(shot.side||0)>1 || Math.abs((shot.elevation || 0) - elevation) > 1e-9 ||
          !Array.isArray(candidate.stroke) || candidate.stroke.length !== 8 || !candidate.stroke.every(Number.isFinite)) {
        throw new Error('Unsupported AI shot');
      }
      return {dx:shot.direction.x,dz:shot.direction.z,powerFactor:shot.power - .3,
        fbSpin:vertical,ballBIndex:candidate.targetIndex};
    }
    function step(ai,original,args) {
      if (!enabled) return original.apply(ai,args);
      if (phase === 'error' || phase === 'delivered') return null;
      if (choice) {
        if (!canDeliver()) return null;
        try {
          if (fingerprint() !== choice.fingerprint) throw new Error('AI opponent position changed');
          // Exactly one execution sample, drawn only after the stale check.
          // Never simulate/retry this draw to select a more favourable error.
          const prepared = prepareCandidate(choice.candidate);
          const routeResult = route(prepared);
          delivery={shot:prepared.shot,stroke:prepared.stroke.slice()};
          expected = prepared.stroke.slice();
          nominate(prepared);
          choice = null; phase = 'delivered'; ai._currentTaskIndex = -1; changed();
          return routeResult;
        } catch (error) { fail(messageOf(error,'AI opponent shot preparation failed')); return null; }
      }
      if (pending || !canThink()) return null;
      const job = {epoch,fingerprint:fingerprint()};
      pending = job; phase = 'thinking'; changed();
      Promise.resolve().then(() => {
        if (job.epoch !== epoch) return null;
        return decide();
      }).then(result => {
        if (job.epoch !== epoch) return;
        if (fingerprint() !== job.fingerprint) throw new Error('AI opponent position changed');
        route(result?.candidate);
        choice = {candidate:result.candidate,fingerprint:job.fingerprint};
        reason = typeof result.reason === 'string' ? result.reason : '';
        phase = 'ready';
      }).catch(error => {
        if (job.epoch === epoch) fail(messageOf(error,'AI opponent decision failed'));
      }).finally(() => {
        if (pending === job) { pending = null; changed(); }
      });
      return null;
    }
    function verifyStroke(controller) {
      if (!enabled) return true;
      let actual;
      try { actual = controller.getStrokeVars(); } catch (_) {}
      if (!expected || !actual || actual.length !== 8 ||
          expected.some((value,index) => !Number.isFinite(actual[index]) || Math.abs(value - actual[index]) > 1e-6)) {
        fail('AI opponent stroke verification failed'); return false;
      }
      expected = null; return true;
    }
    return {setEnabled(value) { enabled = !!value; reset(); },reset,step,verifyStroke,getStatus,
      getDelivery:()=>enabled&&phase==='delivered'?delivery:null};
  }
  return {create};
})();


(() => {
  'use strict';
  const VERSION = "0.29.0";
  const DEVELOPMENT = false;
  const BUILD_ID = "51b90b409a65";
  const LOCAL_SYNC_KEY='pcol-local-sync';
  const RECORD_SHOTS_KEY='pcol-record-player-shots';
  if (window.PCOLPatch?.version === VERSION) return;
  const COLOURS = ['Cue Ball', 'Red', 'Yellow', 'Green', 'Brown', 'Blue', 'Pink', 'Black'];
  const FOULS = [[1, 'Missed ball on'], [2, 'Wrong ball first'], [4, 'Wrong ball potted'], [8, 'In-off'], [16, 'Ball off table'], [32, 'Jump foul'], [64, 'Free ball snooker'], [128, 'Push stroke'], [256, 'Double hit']];
  const patches = [];
  let active = null;
  const clone = x => JSON.parse(JSON.stringify(x));
  const description = code => FOULS.filter(([bit]) => code & bit).map(([, text]) => text).join(' · ');
  function wrap(object, key, make, scope = patches) {
    const own = Object.prototype.hasOwnProperty.call(object, key);
    const original = object[key];
    const replacement = make(original);
    object[key] = replacement;
    scope.push(() => { if (object[key] === replacement) { if (own) object[key] = original; else delete object[key]; } });
  }
  function clearSceneHooks(s) {
    for (const undo of s.scenePatches.splice(0).reverse()) undo();
    s.aiHooks=new WeakSet();s.refHooks=new WeakSet();s.deliveryHooks=new WeakSet();
    s.aimGuide=null;
  }
  function syncAimGuide(s) {
    const sight=s.g._gView?.gunsight;
    if(!sight)return;
    sight.needsUpdate=true;s.g._gView.requireRender();
  }
  function releaseStrokeHistory(s) {
    s.shot?.trace?.release?.();s.lastTrace?.release?.();
    s.shot=null;s.lastTrace=[];s.lastContacts=[];s.lastBefore=null;s.lastResult=null;
    s.practiceBefore=null;s.preparedShot=null;
  }
  function balls(g) {
    return g._simulator.getBalls().map(b => ({ i: b.index, n: b.number, active: b.active, x: b.position.x, y: b.position.y, z: b.position.z, r: b.radius }));
  }
  function finishProfileFrame(s,reason) {
    if(s.recording&&(reason==='finished'||s.conceded||s.frameEnd)&&!s.adaptiveFrameDone&&s.opponent?.getStatus().enabled){
      s.adaptiveFrameDone=true;
      const points=scores(s.g._model),human=s.g._fpc.gPlayerIndex;
      s.getLocalAI().recordMatch({humanScore:points[human],aiScore:points[1-human],difficulty:s.aiSettings.difficulty,
        aiWon:s.frameEnd?.reason==='three-miss'?s.frameEnd.winner!==human:undefined});
    }
  }
  function hookColourRespots(s) {
    const ref=s.g._model._locRef;
    if(!ref||s.refHooks.has(ref))return;
    s.refHooks.add(ref);
    wrap(ref,'_liveRespotColorBalls',original=>function(list,sim){
      if(!list.some(b=>b.number===6))return original.call(this,list,sim);
      const clearance=1.05*sim.ballRadius,reserved=new Set();
      // Preserve the author's own-spot and highest-available-spot stages.
      for(let i=list.length-1;i>=0;i--){
        const b=list[i];reserved.add(b.number);
        if(!sim.touchBalls(b.index,b.spot,clearance)){list.splice(i,1);sim.respotIndexDefault(b.index);}
      }
      list.sort((a,b)=>a.number-b.number);
      const colours=sim.getBalls().filter(b=>b.number>=2).sort((a,b)=>b.number-a.number);
      for(const spotBall of colours){
        if(!list.length)break;
        const b=list[list.length-1];
        if(!reserved.has(spotBall.number)&&!sim.touchBalls(b.index,spotBall.spot,clearance))sim.resetBallPosition(list.pop(),spotBall.spot);
      }
      // At this point all spots are unavailable. Higher colours go first.
      while(list.length){
        const b=list.pop();
        if(b.number!==6){original.call(this,[b],sim);continue;}
        const ground=sim.ground,margin=sim.ballRadius+2*PCOLCore.CONTACT_EPS;
        const minX=ground.centerPosition.x-ground.size.x/2+margin,maxX=ground.centerPosition.x+ground.size.x/2-margin;
        const bs=sim.getBalls().map(b=>({i:b.index,active:b.active,x:b.position.x,y:b.position.y,z:b.position.z,r:b.radius}));
        const x=PCOLCore.pinkRespotX(bs,{i:b.index,...b.spot,r:b.radius},minX,maxX);
        if(x===null)throw new Error('No legal pink-ball respot position');
        sim.resetBallXYZ(b,x,b.spot.y,b.spot.z);
      }
    },s.scenePatches);
  }
  function scores(m) { return m._players.map((p, i, ps) => p.pts - (ps.length > 1 ? ps[(i + 1) % ps.length].penalty : 0)); }
  function actor(s) { return s.hotseat ? `Player ${s.g._model._gContext.playerIndex + 1}` : 'You'; }
  function startHotseat(s) {
    const home = s.app._controllers.home;
    if (!home || s.app._currentController !== home || home.state !== 3 || s.app._uiLayer?.isBlocked || s.requestedHotseat) return false;
    home._model.setSelectedAIIndex(-1);
    s.requestedHotseat = true;
    s.app.changeController('game');
    return true;
  }
  function startEnhancedGame(s) {
    const home=s.app._controllers.home;
    if(s.app._currentController!==home||home.state!==3||s.app._uiLayer?.isBlocked)return false;
    home._model.setSelectedAIIndex(2);
    s.requestedEnhanced=true;
    s.app.changeController('game');
    return true;
  }
  function syncHotseat(s) {
    if (!s.hotseat) return;
    const g = s.g, fpc = g._fpc, index = g._model._gContext.playerIndex;
    if (!g._playerCtls.includes(fpc)) return;
    // The stock setup resets and appends the same human controller for each USER.
    // Collapse those entries before enter/bind and before any response is dispatched.
    for (const c of new Set(g._playerCtls)) if (c !== fpc) { c.deactivate(); c.release(); }
    g._playerCtls.splice(0, g._playerCtls.length, fpc);
    if (fpc.gPlayerIndex !== index) {
      fpc._gPlayerIndex = index;
      fpc.gotoState0(true);
      fpc.markForceUpdate();
    }
  }
  function ballOnLabel(mask) {
    if (mask === 252) return 'Colour';
    const targets = PCOLCore.ballOnNumbers(mask);
    return targets.length === 1 ? COLOURS[targets[0]] : 'Ball On';
  }
  function currentTouching(s) {
    const ctx=s.g._model._gContext,evolution=s.g._simulator.evolution,cached=s.touchingCache;
    if(cached&&cached.evolution===evolution&&cached.ballOn===ctx.ballOn&&cached.colour===s.nominatedColour&&cached.freeBall===s.freeBallNominee)return cached.value;
    const value=PCOLCore.touchingStatus({balls:balls(s.g),ballOn:ctx.ballOn,nominatedColour:s.nominatedColour,freeBallNominee:s.freeBallNominee});
    s.touchingCache={evolution,ballOn:ctx.ballOn,colour:s.nominatedColour,freeBall:s.freeBallNominee,value};return value;
  }
  function touchingState(s) {
    if(s.conceded||s.frameEnd||s.g._model._gState!==4||!s.g._model._gContext.ballOn||s.g._model._gContext.ballOn===65535)return null;
    const info=currentTouching(s);
    if(!info.indices.length)return null;
    const numbers=[...new Set(info.indices.map(i=>s.g._simulator.getBallAtIndex(i).number))];
    const names=numbers.map(n=>COLOURS[n]).join(', ');
    const needsNomination=Boolean(info.requiresColourDeclaration&&s.nominationSource!=='manual');
    const text=names+' · '+(needsNomination?'Nominate colour':info.deemedHit?'Play away':'Play away & hit ball on');
    return {text,ball:numbers.length===1?numbers[0]:null,needsNomination};
  }
  function turnInstruction(s) {
    const ctx=s.g._model._gContext;
    if(s.missReplay?.warned)return 'Next miss loses frame';
    if(s.blackDecider)return 'Re-spotted Black';
    if(ctx.inHand===2)return 'Ball in hand · D';
    if(s.nominatedColour)return 'On '+COLOURS[s.nominatedColour];
    if(ctx.ballOn===252)return 'On any colour';
    return 'On '+ballOnLabel(ctx.ballOn);
  }
  function enablePanelDrag(s) {
    function bind(surface, anchor, storageKey, handleSelector, isMessage=false) {
      let position=null, drag=null, suppressClick=false;
      const props=['left','top','bottom','position','transform','width','maxWidth','touchAction','userSelect','cursor'];
      const initialStyle=Object.fromEntries(props.map(name=>[name,anchor.style[name]]));
      const isHome=()=>!isMessage&&surface.getAttribute('data-mode')==='home';
      try {
        const saved=JSON.parse(window.localStorage.getItem(storageKey));
        if(isMessage){
          if(Number.isFinite(saved?.x)&&Number.isFinite(saved?.y))position={x:saved.x,y:saved.y};
        }else if(Number.isFinite(saved?.x)&&Number.isFinite(saved?.bottom)){
          position={x:saved.x,bottom:saved.bottom};
        }else if(saved!=null){
          window.localStorage.removeItem?.(storageKey);
        }
      } catch (_) { /* Position remains session-local when storage is disabled. */ }
      if(isMessage)Object.assign(anchor.style,{touchAction:'none',userSelect:'none',cursor:'grab'});
      function resetAnchorStyle() {
        for(const key of ['left','top','bottom','position','transform','width','maxWidth'])anchor.style[key]=initialStyle[key];
      }
      function applyPosition() {
        if(!isMessage)surface.setAttribute('data-dragged',String(!isHome()&&Boolean(position)));
        if(isHome()||!position){resetAnchorStyle();return;}
        const rect=surface.getBoundingClientRect();
        if(!rect.width||!rect.height)return;
        const effX=Math.max(8,Math.min(position.x,window.innerWidth-rect.width-8));
        if(isMessage){
          const effY=Math.max(8,Math.min(position.y,window.innerHeight-rect.height-8));
          Object.assign(anchor.style,{position:'fixed',transform:'none',width:'max-content',maxWidth:'calc(100% - 16px)',left:effX+'px',top:effY+'px',bottom:'auto'});
        }else{
          const effBottom=Math.max(8,Math.min(position.bottom,window.innerHeight-rect.height-8));
          Object.assign(anchor.style,{left:effX+'px',bottom:effBottom+'px',top:'auto'});
        }
      }
      function down(e) {
        if(isHome()||!e.isPrimary||e.button!==0)return;
        suppressClick=false;
        if(!e.target.closest?.(handleSelector)||e.target.closest?.('.close-button'))return;
        const rect=surface.getBoundingClientRect();
        drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:rect.left,top:rect.top,bottom:window.innerHeight-rect.bottom,moved:false};
        e.target.setPointerCapture?.(e.pointerId);
      }
      function move(e) {
        if(!drag||drag.id!==e.pointerId)return;
        const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
        if(!drag.moved&&Math.hypot(dx,dy)<6)return;
        drag.moved=true;
        const rect=surface.getBoundingClientRect();
        if(!rect.width||!rect.height)return;
        const x=Math.max(8,Math.min(drag.left+dx,window.innerWidth-rect.width-8));
        position=isMessage
          ?{x,y:Math.max(8,Math.min(drag.top+dy,window.innerHeight-rect.height-8))}
          :{x,bottom:Math.max(8,Math.min(drag.bottom-dy,window.innerHeight-rect.height-8))};
        applyPosition();
      }
      function finish(e) {
        if(!drag||drag.id!==e.pointerId)return;
        suppressClick=drag.moved;drag=null;
        if(!suppressClick)return;
        try { window.localStorage.setItem(storageKey,JSON.stringify(position)); } catch (_) {}
        if(s.app._currentController===s.g)s.g._gView.canvas.focus();
      }
      function click(e) {
        if(suppressClick&&e.detail){e.preventDefault();e.stopImmediatePropagation();}
      }
      function reset(e) {
        if(isHome()||!e.target.closest?.(isMessage?'.box-head':'.drag,.hud-copy'))return;
        position=null;
        applyPosition();
        try { window.localStorage.removeItem?.(storageKey); } catch (_) {}
      }
      const listeners=[['pointerdown',down],['pointermove',move],['pointerup',finish],['pointercancel',finish],
        ['lostpointercapture',finish],['click',click,true],['dblclick',reset]];
      for(const [name,fn,capture] of listeners)surface.addEventListener(name,fn,capture);
      const resize=()=>{if(position&&!isHome())applyPosition();};
      const observer=new window.ResizeObserver(resize);
      observer.observe(surface);window.addEventListener('resize',resize);
      patches.push(()=>{
        observer.disconnect();window.removeEventListener('resize',resize);
        for(const [name,fn,capture] of listeners)surface.removeEventListener(name,fn,capture);
        Object.assign(anchor.style,initialStyle);
      });
      return applyPosition;
    }
    s.syncPanelPosition=bind(s.ui.bar,s.host,'pcol-rules-patch:panel-position','.drag,.hud-head,.hud-tools');
    const message=(s.app._uiLayer||s.g._uiLayer)?._bMsgBox?.element;
    if(message)bind(message,message,'pcol-rules-patch:message-position','.message-box',true);
    patches.push(()=>window.cancelAnimationFrame(s.renderFrame));
  }
  function ensureNativeStyle(s) {
    if(!s.homeStyleEl&&document.head){
      const st=document.createElement('style');st.id='pcol-home-native-style';
      st.textContent=homeNativeCSS(typeof PCOLUITokens==='string'?PCOLUITokens:'');
      document.head.append(st);s.homeStyleEl=st;patches.push(()=>st.remove());
    }
  }
  function mount(s) {
    if(s.host)return;
    ensureNativeStyle(s);
    const host=document.createElement('div');host.id='pcol-rules-patch';
    const shadow=host.attachShadow({mode:'open'}),style=document.createElement('style');
    style.textContent=PCOLUIStyle+PCOLTableHUD.style+PCOLTurnCue.style+PCOLDialogUI.style;shadow.append(style);
    document.documentElement.appendChild(host);
    s.host=host;s.shadow=shadow;
    const ui=s.ui=PCOLTableHUD.create(document,shadow);
    s.turnCue=PCOLTurnCue.create(document,window,shadow);
    patches.push(()=>s.turnCue.destroy());
    const nativeUI=s.app._uiLayer||s.g._uiLayer;
    for(const key of ['popBox','_onBoxClosed'])if(typeof nativeUI?.[key]==='function'){
      wrap(nativeUI,key,original=>function(...args){if(key==='popBox')s.celebration?.clear();const result=original.apply(this,args);requestRender(s);return result;});
    }
    const toolAction=action=>()=>{s.toolsOpen=false;action();render(s);};
    ui.hotseat.onclick=toolAction(()=>startHotseat(s));
    ui.ai.onclick=ui['opponent-settings'].onclick=toolAction(()=>showOpponent(s));
    ui.practice.onclick=toolAction(()=>choosePractice(s));
    ui.recording.onclick=()=>s.setRecording(!s.recording);
    ui.retry.onclick=()=>retryPractice(s);ui.choose.onclick=()=>chooseBall(s);
    ui.concede.onclick=toolAction(()=>s.pending?concedeFrame(s):showConcession(s));
    ui['foul-toggle'].onclick=()=>{if(s.pending){s.pending.folded=!s.pending.folded;render(s);s.g._gView.canvas.focus();}};
    if(ui['concession-toggle'])ui['concession-toggle'].onclick=()=>{if(s.concessionPrompt){s.concessionPrompt.folded=!s.concessionPrompt.folded;render(s);s.g._gView.canvas.focus();}};
    if(ui['concession-continue'])ui['concession-continue'].onclick=()=>{if(s.concessionPrompt){s.concessionPrompt.dismissed=true;render(s);s.g._gView.canvas.focus();}};
    if(ui['concession-concede'])ui['concession-concede'].onclick=()=>concedeFrame(s);
    ui['hud-more'].onclick=()=>{s.toolsOpen=!s.toolsOpen;render(s);};
    // PCOL binds game keys directly to its canvas. A pointer-operated tool
    // can keep that focus while still receiving its normal click or drag.
    shadow.addEventListener('mousedown',e=>{
      if(!s.modal&&s.app._currentController===s.g&&e.button===0&&e.target.closest('button'))e.preventDefault();
    },true);
    ui.bar.addEventListener('click',e=>{
      if(e.detail&&!s.modal&&s.app._currentController===s.g&&!nativeUI?.isBlocked)s.g._gView.canvas.focus({preventScroll:true});
    });
    const nativeMessage=nativeUI?._bMsgBox?.element;
    if(nativeMessage){
      const onClose=e=>{
        if(e.target.closest('.close-button')&&!s.modal&&!nativeUI.isBlocked)s.g._gView.canvas.focus({preventScroll:true});
      };
      nativeMessage.addEventListener('click',onClose);
      patches.push(()=>nativeMessage.removeEventListener('click',onClose));
    }
    shadow.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Escape'&&s.toolsOpen&&!s.modal){
      s.toolsOpen=false;render(s);s.g._gView.canvas.focus();
    }});
    shadow.addEventListener('pointerdown',e=>e.stopPropagation());
    enablePanelDrag(s);render(s);
  }
  function requestRender(s) {
    if(s.renderFrame!=null)return;
    s.renderFrame=window.requestAnimationFrame(()=>{
      s.renderFrame=null;
      if(s.host?.isConnected)render(s);
    });
  }
  const setUI=(node,key,value)=>{if(node&&node[key]!==value)node[key]=value;};
  function render(s) {
    if(!s.host){mount(s);return;}
    if(s.renderFrame!=null){window.cancelAnimationFrame(s.renderFrame);s.renderFrame=null;}
    const ui=s.ui,g=s.g,model=g._model,ctx=model._gContext;
    ui.recording.setAttribute('aria-checked',String(s.recording));setUI(ui['record-state'],'textContent',s.recording?'ON':'OFF');
    const live=s.app._currentController===g&&model._gState!==1;
    const home=s.app._currentController===s.app._controllers.home&&s.app._controllers.home?.state===3;
    if(home)s.syncHomeNativeUI?.();
    const custom=s.practice==='custom',replay=live&&g._activeSubControl?.name==='replay';
    const nativeUI=s.app._uiLayer||g._uiLayer,nativeBox=!!nativeUI?._activeBoxStack?.length;
    if(g._paused||nativeBox||s.modal)s.celebration?.clear();
    const controlsVisible=live&&custom&&!replay&&!nativeBox&&model._gState===4&&!s.shot&&!s.practiceControlsHidden&&!s.modal;
    const human=live&&ctx.playerIndex===g._fpc.gPlayerIndex,pending=human?s.pending:null;
    const ended=live&&(s.frameEnd||s.conceded||!ctx.ballOn);
    const opp=s.opponent?.getStatus();
    setUI(s.host.style,'display',live||home?'block':'none');
    setUI(ui.bar,'hidden',!!(s.modal||nativeBox||ended||replay||live&&custom&&!controlsVisible));
    const mode=home?'home':s.practice?'practice':'match';
    const modeChanged=s.hudMode!==mode;
    ui.bar.setAttribute('data-mode',mode);
    if(modeChanged||pending&&s.foulPanelFor!==pending||s.modal){s.toolsOpen=false;s.hudMode=mode;}
    if(modeChanged)s.syncPanelPosition?.();
    if(s.foulPanelFor!==pending){
      ui['foul-options'].replaceChildren();s.foulPanelFor=pending;if(pending)buildFoulChoices(s,pending);
    }
    const info=live?concessionInfo(s):{available:false,deficit:0,remaining:0,excess:0};
    const promptActive=Boolean(human&&info.available&&s.concessionPrompt&&s.concessionPrompt.round===ctx.nRounds&&s.concessionPrompt.playerIndex===ctx.playerIndex&&!s.concessionPrompt.dismissed);
    const concessionCard=Boolean(!pending&&promptActive);
    const concessionOpen=Boolean(concessionCard&&!s.concessionPrompt.folded);
    ui.bar.setAttribute('data-foul',String(!!pending));
    ui.bar.setAttribute('data-concession',String(concessionCard));
    ui.bar.setAttribute('data-folded',String(Boolean(pending?pending.folded:concessionCard&&s.concessionPrompt.folded)));
    ui.bar.setAttribute('data-warn',String(!!s.missReplay?.warned));
    const foulOpen=!!pending&&!pending.folded;
    setUI(ui['hud-copy'],'hidden',!(foulOpen||concessionOpen));
    if(foulOpen){
      setUI(ui['hud-phase'],'textContent',`FOUL +${pending.result.penalty}${s.hotseat?' · P'+(ctx.playerIndex+1):''}`);
      setUI(ui.status,'textContent','Play on '+ballOnLabel(pending.result.nextBallOn));
    }else if(concessionOpen){
      setUI(ui['hud-phase'],'textContent','SNOOKERS REQUIRED');
      setUI(ui.status,'textContent','Play on or concede');
      setUI(ui['concession-deficit'],'textContent',String(info.deficit));
      setUI(ui['concession-remaining'],'textContent',String(info.remaining));
      setUI(ui['concession-excess'],'textContent','+'+info.excess);
    }
    const touchInfo=live?touchingState(s):null,touching=touchInfo?touchInfo.text:'';
    const free=live&&!ended&&model._gState===4&&ctx.ballOn&&ctx.ballOn!==65535
      ?(s.freeBallReview?'Referee decision':s.freeBallNominee!=null?COLOURS[g._simulator.getBallAtIndex(s.freeBallNominee).number]:s.freeBallAvailable?(s.freeBallDeclined?'Declined':'Select colour'):''):'';
    if(human&&model._gState===4&&!custom&&!ended&&!s.shot&&!s.pending&&!concessionOpen&&!replay&&!s.modal&&!nativeBox&&!nativeUI?.isBlocked&&!g._paused&&!s.toolsOpen){
      const warning=s.missReplay?.warned;
      const label=warning?'FINAL WARNING':s.hotseat?'PLAYER '+(ctx.playerIndex+1):s.practice?'PRACTICE':'YOUR TURN';
      const ball=ctx.inHand===2?0:s.freeBallNominee!=null?g._simulator.getBallAtIndex(s.freeBallNominee).number:
        s.nominatedColour||(ctx.ballOn===252?'colours':PCOLCore.ballOnNumbers(ctx.ballOn)[0]);
      s.turnCue.show(ctx.nRounds+':'+ctx.playerIndex,{label,ball,tone:warning?'warning':null,title:turnInstruction(s)});
    }else s.turnCue.quiet();
    if(ui['touch-orb']){
      setUI(ui['touch-orb'],'hidden',!touchInfo||touchInfo.ball==null);
      if(touchInfo?.ball!=null)ui['touch-orb'].setAttribute('data-ball',String(touchInfo.ball));
    }
    ui['touch-rule'].setAttribute('data-action-needed',String(Boolean(touchInfo?.needsNomination)));
    setUI(ui['touch-rule'],'hidden',!touching);setUI(ui['touch-detail'],'textContent',touching);
    setUI(ui['free-rule'],'hidden',!free);setUI(ui['free-detail'],'textContent',free);
    const showBanner=Boolean(live&&!ended&&!replay&&!s.shot&&!s.modal&&!nativeBox&&!g._paused&&(touching||free));
    setUI(ui['rule-banner'],'hidden',!showBanner);
    setUI(ui['foul-toggle'],'hidden',!pending);
    setUI(ui['foul-toggle'],'textContent',pending?.folded?'Foul Options':'Hide');
    ui['foul-toggle'].setAttribute('aria-expanded',String(foulOpen));
    setUI(ui['foul-options'],'hidden',!pending||!!pending.folded||s.modal);
    setUI(ui['concession-toggle'],'hidden',!concessionCard);
    setUI(ui['concession-toggle'],'textContent',s.concessionPrompt?.folded?'Snookers Req.':'Hide');
    ui['concession-toggle']?.setAttribute('aria-expanded',String(concessionOpen));
    setUI(ui['concession-panel'],'hidden',!concessionOpen||!!s.modal);
    const eligible=human&&model._gState===4&&(s.freeBallAvailable||s.freeBallReview||ctx.ballOn===252);
    setUI(ui.choose,'hidden',!eligible);
    setUI(ui.choose,'textContent',s.freeBallReview?'Ruling':'Nominate');
    setUI(ui.hotseat,'hidden',!home);setUI(ui.practice,'hidden',!home);setUI(ui.ai,'hidden',!home);
    setUI(ui.retry,'hidden',!(live&&s.practice));setUI(ui.retry,'disabled',!canRetryPractice(s));
    setUI(ui['hud-main'],'hidden',!home&&!s.practice&&!pending&&!concessionCard&&!eligible);
    setUI(ui['opponent-settings'],'hidden',!live||!opp?.enabled||!!s.hotseat||!!s.practice);
    setUI(ui['foul-toggle'],'title','Toggle foul options');
    const canConcede=human&&!s.modal&&info.available;
    setUI(ui.concede,'hidden',!canConcede);
    const canRecord=home||live&&!s.hotseat&&!s.practice;
    setUI(ui.recording,'hidden',!canRecord);
    const more=live&&(!ui['opponent-settings'].hidden||canConcede||canRecord);
    setUI(ui['hud-more'],'hidden',!more);
    setUI(ui['hud-tools'],'hidden',!home&&!(more&&s.toolsOpen));
    ui['hud-more'].setAttribute('aria-expanded',String(more&&s.toolsOpen));
    ui.bar.setAttribute('data-open',String(more&&s.toolsOpen));
    if(live&&!more&&ui['hud-main'].hidden)setUI(ui.bar,'hidden',true);
    if(s.editor){s.editor.setVisible(controlsVisible);if(controlsVisible)s.editor.update(editableBalls(s),s.placement?.selectedIndex??null,Boolean(s.placement));}
  }
  function thinkingAllowed(s) {
    return !s.modal&&!s.g._paused;
  }
  function shotThinkingTime(s,stop=false){
    const g=s.g,ctx=g._model._gContext;
    const running=!stop&&!s.shot&&!s.modal&&!g._paused&&!document.hidden&&!g._uiLayer?.isBlocked&&
      s.app._currentController===g&&g._model._gState===4;
    return s.resultStats.time(performance.now(),ctx.nRounds,ctx.playerIndex,running);
  }
  function closeModal(s) {
    s.shadow?.querySelector('.modal').replaceChildren();
    if (s.modal) s.g._paused = s.pausedBeforeModal;
    s.modal = false;s.modalKind=null;
    const trigger=s.modalTrigger;s.modalTrigger=null;
    if (s.app._currentController === s.app._controllers.home) s.app._controllers.home._homeMainMenu?.activate();
    render(s);
    if(s.app._currentController!==s.g&&trigger?.isConnected&&!trigger.hidden&&!trigger.closest?.('[hidden]'))trigger.focus({preventScroll:true});
    else s.g._gView?.canvas?.focus();
  }
  function dialog(s, spec) {
    shotThinkingTime(s,true);
    mount(s);
    s.turnCue.quiet();
    s.celebration?.clear();
    if (!s.modal) {s.pausedBeforeModal=s.g._paused;s.modalTrigger=['difficulty','practice'].includes(spec.kind)?s.shadow.activeElement:null;}
    s.modal=true;s.modalKind=spec.kind||'ruling';s.g._paused=true;
    const ui=PCOLDialogUI.open(document,{...spec,close:spec.dismissible?()=>closeModal(s):undefined});
    s.shadow.querySelector('.modal').replaceChildren(ui.veil);
    ui.heading.focus({preventScroll:true});
    return ui;
  }
  function concessionInfo(s) {
    const m = s.g._model, ctx = m._gContext;
    const info = PCOLCore.concessionStatus({ balls: balls(s.g), ballOn: ctx.ballOn, scores: scores(m), playerIndex: ctx.playerIndex, freeBall: (s.freeBallAvailable || s.freeBallReview) && !s.freeBallDeclined });
    const turn = s.concessionTurn;
    return { ...info, available: info.eligible && m._gState === 4 && !s.shot && !s.freeBallReview && !s.conceded && !s.frameEnd && turn?.round === ctx.nRounds && turn.playerIndex === ctx.playerIndex };
  }
  function concedeFrame(s,reason='player-choice') {
    const info = concessionInfo(s);
    if (!info.available) return false;
    const m = s.g._model, playerIndex = m._gContext.playerIndex;
    s.conceded = { playerIndex, winnerIndex: 1-playerIndex, round: m._gContext.nRounds, score: scores(m), remaining: info.remaining, excess: info.excess,reason };
    if(s.pending){commitMissChoice(s,s.pending,'continue');s.pending=null;}
    s.concessionTurn = null; s.concessionPrompt = null;
    closeModal(s);
    resetTurn(s);
    s.opponent?.reset();
    m._gContext.ballOn = 0;
    m._gContext.inHand = 0;
    syncResponse(s);
    return true;
  }
  function considerAIConcession(s,state,decision) {
    if(s.pending||s.freeBallReview)return false;
    const ctx=s.g._model._gContext,info=concessionInfo(s),mark=ctx.nRounds+':'+ctx.playerIndex;
    if(!info.eligible||s.aiConcessionMark===mark)return false;
    s.aiConcessionMark=mark;
    const assessment=PCOLTacticalPolicy.concession(state,decision,PCOLSearchGeometry);
    if(assessment.action!=='concede')return false;
    s.concessionTurn={round:ctx.nRounds,playerIndex:ctx.playerIndex};
    concedeFrame(s,assessment.reason);
    return true;
  }
  function awardEarlyFrame(s,actor,continueBreak=false,judgement) {
    const m=s.g._model,ctx=m._gContext;
    const result=PCOLCore.earlyFrameOutcome({balls:balls(s.g),ballOn:ctx.ballOn,scores:scores(m),playerIndex:ctx.playerIndex,actor,continueBreak,
      freeBall:s.freeBallAvailable&&!s.freeBallDeclined,freeBallReview:s.freeBallReview});
    if(!result)return false;
    s.frameEnd={...result,round:ctx.nRounds,scores:scores(m)};
    s.pending=null;s.concessionTurn=null;s.concessionPrompt=null;resetTurn(s);s.opponent?.reset();
    if(s.modal)closeModal(s);
    ctx.ballOn=0;ctx.inHand=0;syncResponse(s,judgement);return true;
  }
  // Rule 3.14(d): only an actual replacement carries the sequence into the next stroke.
  function commitMissChoice(s,p,action){
    s.missReplay=action==='restore'&&p.miss&&p.fullBall?{offender:p.offender,failures:p.missFailures,warned:false}:null;
    return !!s.missReplay&&s.missReplay.failures>=2;
  }
  function showMissWarning(s){
    const chain=s.missReplay;
    dialog(s,{kind:'miss-warning',tone:'warning',kicker:'MISS · FINAL WARNING',title:'Next Miss Loses Frame',
      message:`Player ${chain.offender+1} missed twice from this spot. One more miss loses the frame.`,
      choices:[['Understood',()=>{chain.warned=true;closeModal(s);},true]]});
  }
  function confirmFreeBall(s,available) {
    s.freeBallReview=false;s.freeBallAvailable=available;
    if(s.pending?.withFreeBall){
      const p=s.pending;
      if(available)Object.assign(p,p.withFreeBall);
      delete p.withFreeBall;s.foulPanelFor=null;
    }
    closeModal(s);
    if(s.pending){offerConcession(s,s.pending.offender);return false;}
    if(awardEarlyFrame(s,s.lastBefore?.context.playerIndex,false))return true;
    offerConcession(s,s.lastBefore?.context.playerIndex);
    return false;
  }
  function showConcession(s) {
    const info = concessionInfo(s), ctx = s.g._model._gContext;
    if (!info.available || s.modal || ctx.playerIndex !== s.g._fpc.gPlayerIndex) return;
    s.concessionPrompt = { round: ctx.nRounds, playerIndex: ctx.playerIndex, folded: false, dismissed: false };
    render(s);
  }
  function offerConcession(s, previousPlayer) {
    const ctx = s.g._model._gContext;
    if (!ctx.ballOn || ctx.ballOn === 65535 || ctx.playerIndex === previousPlayer) return;
    s.concessionTurn = { round: ctx.nRounds, playerIndex: ctx.playerIndex };
    if (concessionInfo(s).available && ctx.playerIndex === s.g._fpc.gPlayerIndex) {
      s.concessionPrompt = { round: ctx.nRounds, playerIndex: ctx.playerIndex, folded: false, dismissed: false };
    }
    render(s);
  }
  function chooseBall(s, needsDeclaration = false) {
    const m = s.g._model;
    if (m._gState !== 4 || m._gContext.playerIndex !== s.g._fpc.gPlayerIndex) return;
    if (s.freeBallReview) {
      dialog(s,{kind:'free-verdict',kicker:'REFEREE · D AREA',title:'FREE BALL',message:'Is the ball on snookered from every legal spot in the D?',choices:[
        ['No Free Ball', () => confirmFreeBall(s,false), true],
        ['Award Free Ball', () => { if(!confirmFreeBall(s,true)&&!s.modal)chooseBall(s); }]
      ]});
    } else if (s.freeBallAvailable) {
      const on = PCOLCore.ballOnNumbers(m._gContext.ballOn);
      const candidates = balls(s.g).filter(b => b.active && b.n > 0 && !on.includes(b.n));
      dialog(s,{kind:'free-ball',kicker:'NOMINATE',title:'FREE BALL',layout:'balls',message:`Select any ball to play as ${ballOnLabel(m._gContext.ballOn)}.`,dismissible:true,choices:[
        ...candidates.map(b => [COLOURS[b.n], () => { s.freeBallNominee = b.i; s.freeBallDeclined = false; closeModal(s); },false,{ball:b.n,selected:s.freeBallNominee===b.i}]),
        ['Play ball on instead', () => { s.freeBallNominee = null; s.freeBallDeclined = true; closeModal(s); },false,{role:'alternative'}]
      ]});
    } else if (m._gContext.ballOn === 252) {
      const choices = balls(s.g).filter(b => b.active && b.n > 1).map(b => [COLOURS[b.n], () => { s.nominatedColour = b.n; s.nominationSource = 'manual'; closeModal(s); },false,{ball:b.n,selected:s.nominatedColour===b.n}]);
      if(!needsDeclaration)choices.push(['Auto-detect from aim', () => { s.nominatedColour = null; s.nominationSource = null; closeModal(s); },false,{role:'alternative'}]);
      const touching=needsDeclaration==='touching';
      dialog(s,{kind:touching?'touching':'nomination',kicker:touching?'DECLARATION REQUIRED':'BALL ON',title:touching?'TOUCHING BALL':'Nominate Colour',layout:'balls',dismissible:true,
        message:touching?'Cue ball is touching a colour. Nominate your target first.':needsDeclaration?'Aim is ambiguous. Select your intended colour.':'Choose the colour to strike first.',choices});
    }
  }
  function takeSnapshot(s) {
    const g = s.g, m = g._model, w = g._simulator._world;
    return { serial: clone(w.serialize({ balls: [] })), context: { ...m._gContext }, balls: balls(g), scores: scores(m), players: m._players.map(p => ({pts:p.pts,penalty:p.penalty,brk:p.brk,maxbrk:p.maxbrk,shootingCount:p.shootingCount,scoreCount:p.scoreCount})), refResult: {...m._refResult}, nominatedColour: s.nominatedColour, nominationSource: s.nominationSource, freeBallNominee: s.freeBallNominee, freeBallAvailable:s.freeBallAvailable,freeBallDeclined:s.freeBallDeclined,touching:currentTouching(s) };
  }
  function choosePractice(s) {
    if (s.modal) return;
    dialog(s,{kind:'practice',title:'PRACTICE',layout:'rows',dismissible:true,cancelLabel:'CANCEL',choices:[
      ['Standard Frame',()=>{closeModal(s);startPractice(s,'standard');},false,{detail:'Full rack · official snooker scoring'}],
      ['Free Table',()=>{closeModal(s);startPractice(s,'custom');},false,{detail:'Custom ball placement · instant retry'}]
    ]});
  }
  function startPractice(s, mode) {
    const home = s.app._controllers.home;
    if (!['custom','standard'].includes(mode) || s.app._currentController !== home || home.state !== 3 || s.app._uiLayer?.isBlocked) return false;
    home._model.setSelectedAIIndex(-1);
    s.requestedPractice = mode;
    s.app.changeController('game');
    return true;
  }
  function practiceReady(s) {
    return Boolean(s.practice && s.app._currentController === s.g && s.g._model._gState === 4 && !s.shot && !s.g._uiLayer.isBlocked && s.g._activeSubControl?.name !== 'replay');
  }
  function canRetryPractice(s) { return practiceReady(s) && !s.placement && Boolean(s.practiceBefore); }
  function showPracticeResult(s) {
    const g=s.g,m=g._model,choices=[];
    if(canRetryPractice(s))choices.push(['Retry Last Shot',()=>retryPractice(s)]);
    choices.push(['New Rack',()=>{closeModal(s);m.reqReset(g._simulator);}]);
    choices.push(['Quit',()=>{closeModal(s);g._onQuitConfirm();}]);
    dialog(s,{kind:'practice-result',title:'Practice Complete',layout:'practice-actions',
      stats:[['SCORE',m._players[0].pts],['HIGH BREAK',m._players[0].maxbrk]],choices});
  }
  function practiceBounds(s) {
    // The stock model projects the ball centre onto the actual cloth polygon,
    // including the cut corners. Do not enlarge pocket openings with guessed circles.
    return {contains:(x,z)=>s.g._model.pointProjectionOnTable(x,s.g._simulator.spotY,z)};
  }
  function editableBalls(s) {
    return balls(s.g).map(b=>({...b,spot:{...s.g._simulator.getBallAtIndex(b.i).spot}}));
  }
  function placePracticeLayout(s, layout) {
    const sim = s.g._simulator;
    for (const b of layout) sim.resetBallPosition(sim.getBallAtIndex(b.i), b.active ? {x:b.x,y:sim.spotY,z:b.z} : null);
    sim.reset(false, true);
    sim._world.accumulator = 0;
  }
  function ensurePracticePanel(s) {
    if(s.editor)return;
    const changeLayout=layout=>{
      if(!practiceReady(s))return;
      if(!s.placement)openPracticeEditor(s);
      placePracticeLayout(s,layout);s.placement.changed=true;syncResponse(s);refreshPlacement(s);
    };
    s.editor=PCOLPractice.createEditor({document,window,container:s.shadow.querySelector('.practice-controls'),balls:editableBalls(s),
      onSelect:n=>{if(!s.placement&&!openPracticeEditor(s))return;selectPlacementBall(s,n);},
      onClear:()=>changeLayout(editableBalls(s).map(b=>({...b,active:b.n===0}))),
      onStandard:()=>changeLayout(editableBalls(s).map(b=>({...b,...b.spot,active:true}))),
      onCancel:()=>finishPracticeEditor(s,false)
    });
    const shortcut=e=>{
      if((e.key==='w'||e.key==='W'||e.key==='ArrowUp')&&practiceReady(s)&&!s.modal){
        e.preventDefault();e.stopImmediatePropagation();s.g._fpc.gotoState1();s.g._gView.canvas.focus();
      }else if(e.key==='Escape'&&s.placement){e.preventDefault();e.stopImmediatePropagation();finishPracticeEditor(s,false);}
    };
    const canvas=s.g._gView.canvas;
    canvas.addEventListener('keydown',shortcut,true);s.shadow.addEventListener('keydown',shortcut,true);
    s.removePracticeKeys=()=>{canvas.removeEventListener('keydown',shortcut,true);s.shadow.removeEventListener('keydown',shortcut,true);};
  }
  function destroyPracticePanel(s) {
    if(!s.editor)return;
    s.removePracticeKeys();s.editor.destroy();s.editor=null;
  }
  function openPracticeEditor(s) {
    if (s.practice !== 'custom' || !practiceReady(s) || s.modal || s.placement) return false;
    ensurePracticePanel(s);
    s.celebration.clear();s.practiceControlsHidden=false;
    s.placement={before:takeSnapshot(s),bounds:practiceBounds(s),selectedIndex:0,changed:false};
    const hand=s.g._subControl.inHand;
    hand._closeTip();hand._tipPopped=true;hand._firstLookToSet=true;
    s.g._activateSubControl('inHand');
    selectPlacementBall(s,1);
    render(s);
    return true;
  }
  function selectPlacementBall(s,number,index=null) {
    const bs=balls(s.g);
    const b=number===1?(index==null?bs.find(b=>b.n===1&&!b.active)||bs.find(b=>b.n===1):bs.find(b=>b.i===index)):bs.find(b=>b.n===number);
    s.placement.selectedIndex=b.i;
    refreshPlacement(s);
    s.g._gView.canvas.focus();
  }
  function refreshPlacement(s) {
    const b=s.g._simulator.getBallAtIndex(s.placement.selectedIndex),hand=s.g._subControl.inHand,view=s.g._gView;
    if(b.active)view.showRespotIcons(b.position);else view._respotIcon0.alpha=0;
    hand._needsUpdate=true;hand._isValidSpot=false;
    s.editor.update(editableBalls(s),b.index,true);
    view.requireRender();
  }
  function placeSelectedBall(s,position) {
    if(!practiceReady(s))return false;
    const bs=balls(s.g),b=bs.find(b=>b.i===s.placement.selectedIndex),candidate={...b,x:position.x,z:position.z};
    if(PCOLPractice.placementError(bs,candidate,s.placement.bounds))return false;
    const sim=s.g._simulator;
    sim.respotIndexXYZ(b.i,position.x,sim.spotY,position.z);
    sim.reset(false,true);
    s.placement.changed=true;
    syncResponse(s);
    // Continue taking reds from the tray until all fifteen are on the table.
    if(b.n===1&&!b.active&&sim.getBalls().some(b=>b.number===1&&!b.active))selectPlacementBall(s,1);else refreshPlacement(s);
    return true;
  }
  function finishPracticeEditor(s,keep) {
    const edit=s.placement;
    if(!edit)return false;
    s.placement=null;s.practiceControlsHidden=keep;
    if(!keep){restoreSnapshot(s,edit.before);return true;}
    if(edit.changed){
      s.practiceLayout=editableBalls(s);s.practiceBefore=null;s.lastResult=null;s.lastBefore=null;
      resetTurn(s);
      for(const p of s.g._model._players)p.clearScores();
      Object.assign(s.g._model._gContext,{playerIndex:0,nRounds:0,ballOn:65535,inHand:1});
      Object.assign(s.g._model._refResult,{score:0,foulCode:0});
      s.g._movieClip.erase();
    }
    s.g._gView.canvas.focus();
    syncResponse(s);
    return true;
  }
  function retryPractice(s) {
    if (!canRetryPractice(s)) return false;
    const before = s.practiceBefore;
    closeModal(s);
    s.celebration.clear(); s.practiceBefore = null; s.lastResult = null;
    s.g._movieClip.erase();
    restoreSnapshot(s,before);
    return true;
  }
  function restoreSnapshot(s,before) {
    const g=s.g,m=g._model,sim=g._simulator;
    resetTurn(s);
    sim._world.restore(before.serial);
    sim._world.accumulator = 0;
    sim._nPhxAwakened = sim._world.nAwakened;
    for (const b of sim.getBalls()) b.syncStates(0);
    sim.clearResult();
    Object.assign(m._gContext,before.context);
    Object.assign(m._refResult,before.refResult);
    before.players.forEach((p,i)=>{
      const target=m._players[i];
      target.pts=p.pts;target.penalty=p.penalty;target.brk=p.brk;target._maxBrk=p.maxbrk;target.shootingCount=p.shootingCount;target.scoreCount=p.scoreCount;
    });
    s.nominatedColour=before.nominatedColour;s.nominationSource=before.nominationSource;s.freeBallNominee=before.freeBallNominee;
    s.freeBallAvailable=Boolean(before.freeBallAvailable);s.freeBallDeclined=Boolean(before.freeBallDeclined);
    g._fpc.gotoState0(true);g._fpc.markForceUpdate();
    g._gView.syncBalls(sim.getBalls(),sim.evolution);
    syncResponse(s);
  }
  function completeStroke(s,shot,result) {
    const actor=shot.before.context.playerIndex,potted=[...s.g._simulator.result.pottedIndices],stats=s.resultStats;
    stats.stroke(actor,{thinkMs:shot.thinkMs,intent:null,potted,foulCode:result.foulCode});
    if(shot.localAI)s.recordAIOutcome?.(result);
    if(s.lastTrace!==shot.trace)s.lastTrace?.release?.();
    s.lastTrace=shot.trace;s.lastContacts=shot.contacts;s.lastBefore=shot.before;s.lastResult=result;
    if(s.practice)s.practiceBefore=shot.before;
    if(s.practice==='custom')s.practiceControlsHidden=false;
    if(!s.practice){
      const observation={...shot.observation,potted,foulCode:result.foulCode,points:result.score,thinkMs:shot.thinkMs};
      const after={balls:balls(s.g),rules:{...s.g._model._gContext,nominatedColour:s.nominatedColour,
        freeBallNominee:s.freeBallNominee,freeBallAvailable:s.freeBallAvailable,freeBallReview:s.freeBallReview},
        scores:scores(s.g._model),settings:{...s.aiSettings}};
      // The decision Worker classifies shot intent for the scorecard and learns from human shots.
      s.getLocalAI().analyzeStroke({observation,table:s.analysisTable(observation.before),after,actor,result}).then(analysis=>{
        stats.analyzeStroke(actor,{intent:analysis.intent,potted,foulCode:result.foulCode});
        if(s.resultStats===stats&&s.resultBox)PCOLFrameResult.render(s.resultBox,s.g._model._players,stats.snapshot());
      },()=>{});
    }
    s.shot=null;resetTurn(s);
  }
  function finishFreePractice(s) {
    const m=s.g._model,sim=s.g._simulator,shot=s.shot;
    shot.physical=false;
    const pottedCount=sim.result.pottedIndices.filter(i=>sim.getBallAtIndex(i).number>0).length;
    if(!sim.getBallAtIndex(0).active)m._locRef._liveRespotCueBall(sim);
    sim.reset(false,false);
    m._gContext.nRounds++;m._gContext.ballOn=65535;m._gContext.inHand=1;
    Object.assign(m._refResult,{score:0,foulCode:0});
    completeStroke(s,shot,{score:0,foulCode:0,pottedCount});
    syncResponse(s,m._refResult);
    return m;
  }
  function sample(s) {
    const shot = s.shot;
    if (!shot?.physical || s.predicting) return null;
    const sim=s.g._simulator,bs=sim.getBalls(),q=bs[0],p=q.position;
    const row=shot.trace.sample(bs);
    if (!row) { shot.overflow = true; return null; }
    for (const [index,watch] of shot.touchWatches) {
      if (!watch.initial) continue;
      const b=sim.getBallAtIndex(index);
      if (!b?.active || Math.hypot(p.x-b.position.x,p.y-b.position.y,p.z-b.position.z)>q.radius+b.radius+PCOLCore.TOUCH_EPS*2) watch.initial=false;
    }
    return row;
  }
  function recordSolvedContact(s, contact, ix, iy, iz, jx, jy, jz, closeSpeed) {
    const shot=s.shot;
    if (!shot?.physical || s.predicting || !(closeSpeed < -1e-6)) return;
    const q=contact.bi.number===0?contact.bi:contact.isSS && contact.bj.number===0?contact.bj:null;
    if (!contact.isSS) {
      const normal=contact.normal || contact.bj.normal;
      if (!q || contact.bj.end || contact.bj.tunnel || !normal || Math.abs(normal.y)>=.7) return;
      const gained=(q.v.x-ix)*normal.x+(q.v.y-iy)*normal.y+(q.v.z-iz)*normal.z;
      if (!(gained>1e-7)) return;
      const row=sample(s); if (!row) return;
      shot.contacts.push({t:row.t,kind:'cushion',evolution:s.g._simulator._world.evolution,x:row.x,y:row.y,z:row.z});
      for (const item of shot.touchWatches.values()) item.initial=false;
      return;
    }
    if (!q) {
      // A later ball can move the originally touching object without making
      // the initial play-away a push stroke. Track the source of the motion.
      const i=contact.bi,j=contact.bj;
      if(Math.hypot(i.v.x-ix,i.v.y-iy,i.v.z-iz)>1e-7){const watch=shot.touchWatches.get(i.index);if(watch)watch.initial=false;}
      if(Math.hypot(j.v.x-jx,j.v.y-jy,j.v.z-jz)>1e-7){const watch=shot.touchWatches.get(j.index);if(watch)watch.initial=false;}
      return;
    }
    const cueIsI=q===contact.bi,obj=cueIsI?contact.bj:contact.bi;
    const dx=obj.position.x-q.position.x,dy=obj.position.y-q.position.y,dz=obj.position.z-q.position.z;
    const length=Math.hypot(dx,dy,dz);
    const gained=length?((obj.v.x-(cueIsI?jx:ix))*dx+(obj.v.y-(cueIsI?jy:iy))*dy+(obj.v.z-(cueIsI?jz:iz))*dz)/length:0;
    if (!(gained>1e-7)) return;
    const row=sample(s); if (!row) return;
    const watch=shot.touchWatches.get(obj.index);
    const initialPush=watch?.initial;
    if (initialPush && !shot.pushedTouching.includes(obj.index)) shot.pushedTouching.push(obj.index);
    const before=shot.before;
    const target=before.context.ballOn===252 && before.nominatedColour?2**before.nominatedColour:before.context.ballOn;
    const allowed=before.touching.deemedHit || obj.index===before.freeBallNominee || PCOLCore.ballOnNumbers(target).includes(obj.number);
    const firstLegal=!shot.contacts.some(c=>c.ballIndex!=null && c.legal===false);
    shot.contacts.push({t:row.t,ballIndex:obj.index,evolution:s.g._simulator._world.evolution,x:row.x,y:row.y,z:row.z,legal:allowed && firstLegal});
    // Any subsequent rebound/cannon is no longer the initial striking action.
    if (!initialPush) for (const item of shot.touchWatches.values()) item.initial=false;
  }
  function aiColour(s, controller) {
    const m = s.g._model;
    if (m._gContext.ballOn !== 252) return;
    if(s.opponent?.getStatus().enabled && s.nominatedColour)return;
    const chosen = s.aiTarget;
    if (chosen != null && s.g._simulator.getBallAtIndex(chosen)?.number > 1) {
      s.nominatedColour = s.g._simulator.getBallAtIndex(chosen).number; return;
    }
    const dir = controller.getKissDir(), cue = s.g._simulator.getCueBallPosition();
    const choices = balls(s.g).filter(b => b.active && b.n > 1);
    choices.sort((a, b) => {
      const cost = p => { const dx = p.x - cue.x, dz = p.z - cue.z, l = Math.hypot(dx, dz); return 1 - (dx * dir.x + dz * dir.z) / (l || 1); };
      return cost(a) - cost(b);
    });
    s.nominatedColour = choices[0]?.n || 7;
  }
  function hookAI(s, ai) {
    if (!ai || s.aiHooks.has(ai)) return ai;
    s.aiHooks.add(ai);
    if (ai.checkRestart) wrap(ai,'checkRestart',original=>function(...args){
      const changed=original.apply(this,args);
      if(changed)s.opponent?.reset();
      return changed;
    },s.scenePatches);
    wrap(ai, 'step', original => function (...args) {
      if(s.opponent?.getStatus().enabled && s.ensureAITurn?.())return null;
      const result = s.getOpponent().step(this,original,args);
      if(result&&s.opponent.getStatus().enabled){
        const ctl=s.g._playerCtls.find(c=>c._ai===this);
        if(ctl&&!s.deliveryHooks.has(ctl)){
          s.deliveryHooks.add(ctl);
          // The native AI hardcodes setTipPercent(0,fbSpin). Render the prepared
          // side spin and launch the exact compiled vector used by the trial.
          wrap(ctl._stickCtl,'setTipPercent',original=>function(side,vertical){
            return original.call(this,s.opponent.getDelivery()?.shot.side??side,vertical);
          },s.scenePatches);
          wrap(ctl,'getStrokeVars',original=>function(...args){
            return s.opponent.getDelivery()?.stroke.slice()||original.apply(this,args);
          },s.scenePatches);
        }
      }
      if (result) s.aiTarget = Number.isInteger(result.ballBIndex) ? result.ballBIndex : null;
      return result;
    },s.scenePatches);
    return ai;
  }
  function restartAI(s) {
    const g=s.g;
    if(g._model._gState!==4)return;
    for(const ctl of g._playerCtls)if(ctl._ai && ctl.gPlayerIndex===g._model._gContext.playerIndex){
      ctl._shootingDelay=-1;ctl._aiThinkingRandomDelay=0;
      ctl.gotoState0(true);ctl._ai._simEvolution=-1;ctl._ai.checkRestart(g._simulator,g._model);
    }
  }
  function enableLocalAI(s,enabled) {
    s.getOpponent().setEnabled(enabled);
    syncAimGuide(s);
    s.turnManager?.cancel();s.preparedShot=null;s.aiPreparedMark=null;
    if(!enabled && s.pending && s.g._model._gContext.playerIndex!==s.g._fpc.gPlayerIndex)resolveFoul(s,'continue');
    if(!s.shot)restartAI(s);render(s);
    return enabled;
  }
  function localAIError(s,error) {
    if(/position changed|decision is stale/i.test(error.message)){
      s.turnManager?.cancel();s.opponent?.reset();restartAI(s);return;
    }
    if(s.modal || s.app._currentController!==s.g)return;
    const ui=dialog(s,{kind:'opponent-error',tone:'warning',kicker:'LOCAL AI',title:'Shot Selection Interrupted',choices:[
      ['Retry',()=>{closeModal(s);s.turnManager?.cancel();s.opponent.reset();restartAI(s);s.ensureAITurn?.();},true],
      ['Return to Table',()=>closeModal(s)]
    ]});
    const detail=PCOLDialogUI.details(document,'Details');detail.append(PCOLDialogUI.make(document,'p',null,error.message));ui.body.append(detail);
  }
  function showOpponent(s) {
    const fromHome=s.app._currentController===s.app._controllers.home;
    const profile=s.getLocalAI().getStatus().profile;
    const ui=dialog(s,{kind:'difficulty',title:'OPPONENT',dismissible:true,
      message:profile?'Local AI adapts to your recent shot profile.':'Adapts to your scoring & safety tempo.',choices:[
        [fromHome?'Start Match':'Resume',()=>{closeModal(s);if(fromHome)startEnhancedGame(s);},true]
      ]});
    const group=PCOLDialogUI.make(document,'div','difficulty-options');group.setAttribute('role','group');group.setAttribute('aria-label','Opponent level');
    const rows=[];
    function refresh(){for(const [button,value] of rows)button.setAttribute('aria-pressed',String(s.aiSettings.difficulty===value));syncAimGuide(s);render(s);}
    for(const [value,label,detail] of [['easy','Easy','Below your level'],['matched','Matched','Matches your level'],['challenge','Challenge','Above your level']]){
      const button=PCOLDialogUI.make(document,'button','difficulty-option');button.type='button';
      button.append(PCOLDialogUI.make(document,'strong',null,label),PCOLDialogUI.make(document,'small',null,detail));
      button.onclick=()=>{if(s.aiSettings.difficulty===value)return;s.aiSettings.difficulty=value;s.turnManager?.cancel();s.opponent?.reset();s.preparedShot=null;s.aiPreparedMark=null;if(!s.shot)restartAI(s);refresh();};
      rows.push([button,value]);group.append(button);
    }
    ui.body.append(group);refresh();
  }
  function resetTurn(s) { s.turnManager?.cancel();s.aiPreparedMark=null;s.preparedShot=null;s.nominatedColour = null; s.nominationSource = null; s.freeBallNominee = null; s.freeBallAvailable = false; s.freeBallReview = false; s.freeBallDeclined = false; s.aiTarget = null; }
  function updateFreeBall(s, result) {
    if (!(result.score < 0) || !s.g._model._gContext.ballOn) return;
    const m = s.g._model, sim = s.g._simulator;
    const options = m._gContext.inHand > 0 ? { inHand: true } : {};
    const bs = balls(s.g);
    let test = PCOLCore.isSnookered(bs, m._gContext.ballOn, undefined, options);
    if (options.inHand) {
      const d = m._locRef._dArea, radius = sim.ballRadius;
      // A single legal clear position disproves a snooker in hand. Failure to
      // find one is NOT proof; that case remains an explicit referee decision.
      search: for (let ring = 0; ring <= 8; ring++) for (let j = 0; j <= 32; j++) {
        const angle = -Math.PI / 2 + j * Math.PI / 32, distance = d._radius * ring / 8;
        const cue = { x: d._center.x + distance * (d._arcDir.x * Math.cos(angle) + d._diameterDir.x * Math.sin(angle)), y: d._center.y + radius, z: d._center.z + distance * (d._arcDir.z * Math.cos(angle) + d._diameterDir.z * Math.sin(angle)), r: radius };
        if (bs.some(b => b.active && b.n > 0 && Math.hypot(b.x-cue.x,b.z-cue.z) <= 2 * radius + 1e-6)) continue;
        const candidate = PCOLCore.isSnookered(bs, m._gContext.ballOn, cue);
        if (candidate.snookered === false) { test = { ...candidate, inHandWitness: cue }; break search; }
      }
    }
    s.freeBallAvailable = test.snookered === true;
    s.freeBallReview = test.snookered == null;
    s.freeBallAssessment = test;
  }
  function syncResponse(s, result) {
    const m = s.g._model, sim = s.g._simulator;
    m._response(sim, result);
  }
  function startBlackDecider(s) {
    const g=s.g,m=g._model,sim=g._simulator;
    const black=sim.getBalls().find(b=>b.number===7);
    // Move White first so it cannot occupy the Black spot during re-spotting.
    m._locRef._liveRespotCueBall(sim);
    sim.respotIndexDefault(black.index);
    for(const player of m._players)player.brk=0;
    Object.assign(m._gContext,{ballOn:128,inHand:2});
    s.concessionTurn=null;s.concessionPrompt=null;
    const drawWinnerIndex=Math.random()<.5?0:1;
    s.blackDecider={drawWinnerIndex,firstPlayerIndex:null};
    showBlackDecider(s,drawWinnerIndex,firstPlayerIndex=>{
      s.blackDecider.firstPlayerIndex=firstPlayerIndex;
      m._gContext.playerIndex=firstPlayerIndex;
      s.opponent?.reset();
      for(const ctl of g._playerCtls)if(ctl._ai)ctl._ai._simEvolution=-1;
      closeModal(s);
      syncResponse(s);
    });
  }
  function showBlackDecider(s,drawWinnerIndex,start){
    const g=s.g,m=g._model;
    const label=index=>s.hotseat?`Player ${index+1}`:index===g._fpc.gPlayerIndex?'You':'Opponent';
    const humanChooses=s.hotseat || drawWinnerIndex===g._fpc.gPlayerIndex;
    const choices=humanChooses?[
      [s.hotseat?`${label(drawWinnerIndex)} Plays First`:'Play First',()=>start(drawWinnerIndex),true],
      [s.hotseat?`${label(1-drawWinnerIndex)} Plays First`:'Pass First',()=>start(1-drawWinnerIndex)]
    ]:[['Start Decider',()=>start(drawWinnerIndex),true]];
    dialog(s,{kind:'tie-break',kicker:'RE-SPOTTED BLACK',title:'Re-spotted Black',
      message:`${scores(m).join(' – ')} tied. ${label(drawWinnerIndex)} won the toss${humanChooses?' to choose break.':' and plays first.'}`,choices});
  }
  function resolveFoul(s, action) {
    const pending = s.pending;
    if (!pending || (action==='restore'&&!pending.miss)) return false;
    const g=s.g,m=g._model,sim=g._simulator,ctx=m._gContext;
    if(action==='continue'&&ctx.playerIndex===g._fpc.gPlayerIndex){
      ctx.ballOn=pending.result.nextBallOn;
      if(!s.freeBallReview&&awardEarlyFrame(s,pending.offender,false)){commitMissChoice(s,pending,'continue');return true;}
      pending.folded=true;render(s);
      if(!s.modal)g._gView.canvas.focus();
      return true;
    }
    if(!['again','restore','continue'].includes(action))throw new Error('Unknown foul decision');
    const warn=commitMissChoice(s,pending,action);
    s.pending=null;
    if(s.modal)closeModal(s);
    s.concessionTurn=null;s.concessionPrompt=null;
    if(action!=='continue')resetTurn(s);
    if(action==='restore'){
      sim._world.restore(pending.before.serial);
      sim._world.accumulator=0;sim._nPhxAwakened=sim._world.nAwakened;
      for(const b of sim.getBalls())b.syncStates(0);
      g._gView.syncBalls(sim.getBalls(),sim.evolution);sim.clearResult();
      ctx.playerIndex=pending.offender;ctx.ballOn=pending.before.context.ballOn;
      // The actual position from which the previous stroke was played is fixed.
      ctx.inHand=0;
    }else{
      ctx.ballOn=pending.result.nextBallOn;
      if(action==='again'){
        ctx.playerIndex=pending.offender;ctx.inHand=pending.result.requiresInHand?2:0;
        // A D placement made solely for inspection belongs to the incoming player.
        if(pending.handSpot){const {x,y,z}=pending.handSpot;sim.respotIndexXYZ(0,x,y,z);g._gView.syncBalls(sim.getBalls(),sim.evolution);}
      }
    }
    for(const c of g._playerCtls)if(c._ai)c._ai._simEvolution=-1;
    const pts=scores(m),leader=pts[0]===pts[1]?null:pts[0]>pts[1]?0:1;
    if(!s.missReplay&&(action==='continue'||ctx.playerIndex!==leader)&&awardEarlyFrame(s,pending.offender,false))return true;
    if(warn){
      const paused=g._paused;g._paused=true;syncResponse(s);g._paused=paused;
      showMissWarning(s);
    }else{syncResponse(s);offerConcession(s,pending.offender);}
    return true;
  }
  function buildFoulChoices(s,p) {
    const panel=s.ui['foul-options'],group=document.createElement('div');group.className='choices';
    group.setAttribute('aria-label','Foul options');
    const cause=document.createElement('p');cause.className='foul-cause';
    for(const reason of description(p.result.foulCode).split(' · ')){
      const part=document.createElement('span');part.textContent=reason;cause.append(part);
    }
    function choice(key,label,detail,action){
      const b=document.createElement('button'),title=document.createElement('strong'),hint=document.createElement('small');
      b.type='button';b.setAttribute('data-action',key);title.textContent=label;hint.textContent=detail;b.append(title,hint);
      b.onclick=()=>{if(s.pending===p&&!s.modal)action();};group.append(b);
    }
    choice('continue','Play On','Confirm on stroke',()=>resolveFoul(s,'continue'));
    choice('again','Play Again',s.hotseat?'Player '+(p.offender+1):'Opponent',()=>resolveFoul(s,'again'));
    if(p.miss)choice('restore','Replace','Reset position',()=>resolveFoul(s,'restore'));
    if(p.reviewMiss){
      choice('review','Call Miss','Replace balls',()=>{p.miss=true;resolveFoul(s,'restore');});
    }
    panel.append(cause,group);
    const warning=p.fullBall&&p.miss&&p.missFailures>=2?'Final warning: next miss loses frame.':'';
    const review=p.reviewMiss?(p.reviewReason==='in-hand'?'Check if a clear shot exists from the D.':'Confirm whether full effort was made.'):'';
    if(warning||review){const note=document.createElement('div');note.className='foul-notice';note.textContent=warning||review;panel.append(note);}
  }
  function offerFoul(s) {
    const p=s.pending,g=s.g;
    if(g._model._gContext.playerIndex!==g._fpc.gPlayerIndex){
      if(s.opponent?.getStatus().enabled){s.ensureAITurn();return;}
      resolveFoul(s,'continue');return;
    }
    if(p.result.requiresInHand){const {x,y,z}=g._simulator.getBallAtIndex(0).position;p.handSpot={x,y,z};}
    if(!s.freeBallReview)offerConcession(s,p.offender);
    else render(s);
  }
  function finishStroke(s, jumpDecision) {
    const g = s.g, m = g._model, sim = g._simulator, shot = s.shot;
    if (!shot) throw new Error('No pre-stroke snapshot');
    if(!shot.rulingEvidence){
      sample(s);shot.physical=false;
      const firstContact=shot.contacts.find(c=>c.ballIndex!=null);
      const firstHits=firstContact?[...new Set(shot.contacts.filter(c=>c.ballIndex!=null&&c.evolution===firstContact.evolution&&Math.hypot(c.x-firstContact.x,c.y-firstContact.y,c.z-firstContact.z)<1e-5).map(c=>c.ballIndex))]:[];
      shot.rulingEvidence={firstHits,jump:PCOLCore.evaluateJump(shot.trace,shot.before.balls,shot.contacts,sim.ballRadius),
        balls:balls(g),potted:[...sim.result.pottedIndices],outOfBounds:[...sim.result.outOfBoundsIndices]};
    }
    const evidence=shot.rulingEvidence;
    let firstHits=evidence.firstHits,jump={...evidence.jump};
    const oldMask = shot.before.context.ballOn;
    if ((jump.indeterminate || shot.overflow) && !jump.foul && jumpDecision === undefined) {
      dialog(s,{kind:'jump-verdict',kicker:'REFEREE',title:'Jump Foul?',choices:[
        ['Legal Shot', () => { closeModal(s); finishStroke(s, false); }, true],
        ['Call Jump Foul', () => { closeModal(s); finishStroke(s, true); }]
      ]});
      return m;
    }
    if(jumpDecision!==undefined)jump.refereeDecision=jumpDecision;
    if(!shot.adjudication||shot.adjudication.jumpDecision!==jumpDecision)shot.adjudication={jumpDecision,result:PCOLCore.adjudicate({
      ballOn:oldMask,nominatedColour:shot.before.nominatedColour,freeBallNominee:shot.before.freeBallNominee,
      balls:evidence.balls,firstHits,potted:evidence.potted,outOfBounds:evidence.outOfBounds,jumpFoul:jump.foul||jumpDecision===true,
      touchingAtStart:shot.before.touching.indices,pushedTouching:shot.pushedTouching,cueStrikes:shot.cueStrikes})};
    let result={...shot.adjudication.result};
    if(shot.reviewResult?.status==='corrected'){result={...shot.reviewResult.result};jump=shot.reviewResult.jump;firstHits=shot.reviewResult.firstHits;}
    if(result.foulCode&&!shot.rulingAccepted&&shot.before.context.playerIndex===g._fpc.gPlayerIndex&&!s.practice&&!s.hotseat&&s.opponent?.getStatus().enabled){
      const resume=()=>{if(s.shot!==shot||shot.rulingAccepted)return;shot.rulingAccepted=true;closeModal(s);finishStroke(s,jumpDecision);};
      const names=firstHits.map(i=>COLOURS[shot.before.balls.find(b=>b.i===i).n]).join(', ')||'None';
      const pots=sim.result.pottedIndices.map(i=>COLOURS[shot.before.balls.find(b=>b.i===i).n]).join(', ')||'None';
      const show=()=>dialog(s,{kind:'foul-verdict',kicker:'FOUL',title:`Penalty ${result.penalty}`,message:description(result.foulCode),
        stats:[['BALL ON',COLOURS[result.ballOnUsed]||ballOnLabel(oldMask)],['FIRST HIT',names],['POTTED',pots]],choices:[['Accept',resume,true],...(!shot.appealed?[
        ['Appeal',async()=>{
          if(shot.appealed||s.shot!==shot)return;
          shot.appealed=true;
          dialog(s,{kind:'review',kicker:'REFEREE REVIEW',title:'Reviewing Shot',message:'Replaying physics trace…',busy:true});
          const evidence={snapshot:shot.before.replay,stroke:shot.actualStroke,original:result,
            balls:balls(g),potted:[...sim.result.pottedIndices],outOfBounds:[...sim.result.outOfBoundsIndices]};
          let review;
          try{review=await s.getLocalAI().reviewRuling(evidence);}
          catch(error){review={status:'inconclusive',reason:'Review inconclusive; original ruling stands.',error:error.message};}
          if(s.shot!==shot)return;
          shot.reviewResult=review;
          dialog(s,{kind:'review-result',kicker:'REFEREE REVIEW',title:review.status==='corrected'?'Ruling Corrected':'Original Ruling Stands',
            message:review.reason,choices:[['Continue',resume,true]]});
        }]
      ]:[])]});
      show();return m;
    }
    const ctx = m._gContext, offender = ctx.playerIndex, breakBefore = m._players[offender].brk;
    ctx.ballOn = result.nextBallOn;
    ctx.inHand = result.requiresInHand ? 2 : 0;
    sim._world.useStrictMode = true;
    if (result.respots.length) m._locRef._liveRespot(result.respots, [], sim);
    if (result.requiresInHand) m._locRef._liveRespotCueBall(sim);
    // Rebuild contact islands after spotting, exactly as the simulator's normal response does.
    const judgement = m._refResult;
    judgement.score = result.score; judgement.foulCode = result.foulCode;
    ctx.nRounds++;
    if (result.score > 0) { m._players[offender].pts += result.score; m._players[offender].brk += result.score; m._players[offender].scoreCount++; }
    else { m._players[offender].penalty += result.score; m._players[offender].brk = 0; ctx.playerIndex = (offender + 1) % m._players.length; }
    const breakScore=m._players[offender].brk;
    s.resultStats.score(offender,breakBefore,breakScore);
    if ((breakBefore < 100 && breakScore >= 100) ||
        (breakScore === 147 && breakBefore < 147) || (breakScore === 155 && breakBefore < 155)) {
      s.celebration.show({ playerLabel: s.hotseat ? `Player ${offender + 1}` : m._players[offender].displayName, breakScore });
    }
    const blackFrame=PCOLCore.blackFrameOutcome({ballOn:oldMask,balls:shot.before.balls,score:result.score,scores:scores(m),respottedBlack:!!s.blackDecider});
    if(blackFrame){
      result.frameOutcome=blackFrame;
      result.continueBreak=false;
      if(blackFrame==='respot'){
        result.nextBallOn=ctx.ballOn=128;
        result.requiresInHand=true;ctx.inHand=2;
      }else{ctx.ballOn=0;ctx.inHand=0;s.blackDecider=null;}
    }
    completeStroke(s,shot,{...result,jump,firstHits});
    const replay=s.missReplay?.offender===offender?s.missReplay:null;
    s.missReplay=null;
    if(blackFrame==='respot'){startBlackDecider(s);requestRender(s);return m;}
    if(result.score>=0&&awardEarlyFrame(s,offender,result.continueBreak,judgement)){requestRender(s);return m;}
    if (result.score < 0 && ctx.ballOn && m._players.length > 1) {
      updateFreeBall(s,result);
      const maximum = PCOLCore.remainingPoints(shot.before.balls,oldMask,{freeBall:shot.before.freeBallAvailable&&!shot.before.freeBallDeclined});
      const beforeDiff = Math.abs(shot.before.scores[0] - shot.before.scores[1]);
      const afterScores = scores(m), afterDiff = Math.abs(afterScores[0] - afterScores[1]);
      const settled=balls(g),afterMaximum=PCOLCore.remainingPoints(settled,ctx.ballOn,{freeBall:s.freeBallAvailable});
      const needsSnookers = beforeDiff > maximum || afterDiff > afterMaximum;
      // The straight segment between these endpoints stays inside the convex playing bed.
      // At a pocket jaw leave an unproven path for the referee instead of awarding a frame.
      const interior=p=>Math.abs(p.x-sim.ground.centerPosition.x)+sim.ballRadius<sim.ground.size.x/2&&
        Math.abs(p.z-sim.ground.centerPosition.z)+sim.ballRadius<sim.ground.size.z/2&&
        [-1,1].every(dx=>[-1,1].every(dz=>m.pointProjectionOnTable(p.x+dx*sim.ballRadius,sim.spotY,p.z+dz*sim.ballRadius)));
      const evidence={before:shot.before,result:{...result,firstHits},repeat:!!replay,isPathClear:(from,to)=>interior(from)&&interior(to)};
      const ruling=PCOLCore.assessMiss({...evidence,needsSnookers});
      if(!replay&&s.freeBallReview&&beforeDiff<=maximum&&afterDiff>afterMaximum&&afterDiff<=PCOLCore.remainingPoints(settled,ctx.ballOn,{freeBall:true})){
        ruling.withFreeBall=PCOLCore.assessMiss({...evidence,needsSnookers:false});
      }
      if(replay?.warned&&ruling.miss){
        s.frameEnd={reason:'three-miss',winner:1-offender,loser:offender,round:ctx.nRounds,scores:afterScores};
        s.pending=null;s.concessionTurn=null;s.concessionPrompt=null;s.opponent?.reset();ctx.ballOn=0;ctx.inHand=0;
        syncResponse(s,judgement);requestRender(s);return m;
      }
      s.pending={offender,before:shot.before,result,...ruling,fullBall:replay?true:ruling.fullBall,missFailures:replay?replay.failures+1:1};
      // Bind the incoming controller before inspecting the table; the native foul message is closed below.
      const previousPaused = g._paused;
      g._paused = true;
      syncResponse(s, judgement);
      g._paused = previousPaused;
      offerFoul(s);
      g._uiLayer?.closeMessage();
    } else { syncResponse(s, judgement); offerConcession(s, offender); }
    requestRender(s);
    return m;
  }
  const HOME_TIERS=[
    ['ai1','easy','EASY',3.5,'Relaxed pace · forgiving play','easy'],
    ['ai2','matched','MATCHED',6.5,'Adapts to your standard','normal'],
    ['ai3','challenge','CHALLENGE',9,'Sharper potting & safety','hard']
  ];
  const homeNativeCSS=tokens=>`
    .pcol-dif-box,.game-box.message-box{${tokens}}
    .game-box.message-box{background:var(--pc-slab-solid);color:var(--pc-text);border-radius:var(--pc-r);box-shadow:0 18px 46px rgb(0 0 0 / 54%),inset 0 0 0 1px var(--pc-line-soft)}
    .game-box.message-box:has(>.box-head.error-copy){box-shadow:inset 0 2px var(--pc-foul),0 18px 46px rgb(0 0 0 / 54%),inset 0 0 0 1px var(--pc-line-soft)}
    .game-box.message-box:has(>.box-head.error-copy) :is(.box-head,.box-body-copy){text-align:center}
    .game-box.message-box>.box-head.error-copy{color:var(--pc-foul-text);letter-spacing:.08em}
    .game-box.message-box .box-body-copy{color:var(--pc-text-strong);letter-spacing:.03em}
    @media(max-height:560px){.game-side-menu.pcol-side-menu{top:12%}.game-side-menu.pcol-side-menu>:not(:last-child){margin-bottom:.85rem}.game-side-menu.pcol-side-menu .label-div-420{font-size:3.2rem;line-height:3.2rem}}
    .game-box.pcol-dif-box{width:min(29.25rem,calc(100% - 24px));background:var(--pc-slab-solid);border-radius:2px;box-shadow:0 24px 60px rgb(0 0 0 / 58%),inset 0 0 0 1px var(--pc-line-soft)}
    .pcol-dif-box>.box-head{padding:20px 24px 15px;text-align:center;color:var(--pc-text-strong);border-bottom:1px solid var(--pc-line)}
    .pcol-dif-box>.box-body{height:auto;max-height:min(68dvh,24rem)}
    .pcol-dif-box .difficulty-item{position:relative;display:flex;align-items:center;justify-content:space-between;gap:16px;height:88px;padding:0 28px;transition:background-color .15s ease,box-shadow .15s ease}
    .pcol-dif-box .difficulty-item:nth-child(odd){background:rgb(255 248 232 / 3%)}
    .pcol-dif-box .difficulty-item+.difficulty-item{border-top:1px solid var(--pc-line-soft)}
    .pcol-dif-box .difficulty-item .ai-name{position:static;display:flex;align-items:center;font:700 32px/1 var(--pc-display);letter-spacing:.05em;text-transform:uppercase}
    .pcol-dif-box .difficulty-item .easy{color:var(--pc-level-1)}.pcol-dif-box .difficulty-item .normal{color:var(--pc-level-2)}.pcol-dif-box .difficulty-item .hard{color:var(--pc-level-3)}
    .pcol-dif-box .difficulty-item .diff-label{position:static;display:grid;justify-items:end;gap:6px;pointer-events:none;min-width:0}
    .pcol-dif-box .diff-dot{color:var(--pc-muted);border-color:currentColor}
    .pcol-dif-box .diff-dot-full{background:currentColor}
    .pcol-dif-box .diff-dot-half{background:linear-gradient(to right,currentColor 50%,transparent 50%) border-box}
    .pcol-dif-box .difficulty-item .diff-desp{font:500 14px/1.25 var(--pc-font);color:var(--pc-soft);letter-spacing:.03em}
    .pcol-dif-box .difficulty-item[data-selected="true"]{background:rgb(240 168 48 / 7%);box-shadow:inset 3px 0 var(--pc-amber)}
    @media(hover:hover){.pcol-dif-box .difficulty-item:not(.disabled):hover{background:rgb(255 244 218 / 9%);color:var(--pc-text-strong);box-shadow:inset 3px 0 var(--pc-amber)}}
    .pcol-dif-box>.box-foot{padding:15px 24px 16px;border-top:1px solid var(--pc-line)}
    .pcol-dif-box>.box-foot>.default-button{border-radius:2px;background:var(--pc-key);color:var(--pc-on-key);transition:background-color .14s ease,color .14s ease}
    @media(hover:hover){.pcol-dif-box>.box-foot>.default-button:enabled:hover{background:#0b0a05;color:var(--pc-key);box-shadow:inset 0 0 0 1px var(--pc-line)}}
    @media(max-width:440px){.pcol-dif-box .difficulty-item{height:78px;padding:0 16px;gap:10px}.pcol-dif-box .difficulty-item .ai-name{font-size:26px}.pcol-dif-box .diff-dot{width:13px;height:13px}.pcol-dif-box .diff-dots>:not(:last-child){margin-right:3px}.pcol-dif-box .difficulty-item .diff-desp{font-size:13px}}
    @media(pointer:coarse){.pcol-dif-box>.box-foot>.default-button{min-height:44px}}
  `;
  function syncHome(s,uiLayer){
    const homeCtl=s.app._controllers?.home;
    if(!uiLayer)return;
    ensureNativeStyle(s);
    const menu=uiLayer.getRegisteredUI?.('hmMainMenu')||homeCtl?._homeMainMenu;
    if(menu&&!menu.__pcolEnhanced&&Array.isArray(menu._bns)&&menu._bns.length===3&&menu.element){
      const Bn=menu._bns[0]?.constructor;
      if(typeof Bn==='function'){
        menu.__pcolEnhanced=true;
        const duo=new Bn(menu,'duo play',3,false);
        menu.element.classList.add('pcol-side-menu');
        menu.element.insertBefore(duo.element,menu._bns[1].element);
        menu._bns.splice(1,0,duo);
        const rebuildTween=()=>{
          menu._tween=menu._createTween();
          menu._tween.onUpdateRequired(()=>menu.requireUpdate());
          if(menu.isActive)menu._tween.play();
        };
        rebuildTween();
        patches.push(()=>{
          delete menu.__pcolEnhanced;menu.element.classList.remove('pcol-side-menu');duo.element.remove();
          const idx=menu._bns.indexOf(duo);if(idx>=0)menu._bns.splice(idx,1);
          rebuildTween();
        });
      }
    }
    const difBox=uiLayer.getRegisteredBox?.('hmDifBox')||uiLayer._registeredBox?.hmDifBox;
    if(difBox?.element){
      const el=difBox.element,body=el.querySelector?.('.box-body');
      if(body&&!el.__pcolEnhanced){
        const saved=body.innerHTML;el.__pcolEnhanced=true;el.classList.add('pcol-dif-box');
        for(const [sid,,label,lvl,desc,tone] of HOME_TIERS){
          const row=body.querySelector(`section[data-sid="${sid}"]`);
          if(!row)continue;
          const nameEl=row.querySelector('.ai-name'),dotsEl=row.querySelector('.diff-dots'),despEl=row.querySelector('.diff-desp');
          if(nameEl){nameEl.className=`ai-name ${tone}`;nameEl.textContent=label;}
          if(dotsEl){let h='',rem=lvl;for(let i=0;i<10;i++,rem--)h+=rem>.5?'<div class="diff-dot diff-dot-full"></div>':rem>0?'<div class="diff-dot diff-dot-half"></div>':'<div class="diff-dot"></div>';dotsEl.innerHTML=h;}
          if(despEl)despEl.textContent=desc;
        }
        patches.push(()=>{delete el.__pcolEnhanced;el.classList.remove('pcol-dif-box');body.innerHTML=saved;});
      }
      for(const [sid,key] of HOME_TIERS){
        const row=el.querySelector?.(`section[data-sid="${sid}"]`);
        if(row)row.setAttribute('data-selected',String(s.aiSettings.difficulty===key));
      }
    }
  }

  function attach(app, require) {
    if (active?.app === app) return active;
    if (active) throw new Error('A different PCOL instance is already attached');
    if (app.constructor.VERSION !== '0.1.0.03152018') throw new Error('Unsupported PCOL build');
    const g = app._controllers.game, m = g._model, sim = g._simulator, world = sim._world;
    if (!m.reportPlayerStroke || !world.serialize || !world.restore || !world.internalStep) throw new Error('PCOL structure changed');
    const s = active = { app, g, hotseat: false, requestedHotseat: false, shot: null, predicting: 0, nominatedColour: null, freeBallNominee: null, freeBallAvailable: false, freeBallDeclined: false, pending: null, modal: false, conceded: null, concessionTurn: null, concessionPrompt: null, blackDecider: null, aiHooks: new WeakSet(), lastTrace: [], lastContacts: [] };
    s.celebration = PCOLCelebration.create({ document, window, host: document.documentElement });
    s.resultStats=PCOLFrameResult.create();
    s.practice=null;s.requestedPractice=null;s.practiceBefore=null;s.practiceLayout=null;s.openEditorOnReady=false;s.placement=null;s.practiceControlsHidden=false;s.refHooks=new WeakSet();s.deliveryHooks=new WeakSet();
    s.scenePatches=[];
    hookColourRespots(s);
    API.app = app;
    let trial = null, search = null, localAI = null;
    s.aiSettings={skill:'strong',difficulty:'matched',engine:'local'};s.requestedEnhanced=false;
    s.computePacing={sliceMs:8,delayMs:2};
    s.localSync=window.localStorage?.getItem(LOCAL_SYNC_KEY)==='1';
    s.recording=typeof GM_getValue==='function'?GM_getValue(RECORD_SHOTS_KEY,true):window.localStorage?.getItem(RECORD_SHOTS_KEY)!=='0';
    s.setRecording=enabled=>{
      s.recording=!!enabled;
      if(typeof GM_setValue==='function')GM_setValue(RECORD_SHOTS_KEY,s.recording);
      else window.localStorage?.setItem(RECORD_SHOTS_KEY,s.recording?'1':'0');
      render(s);
    };
    const getTrial = () => {
      if(trial)return trial;
      trial=PCOLTrial.create({game:g,factories:require.m,
      isReady:() => app._currentController===g && m._gState===4 && !s.shot && !s.modal && !s.placement && (!s.pending||s.turnManager?.getStatus().busy) && !s.conceded && !s.frameEnd,
      getRules:() => ({...m._gContext,nominatedColour:s.nominatedColour,nominationSource:s.nominationSource,freeBallNominee:s.freeBallNominee,
        freeBallAvailable:s.freeBallAvailable,freeBallReview:s.freeBallReview,freeBallDeclined:s.freeBallDeclined,scores:scores(m),respottedBlack:!!s.blackDecider})});
      if(s.computePacing)trial.setPacing(s.computePacing);
      return trial;
    };
    API.trial = {snapshot:() => getTrial().snapshot(),compile:shot => getTrial().compile(shot),
      simulate:(shot,options) => getTrial().simulate(shot,options),simulateAim:options => getTrial().simulateAim(options),
      simulateFrom:(parent,shot,options) => getTrial().simulateFrom(parent,shot,options),
      cancel:() => trial?.cancel(),getStatus:() => trial?.getStatus() || {busy:false,initialized:false,lastResult:null}};
    const getSearchState=before => {
        const ground=sim.ground;
        const d=m._locRef._dArea;
        const current=before.balls.map(b=>({i:b.i,n:b.n,r:b.r,active:b.active,x:b.x,y:b.y,z:b.z}));
        return {balls:current,rules:before.rules,touching:PCOLCore.touchingStatus({balls:current,...before.rules}),
          ...s.aiSettings,scores:before.rules.scores,remainingPoints:PCOLCore.remainingPoints(current,before.rules.ballOn,{freeBall:!!before.rules.freeBallAvailable&&!before.rules.freeBallDeclined}),
          skillPlayerIndex:!s.practice&&!s.hotseat&&s.opponent?.getStatus().enabled?1-g._fpc.gPlayerIndex:undefined,
          opponentPlayerIndex:!s.practice&&!s.hotseat&&s.opponent?.getStatus().enabled?g._fpc.gPlayerIndex:null,
          opponentGuideMode:'native',
          dArea:d&&{center:{x:d._center.x,y:sim.spotY,z:d._center.z},arcDir:{x:d._arcDir.x,z:d._arcDir.z},diameterDir:{x:d._diameterDir.x,z:d._diameterDir.z},radius:d._radius},
          pockets:g._gView.playArea.pockets.map(p=>({x:p.position.x,z:p.position.z,r:p.radius,
            normal:{x:p.normal.x,z:p.normal.z},maxHalfOpen:p.maxHalfOpen})),
          bounds:{minX:ground.centerPosition.x-ground.size.x/2,maxX:ground.centerPosition.x+ground.size.x/2,
            minZ:ground.centerPosition.z-ground.size.z/2,maxZ:ground.centerPosition.z+ground.size.z/2}};
      };
    s.analysisTable=getSearchState;
    const makeSearch = adapter => PCOLSearch.create({getTrial:()=>adapter||getTrial(),geometry:PCOLSearchGeometry,
      policy:PCOLTacticalPolicy,brain:PCOLTacticalBrain,skill:PCOLShotSkill,getState:getSearchState,development:PCOLDevelopment,
      continuation:PCOLContinuation.create({geometry:PCOLSearchGeometry,policy:PCOLTacticalPolicy,core:PCOLCore,development:PCOLDevelopment,skill:PCOLShotSkill})});
    // The standalone localhost arena owns its controller; no new player logic runs on the original site.
    if(DEVELOPMENT && ['127.0.0.1','localhost'].includes(window.location.hostname) && new URLSearchParams(window.location.search).has('codexArena'))
      API.codexHost={version:VERSION,build:BUILD_ID,getTrial,makeSearch,getState:getSearchState,
        captureInitial:()=>{if(m._players.length!==2||m._gContext.ballOn!==2||!sim.ground)throw new Error('Initial table not ready');
          return PCOLTrial.create({game:g,factories:require.m,isReady:()=>true,
            getRules:()=>({...m._gContext,scores:scores(m),nominatedColour:null,nominationSource:null,freeBallNominee:null,freeBallAvailable:false,freeBallReview:false,freeBallDeclined:false,respottedBlack:false})}).snapshot();},
        skill:PCOLShotSkill,core:PCOLCore,geometry:PCOLSearchGeometry,policy:PCOLTacticalPolicy,brain:PCOLTacticalBrain,
        development:PCOLDevelopment,turnOptions:PCOLTurnOptions.create({geometry:PCOLSearchGeometry,core:PCOLCore}),
        createClient:PCOLLocalAI.create,createTurnManager:PCOLTurnManager.create,
        freeze:()=>{g._paused=true;s.host?.remove();},game:g};
    const getSearch = () => search || (search = makeSearch());
    API.search = {run:options=>getSearch().run(options),cancel:()=>search?.cancel(),
      getStatus:()=>search?.getStatus() || {busy:false,lastResult:null}};
    const localTools=DEVELOPMENT && ['127.0.0.1','localhost'].includes(window.location.hostname);
    if(localTools)API.bench=PCOLBench.create({version:VERSION,getTrial,makeSearch,getState:getSearchState,skill:PCOLShotSkill,
      capture:()=>{const snapshot=getTrial().snapshot();return {snapshot,state:getSearchState(snapshot)};}});
    if(localTools)API.arena=PCOLArena.create({version:VERSION,build:BUILD_ID,getTrial,makeSearch,getState:getSearchState,
      capture:()=>({snapshot:getTrial().snapshot()}),skill:PCOLShotSkill,core:PCOLCore,geometry:PCOLSearchGeometry,policy:PCOLTacticalPolicy,
      turnOptions:PCOLTurnOptions.create({geometry:PCOLSearchGeometry,core:PCOLCore}),
      createRecorder:PCOLMatchRecorder.create,createClient:PCOLLocalAI.create,createTurnManager:PCOLTurnManager.create});
    s.recordAIOutcome=result=>localAI?.recordOutcome(result);
    const profileStore=PCOLPlayerProfileStore.createBrowser({version:VERSION,storage:window.localStorage,syncEnabled:s.localSync,onChange:()=>requestRender(s)});
    s.setLocalSync=value=>{s.localSync=!!value;window.localStorage?.setItem(LOCAL_SYNC_KEY,s.localSync?'1':'0');
      void profileStore.setSyncEnabled(s.localSync);requestRender(s);};
    s.getLocalAI = () => localAI || (localAI = PCOLDecisionClient.create({getTrial,getState:getSearchState,onChange:()=>requestRender(s),
      savedProfile:profileStore.get(),loadProfile:()=>profileStore.ready,
      onProfile:profile=>profileStore.save(profile),
      getContext:()=>({ballOn:m._gContext.ballOn,playerIndex:m._gContext.playerIndex,nRounds:m._gContext.nRounds,scores:scores(m),
        nominatedColour:s.nominatedColour,freeBall:{available:s.freeBallAvailable,nominee:s.freeBallNominee},
        skill:s.aiSettings.skill,lastOutcome:s.lastResult&&{actor:s.lastBefore?.context.playerIndex,round:m._gContext.nRounds,score:s.lastResult.score,foulCode:s.lastResult.foulCode},
        remainingPoints:PCOLCore.remainingPoints(balls(g),m._gContext.ballOn,{freeBall:!!s.freeBallAvailable&&!s.freeBallDeclined}),breakScore:m._players[m._gContext.playerIndex]?.brk||0,
        balls:balls(g).filter(b=>b.active).map(b=>({i:b.i,n:b.n,x:b.x,z:b.z}))})}));
    s.getOpponent = () => s.opponent || (s.opponent = PCOLLocalOpponent.create({game:g,
      decide:async()=>{
        let result;
        if(s.preparedShot){result=s.preparedShot;s.preparedShot=null;}
        else result=await s.getLocalAI().decide({cooperativeYield:true});
        considerAIConcession(s,getSearchState(getTrial().snapshot()),result);
        return result;
      },getSnapshot:()=>getTrial().snapshot(),cancelDecision:()=>localAI?.cancel(),
      prepareCandidate:candidate=>{
        const shot=PCOLShotSkill.perturb(candidate.shot,candidate.skill);
        const compiled=getTrial().compile(shot);
        s.getLocalAI().rememberDelivery(getTrial().snapshot(),candidate,shot);
        return {...candidate,shot,stroke:compiled.stroke,actual:compiled.actual};
      },
      nominate:candidate=>{
        if(m._gContext.ballOn===252){s.nominatedColour=candidate.nominatedColour||candidate.outcome.nominatedColour;s.nominationSource='manual';}
      },
      canThink:()=>app._currentController===g && m._gState===4 && thinkingAllowed(s) && !s.pending && !s.conceded && !s.frameEnd && !s.hotseat && !s.turnManager?.getStatus().busy &&
        m._gContext.playerIndex!==g._fpc.gPlayerIndex && !sim.getBalls().some(b=>b.active&&!b.asleep),
      canDeliver:()=>app._currentController===g && m._gState===4 && !g._paused && !s.modal && !s.pending && !s.conceded && !s.frameEnd &&
        !s.hotseat && m._gContext.playerIndex!==g._fpc.gPlayerIndex && !sim.getBalls().some(b=>b.active&&!b.asleep),
      onChange:()=>requestRender(s),onError:error=>localAIError(s,error)}));
    s.turnManager=s.getLocalAI().createTurnManager({getPending:()=>s.pending,
      commit:(choice,kind,reason,source)=>{
        if(kind==='foul'){resolveFoul(s,choice.action);return;}
        if(choice.position){
          const p=choice.position;
          if(!m._locRef.projectionInSideValidRegion(p.x,p.y,p.z)||sim.touchBalls(0,p))throw new Error('AI cue placement is no longer legal');
          m.reqRespotCueball({x:p.x,y:sim.spotY,z:p.z},sim);
        }
        s.freeBallNominee=choice.nominee??null;s.freeBallDeclined=choice.nominee==null;
        if(choice.state.rules.nominatedColour){s.nominatedColour=choice.state.rules.nominatedColour;s.nominationSource='manual';}
        if(choice.candidate?.nominatedColour){s.nominatedColour=choice.candidate.nominatedColour;s.nominationSource='manual';}
        s.aiPreparedMark=m._gContext.nRounds+':'+m._gContext.playerIndex;
        if(choice.candidate)s.preparedShot={candidate:choice.candidate,reason,source};
        restartAI(s);
      },onError:error=>localAIError(s,error),onChange:()=>requestRender(s)});
    localAI.setPacing(s.computePacing);
    if(API.codexHost)API.codexHost.getDecisionClient=()=>s.getLocalAI();
    s.ensureAITurn=()=>{
      // Most ticks belong to human observation or live physics. Exit before
      // allocating status snapshots or looking up any turn geometry.
      if(app._currentController!==g||m._gState!==4||s.shot||m._gContext.playerIndex===g._fpc.gPlayerIndex||s.hotseat||s.conceded||s.frameEnd||!thinkingAllowed(s)||!s.opponent?.getStatus().enabled)return false;
      const turn=s.turnManager.getStatus();
      if(turn.busy||turn.failed)return true;
      if(s.freeBallReview){
        dialog(s,{kind:'free-verdict',kicker:'OPPONENT IN HAND · D',title:'FREE BALL',message:'Is the ball on snookered from every legal spot in the D?',choices:[
          ['No Free Ball',()=>confirmFreeBall(s,false),true],
          ['Award Free Ball',()=>confirmFreeBall(s,true)]
        ]});return true;
      }
      const mark=m._gContext.nRounds+':'+m._gContext.playerIndex;
      const needs=s.pending||(m._gContext.inHand>0&&s.aiPreparedMark!==mark)||
        (s.freeBallAvailable&&s.freeBallNominee==null&&!s.freeBallDeclined)||
        (currentTouching(s).requiresColourDeclaration&&s.nominationSource!=='manual');
      if(needs){s.turnManager.run();return true;}return false;
    };
    API.ai={setEnabled:enabled=>enableLocalAI(s,enabled),decide:options=>s.getLocalAI().decide(options),
      cancel:()=>{s.turnManager.cancel();s.opponent?.reset();localAI?.cancel();},
      getStatus:()=>({...(localAI?.getStatus()||{busy:false,phase:'idle'}),profileStorage:profileStore.getStatus(),turn:s.turnManager.getStatus(),settings:{...s.aiSettings},opponent:s.opponent?.getStatus()||{enabled:false}})};
    API.profile={getStatus:()=>({...profileStore.getStatus(),recording:s.recording}),exportLog:()=>profileStore.exportLog(),
      setRecording:s.setRecording,setSyncEnabled:s.setLocalSync};
    s.getOpponent().setEnabled(false);
    patches.push(() => {API.arena?.cancel();finishProfileFrame(s,'uninstalled');
      profileStore.dispose();
      s.turnManager.cancel();s.opponent?.reset();localAI?.dispose({permanent:true});search?.cancel();trial?.dispose();
      clearSceneHooks(s);releaseStrokeHistory(s);});
    if (require?.c?.[30]?.exports) wrap(require.c[30].exports, 'getFoulDescription', () => description);
    wrap(app, 'onCurrentControllerStateChanged', original => function (...args) { const r = original.apply(this, args); if (app._currentController !== g) s.celebration.clear(); render(s); return r; });
    wrap(g, '_activateSubControl', original => function (...args) {
      if(s.placement && args[0]!=='inHand'){
        finishPracticeEditor(s,args[0]==='gaming');
        if(args[0]==='gaming')return;
      }
      syncAimGuide(s);
      const r = original.apply(this,args); if (args[0] === 'replay') s.celebration.clear();
      if(s.practice==='custom')render(s);else requestRender(s);return r;
    });
    wrap(g,'_onModelResponse',original=>function(...args){
      if(s.placement){g._gView.syncBalls(sim.getBalls(),sim.evolution);g._gView.requireRender();return;}
      return original.apply(this,args);
    });
    wrap(g,'exit',original=>function(...args){API.arena?.cancel();finishProfileFrame(s,'exited');s.turnManager.cancel();s.opponent?.reset();localAI?.dispose();search?.cancel();trial?.dispose();trial=null;search=null;
      if(s.placement)finishPracticeEditor(s,false);destroyPracticePanel(s);releaseStrokeHistory(s);clearSceneHooks(s);return original.apply(this,args);});
    wrap(g._fpc,'gotoState1',original=>function(...args){
      if(s.practice==='custom'){if(s.placement)finishPracticeEditor(s,true);s.practiceControlsHidden=true;render(s);}
      return original.apply(this,args);
    });
    wrap(g._fpc,'gotoState0',original=>function(...args){
      const r=original.apply(this,args);
      if(s.practice==='custom'&&m._gState===4&&!s.shot&&!s.placement){s.practiceControlsHidden=false;render(s);}
      return r;
    });
    const hand=g._subControl.inHand;
    // The turn cue or the practice shelf already owns placement instructions.
    wrap(hand,'_showTip',()=>function(){this._tipPopped=true;});
    wrap(hand,'_onActvate',original=>function(...args){
      const r=original.apply(this,args);this._tipPopped=true;
      if(s.placement)this._firstLookToSet=true;
      return r;
    });
    wrap(m,'isValidInHandPositionUnderRay',original=>function(origin,direction,simulator,spot){
      if(!s.placement)return original.call(this,origin,direction,simulator,spot);
      if(!this._locRef.intersectionRayValidRegionPlane(origin,direction,spot))return false;
      spot.y=simulator.spotY;
      const bs=balls(s.g),b=bs.find(b=>b.i===s.placement.selectedIndex);
      return !PCOLPractice.placementError(bs,{...b,x:spot.x,z:spot.z},s.placement.bounds);
    });
    wrap(m,'reqRespotCueball',original=>function(position,simulator){
      s.touchingCache=null;
      return s.placement?placeSelectedBall(s,position):original.call(this,position,simulator);
    });
    wrap(g,'updateActing',original=>function(...args){
      shotThinkingTime(s);s.ensureAITurn();
      const r=original.apply(this,args);
      // Wait until the stock first-play controls dialog has been closed.
      if(s.openEditorOnReady && practiceReady(s)){s.openEditorOnReady=false;ensurePracticePanel(s);render(s);}
      return r;
    });
    s.syncHomeNativeUI=()=>syncHome(s,app._uiLayer);
    const home=app._controllers.home;
    if (home) {
      if(typeof home.action==='function')wrap(home,'action',original=>function(...args){s.syncHomeNativeUI();return original.apply(this,args);});
      if(typeof home._onDifficultyItemClick==='function')wrap(home,'_onDifficultyItemClick',original=>function(sid){
        const hit=HOME_TIERS.find(t=>t[0]===sid);
        if(hit){s.aiSettings.difficulty=hit[1];s.requestedEnhanced=true;return original.call(this,'ai3');}
        return original.call(this,sid);
      });
      wrap(home,'_confirmMenuClick',original=>function(...args){
        if(this._homeMainMenu.clickedIndex===3)return startHotseat(s);
        if(this._homeMainMenu.clickedIndex===1)return choosePractice(s);
        if(this._homeMainMenu.clickedIndex===0)s.syncHomeNativeUI();
        return original.apply(this,args);
      });
    }
    wrap(m, 'asyncLaunch', original => function (ready) {
      s.celebration.clear();
      s.turnCue.reset();
      s.missReplay=null;
      finishProfileFrame(s,'restarted');
      s.resultStats=PCOLFrameResult.create();s.resultBox=null;
      clearSceneHooks(s);releaseStrokeHistory(s);
      localAI?.clearPlan();localAI?.resetExperience();s.aiConcessionMark=null;s.adaptiveFrameDone=false;
      s.hotseat = s.requestedHotseat;
      s.requestedHotseat = false;
      s.getOpponent().setEnabled(s.requestedEnhanced);s.requestedEnhanced=false;
      destroyPracticePanel(s);s.practiceControlsHidden=false;
      s.practiceBefore=null;s.practiceLayout=null;s.openEditorOnReady=false;
      return original.call(this, payload => {
        if (s.hotseat) {
          const first = this._players[0], Player = first.constructor;
          const info = { ...first._userInfo };
          // Copy profile data: changing these frame labels must not rename the saved user.
          first._userInfo = { ...info, displayName: 'Player 1' };
          this._players.push(new Player({ ...info, userId: 'pcol-local-player-2', displayName: 'Player 2' }, Player.PLAYER_TYPE_USER));
        } else if (this._players.length > 1 && s.opponent?.getStatus().enabled && this._players[1]?._userInfo) {
          const hit = HOME_TIERS.find(t => t[1] === s.aiSettings.difficulty);
          if (hit) this._players[1]._userInfo = { ...this._players[1]._userInfo, displayName: hit[2] + ' AI' };
        }
        s.practice=this._players.length===1?(s.requestedPractice||'standard'):null;
        s.requestedPractice=null;s.openEditorOnReady=s.practice==='custom';
        hookColourRespots(s);
        for(const c of g._playerCtls)hookAI(s,c._ai);
        ready(payload);
      });
    });
    wrap(g, '_showResult', original => function (...args) {
      finishProfileFrame(s,'finished');
      if(s.practice)return showPracticeResult(s);
      const r = original.apply(this, args);
      s.resultBox=this._uiLayer._registeredBox.duoResultBox;
      const pts=scores(m),winner=s.frameEnd?.winner??s.conceded?.winnerIndex??(pts[0]===pts[1]?null:pts[0]>pts[1]?0:1);
      PCOLFrameResult.render(s.resultBox,m._players,s.resultStats.snapshot(),{
        winner,reason:s.frameEnd?.reason||(s.conceded?'concession':null),hotseat:s.hotseat,human:g._fpc.gPlayerIndex
      });
      return r;
    });
    wrap(m, 'getLocalAIInstance', original => function (...args) { return hookAI(s, original.apply(this, args)); });
    for (const c of g._playerCtls) hookAI(s, c._ai);
    wrap(m, 'getContext', original => function (key) {
      if (key === 'ballOn' && this._gState === 4) {
        if (s.freeBallNominee != null) return 2 ** sim.getBallAtIndex(s.freeBallNominee).number;
        if (this._gContext.ballOn === 252 && s.nominatedColour) return 2 ** s.nominatedColour;
      }
      return original.call(this, key);
    });
    wrap(m, 'reportPlayerStroke', original => function (player) {
      // Always re-read live geometry at the authoritative execution boundary.
      s.touchingCache=null;
      if (s.modal || s.placement || s.conceded || !this._gContext.ballOn || this._gState !== 4 || this._gContext.playerIndex !== player) return false;
      const takeover=s.pending;
      if(takeover){
        if(g._paused||player!==g._fpc.gPlayerIndex)return false;
        this._gContext.ballOn=takeover.result.nextBallOn;
      }
      const controller = g._playerCtls.find(c => c.gPlayerIndex === player);
      if (player === g._fpc.gPlayerIndex) {
        if (s.freeBallReview || (s.freeBallAvailable && s.freeBallNominee == null && !s.freeBallDeclined)) { chooseBall(s); return false; }
        if (currentTouching(s).requiresColourDeclaration && s.nominationSource !== 'manual') { s.nominatedColour=null; s.nominationSource=null; chooseBall(s,'touching'); return false; }
        if (this._gContext.ballOn === 252 && !s.nominatedColour) {
          const inferred = PCOLCore.inferColour(balls(g),controller?.getKissDir?.());
          if (inferred.colour == null) { chooseBall(s,true); return false; }
          s.nominatedColour = inferred.colour; s.nominationSource = 'auto';
        }
      } else {
        if(s.opponent?.getStatus().enabled && !s.opponent.verifyStroke(controller))return false;
        aiColour(s, controller);
      }
      const thinkMs=shotThinkingTime(s,true),before = takeSnapshot(s);
      if(player===g._fpc.gPlayerIndex&&s.opponent?.getStatus().enabled&&!s.practice&&!s.hotseat){
        before.replay={sceneId:sim.sceneId,serial:before.serial,
          rules:{...before.context,scores:before.scores,nominatedColour:before.nominatedColour,nominationSource:before.nominationSource,
            freeBallNominee:before.freeBallNominee,freeBallAvailable:s.freeBallAvailable,freeBallDeclined:s.freeBallDeclined,respottedBlack:!!s.blackDecider},
          balls:sim.getBalls().map(b=>({i:b.index,n:b.number,r:b.radius,mass:b.mass,active:b.active,
            x:b.position.x,y:b.position.y,z:b.position.z,spot:{x:b.spot.x,y:b.spot.y,z:b.spot.z},
            transient:{rfPower:b.rfPower,rfDir:{x:b.rfDir.x,y:b.rfDir.y,z:b.rfDir.z},penetration:b.penetration,
              peneOffset:{x:b.peneOffset.x,y:b.peneOffset.y,z:b.peneOffset.z},collisionMask:b.collisionMask}}))};
      }
      const accepted = original.call(this, player);
      if (accepted) { if(takeover){commitMissChoice(s,takeover,'continue');s.pending=null;}
        s.celebration.clear(); s.concessionTurn = null; s.concessionPrompt = null; s.shot = { before, trace: PCOLShotTrace.create(sim.getBalls(),{cap:15001}), contacts: [], physical: false, localAI:player!==g._fpc.gPlayerIndex&&!s.hotseat&&!!s.opponent?.getStatus().enabled, touchWatches:new Map(before.touching.indices.map(i=>[i,{initial:true}])), pushedTouching:[] };
        if(before.replay)s.shot.actualStroke=Array.from(controller.getStrokeVars());
        s.shot.thinkMs=thinkMs;
        const observation={actor:player,controller:s.recording&&player===g._fpc.gPlayerIndex&&!s.hotseat&&!s.practice?'human':'other',guideMode:'native',practice:!!s.practice,
          before:{balls:before.balls,rules:{...before.context,nominatedColour:before.nominatedColour,freeBallNominee:before.freeBallNominee}},
          stroke:Array.from(controller.getStrokeVars()),power:controller.strokePower};
        s.shot.observation=observation;
        render(s); }
      return accepted;
    });
    wrap(sim, 'stroke', original => function (...args) {
      const r = original.apply(this, args);
      if (!s.predicting && s.shot) {
        s.shot.physical = true;
        const cue=this.getBallAtIndex(0);
        for (const [i,watch] of s.shot.touchWatches) {
          const obj=this.getBallAtIndex(i),dx=obj.position.x-cue.position.x,dy=obj.position.y-cue.position.y,dz=obj.position.z-cue.position.z;
          const distance=Math.hypot(dx,dy,dz);
          if (distance && (cue.v.x*dx+cue.v.y*dy+cue.v.z*dz)/distance < -1e-6) watch.initial=false;
        }
        sample(s);
      }
      return r;
    });
    // Existing resting contacts bypass presolve. Actual solver impulses detect
    // both first physical hits and directly pushing an initially touching ball.
    wrap(world.solver,'solveContact',original=>function (contact) {
      if(!s.shot||s.predicting)return original.call(this,contact);
      // The native engine emits one instantaneous tip impulse. Count actual
      // additional impulses, never infer a second strike from ball proximity.
      if(s.shot&&!s.predicting&&contact===world.tipContact&&contact.getCloseSpeed() < -1e-6)s.shot.cueStrikes=(s.shot.cueStrikes||0)+1;
      const recording=s.shot.physical && (contact.bi.number===0 || contact.isSS&&(contact.bj.number===0||s.shot.touchWatches.size>0));
      if(!recording)return original.call(this,contact);
      const i=contact.bi.v,j=contact.isSS?contact.bj.v:null;
      const ix=i.x,iy=i.y,iz=i.z,jx=j?.x,jy=j?.y,jz=j?.z,closeSpeed=contact.getCloseSpeed();
      const r=original.call(this,contact);
      recordSolvedContact(s,contact,ix,iy,iz,jx,jy,jz,closeSpeed);
      return r;
    });
    wrap(world, 'predict', original => function (...args) { s.predicting++; try { return original.apply(this, args); } finally { s.predicting--; } });
    wrap(world, 'internalStep', original => function (...args) { const r = original.apply(this, args); if(s.shot?.physical&&!s.predicting)sample(s); return r; });
    // Native _rebuildEnvironment copies __internalStep__ into internalStep;
    // it does not call one through the other. Hook both entry references so
    // scene reloads keep exactly one end-of-step sample, as before.
    wrap(world, '__internalStep__', original => function (...args) { const r = original.apply(this, args); if(s.shot?.physical&&!s.predicting)sample(s); return r; });
    wrap(m, '_locRoundResultResponse', original => function (...args) {
      if (s.practice==='custom' && s.shot) return finishFreePractice(s);
      if (this._gContext.ballOn === 65535 || !s.shot) return original.apply(this, args);
      return finishStroke(s);
    });
    wrap(m, '_onResetResponse', original => function (...args) {
      s.turnCue.reset();
      s.missReplay=null;
      finishProfileFrame(s,'restarted');
      s.resultStats=PCOLFrameResult.create();s.resultBox=null;
      s.opponent?.reset();localAI?.cancel();localAI?.clearPlan();localAI?.resetExperience();s.adaptiveFrameDone=false;
      if(s.placement)finishPracticeEditor(s,false);
      s.practiceControlsHidden=false;
      s.celebration.clear();
      releaseStrokeHistory(s);s.aiConcessionMark=null;
      s.pending = null; s.shot = null; s.conceded = null;s.frameEnd=null; s.concessionTurn = null; s.concessionPrompt = null; s.blackDecider=null; resetTurn(s); if (s.modal) closeModal(s);
      return original.apply(this,args);
    });
    // Refresh the available table actions after placement or a turn change.
    wrap(m, '_response', original => function (...args) {
      s.touchingCache=null;
      if(args[1]==='restart' && s.practice==='custom'){
        const layout=s.practiceLayout||editableBalls(s).map(b=>({...b,active:b.n===0}));
        placePracticeLayout(s,layout);
        this._gContext.ballOn=65535;this._gContext.inHand=1;
      }
      syncHotseat(s); const r = original.apply(this, args);
      if(s.practice==='custom')render(s);else requestRender(s);return r;
    });
    mount(s);
    return s;
  }
  const API = window.PCOLPatch = {
    version: VERSION, core: PCOLCore, attach,
    getStatus: () => active ? { attached: true, version: VERSION, mode: active.hotseat ? 'hotseat' : active.g._model._players.length > 1 ? 'ai' : 'practice', practice:active.practice, canRetryPractice:canRetryPractice(active), context: { ...active.g._model._gContext }, score: scores(active.g._model), pending: active.pending && { offender: active.pending.offender, miss: active.pending.miss, reviewMiss: active.pending.reviewMiss }, freeBallAvailable: active.freeBallAvailable, freeBallReview: active.freeBallReview, freeBallAssessment: active.freeBallAssessment, nominatedColour: active.nominatedColour, nominationSource: active.nominationSource, freeBallNominee: active.freeBallNominee, touching:currentTouching(active), concession: concessionInfo(active), conceded: active.conceded, frameEnd: active.frameEnd || null, lastResult: active.lastResult, traceSamples: active.lastTrace.length } : { attached: false, version: VERSION },
    startHotseat: () => active && startHotseat(active),
    startPractice: mode => active && startPractice(active,mode),
    editPractice: () => active && openPracticeEditor(active),
    retryPractice: () => active && retryPractice(active),
    chooseBall: () => active && chooseBall(active),
    resolveFoul: action => active && resolveFoul(active, action),
    concede: () => active && concedeFrame(active),
    uninstall: () => { if(active?.placement)finishPracticeEditor(active,false);if(active)destroyPracticePanel(active);if (active?.modal) closeModal(active); active?.celebration.destroy(); active?.host?.remove(); for (const undo of patches.reverse()) undo(); active = null; delete window.PCOLPatch; }
  };
  function instrument(chunk) {
    const modules = chunk?.[1], original = modules?.[10];
    if (typeof original !== 'function' || original.__pcolRuleHook) return;
    const factory = function (module, exports, require) {
      const result = original.apply(this, arguments), App = exports.default;
      if (App?.prototype?.launch && !App.prototype.launch.__pcolRuleHook) {
        const launch = App.prototype.launch;
        const hooked = function (...args) { try { attach(this, require); } catch (e) { console.error('[PCOL rules patch]', e); } return launch.apply(this, args); };
        hooked.__pcolRuleHook = true; App.prototype.launch = hooked;
        patches.push(() => { if (App.prototype.launch === hooked) App.prototype.launch = launch; });
      }
      return result;
    };
    factory.__pcolRuleHook = true;
    factory.__pcolNativeSource = original.toString();
    modules[10] = factory;
    patches.push(() => { if (modules[10] === factory) modules[10] = original; });
  }
  const queue = window.webpackJsonp = window.webpackJsonp || [];
  queue.forEach(instrument);
  let downstream = queue.push;
  const descriptor = Object.getOwnPropertyDescriptor(queue, 'push');
  Object.defineProperty(queue, 'push', {
    configurable: true,
    get() {
      // Capture each downstream value: webpack keeps a reference to the old push.
      const next = downstream;
      return function (...chunks) { chunks.forEach(instrument); return next.apply(this, chunks); };
    },
    set(value) { downstream = value; }
  });
  patches.push(() => { if (descriptor) Object.defineProperty(queue, 'push', { ...descriptor, value: downstream }); else { delete queue.push; queue.push = downstream; } });
})();

})();
