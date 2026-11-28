/* Rendering resolution is independent of table coordinates and simulation. */
const PCOLRenderQuality=(()=>{
  const KEY='pcol-render-quality';
  const modes=[
    {id:'native',label:'原画',description:'原生像素密度与抗锯齿，显卡负担较高'},
    {id:'smooth',label:'流畅',description:'默认推荐档：标准像素密度，减轻显卡负担'},
    {id:'economy',label:'省资源',description:'75% 渲染尺寸，优先保持流畅'},
    {id:'native-noaa',label:'原画 · 无抗锯齿',description:'保留原生分辨率，边缘锯齿更明显；切换需刷新'}
  ];
  // Context attributes are chosen before Babylon creates the game canvas.
  // Restore the native method after that one canvas has acquired its context.
  function prepareContext(win){
    if(win.localStorage?.getItem(KEY)!=='native-noaa')return ()=>{};
    const prototype=win.HTMLCanvasElement.prototype,original=prototype.getContext;
    function restore(){if(prototype.getContext===getContext)prototype.getContext=original;}
    function getContext(type,options){
      if(this.id==='game-view'&&['webgl2','webgl','experimental-webgl'].includes(type)){
        const context=original.call(this,type,{...options,antialias:false,alpha:false});
        if(context)restore();
        return context;
      }
      return original.apply(this,arguments);
    }
    prototype.getContext=getContext;
    return restore;
  }
  function create({engine,storage,getView=()=>null,onChange=()=>{}}){
    const nativeScale=engine.getHardwareScalingLevel();
    const saved=storage?.getItem(KEY);
    let mode=modes.some(row=>row.id===saved)?saved:'smooth';
    const antialias=engine._gl.getContextAttributes().antialias;
    const scaling=id=>id.startsWith('native')?nativeScale:Math.max(nativeScale,id==='smooth'?1:4/3);
    function status(){return {mode,antialias,reloadRequired:(mode==='native-noaa')===antialias,
      nativeScaling:nativeScale,scaling:engine.getHardwareScalingLevel(),
      width:engine.getRenderWidth(),height:engine.getRenderHeight()};}
    function apply(){
      const next=scaling(mode);
      if(engine.getHardwareScalingLevel()!==next)engine.setHardwareScalingLevel(next);
      getView()?.requireRender();
    }
    apply();
    return {modes,status,set(value){
      if(!modes.some(row=>row.id===value))throw new RangeError('Unknown render quality');
      if(value===mode)return status();
      mode=value;storage?.setItem(KEY,mode);apply();const result=status();onChange(result);return result;
    },dispose(){if(engine.getHardwareScalingLevel()!==nativeScale)engine.setHardwareScalingLevel(nativeScale);getView()?.requireRender();}};
  }
  return {create,modes,prepareContext};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLRenderQuality;
