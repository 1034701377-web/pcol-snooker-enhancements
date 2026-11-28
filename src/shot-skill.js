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
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLShotSkill;
