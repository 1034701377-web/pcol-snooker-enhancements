/* Developer-only, bounded decisions from saved settled positions. Never executes live shots. */
const PCOLBench = (() => {
  function create({capture,getTrial,makeSearch,getState,skill,version}) {
    const randomFor=seed=>{let n=seed>>>0;return()=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return (n+.5)/4294967296;};};
    async function decide(position,options={}) {
      const trial=getTrial().createSession(position.snapshot),search=makeSearch(trial);
      try{
        const state=position.state||getState(position.snapshot);
        return await search.run({...options,trial,snapshot:position.snapshot,state});
      }
      finally{trial.dispose();}
    }
    async function visit(position,options={}) {
      const started=performance.now(),deadline=started+Math.min(90000,options.budgetMs||30000);
      const random=randomFor(options.seed??1),actor=position.snapshot.rules.playerIndex,shots=[];
      let current=structuredClone(position),reason='shot-limit',activePlan=options.activePlan||null,lastOutcome=options.lastOutcome;
      for(let i=0;i<Math.min(12,options.maxShots||6);i++) {
        const remaining=deadline-performance.now();if(remaining<250){reason='budget';break;}
        const found=await decide(current,{...options,activePlan,lastOutcome,budgetMs:remaining,maxResults:4});
        const candidate=found.selected||found.candidates[0];if(!candidate){reason=found.status;break;}
        activePlan=found.activePlan;
        const trial=getTrial().createSession(current.snapshot);
        let result;
        try {
          const left=deadline-performance.now();if(left<1){reason='budget';break;}
          const shot=skill.perturb(candidate.shot,candidate.skill,random);
          result=await trial.simulate(shot,{nominatedColour:candidate.nominatedColour,maxWallMs:Math.min(5000,left)});
        } finally {trial.dispose();}
        lastOutcome={actor,score:result.adjudication?.score,foulCode:result.adjudication?.foulCode};
        shots.push({targetIndex:candidate.targetIndex,kind:candidate.kind,searchMs:found.elapsedMs,source:'local',
          activePlan,searchIntent:found.searchIntent,
          score:result.adjudication?.score,foulCode:result.adjudication?.foulCode,status:result.status,
          cue:result.nextBalls?.find(b=>b.n===0)});
        if(result.status!=='complete'||!result.nextSnapshot){reason='ruling-or-incomplete';break;}
        if(!result.adjudication.continueBreak){reason='turn-ended';break;}
        if(!result.nextSnapshot.rules.ballOn){reason='frame-ended';break;}
        current={snapshot:result.nextSnapshot,state:{...getState(result.nextSnapshot),skill:position.state?.skill||'strong',style:position.state?.style||'balanced'}};
      }
      return {version,actor,seed:options.seed??1,shots,reason,elapsedMs:performance.now()-started,
        points:shots.reduce((n,s)=>n+Math.max(0,s.score||0),0)};
    }
    return {capture,decide,visit};
  }
  return {create};
})();
module.exports = PCOLBench;
