/* Isolated full-shot runner. This function is stringified into a dedicated worker. */
function PCOLTrialWorker(options) {
  'use strict';
  const listen=options?.listen!==false;
  const scheduler=options?.scheduler||(typeof PCOLComputeScheduler!=='undefined'?PCOLComputeScheduler.create():null);
  let active=null;
  let setup = null;
  const requireModules = sources => {
    const cache = Object.create(null);
    function req(id) {
      if (cache[id]) return cache[id].exports;
      if (typeof sources[id] !== 'string') throw new Error('Missing physics module ' + id);
      const mod = cache[id] = {exports:{}};
      new Function('return (' + sources[id] + ')')()(mod, mod.exports, req);
      return mod.exports;
    }
    req.o = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
    req.d = (exports, key, getter) => {
      if (!req.o(exports,key)) Object.defineProperty(exports,key,{enumerable:true,get:getter});
    };
    req.r = exports => {
      if (typeof Symbol !== 'undefined' && Symbol.toStringTag) Object.defineProperty(exports,Symbol.toStringTag,{value:'Module'});
      Object.defineProperty(exports,'__esModule',{value:true});
    };
    req.n = mod => {
      const getter = mod && mod.__esModule ? () => mod.default : () => mod;
      req.d(getter,'a',getter); return getter;
    };
    return req;
  };
  const clock = () => performance.now();
  const centres = world => world.balls.map(b => ({i:b.index,n:b.number,active:b.active,x:b.position.x,y:b.position.y,z:b.position.z,r:b.radius}));

  function init(message) {
    if(active)throw Object.assign(new Error('A trial is already running'),{code:'busy'});
    if(!message.modules || !message.geometry || !message.geometry.data || !(message.stepSize>0) || !Number.isFinite(message.stepSize) || !Number.isInteger(message.maxIter) || message.maxIter<1 || message.maxIter>100)throw new Error('Invalid worker initialization');
    const req=requireModules(message.modules),MeshBody=req(84),mesh=new MeshBody(message.geometry.data);
    mesh.id=message.geometry.id;
    for(const group of mesh.groups) {
      const nt=message.geometry.data[group.name].nt;
      if(nt) {
        const uv=req(80),table=uv.createNTableWithImgData({width:0,height:0,data:[]});
        Object.assign(table,nt);uv.extendPolyGroup(group,table);
      }
    }
    // Native collision/contact state belongs to each World, not MeshBody.
    // Polygon._size is only a deterministic lazy geometry cache. Reuse this
    // worker-owned geometry, but keep balls, solver and all contacts per shot.
    setup={req,mesh,compiler:message.compiler,stepSize:message.stepSize,maxIter:message.maxIter};
    return {ready:true};
  }

  function createCompiler() {
    if(!setup || !setup.compiler)throw new Error('Native trial compiler is not initialized');
    return PCOLTrialShot.createCompiler(setup.compiler,setup.req);
  }

  function preservePinkRespot(ref) {
    const original=ref._liveRespotColorBalls;
    ref._liveRespotColorBalls=function(list,sim) {
      if(!list.some(b=>b.number===6))return original.call(this,list,sim);
      const clearance=1.05*sim.ballRadius,reserved=new Set();
      for(let i=list.length-1;i>=0;i--) {
        const b=list[i];reserved.add(b.number);
        if(!sim.touchBalls(b.index,b.spot,clearance)){list.splice(i,1);sim.respotIndexDefault(b.index);}
      }
      list.sort((a,b)=>a.number-b.number);
      const colours=sim.getBalls().filter(b=>b.number>=2).sort((a,b)=>b.number-a.number);
      for(const spotBall of colours) {
        if(!list.length)break;
        const b=list[list.length-1];
        if(!reserved.has(spotBall.number)&&!sim.touchBalls(b.index,spotBall.spot,clearance))sim.resetBallPosition(list.pop(),spotBall.spot);
      }
      while(list.length) {
        const b=list.pop();
        if(b.number!==6){original.call(this,[b],sim);continue;}
        const ground=sim.ground,margin=sim.ballRadius+2*PCOLCore.CONTACT_EPS;
        const minX=ground.centerPosition.x-ground.size.x/2+margin,maxX=ground.centerPosition.x+ground.size.x/2-margin;
        const bs=sim.getBalls().map(b=>({i:b.index,active:b.active,x:b.position.x,y:b.position.y,z:b.position.z,r:b.radius}));
        const x=PCOLCore.pinkRespotX(bs,{i:b.index,...b.spot,r:b.radius},minX,maxX);
        if(x===null)throw new Error('No legal pink-ball respot position');
        sim.resetBallXYZ(b,x,b.spot.y,b.spot.z);
      }
    };
  }

  function createSimulation(message,workClock=clock) {
    if (!setup) throw new Error('Worker is not initialized');
    const {snapshot,stroke} = message, options = message.options || {};
    if (!snapshot || !snapshot.serial || !Array.isArray(snapshot.balls) || !snapshot.rules) throw new Error('Invalid trial snapshot');
    if ((!Array.isArray(stroke) && !ArrayBuffer.isView(stroke)) || stroke.length !== 8 || !Array.from(stroke).every(Number.isFinite)) throw new Error('Invalid trial stroke');
    const started = clock(),workStarted=workClock(),req = setup.req;
    const World=req(39), Ball=req(49), Simulator=req(50), Solver=req(21);
    const world = new World();
    world.stepSize=setup.stepSize;
    world.solver=new Solver();
    world.solver.maxIter=setup.maxIter;
    world.setMeshBody(setup.mesh);
    for (const b of snapshot.balls) {
      if (b.i !== world.balls.length || !(b.r>0) || !(b.mass>0) || !b.spot) throw new Error('Invalid ball configuration');
      world.addBall(new Ball(b.n,b.r,b.mass,b.spot.x,b.spot.y,b.spot.z,b.i));
    }
    world.reset();
    world.deserialize(snapshot.serial);
    for(const source of snapshot.balls) {
      const transient=source.transient;
      if(!transient)continue;
      const ball=world.balls[source.i];
      for(const key of ['rfPower','penetration','collisionMask']) {
        if(transient[key]!==undefined)ball[key]=transient[key];
      }
      for(const key of ['rfDir','peneOffset']) {
        if(transient[key])ball[key].copy(transient[key]);
      }
    }
    const sim=new Simulator('trial',world,null);
    sim._syncList.ballRadius=world.balls[0].radius;
    sim._sceneId=snapshot.sceneId || 'tigerClubSno';
    sim._spotY=sim.ground.centerPosition.y+sim.ballRadius;
    if(options.scenarioBalls)for(const b of options.scenarioBalls){
      const ball=world.balls[b.i];
      if(b.active!==false)sim.respotIndexXYZ(b.i,b.x,b.y,b.z);
      else ball.active=false;
    }
    if (options.cuePosition != null) {
      const position=options.cuePosition;
      if (!['x','y','z'].every(key=>Number.isFinite(position[key]))) throw new Error('Invalid trial cue position');
      sim.respotIndexXYZ(0,position.x,position.y,position.z);
    }
    const before=centres(world), rules={...snapshot.rules},custom=rules.ballOn===65535;
    // A banked colour shot must declare its target before physics, rather than
    // trying to infer a colour from the initial ray toward a cushion.
    if (options.nominatedColour != null) {
      const colour=options.nominatedColour;
      if(rules.ballOn!==252 || !Number.isInteger(colour) || colour<2 || colour>7 ||
        (rules.nominatedColour && rules.nominatedColour!==colour) ||
        !before.some(b=>b.active && b.n===colour)) throw new Error('Invalid trial colour nomination');
      rules.nominatedColour=colour;rules.nominationSource='manual';
    }
    const reviewReasons=[];
    let touching=PCOLCore.touchingStatus({balls:before,...rules});
    if(!custom) {
      if(rules.freeBallReview)reviewReasons.push('Free-ball decision requires review.');
      if(rules.freeBallAvailable && rules.freeBallNominee==null && !rules.freeBallDeclined)reviewReasons.push('Nominate or decline the available free ball.');
      if(touching.requiresColourDeclaration && rules.nominationSource!=='manual')reviewReasons.push('Touching colour requires manual nomination.');
      if(rules.ballOn===252 && !rules.nominatedColour && !touching.requiresColourDeclaration) {
        const inferred=PCOLCore.inferColour(before,{x:stroke[3],z:stroke[5]});
        if(inferred.colour) {
          rules.nominatedColour=inferred.colour;rules.nominationSource='auto';
          touching=PCOLCore.touchingStatus({balls:before,...rules});
        } else reviewReasons.push('Colour nomination is ambiguous.');
      }
    }
    const watches=new Map(touching.indices.map(i=>[i,{initial:true}]));
    const trace=PCOLShotTrace.create(world.balls,{cap:15000,seconds:true}), contacts=[], pushedTouching=[];
    try {
    let overflow=false,recording=false,steps=0,simulatedSeconds=0,cueStrikes=0;
    function sample() {
      const row=trace.sample(world.balls,simulatedSeconds);
      if(!row){overflow=true;return null;}
      const cue=world.balls[0],q=cue.position;
      for(const [i,watch] of watches) {
        const b=world.balls[i],p=b.position;
        if(watch.initial && (!b.active || Math.hypot(q.x-p.x,q.y-p.y,q.z-p.z)>cue.radius+b.radius+PCOLCore.TOUCH_EPS*2)) watch.initial=false;
      }
      return row;
    }
    function record(contact,vix,viy,viz,vjx,vjy,vjz,closeSpeed) {
      if (!(closeSpeed < -1e-6)) return;
      const q=contact.bi.number===0?contact.bi:contact.isSS && contact.bj.number===0?contact.bj:null;
      if (!contact.isSS) {
        const normal=contact.normal || contact.bj.normal;
        if(!q || contact.bj.end || contact.bj.tunnel || !normal || Math.abs(normal.y)>=.7)return;
        if(!((q.v.x-vix)*normal.x+(q.v.y-viy)*normal.y+(q.v.z-viz)*normal.z>1e-7))return;
        const row=sample();if(!row)return;
        contacts.push({t:row.t,kind:'cushion',evolution:world.evolution,x:row.x,y:row.y,z:row.z});
        for(const watch of watches.values())watch.initial=false;
        return;
      }
      if(!q) {
        if(!watches.size)return;
        const bi=contact.bi,bj=contact.bj;
        if(Math.hypot(bi.v.x-vix,bi.v.y-viy,bi.v.z-viz)>1e-7) {
          const watch=watches.get(bi.index);if(watch)watch.initial=false;
        }
        if(Math.hypot(bj.v.x-vjx,bj.v.y-vjy,bj.v.z-vjz)>1e-7) {
          const watch=watches.get(bj.index);if(watch)watch.initial=false;
        }
        return;
      }
      const cueIsI=q===contact.bi,obj=cueIsI?contact.bj:contact.bi;
      const vx=cueIsI?vjx:vix,vy=cueIsI?vjy:viy,vz=cueIsI?vjz:viz;
      const dx=obj.position.x-q.position.x,dy=obj.position.y-q.position.y,dz=obj.position.z-q.position.z;
      const distance=Math.hypot(dx,dy,dz);
      if(!distance || !(((obj.v.x-vx)*dx+(obj.v.y-vy)*dy+(obj.v.z-vz)*dz)/distance>1e-7))return;
      const row=sample();if(!row)return;
      const initialPush=watches.get(obj.index)?.initial;
      if(initialPush && !pushedTouching.includes(obj.index))pushedTouching.push(obj.index);
      const target=rules.ballOn===252 && rules.nominatedColour?2**rules.nominatedColour:rules.ballOn;
      const allowed=touching.deemedHit || obj.index===rules.freeBallNominee || PCOLCore.ballOnNumbers(target).includes(obj.number);
      const firstLegal=!contacts.some(c=>c.ballIndex!=null && c.legal===false);
      contacts.push({t:row.t,ballIndex:obj.index,evolution:world.evolution,x:row.x,y:row.y,z:row.z,legal:allowed && firstLegal});
      if(!initialPush)for(const watch of watches.values())watch.initial=false;
    }
    const solve=world.solver.solveContact;
    world.solver.solveContact=function(contact) {
      if(contact===world.tipContact&&contact.getCloseSpeed() < -1e-6)cueStrikes++;
      const capture=recording && (contact.isSS || contact.bi.number===0);
      // These pre-solve values are used only by this synchronous call. Scalars
      // avoid temporary vector objects without sharing mutable contact state.
      let vix,viy,viz,vjx,vjy,vjz;
      if(capture) {
        vix=contact.bi.v.x;viy=contact.bi.v.y;viz=contact.bi.v.z;
        if(contact.isSS){vjx=contact.bj.v.x;vjy=contact.bj.v.y;vjz=contact.bj.v.z;}
      }
      const speed=capture?contact.getCloseSpeed():0;
      const result=solve.call(this,contact);
      if(capture)record(contact,vix,viy,viz,vjx,vjy,vjz,speed);
      return result;
    };
    const internal=world.internalStep;
    world.internalStep=function(){const result=internal.call(this);sample();return result;};
    sim.stroke(Array.from(stroke));
    recording=true;
    const cue=world.balls[0];
    for(const [i,watch] of watches) {
      const obj=world.balls[i],dx=obj.position.x-cue.position.x,dy=obj.position.y-cue.position.y,dz=obj.position.z-cue.position.z;
      const distance=Math.hypot(dx,dy,dz);
      if(distance && (cue.v.x*dx+cue.v.y*dy+cue.v.z*dz)/distance < -1e-6)watch.initial=false;
    }
    sample();
    const maxSteps=Number.isFinite(options.maxSteps)?Math.max(1,Math.min(100000,Math.floor(options.maxSteps))):12000;
    const maxWallMs=Number.isFinite(options.maxWallMs)?Math.max(1,Math.min(60000,options.maxWallMs)):5000;
    const wallTimeoutMs=Number.isFinite(options.wallTimeoutMs)?Math.max(1,Math.min(600000,options.wallTimeoutMs)):600000;
    let reason=null,limitKind=null,done=false;
    function step() {
      if(done)return false;
      if(clock()-started>=wallTimeoutMs)limitKind='wall';
      else if(workClock()-workStarted>=maxWallMs)limitKind='compute';
      if(limitKind){reason='wall-time limit';done=true;return false;}
      // The native Simulator owns the complete physical/contact step. Yielding
      // happens only after it returns, with this same World retained by this job.
      simulatedSeconds+=sim.step(setup.stepSize);steps++;
      if(overflow)reason='trajectory limit';
      else if(!world.balls.some(b=>b.active && !b.asleep))done=true;
      else if(steps>=maxSteps)reason='step limit';
      if(reason)done=true;
      return !done;
    }
    function finish() {
      try {
    const balls=centres(world),status=reason?'incomplete':'complete';
    const first=contacts.find(c=>c.ballIndex!=null);
    const firstHits=first?[...new Set(contacts.filter(c=>c.ballIndex!=null && c.evolution===first.evolution && Math.hypot(c.x-first.x,c.y-first.y,c.z-first.z)<1e-5).map(c=>c.ballIndex))]:[];
    const jump=PCOLCore.evaluateJump(trace,before,contacts,sim.ballRadius);
    if(reason) {jump.indeterminate=true;jump.reason=reason;}
    const potted=[...sim.result.pottedIndices],outOfBounds=[...sim.result.outOfBoundsIndices];
    if(!custom && jump.indeterminate)reviewReasons.push('Jump assessment requires review.');
    const adjudication=!custom && status==='complete' && !reviewReasons.length?PCOLCore.adjudicate({...rules,balls,firstHits,potted,outOfBounds,jumpFoul:jump.foul,touchingAtStart:touching.indices,pushedTouching,cueStrikes}):null;
    const afterScores=(rules.scores||[]).map((score,index)=>score+(adjudication?.score>0 && index===rules.playerIndex?adjudication.score:adjudication?.score<0 && index!==rules.playerIndex?-adjudication.score:0));
    const blackFrame=adjudication?PCOLCore.blackFrameOutcome({ballOn:rules.ballOn,balls:before,score:adjudication.score,scores:afterScores,respottedBlack:rules.respottedBlack}):null;
    if(blackFrame){adjudication.frameOutcome=blackFrame;adjudication.continueBreak=false;}
    const elapsedMs=clock()-started,budgetElapsedMs=workClock()-workStarted;
    const result={status,completion:reason?'partial':'complete',steps,simulatedSeconds,elapsedMs,budgetElapsedMs,waitMs:Math.max(0,elapsedMs-budgetElapsedMs),balls,potted,outOfBounds,firstHits,contacts,stroke:Array.from(stroke),adjudication,jump};
    if(reviewReasons.length)result.reviewReasons=reviewReasons;
    if(status==='complete' && (custom || adjudication)) {
      const Ref=req(54),ref=new Ref();
      ref.syncAreaWithSimulator(sim);
      preservePinkRespot(ref);
      if(custom) {
        if(!world.balls[0].active)ref._liveRespotCueBall(sim);
      } else {
        ref._liveRespot(adjudication.respots,[],sim);
        if(adjudication.requiresInHand)ref._liveRespotCueBall(sim);
        if(blackFrame==='respot'){
          ref._liveRespotCueBall(sim);
          sim.respotIndexDefault(world.balls.find(b=>b.number===7).index);
        }
      }
      result.nextBalls=centres(world);
      result.nextContext={ballOn:custom?65535:adjudication.nextBallOn,inHand:custom?1:adjudication.requiresInHand?2:0};
      if(blackFrame==='respot')Object.assign(result.nextContext,{ballOn:128,inHand:2,respottedBlack:true,requiresDraw:true});
      if(blackFrame==='end')Object.assign(result.nextContext,{ballOn:0,inHand:0});
      // Only adjudicated legal continuations have an automatic next player/state.
      // Fouls, cue placement and a drawn black decider require human decisions.
      if(!custom && !adjudication.foulCode && !adjudication.requiresInHand && !result.nextContext.requiresDraw) {
        const nextRules={...rules,...result.nextContext,scores:afterScores,
          nRounds:(rules.nRounds || 0)+1,
          playerIndex:adjudication.continueBreak?rules.playerIndex:(rules.playerIndex+1)%Math.max(1,afterScores.length),
          nominatedColour:null,nominationSource:null,freeBallNominee:null,
          freeBallAvailable:false,freeBallReview:false,freeBallDeclined:false,
          respottedBlack:blackFrame==='end'?false:!!rules.respottedBlack};
        result.nextSnapshot={sceneId:snapshot.sceneId,serial:world.serialize({balls:[]}),rules:nextRules,
          balls:snapshot.balls.map(source=>{
            const b=world.balls[source.i];
            return {...source,active:b.active,x:b.position.x,y:b.position.y,z:b.position.z,spot:{...source.spot},transient:{rfPower:b.rfPower,
              rfDir:{x:b.rfDir.x,y:b.rfDir.y,z:b.rfDir.z},penetration:b.penetration,
              peneOffset:{x:b.peneOffset.x,y:b.peneOffset.y,z:b.peneOffset.z},collisionMask:b.collisionMask}};
          })};
      }
    }
    if(reason)result.reason=reason;
    if(limitKind)result.limitKind=limitKind;
    if(limitKind==='wall')result.stopReason='trial-wall';
    if(options.trace)result.trace=options.trace==='cue'?trace.toCueArray():trace.toArray();
    return result;
      } finally {trace.release();}
    }
    return {step,finish,release:()=>trace.release()};
    } catch(error) {trace.release();throw error;}
  }
  const cancelled=()=>Object.assign(new Error('Trial cancelled'),{code:'cancelled'});
  function simulate(message) {
    if(active)throw Object.assign(new Error('A trial is already running'),{code:'busy'});
    const job=createSimulation(message);
    try {while(job.step()){}return job.finish();}
    finally {job.release();}
  }
  async function simulateAsync(message,{schedulerSession,isCancelled,signal}={}) {
    if(active)throw Object.assign(new Error('A trial is already running'),{code:'busy'});
    const schedule=schedulerSession||scheduler?.start({cooperativeYield:message.options?.cooperativeYield});
    if(!schedule)throw new Error('Trial scheduler is unavailable');
    const control=active={schedule,cancelled:false};let job;
    const check=()=>{if(control.cancelled||signal?.aborted||isCancelled?.())throw cancelled();};
    try {
      check();job=createSimulation(message,schedule.now);
      do {
        check();
        if(!await schedule.checkpoint())throw cancelled();
        check();
      } while(job.step());
      check();return job.finish();
    } finally {job?.release();if(!schedulerSession)schedule.close();if(active===control)active=null;}
  }
  function cancel() {if(active){active.cancelled=true;active.schedule.cancel();}}
  let responseId=null;
  if(listen)scheduler?.onProgress?.(progress=>{if(responseId!==null)self.postMessage({id:responseId,type:'progress',progress});});
  if(listen)self.onmessage = async event => {
    const message=event.data;
    if(message.type==='control') {
      if(message.method==='setPacing')scheduler?.setPacing(message.args?.[0]||{});
      else if(message.method==='cancel')cancel();
      return;
    }
    if(responseId!==null){self.postMessage({id:message.id,error:'A trial is already running'});return;}
    responseId=message.id;
    try {
      let result;
      if(message.type==='init') result=init(message);
      else if(message.type==='simulate') result=await simulateAsync(message);
      else throw new Error('Unknown worker request');
      self.postMessage({id:message.id,result});
    } catch(error) {self.postMessage({id:message && message.id,error:String(error && error.message || error)});}
    finally{responseId=null;}
  };
  return {init,simulate,simulateAsync,cancel,createCompiler};
}
module.exports = PCOLTrialWorker;
