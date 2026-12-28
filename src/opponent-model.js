/* Human-only, opportunity-conditioned observations in the decision worker.
 * Bayesian execution hypotheses + separate evidence-weighted outcome dimensions.
 * No arbitrary weighted total masquerades as a validated skill rating.
 * Design: TrueSkill2 (2018), EDM2025 multidimensional Elo comparison (paper 99).
 * Geometric baselines are explicitly proxies, not calibrated pot probabilities. */
const PCOLOpponentModel=(()=>{
  const angles=[.0004,.0008,.0016,.0032,.0064],prior=[.1,.35,.35,.15,.05];
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
  const intent=typeof PCOLShotIntent!=='undefined'?PCOLShotIntent:require('./shot-intent');
  // The old clipped uniform window made every hypothesis return exactly
  // .97 on short shots. A smooth tail lets a routine pot say very little
  // while a miss can still distinguish a loose stroke from a steady one.
  function potLikelihood(angle,{tolerance,factor}){
    return .03+.94*tolerance/Math.hypot(tolerance,Math.sqrt(3)*angle*factor);
  }
  function aimEvidence(observation,evidence){
    const made=observation.potted.includes(evidence.route.targetIndex);
    const success=made&&!observation.foulCode;
    // An in-off can ruin a well-aimed pot. Count the foul on the scorecard,
    // but don't infer an angular error (or a successful attack) from it.
    const logs=angles.map(angle=>{
      if(made&&!success)return 0;
      const p=potLikelihood(angle,evidence);
      return Math.log(success?p:1-p);
    });
    // Credit at most one bit of likelihood contrast per observation.
    // The log update itself retains the original tempered likelihood.
    const bits=Math.abs(logs[0]-logs.at(-1))/Math.LN2;
    return {success,logs,weight:.65*Math.min(1,bits)};
  }
  function cachedIntent(observation,table){
    const value=observation.intent;
    if(observation.intentSchema!==1||!value||typeof value.reason!=='string')return null;
    if(!value.route)return ['missing-stroke','missing-direction','spin-or-elevation-ambiguous',
      'soft-control-or-insufficient-power','no-clear-direct-attack','ambiguous-target-or-pocket','practice'].includes(value.reason)?value:null;
    return value.reason==='direct-attack'&&['standard','long'].includes(value.range)&&
      Number.isFinite(value.factor)&&value.factor>0&&Number.isFinite(value.tolerance)&&value.tolerance>=0&&
      Number.isInteger(value.route.pocketIndex)&&!!table.pockets?.[value.route.pocketIndex]&&
      observation.before.balls.some(ball=>ball.i===value.route.targetIndex&&ball.n>0&&ball.active!==false)?value:null;
  }
  const validLayout=state=>!!state?.rules&&Array.isArray(state.balls)&&state.balls.every(b=>
    b&&(b.active===false||[b.i,b.n,b.x,b.z].every(Number.isFinite)));
  const cell=()=>({slow:angles.map(()=>0),recent:angles.map(()=>0),weight:0,attempts:0,pots:0,fouls:0});
  function create({checkpoint,playerIndex,guideMode,geometry,skill,policy}) {
    const saved=checkpoint?.schema===2&&checkpoint.playerIndex===playerIndex&&checkpoint.guideMode===guideMode;
    const data=saved?structuredClone(checkpoint):{schema:2,playerIndex,guideMode,revision:0,lastId:0,
      seen:0,ignored:0,global:cell(),standard:cell(),long:cell(),dimensions:{},tempo:[]};
    function learn(key,outcome,reference,weight){
      if(!Number.isFinite(outcome)||!Number.isFinite(reference))return;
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
      if(!observation||observation.actor!==playerIndex||observation.controller!=='human'||observation.practice||
        observation.guideMode!==guideMode)return null;
      if(!Number.isSafeInteger(observation.id)||observation.id<=data.lastId||
        !Array.isArray(observation.potted)||!observation.potted.every(Number.isSafeInteger)||
        !validLayout(observation.before)||!observation.before.balls.some(b=>b.n===0&&b.active!==false)||
        (observation.stroke!=null&&(!Array.isArray(observation.stroke)||!observation.stroke.every(Number.isFinite))))return null;
      const evidence=cachedIntent(observation,table)||classify(observation,table);
      if(evidence.route&&(!Number.isFinite(evidence.factor)||!Number.isFinite(evidence.tolerance)))return null;
      data.lastId=observation.id;data.seen++;
      if(Number.isFinite(observation.thinkMs)&&observation.thinkMs>=500&&observation.thinkMs<=120000){
        data.tempo.push(observation.thinkMs);if(data.tempo.length>64)data.tempo.shift();
      }
      // All dimensions use before/after opportunity, never the opponent's eventual miss.
      if(policy&&validLayout(observation.after)){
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
      const {success,logs,weight}=aimEvidence(observation,evidence);
      for(const c of [data.global,data[evidence.range]]){
        for(let i=0;i<angles.length;i++){
          const likelihood=.65*logs[i];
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
    const confidence=Number.isFinite(profile.confidence)?clamp(profile.confidence,0,1):0;
    const base=.0010098,factor={easy:1.5,matched:1,challenge:2/3}[difficulty]||1;
    const offset=Number.isFinite(balance)?clamp(balance,-Math.LN2,Math.LN2):0;
    const aim=value=>{
      const angle=Number.isFinite(value)&&value>0?clamp(value,angles[0],angles.at(-1)):base;
      return clamp(Math.exp((1-confidence)*Math.log(base)+confidence*Math.log(angle)+offset)*factor,.0002,.0128);
    };
    return {kind:'adaptive-ai',angle:aim(profile.angle),longAngle:aim(profile.longAngle),power:.00972,vertical:.0216,
      difficulty,profileRevision:profile.revision,confidence};
  }
  return {create,execution,potLikelihood};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLOpponentModel;
