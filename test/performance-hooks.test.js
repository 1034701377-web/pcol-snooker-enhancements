'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Profiler=require('../src/frame-profiler'),Hooks=require('../src/performance-hooks');

function fixture({packed=false,telemetry}={}){
  let time=0,hooks,delay=0,enabled=true;const reports=[];
  const camera={update(){time+=2;},_checkInputs(){}},draw={render(){time+=delay;}};
  const scene={meshes:[],materials:[],textures:[],_renderingManager:draw,_evaluateActiveMeshes(){time+=3;},
    render(){camera.update();this._evaluateActiveMeshes();draw.render();}};
  const view={_scene:scene,camera,gunsight:{update(){}},update(){this._scene.render();}};
  const game={_gView:view,_model:{reqRoundResult(){}},_subControl:{gaming:{update(){time+=1;}}},
    _simulator:{step(){},_world:{predict(){time+=7;}}},updateActing(){this._subControl.gaming.update();}};
  const app={_engine:{beginFrame(){},endFrame(){}},_gTimer:{tick(){}},_uiLayer:{update(){time+=1;}}};
  app._engine._bindedRenderFunction=function(){app._engine.beginFrame();view.update();app._engine.endFrame();};
  const profiler=Profiler.create({packed,now:()=>time,getContext:()=>hooks.context(),onReport:r=>hooks.report(Profiler.unpackReport(r))});
  hooks=Hooks.create({app,game,profiler,renderTelemetry:telemetry,isEnabled:()=>enabled,getContext:()=>({phase:'idle'}),onReport:(r,id)=>reports.push({r,id})});
  const frame=()=>{app._engine.beginFrame();app._gTimer.tick();app._uiLayer.update();game.updateActing();view.update();app._engine.endFrame();};
  return {hooks,profiler,app,game,view,reports,frame,setEnabled:v=>{enabled=v;},setDelay:v=>{delay=v;},at:v=>{time=v;}};
}

test('native full-frame hooks identify the slow renderer and retain exclusive child timings',()=>{
  const f=fixture();f.hooks.beginMatch('one');f.frame();f.at(16);f.setDelay(200);f.frame();f.hooks.endMatch('exit');
  const report=f.reports.find(x=>x.r.kind==='incident');assert.equal(report.id,'one');
  const frame=report.r.frames.at(-1),stage=name=>frame.stages.find(s=>s.name===name);
  assert.equal(stage('scene.drawGroups').selfMs,200);assert.equal(stage('scene.render').inclusiveMs,205);
  assert.equal(stage('scene.render').selfMs,0);assert.equal(stage('game.updateActing').selfMs,0);
  assert.equal(frame.durationMs,207);assert.equal(f.hooks.coverage()['engine.frame'],true);
  f.hooks.measure('worker.message',()=>{});f.hooks.dispose();
});

test('startup work is retained and hidden time does not become a false long frame',()=>{
  const f=fixture();f.hooks.beginMatch('one');
  f.hooks.measure('worker.message',()=>f.at(20));f.frame();f.hooks.endMatch('exit');
  assert.equal(f.reports.at(-1).r.summary.stages.find(s=>s.name==='worker.message').inclusiveMs,20);
  f.hooks.beginMatch('two');f.at(100);f.frame();f.setEnabled(false);f.at(116);f.frame();
  f.at(20000);f.setEnabled(true);f.frame();f.hooks.endMatch('exit');
  assert.ok(!f.reports.filter(r=>r.id==='two').some(r=>r.r.kind==='incident'));
  f.hooks.dispose();
});

test('frame-end handoff retains the old match and restores scene wrappers when replaced',()=>{
  const f=fixture(),originalRender=f.view._scene.render;f.hooks.beginMatch('one');f.setDelay(70);
  f.app._engine.beginFrame();f.game.updateActing();f.view.update();
  f.hooks.endMatch('exit');f.hooks.beginMatch('two');f.app._engine.endFrame();
  assert.ok(f.reports.every(row=>row.id==='one'));
  const oldScene=f.view._scene;f.view._scene={render(){},meshes:[],materials:[],textures:[]};f.at(100);f.frame();
  assert.notEqual(oldScene.render,originalRender); // The timing wrapper captured before replacement has been removed.
  f.hooks.endMatch('exit');assert.equal(f.reports.at(-1).id,'two');
  assert.equal(f.reports.at(-1).r.summary.frames,1);f.hooks.dispose();
  assert.equal(f.hooks.coverage()['scene.render'],true);
});

test('visibility suspension resets the frame baseline even when no hidden frame is rendered',()=>{
  const f=fixture();f.hooks.beginMatch('one');f.frame();
  f.setEnabled(false);f.hooks.suspend();f.at(1500);f.setEnabled(true);f.frame();f.hooks.endMatch('exit');
  assert.ok(!f.reports.some(({r})=>r.kind==='incident'));
  f.hooks.dispose();
});

test('render telemetry preserves the native callback timestamp and completes the packed frame context',()=>{
  const state={rendered:false,rafTimestamp:null,gpuMs:2},calls=[];
  const telemetry={beginFrame:t=>{state.rafTimestamp=t;state.rendered=false;},beginRender:()=>{state.rendered=true;calls.push('render');},
    endRender:()=>calls.push('render-end'),endFrame:()=>calls.push('frame-end'),context:()=>({...state}),reset:()=>calls.push('reset'),dispose:()=>calls.push('dispose')};
  const f=fixture({packed:true,telemetry});f.hooks.beginMatch('one');f.setDelay(70);f.app._engine._bindedRenderFunction(123);
  f.hooks.endMatch('exit');const row=Profiler.unpackReport(f.reports.find(x=>x.r.kind==='incident').r).frames[0];
  assert.equal(row.context.rafTimestamp,123);assert.equal(row.context.rendered,true);assert.equal(row.context.gpuMs,2);
  assert.equal(row.stages.some(s=>s.name==='gpu'),false);assert.deepEqual(calls,['reset','render','render-end','frame-end']);
  f.hooks.dispose();assert.equal(calls.at(-1),'dispose');
});
