'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),Quality=require('../src/render-quality');
function fixture(native=.72,saved,antialias=true){
  let scale=native,renders=0;const settings=new Map(saved?[['pcol-render-quality',saved]]:[]),changes=[];
  const engine={_gl:{getContextAttributes:()=>({antialias})},getHardwareScalingLevel:()=>scale,setHardwareScalingLevel:value=>{scale=value;},
    getRenderWidth:()=>Math.floor(1383/scale),getRenderHeight:()=>Math.floor(619/scale)};
  const q=Quality.create({engine,storage:{getItem:k=>settings.get(k),setItem:(k,v)=>settings.set(k,v)},
    getView:()=>({requireRender:()=>renders++}),onChange:s=>changes.push(s)});
  return {q,engine,changes,settings,renders:()=>renders};
}
test('resolution presets persist independently and restore the original scale on disposal',()=>{
  const f=fixture();assert.equal(f.q.status().mode,'smooth');assert.equal(f.q.status().width,1383);
  f.q.set('economy');assert.equal(f.q.status().width,1037);assert.equal(f.settings.get('pcol-render-quality'),'economy');
  f.q.set('native');assert.equal(f.engine.getHardwareScalingLevel(),.72);
  f.q.set('smooth');f.q.dispose();assert.equal(f.engine.getHardwareScalingLevel(),.72);assert.equal(f.changes.length,3);
});
test('saved choices survive reload and resource modes never increase an existing lower resolution',()=>{
  const f=fixture(2,'economy');assert.equal(f.engine.getHardwareScalingLevel(),2);assert.equal(f.q.status().mode,'economy');
  assert.equal(f.renders(),1);f.q.set('economy');assert.equal(f.renders(),1);
  assert.equal(fixture(.72,'native').engine.getHardwareScalingLevel(),.72);
});
test('no-AA selection requires reload and changes only the first game WebGL context',()=>{
  const f=fixture();f.q.set('native-noaa');assert.equal(f.q.status().reloadRequired,true);
  const loaded=fixture(.72,'native-noaa',false);assert.equal(loaded.q.status().reloadRequired,false);
  loaded.q.set('smooth');assert.equal(loaded.q.status().reloadRequired,true);
  const calls=[];class Canvas{constructor(id){this.id=id;}getContext(...args){calls.push({id:this.id,args});return {};}}
  const original=Canvas.prototype.getContext,options={antialias:true,depth:true};
  const restore=Quality.prepareContext({HTMLCanvasElement:Canvas,localStorage:{getItem:()=> 'native-noaa'}});
  new Canvas('other').getContext('webgl2',options);assert.equal(calls[0].args[1],options);
  new Canvas('game-view').getContext('2d',options);assert.equal(calls[1].args[1],options);
  new Canvas('game-view').getContext('webgl2',options);
  assert.deepEqual(calls[2].args[1],{antialias:false,alpha:false,depth:true});
  assert.equal(Canvas.prototype.getContext,original);assert.equal(options.antialias,true);restore();
});
