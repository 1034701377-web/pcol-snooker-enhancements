/* Development-only frame runner. All strokes use detached original physics. */
const PCOLArena = (() => {
  const copy=value=>structuredClone(value);
  const autoRefereePolicy='arena-experimental-v1';
  function create({capture,getTrial,makeSearch,getState,skill,core,geometry,policy,turnOptions,
    version,build,createRecorder,createClient,createTurnManager}) {
    let job=null,last={busy:false,phase:'idle'},recorder=null,series=null;
    const status=()=>({...last,recording:recorder?.getStatus?.(),series:series&&copy(series)});
    const randomFor=seed=>{let n=seed>>>0;const random=()=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return (n+.5)/4294967296;};random.state=()=>n;return random;};
    function cancel(){if(series?.busy)series.cancelled=true;if(!job)return;job.cancelled=true;job.manager?.cancel();job.search?.cancel();job.trial?.cancel();for(const client of job.clients)client.cancel();}
    async function run({players=[{engine:'local'},{engine:'local'}],maxShots=160,seed=1,budgetMs=30000,resumeFrom=null,seriesContext=null}={}) {
      if(job)throw new Error('Arena is already running');
      if(series?.busy&&!seriesContext)throw new Error('Arena series is already running');
      if(!Array.isArray(players)||players.length!==2||players.some(p=>p.engine!=='local'))throw new Error('Arena requires two local AI participants');
      // Preserve the same execution settings for both seats.
      if((players[0].skill||'strong')!==(players[1].skill||'strong'))throw new Error('Arena requires matching skill');
      const participants=players.map((p,seat)=>({...p,seat,provider:'local',skill:p.skill||'strong',style:'unified'}));
      const current=job={cancelled:false,clients:[],snapshot:null,pending:copy(resumeFrom?.pending||null),shots:0,lastOutcome:copy(resumeFrom?.lastOutcome||null)};
      const random=randomFor(resumeFrom?.randomState??seed),limit=Math.max(1,Math.min(1000,Math.floor(Number(maxShots)||160)));
      const sharedBudget=Math.max(100,Math.min(65000,Number(budgetMs)||30000));
      let seat=0,decisionId=null,decisionSequence=0,turnId=null,strokeId=null,winner=null,reason=null;
      const emit=(kind,data={})=>recorder.event(kind,{mode:'arena',execution:'isolated-original-physics',seat,provider:participants[seat]?.provider,...data},{decisionId,turnId,strokeId,requestId:data.requestId});
      const state=()=>({...getState(current.snapshot),skill:participants[seat].skill,opponentSkill:participants[1-seat].skill,style:'unified'});
      const checkpoint=basis=>{
        const resume={snapshot:copy(current.snapshot),pending:copy(current.pending),randomState:random.state(),lastOutcome:copy(current.lastOutcome),
          activePlans:current.clients.map(client=>client.getPlan?.()||null),
          shots:(resumeFrom?.shots||0)+current.shots,frameId:recorder.getStatus?.().frameId,reviewFoul:Boolean(current.pending),autoRefereePolicy};
        last={...last,resume};emit('arena.checkpoint',{basis,...resume});return resume;
      };
      function finishEarly() {
        const r=current.snapshot.rules,previous=current.lastOutcome;
        if(current.pending||r.freeBallReview)return false;
        const continuing=previous?.actor===r.playerIndex&&previous?.score>0&&!previous?.foulCode&&previous?.continueBreak!==false;
        const outcome=core.earlyFrameOutcome({balls:current.snapshot.balls,ballOn:r.ballOn,scores:r.scores,playerIndex:r.playerIndex,
          actor:previous?.actor,continueBreak:continuing,freeBall:!!r.freeBallAvailable&&!r.freeBallDeclined,freeBallReview:!!r.freeBallReview});
        if(!outcome)return false;
        winner=outcome.winner;reason='custom-'+outcome.reason;emit('ruling.early-frame',outcome);return true;
      }
      function bindTrial() {
        current.search?.cancel();current.trial?.dispose();
        const raw=getTrial().createSession(current.snapshot);
        // Foul snapshots have no worker serial export. Scenario hydration resets
        // every ball from settled nextBalls without touching the live simulator.
        current.trial={...raw,simulate:(shot,options={})=>raw.simulateScenario({balls:current.snapshot.balls,rules:current.snapshot.rules},shot,options)};
        const search=makeSearch(current.trial);
        current.search={...search,run:options=>search.run({...options,snapshot:current.snapshot,state:state(),budgetMs:Math.min(options.budgetMs??sharedBudget,sharedBudget)})};
      }
      function installState(next,serial=null) {
        const previous=current.snapshot;
        current.snapshot={...previous,serial:serial||previous.serial,rules:copy(next.rules),balls:previous.balls.map(source=>{
          const ball=next.balls.find(b=>b.i===source.i);if(!ball)throw new Error('Arena ball state missing');
          const merged={...source,...copy(ball)};delete merged.transient;return merged;
        })};
      }
      function freeBallAssessment() {
        const s=state(),r=current.snapshot.rules;
        let test=core.isSnookered(s.balls,r.ballOn,undefined,{inHand:r.inHand>0});
        if(r.inHand>0)for(const position of turnOptions.placements(s)) {
          const witness=core.isSnookered(s.balls,r.ballOn,{...position,r:s.balls.find(b=>b.n===0)?.r});
          if(witness.snookered===false){test=witness;break;}
        }
        const uncertain=test.snookered==null;
        r.freeBallAvailable=test.snookered===true;r.freeBallReview=uncertain;
        emit('ruling.free-ball',{assessment:test,available:r.freeBallAvailable,uncertain,experimental:uncertain,
          basis:uncertain?'unknown-assessment-needs-review':'geometric-assessment'});
      }
      try {
        const captured=resumeFrom?.snapshot||await capture();current.snapshot=copy(captured.snapshot||captured);
        seat=current.snapshot.rules.playerIndex;
        if(!current.snapshot.rules?.ballOn||current.snapshot.rules.ballOn===65535||current.snapshot.rules.scores?.length!==2)throw new Error('Arena requires a settled two-player snooker frame');
        recorder=createRecorder({version,source:'arena',mode:'arena'});
        recorder.startFrame({version,build,source:'arena',mode:'arena',execution:'isolated-original-physics',autoRefereePolicy,
          participants,seed,maxShots:limit,budgetMs:sharedBudget,position:copy(current.snapshot),
          ...(resumeFrom?.frameId?{resumedFrom:resumeFrom.frameId,previousShots:resumeFrom.shots,decisionHistoryReset:true}:{}),series:seriesContext});
        if(resumeFrom?.ruling)emit('ruling.resume',copy(resumeFrom.ruling));
        if(resumeFrom?.reviewFoul||current.snapshot.rules.freeBallReview){freeBallAssessment();checkpoint('resume-foul-review');}
        current.clients=participants.map((settings,actor)=>createClient({getSearch:()=>current.search,getTrial:()=>current.trial,
          getContext:()=>{const s=state(),r=current.snapshot.rules;return {...r,style:s.style,balls:s.balls,remainingPoints:s.remainingPoints,lastOutcome:current.lastOutcome,freeBall:{available:r.freeBallAvailable,nominee:r.freeBallNominee}};},
          onEvent:(kind,data)=>emit(kind,{...data,seat:actor,provider:settings.provider})}));
        current.clients.forEach((client,i)=>client.setPlan?.(resumeFrom?.activePlans?.[i]||null));
        for(;current.shots<limit&&!current.cancelled;) {
          seat=current.snapshot.rules.playerIndex;
          last={busy:true,phase:'decision',shots:current.shots,seat,scores:[...current.snapshot.rules.scores],participants,resume:last.resume};
          const r=current.snapshot.rules,s=state();
          if(r.freeBallReview){reason='free-ball-needs-ruling';break;}
          if(finishEarly())break;
          turnId='arena-turn-'+r.nRounds+'-'+seat;decisionId=turnId+'-'+(++decisionSequence);strokeId=null;
          emit('decision.start',{engine:'local',position:copy(current.snapshot),
            randomState:random.state(),pending:copy(current.pending),lastOutcome:current.lastOutcome});
          bindTrial();let prepared=null,committed=false,turnError=null;
          const needs=current.pending||r.inHand>0||(r.freeBallAvailable&&r.freeBallNominee==null&&!r.freeBallDeclined)||s.touching?.requiresColourDeclaration;
          if(needs) {
            current.manager=createTurnManager({getState:state,getPending:()=>current.pending,getTrial:()=>current.trial,options:turnOptions,geometry,policy,skill,
              choose:request=>current.clients[seat].chooseTurn(request),onEvent:emit,onError:error=>{turnError=error;},
              commit:(choice,kind,why,source)=>{
                emit('turn.choice',{kind,choiceId:choice.id,action:choice.action,position:choice.position,nominee:choice.nominee,reason:why,source});
                if(kind==='foul') {
                  installState(choice.state,choice.action==='restore'?current.pending.before.serial:null);
                  current.pending=null;committed=true;checkpoint('foul-choice');return;
                }
                installState(choice.state);current.snapshot.rules.inHand=0;
                if(choice.candidate?.nominatedColour)Object.assign(current.snapshot.rules,{nominatedColour:choice.candidate.nominatedColour,nominationSource:'manual'});
                prepared=choice.candidate?{candidate:choice.candidate,reason:why,source}:null;committed=true;
              }});
            await current.manager.run();if(turnError)throw turnError;if(current.cancelled)break;
            if(!committed)throw new Error('Arena turn decision did not commit');
            // Foul choice changes actor; the next loop handles that actor's shot.
            if(!prepared&&needs&&typeof needs==='object')continue;
            bindTrial();
          }
          if(finishEarly())break;
          const decision=prepared||await current.clients[seat].decide({budgetMs:sharedBudget});
          if(current.cancelled)break;
          const concession=policy?.concession?.({...state(),pending:current.pending},decision,geometry);
          if(concession?.action==='concede'){winner=1-seat;reason='concession';emit('concession.check',{...concession,playerIndex:seat,source:'local-policy'});break;}
          const candidate=decision.candidate,before=copy(current.snapshot),actual=skill.perturb(candidate.shot,candidate.skill,random);
          strokeId=decisionId+'-stroke';emit('stroke.start',{actor:seat,candidateId:candidate.id,nominalShot:candidate.shot,actualShot:actual,reason:decision.reason});
          last={...last,phase:'physics'};
          const result=await current.trial.simulate(actual,{nominatedColour:candidate.nominatedColour,maxSteps:100000,maxWallMs:60000});
          const afterState=result.nextBalls&&{...s,balls:result.nextBalls,rules:{...r,...result.nextContext,ballOn:result.adjudication?.nextBallOn}};
          const planCompliance=afterState&&candidate.expectedNext?PCOLTacticalBrain.compliance(afterState,candidate.expectedNext,geometry):null;
          current.shots++;current.lastOutcome={actor:seat,round:before.rules.nRounds,score:result.adjudication?.score,foulCode:result.adjudication?.foulCode,continueBreak:result.adjudication?.continueBreak};
          const verdict=result.adjudication;
          const valid=Boolean(result.status==='complete'&&verdict&&result.nextBalls);
          const scores=valid?before.rules.scores.map((n,i)=>n+(verdict.score>0&&i===seat?verdict.score:verdict.score<0&&i!==seat?-verdict.score:0)):null;
          emit('stroke.end',{actor:seat,status:result.status,validAdjudication:valid,scoresBefore:[...before.rules.scores],scoresAfter:scores,
            ballOnBefore:before.rules.ballOn,ballOnAfter:valid?(result.nextContext?.ballOn??verdict.nextBallOn):null,
            steps:result.steps,simulatedSeconds:result.simulatedSeconds,result:verdict,potted:result.potted,firstHits:result.firstHits,reviewReasons:result.reviewReasons,nextBalls:result.nextBalls,
            activePlan:decision.activePlan,searchIntent:decision.search?.searchIntent,planCompliance});
          if(result.status!=='complete'||!result.adjudication||!result.nextBalls){reason='physics-needs-ruling';break;}
          if(verdict.frameOutcome==='end') {current.snapshot.rules.scores=scores;winner=scores[0]===scores[1]?null:scores[0]>scores[1]?0:1;reason='black-frame-end';break;}
          if(verdict.frameOutcome==='respot') {
            installState({balls:result.nextBalls,rules:{...before.rules,...result.nextContext,requiresDraw:false,scores,nRounds:(before.rules.nRounds||0)+1,playerIndex:random()<.5?0:1,nominatedColour:null,nominationSource:null,freeBallNominee:null,freeBallAvailable:false,freeBallReview:false,freeBallDeclined:false}});
            emit('ruling.black-draw',{playerIndex:current.snapshot.rules.playerIndex,method:'seeded-uniform'});checkpoint('black-draw');continue;
          }
          if(verdict.foulCode) {
            installState({balls:result.nextBalls,rules:{...before.rules,...result.nextContext,scores,nRounds:(before.rules.nRounds||0)+1,playerIndex:1-seat,nominatedColour:null,nominationSource:null,freeBallNominee:null,freeBallAvailable:false,freeBallReview:false,freeBallDeclined:false}});
            const mask=before.rules.ballOn===252&&before.rules.nominatedColour?1<<before.rules.nominatedColour:before.rules.ballOn;
            const direct=core.hasDirectHit(before.balls,mask),needsSnookers=Math.abs(before.rules.scores[0]-before.rules.scores[1])>core.remainingPoints(before.balls,before.rules.ballOn)||Math.abs(scores[0]-scores[1])>core.remainingPoints(result.nextBalls,verdict.nextBallOn);
            const wrongFirst=Boolean(verdict.foulCode&3);
            // Search candidates carry settled nominal evidence and a complete outcome.
            const nominal=candidate.evidence?.nominal,outcome=candidate.outcome;
            const completeNominal=Boolean(candidate.shot&&outcome&&Number.isFinite(outcome.score)&&Number.isFinite(outcome.nextBallOn)&&
              Array.isArray(outcome.firstHits)&&Number.isFinite(outcome.simulatedSeconds)&&outcome.simulatedSeconds>=0);
            const nominalLegal=completeNominal&&(nominal?.legal===true||outcome.foulCode===0);
            const miss=wrongFirst&&!needsSnookers&&(direct.hasDirectHit===true||nominalLegal);
            current.pending={offender:seat,before,result:verdict,miss};
            emit('ruling.miss',{basis:!wrongFirst?'not-wrong-first':needsSnookers?'needs-snookers':direct.hasDirectHit===true?'direct-hit':nominalLegal?'nominal-trial':'no-clear-evidence',
              miss,direct:direct.hasDirectHit??null,nominalLegal,needsSnookers,experimental:true});
            freeBallAssessment();checkpoint('foul-ruling');continue;
          }
          if(!result.nextSnapshot){reason='continuation-needs-ruling';break;}
          current.snapshot=copy(result.nextSnapshot);
          checkpoint('stroke-ruling');
          if(!current.snapshot.rules.ballOn){winner=scores[0]===scores[1]?null:scores[0]>scores[1]?0:1;reason='frame-end';break;}
          if(finishEarly())break;
        }
        reason=reason||(current.cancelled?'cancelled':'shot-limit');
        const complete=winner!=null,summary={mode:'arena',execution:'isolated-original-physics',complete,reason,winner,shots:current.shots,scores:[...current.snapshot.rules.scores],participants,seed};
        const resume=checkpoint(reason);recorder.endFrame(summary);last={...summary,resume,busy:false,phase:complete?'complete':current.cancelled?'cancelled':'paused'};await recorder.flush();return status();
      } catch(error) {
        const summary={mode:'arena',execution:'isolated-original-physics',complete:false,reason:current.cancelled?'cancelled':error.code||'failed',error:error.message,shots:current.shots,scores:current.snapshot?.rules?.scores,participants};
        const resume=recorder&&current.snapshot?checkpoint(summary.reason):null;
        if(recorder){emit('arena.failure',summary);recorder.endFrame(summary);await recorder.flush();}
        last={...summary,resume,busy:false,phase:current.cancelled?'cancelled':'failed'};return status();
      } finally {current.manager?.cancel();current.search?.cancel();current.trial?.dispose();for(const client of current.clients)client.cancel();if(job===current)job=null;}
    }
    async function runSeries({players,winsRequired=5,seed=Date.now()>>>0,budgetMs=30000,maxShots=160,resume=null}={}) {
      if(job||series?.busy)throw new Error('Arena is already running');
      if(!Number.isInteger(winsRequired)||winsRequired<1||winsRequired>5)throw new Error('Series supports one to five wins');
      const captured=resume?.initial||await capture(),initial=copy(captured.snapshot||captured);
      if(initial.rules.nRounds!==0||initial.rules.scores.some(score=>score!==0))throw new Error('Series requires a fresh frame');
      series=resume?{...copy(resume.series),frames:copy(resume.series.frames.filter(f=>f.complete)),busy:true,cancelled:false,phase:'playing'}:
        {id:'series_'+Date.now().toString(36),busy:true,cancelled:false,winsRequired,wins:[0,0],frames:[],seed,phase:'playing'};
      seed=series.seed;winsRequired=series.winsRequired;let continuation=resume?.frame;
      while(!series.cancelled&&Math.max(...series.wins)<winsRequired) {
        const index=series.frames.length,breaker=index%2,snapshot=copy(initial);
        snapshot.rules.playerIndex=breaker;
        const frameSeed=(seed+Math.imul(index+1,0x9e3779b9))>>>0;
        series.currentFrame=index+1;
        const previousShots=continuation?.shots||0,segments=continuation?.segments||[];
        const result=await run({players,maxShots:maxShots-previousShots,seed:frameSeed,budgetMs,resumeFrom:continuation||{snapshot},
          seriesContext:{id:series.id,index:index+1,breaker,winsRequired,scoreBefore:[...series.wins]}});
        series.frames.push({index:index+1,seed:frameSeed,breaker,frameId:result.recording?.frameId,complete:result.complete,
          winner:result.winner,scores:result.scores,shots:previousShots+result.shots,reason:result.reason,
          segments:[...segments,result.recording?.frameId]});
        continuation=null;
        if(!result.complete){series.phase=series.cancelled?'cancelled':'paused';break;}
        series.wins[result.winner]++;
      }
      series.busy=false;
      if(Math.max(...series.wins)>=winsRequired){series.phase='complete';series.winner=series.wins.indexOf(winsRequired);}
      recorder?.event('series.end',copy(series));await recorder?.flush();
      return status();
    }
    return {run,runSeries,status,cancel};
  }
  return {create};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLArena;
