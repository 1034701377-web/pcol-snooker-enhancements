'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const TrialShot=require('../src/trial-shot'),compile=TrialShot.compile;

test('detached stroke uses branch centres and native position prototype without live writes',()=>{
  class Position { constructor(x,y,z){Object.assign(this,{x,y,z});} }
  let bound;
  class Stick {
    constructor(){this._state1={maxTipOffset:.01,_locTipPoint:{y:0,z:0},bind(_,balls){bound=balls;},
      resetAimPoint(p){this.aim=p;},setCtlPoint(x,z){this._worCtlPoint={x,z};},setLocTip(){},setAngleV(){},
      getKissPoint(){return this.aim;},getKissDir(){return {x:1,y:0,z:0};}};}
    getStrokeSpdWithPower(p){return p*2;}
  }
  const stick=new Stick();stick._state1._cachedProps={ballRadius:.026,tipRadius:.006,midRadius:.01,stickLen:1.4,stickName:'test'};
  stick._state1._cushionBody={};
  const live=[{index:0,number:0,radius:.026,active:true,position:new Position(0,.9,0)}];
  const branch=[{i:0,n:0,r:.026,active:true,x:2,y:.9,z:3}],before=JSON.stringify({live,branch});
  const result=compile({_fpc:{_stickCtl:stick},_simulator:{getBalls:()=>live}}, {direction:{x:1,z:0},power:.5},branch);
  assert.equal(result.stroke[0],2);assert.equal(result.stroke[2],3);
  assert.ok(bound[0].position instanceof Position);assert.notEqual(bound[0].position,live[0].position);
  assert.equal(JSON.stringify({live,branch}),before);
});

test('detached stroke handles a tip on the cushion plane without changing live vectors',()=>{
  class Position {
    constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
    copy(p){Object.assign(this,{x:p.x,y:p.y,z:p.z});return this;}
  }
  // Native Vec3 exposes copy, but the native near-plane detection calls copyFrom.
  const segment={tp:new Position(),next:null,plane:{signedDistance:p=>p.x}};
  const cushion={head:segment,detect(p){
    if(Math.abs(this.head.plane.signedDistance(p))<1e-5)this.head.tp.copyFrom(p);
    return this.head.tp;
  }};
  let detached;
  class Stick {
    constructor(){this._state1={maxTipOffset:.01,_locTipPoint:{y:0,z:0},
      bind(_,balls,body){detached=body;},resetAimPoint(p){this.aim=p;},
      setCtlPoint(x,z){this._worCtlPoint={x,z};},setLocTip(){},setAngleV(){},
      getKissPoint(){return detached.detect(this.aim);},getKissDir(){return {x:1,y:0,z:0};}};}
    getStrokeSpdWithPower(p){return p*2;}
  }
  const stick=new Stick();
  stick._state1._cachedProps={ballRadius:.026,tipRadius:.006,midRadius:.01,stickLen:1.4,stickName:'test'};
  stick._state1._cushionBody=cushion;
  const live=[{index:0,number:0,radius:.026,active:true,position:new Position(.5,.9,0)}];
  const branch=[{i:0,n:0,r:.026,active:true,x:0,y:.9,z:.3}];
  const before=JSON.stringify({cushion,live,branch});
  assert.throws(()=>cushion.detect(branch[0]),/copyFrom is not a function/);
  const result=compile({_fpc:{_stickCtl:stick},_simulator:{getBalls:()=>live}}, {direction:{x:1,z:0},power:.5},branch);
  assert.deepEqual(result.stroke.slice(0,3),Array.from(new Float32Array([0,.9,.3])));
  assert.ok(result.stroke.every(Number.isFinite));
  assert.notEqual(detached.head.tp,segment.tp);
  assert.equal(typeof segment.tp.copyFrom,'undefined');
  assert.equal(typeof Position.prototype.copyFrom,'undefined');
  assert.equal(JSON.stringify({cushion,live,branch}),before);
});

test('worker compiler resets the detached cushion between A/B/A and keeps branch inputs unchanged',()=>{
  function Vector(x,y,z){Object.assign(this,{x,y,z});}
  const payload={vector:{constructor:Vector.toString(),methods:{},statics:{}},
    props:{ballRadius:.026,tipRadius:.006,midRadius:.01,stickLen:1.4,stickName:'test'},cushion:{id:'table',y:.92,bounds:[]},
    native:`class E {
      constructor(){this.head={tp:{x:0,y:0,z:0},toi:0,next:null};this.actives=[];this.crtCushion=null;}
      filter(p){
        if(this.actives.length || this.crtCushion || this.head.toi || this.head.tp.x || this.head.tp.y || this.head.tp.z)throw Error('Leaked cushion cache');
        this.actives.push(this.head);this.crtCushion=this.head;this.head.toi=p.x;Object.assign(this.head.tp,p);
      }
    }
    class Ei {
      constructor(){this._state1={maxTipOffset:.01,_locTipPoint:{y:0,z:0},
        bind(_,balls,cushion){this.cushion=cushion;this.balls=balls;},
        resetAimPoint(p){this.aim=p;this.cushion.filter(p);},setCtlPoint(x,z){this._worCtlPoint={x,z};},
        setLocTip(side,vertical){this._locTipPoint.z=side;this._locTipPoint.y=vertical;},setAngleV(){},
        getKissPoint(){return this.aim;},getKissDir(){return {x:1,y:0,z:0};}};}
      getStrokeSpdWithPower(power){return power*2;}
    }`};
  const compiler=TrialShot.createCompiler(payload,()=>({}));
  const a=[{i:0,n:0,active:true,r:.026,x:.5,y:.9,z:.3}],b=[{...a[0],x:-.4,z:-.2}];
  const shot={direction:{x:1,z:0},power:.5},before=JSON.stringify({payload,a,b});
  const first=compiler.compile(shot,a);
  assert.notDeepEqual(compiler.compile({...shot,side:.4,vertical:-.3},b),first);
  assert.deepEqual(compiler.compile(shot,a),first);
  assert.equal(JSON.stringify({payload,a,b}),before);
});

test('chained requests retain original live root and reject stale or foreign parents',async()=>{
  let state=1,requestCount=0,branchInput,nomination=null,exports=0;
  const balls=[{index:0,number:0,radius:.026,mass:1,active:true,asleep:true,position:{x:0,y:0,z:0},spot:{x:0,y:0,z:0},rfDir:{x:0,y:0,z:0},peneOffset:{x:0,y:0,z:0}}];
  const mesh={groups:[],id:'test'},world={meshBody:mesh,get evolution(){return state;},stepSize:.01,solver:{maxIter:1},serialize:()=>({balls:[],state})};
  const props={stickName:'test',ballRadius:.026,tipRadius:.006,midRadius:.01,stickLen:1.4};
  const game={_simulator:{_world:world,sceneId:'test',getBalls:()=>balls},_fpc:{_stickCtl:{_state1:{_cachedProps:props,_cushionBody:{}}}}};
  class Worker {
    postMessage(message){
      if(message.type==='init')return queueMicrotask(()=>this.onmessage({data:{id:message.id,result:{ready:true}}}));
      requestCount++;if(requestCount===2)branchInput=message.snapshot;
      const result={status:'complete',nextBalls:[{i:0,n:0,r:.026,active:true,x:requestCount,y:0,z:0}],
        nextSnapshot:{...structuredClone(message.snapshot),serial:{state:requestCount+1}}};
      queueMicrotask(()=>this.onmessage({data:{id:message.id,result}}));
    }
    terminate(){}
  }
  const sources={};for(const i of [10,13,18,49,50,54])sources[i]=function(){};
  const module={exports:{}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/trial-simulator'),'utf8'),{module,Worker,
    PCOLTrialWorkerSource:'',Blob,URL,structuredClone,setTimeout,clearTimeout,
    PCOLTrialShot:{compile:(_,shot,bs)=>({stroke:[0,0,0,1,0,0,1,.006],actual:{x:bs[0].x}}),exportCompiler:()=>({export:++exports})}});
  const trial=module.exports.create({game,factories:sources,isReady:()=>true,getRules:()=>({ballOn:2,playerIndex:0,scores:[0,0],nominatedColour:nomination})});
  const token=trial.fingerprint(),publicSnapshot=trial.snapshot();
  const runtime=trial.exportRuntime();
  assert.equal(trial.exportRuntime(),runtime);
  assert.equal(trial.createSession(publicSnapshot).exportRuntime(),runtime);
  assert.equal(exports,1);
  props.tipRadius=.007;
  const nextRuntime=trial.exportRuntime();assert.notEqual(nextRuntime,runtime);assert.equal(exports,2);
  assert.equal(nextRuntime.geometry,runtime.geometry);assert.equal(nextRuntime.modules,runtime.modules);
  publicSnapshot.balls[0].x=7;assert.equal(trial.snapshot().balls[0].x,0);
  balls[0].position.x=1;assert.notEqual(trial.fingerprint(),token);balls[0].position.x=0;
  nomination=7;assert.notEqual(trial.fingerprint(),token);nomination=null;
  const first=await trial.simulate([0,0,0,1,0,0,1,.006]);
  assert.equal(first.snapshot.balls[0].x,0);
  const saved=JSON.stringify(first);
  const second=await trial.simulateFrom(first,{direction:{x:1,z:0},power:.5});
  assert.equal(second.snapshot,first.snapshot);assert.equal(second.stale,false);
  assert.equal(branchInput.serial.state,2);assert.equal(second.compiled.actual.x,1);
  assert.equal(JSON.stringify(first),saved);
  await assert.rejects(trial.simulateFrom({...first},{}),/settled legal/);
  state=99;await assert.rejects(trial.simulateFrom(second,{}),/stale/);
  assert.equal(requestCount,2);trial.dispose();
});
