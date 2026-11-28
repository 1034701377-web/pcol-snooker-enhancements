/* Human-only, opportunity-conditioned observations in the decision worker.
 * Bayesian execution hypotheses + separate evidence-weighted outcome dimensions.
 * No arbitrary weighted total masquerades as a validated skill rating.
 * Design: TrueSkill2 (2018), EDM2025 multidimensional Elo comparison (paper 99).
 * Geometric baselines are explicitly proxies, not calibrated pot probabilities. */
const PCOLOpponentModel=(()=>{
  const angles=[.0004,.0008,.0016,.0032,.0064],prior=[.1,.35,.35,.15,.05];
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
  const intent=typeof PCOLShotIntent!=='undefined'?PCOLShotIntent:require('./shot-intent');
  function cachedIntent(observation,table){
    const value=observation.intent;
    if(observation.intentSchema!==1||!value||typeof value.reason!=='string')return null;
    if(!value.route)return ['missing-stroke','missing-direction','spin-or-elevation-ambiguous',
      'soft-control-or-insufficient-power','no-clear-direct-attack','ambiguous-target-or-pocket','practice'].includes(value.reason)?value:null;
    return value.reason==='direct-attack'&&['standard','long'].includes(value.range)&&
      Number.isFinite(value.factor)&&value.factor>0&&Number.isFinite(value.tolerance)&&value.tolerance>=0&&
      Number.isInteger(value.route.pocketIndex)&&!!table.pockets?.[value.route.pocketIndex]&&
      observation.before.balls.some(ball=>ball.i===value.route.targetIndex&&ball.active!==false)?value:null;
  }
  const cell=()=>({slow:angles.map(()=>0),recent:angles.map(()=>0),weight:0,attempts:0,pots:0,fouls:0});
  function create({checkpoint,playerIndex,guideMode,geometry,skill,policy}) {
    const saved=checkpoint?.schema===2&&checkpoint.playerIndex===playerIndex&&checkpoint.guideMode===guideMode;
    const data=saved?structuredClone(checkpoint):{schema:2,playerIndex,guideMode,revision:0,lastId:0,
      seen:0,ignored:0,global:cell(),standard:cell(),long:cell(),dimensions:{},tempo:[]};
    function learn(key,outcome,reference,weight){
      const d=data.dimensions[key]||={sum:0,weight:0,recent:0,attempts:0};
      d.sum=.995*d.sum+weight*(outcome-reference);d.weight=.995*d.weight+weight;
      d.recent=.85*d.recent+.15*(outcome-reference);d.attempts++;
    }
    function estimate(c) {
      const logits=angles.map((_,i)=>Math.log(prior[i])+.7*c.slow[i]+.3*c.recent[i]);
      const peak=Math.max(...logits),weights=logits.map(v=>Math.exp(v-peak)),sum=weights.reduce((a,b)=>a+b,0);
      const mean=weights.reduce((a,w,i)=>a+w*Math.log(angles[i])/sum,0);
      const variance=weights.reduce((a,w,i)=>a+w*(Math.log(angles[i])-mean)**2/sum,0);
      // Retain a stronger plausible opponent while evidence is uncertain.
      return Math.exp(mean-.5*Math.sqrt(variance));
    }
    function profile() {
      const global=estimate(data.global),angleFor=key=>{
        const c=data[key],trust=c.weight/(c.weight+8);
        return clamp(Math.exp((1-trust)*Math.log(global)+trust*Math.log(estimate(c))),angles[0],angles.at(-1));
      };
      const dimensions=Object.fromEntries(Object.entries(data.dimensions).map(([key,d])=>[key,
        {adjustment:d.sum/(8+d.weight),recent:d.recent,confidence:d.weight/(12+d.weight),samples:d.attempts}]));
      const times=[...data.tempo].sort((a,b)=>a-b),trim=Math.floor(times.length*.1),middle=times.slice(trim,times.length-trim);
      const thinkMs=middle.length?middle.reduce((a,b)=>a+b,0)/middle.length:9000;
      return {kind:'player-profile',playerIndex,guideMode,revision:data.revision,
        angle:angleFor('standard'),longAngle:angleFor('long'),power:.00972,vertical:.0216,
        attempts:data.global.attempts,longAttempts:data.long.attempts,confidence:data.global.weight/(data.global.weight+12),
        dimensions,tempo:{samples:times.length,trimmedMeanMs:thinkMs,targetMs:clamp(thinkMs,3000,25000)},
        interpretation:'difficulty-conditioned execution estimate; dimension adjustments are geometric residuals, not a validated overall rating'};
    }
    const classify=(observation,table)=>intent.classify(observation,table,geometry,skill);
    function observe(observation,table) {
      if(observation.actor!==playerIndex||observation.controller!=='human'||observation.guideMode!==guideMode)return null;
      if(observation.id<=data.lastId)return null;
      data.lastId=observation.id;data.seen++;
      const evidence=cachedIntent(observation,table)||classify(observation,table);
      if(Number.isFinite(observation.thinkMs)&&observation.thinkMs>=500&&observation.thinkMs<=120000){
        data.tempo.push(observation.thinkMs);if(data.tempo.length>64)data.tempo.shift();
      }
      // All dimensions use before/after opportunity, never the opponent's eventual miss.
      if(observation.after&&policy){
        const state={...table,...observation.before,skill:'strong',skillPlayerIndex:playerIndex,opponentModel:null,opponentSkill:'strong'};
        const after={...state,...observation.after};
        const a=policy.layout(state,geometry),b=policy.layout(after,geometry),legal=!observation.foulCode;
        if(a.hasDirectHit===false)learn('escape',Number(legal),.5,.65);
        else if(!(observation.foulCode&32))learn('discipline',Number(legal),.95,.65);
        if(legal&&observation.points>0&&observation.after.rules.ballOn)
          learn('position',b.bestQuality,clamp(a.access*.5,0,1),.35);
        const soft=Number.isFinite(observation.power)&&observation.power<.16;
        if(!evidence.route&&soft&&a.hasDirectHit!==false)
          learn('safety',legal?1-b.bestQuality:0,1-a.bestQuality,.35);
        if(a.bestQuality>.25&&(evidence.route||soft))learn('attackChoice',Number(!!evidence.route),.5,.5);
      }
      data.revision++;
      if(!evidence.route){data.ignored++;return {id:observation.id,used:false,reason:evidence.reason};}
      const success=observation.potted.includes(evidence.route.targetIndex),weight=.65;
      for(const c of [data.global,data[evidence.range]]){
        for(let i=0;i<angles.length;i++){
          const probability=clamp(evidence.tolerance/(Math.sqrt(3)*angles[i]*evidence.factor),.03,.97);
          const likelihood=weight*Math.log(success?probability:1-probability);
          c.slow[i]=.98*c.slow[i]+likelihood;c.recent[i]=.80*c.recent[i]+likelihood;
        }
        c.weight=.98*c.weight+weight;c.attempts++;c.pots+=Number(success);c.fouls+=Number(!!observation.foulCode);
      }
      return {id:observation.id,used:true,range:evidence.range,targetIndex:evidence.route.targetIndex,
        pocketIndex:evidence.route.pocketIndex,potted:success,foulCode:observation.foulCode,weight,
        reason:evidence.reason,intent:'inferred before inspecting outcome'};
    }
    return {observe,profile,checkpoint:()=>structuredClone(data)};
  }
  function execution(profile,difficulty,balance=0){
    const confidence=profile.confidence,base=.0010098,factor={easy:1.5,matched:1,challenge:2/3}[difficulty]||1;
    const aim=value=>clamp(Math.exp((1-confidence)*Math.log(base)+confidence*Math.log(value)+balance)*factor,.0002,.0128);
    return {kind:'adaptive-ai',angle:aim(profile.angle),longAngle:aim(profile.longAngle),power:.00972,vertical:.0216,
      difficulty,profileRevision:profile.revision,confidence};
  }
  return {create,execution};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLOpponentModel;
