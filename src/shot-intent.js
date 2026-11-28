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
module.exports=PCOLShotIntent;
