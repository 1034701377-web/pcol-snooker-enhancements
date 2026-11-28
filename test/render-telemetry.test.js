'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Telemetry=require('../src/render-telemetry');

function fixture(){
  let time=0,current=null,available=false,disjoint=false,created=0,deleted=0,resultReads=0;
  const extension={TIME_ELAPSED_EXT:1,GPU_DISJOINT_EXT:2};
  const gl={CURRENT_QUERY:3,QUERY_RESULT_AVAILABLE:4,QUERY_RESULT:5,
    createQuery(){return {id:++created};},deleteQuery(){deleted++;},
    beginQuery(target,query){assert.equal(current,null);current=query;},endQuery(){assert.ok(current);current=null;},
    getQuery(){return current;},getParameter(){return disjoint;},
    getQueryParameter(query,kind){if(kind===this.QUERY_RESULT_AVAILABLE)return available;resultReads++;return 6500000;},
    getContextAttributes:()=>({antialias:true})};
  const engine={_gl:gl,webGLVersion:2,getCaps:()=>({timerQuery:extension}),getGlInfo:()=>({renderer:'test-gpu',vendor:'test',version:'WebGL2'}),
    getRenderingCanvas:()=>({clientWidth:1200,clientHeight:600}),getRenderWidth:()=>1200,getRenderHeight:()=>600,getHardwareScalingLevel:()=>1};
  const telemetry=Telemetry.create({engine,now:()=>time,window:{devicePixelRatio:1.5},navigator:{hardwareConcurrency:8,deviceMemory:8}});
  return {telemetry,engine,at:value=>{time=value;},available:value=>{available=value;},disjoint:value=>{disjoint=value;},
    get created(){return created;},get deleted(){return deleted;},get resultReads(){return resultReads;},get current(){return current;}};
}

test('GPU queries remain bounded and results retain their source frame across delayed delivery',()=>{
  const f=fixture(),t=f.telemetry;f.at(105);t.beginFrame(100);t.beginRender();t.endRender();f.at(111);t.endFrame();
  assert.equal(t.context().rendered,true);assert.equal(t.context().rafDelayMs,5);assert.equal(t.context().frameWorkMs,6);
  f.at(121);t.beginFrame(116);t.beginRender();t.endRender();
  assert.equal(f.created,1);assert.equal(f.resultReads,0);assert.equal(t.context().gpuPendingFrames,1);
  f.available(true);f.at(138);t.beginFrame(133);
  assert.equal(t.context().rendered,false);assert.equal(t.context().gpuMs,6.5);assert.equal(t.context().gpuFrameAt,105);
  assert.equal(t.context().gpuResultAt,138);assert.equal(f.resultReads,1);
  t.beginRender();t.endRender();assert.equal(f.created,1);
  t.dispose();assert.equal(f.deleted,1);assert.equal(f.current,null);
});

test('disjoint, context loss and reset release owned queries; foreign instruments keep ownership',()=>{
  const f=fixture(),t=f.telemetry;t.beginFrame(0);t.beginRender();t.endRender();
  f.disjoint(true);f.at(16);t.beginFrame(16);assert.equal(f.deleted,1);assert.equal(t.context().gpuMs,null);
  assert.equal(t.context().gpuInvalidQueries,1);t.beginRender();assert.equal(f.created,1);
  f.disjoint(false);f.engine._currentNonTimestampToken={};t.beginRender();assert.equal(t.context().gpuStatus,'query-in-use');
  f.engine._currentNonTimestampToken=null;t.beginRender();t.reset();assert.equal(f.current,null);assert.equal(f.deleted,2);
  t.beginRender();t.endRender();f.engine._contextWasLost=true;f.at(32);t.beginFrame(32);assert.equal(t.context().gpuStatus,'context-lost');
  f.engine._contextWasLost=false;f.at(48);t.beginFrame(48);t.beginRender();t.dispose();assert.equal(f.current,null);assert.equal(f.deleted,3);
  const target={name:'reflection',isRenderTarget:true,getSize:()=>({width:256,height:256})},post={name:'fx',width:1200,height:600};
  const env=t.environment({textures:[target],customRenderTargets:[target],cameras:[{_postProcesses:[post,null]}]});
  assert.equal(env.renderTargets.length,1);assert.equal(env.postProcesses.length,1);assert.equal(env.devicePixelRatio,1.5);
});
