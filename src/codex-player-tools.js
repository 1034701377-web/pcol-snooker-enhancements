/* Standalone competition tools. Deliberately excluded from the userscript build.
 * All model responses are constructed from objective allowlists. Local policy
 * scores live only in hiddenAudit(); neither identities nor ordering use them.
 */
const PCOLCodexTools = (() => {
  const copy = value => value == null ? value : structuredClone(value);
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const active = ball => ball.active !== false;
  const bounded = (value, fallback, min, max) => finite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  const pick = (value, fields) => Object.fromEntries(fields.filter(k => value?.[k] !== undefined).map(k => [k, copy(value[k])]));
  const ballView = b => pick(b, ['i','n','r','active','x','y','z']);
  const ruleView = r => pick(r, ['ballOn','inHand','nRounds','playerIndex','scores','nominatedColour','nominationSource',
    'freeBallNominee','freeBallAvailable','freeBallReview','freeBallDeclined','respottedBlack']);
  const shotView = s => ({direction:pick(s?.direction,['x','z']), ...pick(s,['power','vertical','side','elevation'])});
  const modes = Object.freeze({balanced:'balanced', attacking:'attacking', defensive:'defensive', 'hit-and-run':'balanced'});
  const toolNames = ['observe','routes','prepare_turn','set_mode','trial','inspect','sample','branch','query'];
  const trialProperties = {
    parentId:{type:'string',description:'Candidate whose settled endpoint is the start of this hypothetical branch.'},
    routeId:{type:'string'},candidateId:{type:'string',description:'Refine a previous candidate at this same root/branch.'},
    targetId:{type:'integer'},pocketId:{type:'integer'},
    tactic:{type:'string',enum:['any','attack','safety','escape','develop','hit-and-run']},
    count:{type:'integer',minimum:1,maximum:12},variantOffset:{type:'integer',minimum:0},
    parameters:{type:'object',properties:{power:{type:'number'},vertical:{type:'number'},side:{type:'number'},elevation:{type:'number'},angleOffset:{type:'number'}},additionalProperties:false},
    shot:{type:'object',properties:{direction:{type:'object',properties:{x:{type:'number'},z:{type:'number'}},required:['x','z'],additionalProperties:false},power:{type:'number'},vertical:{type:'number'},side:{type:'number'},elevation:{type:'number'}},required:['direction','power'],additionalProperties:false}
  };
  const schema = (properties,required=[]) => ({type:'object',properties,required,additionalProperties:false});
  const toolDefinitions = [
    {name:'observe',description:'See every ball, exact coordinates, legal targets, scores, rules, placements, mode and budget. parentId observes a verified trial endpoint.',inputSchema:schema({parentId:{type:'string'}})},
    {name:'routes',description:'Browse ALL independent target/pocket/tactic routes in neutral target-ID order; routes are geometric possibilities, not verified shots or local recommendations.',inputSchema:schema(pick(trialProperties,['parentId','targetId','pocketId','tactic']))},
    {name:'prepare_turn',description:'Choose an in-hand cue placement, free-ball nominee (null declines), or colour declaration. Invalidates earlier candidates. All choices are listed by observe.',inputSchema:schema({placementId:{type:'string'},cuePosition:{type:'object',properties:{x:{type:'number'},y:{type:'number'},z:{type:'number'}},required:['x','y','z'],additionalProperties:false},freeBallNominee:{type:['integer','null']},nominatedColour:{type:'integer',minimum:2,maximum:7}})},
    {name:'set_mode',description:'Set balanced, attacking, defensive or hit-and-run. Attacking/defensive change default trial tactics; all routes remain inspectable. You retain final selection.',inputSchema:schema({mode:{type:'string',enum:Object.keys(modes)},reason:{type:'string',maxLength:180}},['mode'])},
    {name:'trial',description:'Physically try distinct routes at the current position. Choose target/pocket/tactic or routeId, then refine with candidateId+parameters. Custom shot allowed. Returns objective results and opaque candidate IDs; only complete legal root candidates can be selected.',inputSchema:schema(trialProperties)},
    {name:'inspect',description:'Get every final ball position for a trial candidate. Request trajectory for recorded cue and object-ball paths, samples for execution-error trials, or positions for sample endpoints.',inputSchema:schema({candidateId:{type:'string'},trajectory:{type:'boolean'},samples:{type:'boolean'},positions:{type:'boolean'}},['candidateId'])},
    {name:'sample',description:'Run explicit execution-error samples using the same skill profile as actual play. Reports actual outcomes and sample counts, with no quality score.',inputSchema:schema({candidateId:{type:'string'},count:{type:'integer',minimum:1,maximum:12},positions:{type:'boolean'}},['candidateId'])},
    {name:'branch',description:'Continue physics from a candidate endpoint (same player or opponent according to rules). Inspect routes with parentId first. Branch candidates are evidence only and cannot execute at the root.',inputSchema:schema(trialProperties,['parentId'])},
    {name:'query',description:'Read selected ball details or all current state; optionally include unverified geometric routes. parentId selects a hypothetical endpoint.',inputSchema:schema({...pick(trialProperties,['parentId','targetId','pocketId','tactic']),ballIds:{type:'array',items:{type:'integer'}},routes:{type:'boolean'}})}
  ];
  const clock = () => performance.now();
  const error = (code, message) => Object.assign(new Error(message), {code});
  function create({snapshot, getTrial, getState, geometry, policy, skill, brain, development, turnOptions,
    onEvent = () => {}, budget = {}, skillLevel = 'strong', initialMode = 'balanced', lastOutcome = null, random = Math.random, getCurrentSnapshot} = {}) {
    if(!snapshot || !getTrial || !getState || !geometry)throw new TypeError('Snapshot, trial, state and geometry are required');
    const root = copy(snapshot), fingerprint = JSON.stringify(root), trial = getTrial();
    const limit = {calls:Math.floor(bounded(budget.calls ?? budget.maxCalls,32,1,256)),
      trials:Math.floor(bounded(budget.trials ?? budget.maxTrials,80,1,2000)),
      wallMs:bounded(budget.wallMs ?? budget.maxWallMs,180000,100,1800000),
      trialMs:bounded(budget.trialMs ?? budget.maxTrialMs,5000,50,60000),
      branchDepth:Math.floor(bounded(budget.branchDepth,5,1,16))};
    const started = clock(), counters = {calls:0,trials:0,nominalTrials:0,sampleTrials:0,branchTrials:0,physicsMs:0};
    const candidates = new Map(), routes = new Map(), catalogs = new Map(), events = [], evaluations = [];
    let draft = copy(root), mode = Object.hasOwn(modes,initialMode)?initialMode:'balanced', epoch = 0, busy = false, disposed = false, placement = null;
    let sequence = 0;
    const freshId = prefix => {
      const suffix = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() :
        Array.from({length:4},()=>Math.floor(Math.random()*0x100000000).toString(16).padStart(8,'0')).join('');
      return `${prefix}-${suffix}-${++sequence}`;
    };
    const scope = freshId('position');
    function emit(type, data) { const event={type,elapsedMs:clock()-started,...copy(data)};events.push(event);onEvent(type,copy(event)); }
    function assertCurrent() {
      if(disposed)throw error('disposed','This decision session is closed');
      const live = getCurrentSnapshot ? getCurrentSnapshot() : trial.snapshot();
      if(JSON.stringify(live)!==fingerprint)throw error('stale','The table changed; this decision session is stale');
    }
    function assertBudget(wantsTrial=false) {
      assertCurrent();
      if(clock()-started>=limit.wallMs)throw error('time-budget','Decision wall-clock budget exhausted');
      if(wantsTrial && counters.trials>=limit.trials)throw error('trial-budget','Decision trial budget exhausted');
    }
    const usage = () => ({...counters,elapsedMs:Math.round(clock()-started),limits:copy(limit),
      remainingTrials:Math.max(0,limit.trials-counters.trials),remainingCalls:Math.max(0,limit.calls-counters.calls),
      remainingMs:Math.max(0,Math.round(limit.wallMs-(clock()-started)))});
    const stateFor = snap => ({...getState(copy(snap)),style:modes[mode],skill:skillLevel,rootPlayerIndex:snap.rules.playerIndex});
    function getCandidate(id) {
      const row = candidates.get(id);
      if(!row || row.epoch!==epoch)throw error('unknown-candidate','Unknown or invalidated candidate ID');
      return row;
    }
    function context(parentId) {
      if(!parentId)return {snapshot:draft,state:stateFor(draft),parent:null,key:`root:${epoch}`,depth:0};
      const parent = getCandidate(parentId);
      if(!parent.legal || !parent.result.nextSnapshot || parent.result.nextContext?.requiresDraw)
        throw error('no-continuation','This outcome has no settled legal automatic continuation');
      if(parent.depth>=limit.branchDepth)throw error('branch-depth','Maximum branch depth reached');
      const next = parent.result.nextSnapshot;
      if(!next.rules.ballOn)throw error('frame-ended','This branch ends the frame');
      return {snapshot:next,state:stateFor(next),parent,key:parent.id,depth:parent.depth+1};
    }
    function optionsFor(state) {
      const rules=state.rules, natural=geometry.targets({...state,rules:{...rules,freeBallNominee:null}});
      const eligible = rules.freeBallAvailable ? state.balls.filter(b=>active(b)&&b.n>0&&!natural.some(t=>t.i===b.i)).map(b=>b.i).sort((a,b)=>a-b) : [];
      return {placements:rules.inHand>0?(turnOptions?.placements(state)||[]).map(p=>pick(p,['id','x','y','z'])):[],
        freeBallNominees:eligible,canDeclineFreeBall:!!rules.freeBallAvailable,
        colourDeclarations:rules.ballOn===252?[...new Set(state.balls.filter(b=>active(b)&&b.n>=2).map(b=>b.n))].sort((a,b)=>a-b):[],
        required:{freeBallReview:!!rules.freeBallReview,
          freeBallChoice:!!rules.freeBallAvailable && rules.freeBallNominee==null && !rules.freeBallDeclined,
          colourDeclaration:!!state.touching?.requiresColourDeclaration && rules.nominationSource!=='manual'},
        placementSelected:placement && pick(placement,['x','y','z'])};
    }
    function observation(parentId) {
      assertCurrent();
      const ctx=context(parentId), s=ctx.state;
      return {positionId:scope,revision:epoch,parentId:parentId||null,depth:ctx.depth,mode,algorithmStyle:modes[mode],
        rules:ruleView(s.rules),scores:copy(s.rules.scores||s.scores||[]),remainingPoints:s.remainingPoints??null,
        balls:s.balls.map(ballView).sort((a,b)=>a.i-b.i),legalTargetIds:geometry.targets(s).map(b=>b.i).sort((a,b)=>a-b),
        pockets:(s.pockets||[]).map((p,i)=>({i,...pick(p,['x','z','r']),normal:pick(p.normal,['x','z']),maxHalfOpen:p.maxHalfOpen})),
        bounds:pick(s.bounds,['minX','maxX','minZ','maxZ']),
        touching:pick(s.touching,['indices','eligibleIndices','deemedHit','requiresColourDeclaration','tolerance']),
        turnOptions:optionsFor(s),skill:{level:skillLevel,calibration:'heuristic human execution uncertainty'},
        lastOutcome:lastOutcome && pick(lastOutcome,['actor','nextActor','score','foulCode','potted','firstHits','continueBreak','nextBallOn','reason']),
        tools:toolNames,budget:usage(),branchEvidence:'Only explicit completed trial results verify future play; geometric routes remain unverified.'};
    }
    function ready(ctx) {
      const required=optionsFor(ctx.state).required;
      if(required.freeBallReview)throw error('needs-ruling','The controller must settle free-ball review first');
      if(required.freeBallChoice || required.colourDeclaration)throw error('prepare-turn','Use prepare_turn to make the required free-ball or colour declaration');
    }
    function normalizeShot(source) {
      const d=source?.direction,length=Math.hypot(d?.x,d?.z);
      if(!finite(length)||length<1e-9)throw error('invalid-shot','A finite nonzero direction is required');
      const out={direction:{x:d.x/length,z:d.z/length},power:source.power,vertical:source.vertical??0,side:source.side??0,elevation:source.elevation??0};
      if(!finite(out.power)||out.power<0||out.power>1 || !finite(out.vertical)||Math.abs(out.vertical)>1 ||
        !finite(out.side)||Math.abs(out.side)>1 || !finite(out.elevation)||out.elevation<0||out.elevation>Math.PI/4)
        throw error('invalid-shot','Power must be 0..1, spin -1..1, elevation 0..pi/4');
      return out;
    }
    function shotKey(seed) { const s=seed.shot;return [seed.kind,seed.targetIndex,seed.potTargetIndex??'',seed.pocketIndex??'',seed.nominatedColour??'',
      s.direction.x,s.direction.z,s.power,s.vertical||0,s.side||0,s.elevation||0].map(v=>typeof v==='number'?Math.round(v*1e7)/1e7:v).join(':'); }
    const neutralCompare = (a,b) => (a.targetIndex??-1)-(b.targetIndex??-1) || (a.pocketIndex??-1)-(b.pocketIndex??-1) ||
      String(a.kind).localeCompare(String(b.kind)) || (a.potTargetIndex??-1)-(b.potTargetIndex??-1) || shotKey(a).localeCompare(shotKey(b));
    function catalog(ctx) {
      if(catalogs.has(ctx.key))return catalogs.get(ctx.key);
      const s=ctx.state, cue=s.balls.find(b=>b.n===0&&active(b)), targets=geometry.targets(s).slice().sort((a,b)=>a.i-b.i);
      let seeds=[];
      // Each target gets its own generator budget, so the legacy 96-seed global
      // truncation cannot silently remove a later red or colour from browsing.
      for(const target of targets)seeds.push(...geometry.generate({...s,rules:{...s.rules,freeBallNominee:target.i}}));
      if(cue)for(const r of [...(geometry.attackRoutes?.(s,cue,targets)||[]),...(geometry.doubleRoutes?.(s,cue,targets)||[])]) {
        const variants=r.aimVariants?.length?r.aimVariants:[r];
        for(const v of variants) {
          const power=Math.max(.20,Math.min(.55,.20+.045*(v.travel??r.travel??0)+.10*(1-(r.cut??0))));
          seeds.push({...r,shot:{direction:v.direction||r.direction,power,vertical:0,side:0,elevation:0}});
        }
      }
      if(turnOptions?.isOpening(s))seeds.push(...turnOptions.openingShots(s));
      if(development?.generate)seeds.push(...development.generate(s,geometry));
      const unique=new Map();
      for(const seed of seeds) {
        if(!seed.shot || !targets.some(t=>t.i===seed.targetIndex))continue;
        const entry={...seed,shot:normalizeShot(seed.shot)};
        if(s.rules.ballOn===252)entry.nominatedColour=s.rules.nominatedColour||s.balls.find(b=>b.i===seed.targetIndex)?.n;
        unique.set(shotKey(entry),entry);
      }
      const groups=new Map();
      for(const seed of [...unique.values()].sort(neutralCompare)) {
        const key=[seed.kind,seed.targetIndex,seed.potTargetIndex??'',seed.pocketIndex??'',!!seed.plant,!!seed.doubleShot,!!seed.opening,!!seed.development].join(':');
        if(!groups.has(key))groups.set(key,{id:freshId('route'),ctxKey:ctx.key,seeds:[]});
        groups.get(key).seeds.push(seed);
      }
      const list=[...groups.values()];for(const row of list)routes.set(row.id,row);
      catalogs.set(ctx.key,list);return list;
    }
    function routeView(row) {
      const s=row.seeds[0];return {id:row.id,targetId:s.targetIndex,potTargetId:s.potTargetIndex??s.targetIndex,
        pocketId:s.pocketIndex??null,tactic:s.kind,opening:!!s.opening,plant:!!s.plant,double:!!s.doubleShot,
        development:!!s.development,variants:row.seeds.length,verified:false};
    }
    function filterRoutes(ctx,args) {
      const aliases={attack:'attack',attacking:'attack',safety:'safety',defensive:'safety',escape:'escape',develop:'development'};
      const wanted=args.tactic==null || args.tactic==='any' || args.tactic==='hit-and-run'?null:(aliases[args.tactic]||args.tactic);
      return catalog(ctx).filter(row=>{const s=row.seeds[0];return (args.targetId==null||s.targetIndex===args.targetId) &&
        (args.pocketId==null||s.pocketIndex===args.pocketId) && (!wanted||(wanted==='development'?!!s.development:s.kind===wanted));});
    }
    function outcomeView(result,ctx,{details=false,trajectory=false}={}) {
      const v=result.adjudication,actor=ctx.snapshot.rules.playerIndex;
      const out={status:result.status,legal:result.status==='complete'&&!!v&&!v.foulCode,score:v?.score??null,
        foulCode:v?.foulCode??null,penalty:v?.foulCode?Math.max(0,-(v.score||0)):0,
        potted:copy(result.potted||[]),firstHits:copy(result.firstHits||[]),outOfBounds:copy(result.outOfBounds||[]),
        actor,nextActor:result.nextSnapshot?.rules.playerIndex??result.nextContext?.playerIndex??(v?(v.continueBreak?actor:1-actor):null),
        nextBallOn:v?.nextBallOn??null,continueBreak:v?.continueBreak??false,
        frameOutcome:v?.frameOutcome??null,simulatedSeconds:result.simulatedSeconds??null,
        continuationVerified:false,continuationAvailable:!!result.nextSnapshot?.rules.ballOn};
      if(details){out.balls=(result.nextBalls||result.balls||[]).map(ballView);out.nextRules=ruleView(result.nextSnapshot?.rules||result.nextContext||{});}
      if(trajectory){out.trajectory=(result.trace||[]).map(frame=>({...pick(frame,['t','seconds','x','y','z']),
        ...(Array.isArray(frame.balls)?{balls:frame.balls.map(ballView)}:{})}));
        out.contacts=(result.contacts||[]).map(c=>pick(c,['t','seconds','ballIndex','kind','x','y','z','legal']));
        out.trajectoryScope=(result.trace||[]).some(frame=>Array.isArray(frame.balls))?'cue and all object-ball sampled paths; exact settled endpoints are in balls':'cue-ball path only; exact settled endpoints are in balls';}
      if(result.reviewReasons)out.reviewReasons=copy(result.reviewReasons);
      if(result.reason)out.incompleteReason=result.reason;
      return out;
    }
    function candidateView(row,opts={}) {
      return {id:row.id,positionId:scope,revision:epoch,parentId:row.ctx.parent?.id||null,depth:row.depth,
        executable:!row.ctx.parent && row.legal,targetId:row.seed.targetIndex,potTargetId:row.seed.potTargetIndex??row.seed.targetIndex,
        pocketId:row.seed.pocketIndex??null,tactic:row.seed.kind,mode:row.mode,shot:shotView(row.seed.shot),
        nominatedColour:row.seed.nominatedColour??null,skill:{level:row.skill?.level||skillLevel,
          ...pick(row.skill,['angleSigma','powerSigma','verticalSigma'])},
        outcome:outcomeView(row.result,row.ctx,opts),sampling:{count:row.samples.length,
          completed:row.samples.filter(r=>r.result.status==='complete'&&r.result.adjudication).length,
          legal:row.samples.filter(r=>r.result.status==='complete'&&r.result.adjudication&&!r.result.adjudication.foulCode).length,
          pottedTarget:row.samples.filter(r=>r.result.potted?.includes(row.seed.potTargetIndex??row.seed.targetIndex)).length,
          fouls:row.samples.filter(r=>r.result.adjudication?.foulCode).length},
        verifiedContinuationIds:[...candidates.values()].filter(c=>c.ctx.parent?.id===row.id&&c.legal).map(c=>c.id)};
    }
    async function simulate(ctx,seed,kind='nominal') {
      assertBudget(true);ready(ctx);counters.trials++;
      if(kind==='sample')counters.sampleTrials++;else if(ctx.parent)counters.branchTrials++;else counters.nominalTrials++;
      const before=clock(),remaining=Math.max(1,limit.wallMs-(before-started));
      const opts={nominatedColour:seed.nominatedColour,maxWallMs:Math.min(limit.trialMs,remaining),maxSteps:100000,trace:true};
      let result;
      try {
        result=ctx.parent?await trial.simulateFrom(ctx.parent.result,seed.shot,opts):
          await trial.simulateScenario({balls:draft.balls,rules:draft.rules,...(placement?{cuePosition:placement}:{})},seed.shot,opts);
      } finally { counters.physicsMs+=clock()-before; }
      assertCurrent();
      if(result.stale || result.snapshot && JSON.stringify(result.snapshot)!==fingerprint)throw error('stale','Trial result does not belong to this table');
      return result;
    }
    async function runSeed(ctx,seed) {
      const result=await simulate(ctx,seed), id=freshId('candidate');
      const legal=result.status==='complete'&&!!result.adjudication&&!result.adjudication.foulCode&&!!result.nextBalls&&finite(result.adjudication.nextBallOn);
      const row={id,epoch,ctx,depth:ctx.depth,seed:copy(seed),mode,result,legal,samples:[],
        skill:skill?.describe(ctx.state,seed,skillLevel)||{level:skillLevel}};
      candidates.set(id,row);
      let evaluation=null;
      if(result.status==='complete'&&result.adjudication) {
        try {evaluation=policy?.evaluate(ctx.state,seed,result,geometry)||geometry.evaluate?.(ctx.state,seed,result)||null;}
        catch(e){evaluation={error:String(e.message||e)};}
      }
      evaluations.push({candidateId:id,evaluation:copy(evaluation)});
      emit('model.trial',{id,mode,parentId:ctx.parent?.id||null,seed:copy(seed),result:copy(result),evaluation:copy(evaluation)});
      return row;
    }
    async function trialTool(args,forcedParent) {
      const ctx=context(forcedParent||args.parentId);ready(ctx);
      const count=Math.floor(bounded(args.count,4,1,12)),seeds=[];
      if(args.shot) {
        if(!Number.isInteger(args.targetId)||!geometry.targets(ctx.state).some(b=>b.i===args.targetId))throw error('invalid-target','An explicit legal targetId is required');
        const target=ctx.state.balls.find(b=>b.i===args.targetId);
        seeds.push({kind:args.tactic==='safety'?'safety':args.tactic==='escape'?'escape':'attack',targetIndex:args.targetId,
          pocketIndex:args.pocketId,shot:normalizeShot(args.shot),nominatedColour:ctx.state.rules.ballOn===252?(ctx.state.rules.nominatedColour||target.n):undefined});
      } else if(args.candidateId) {
        const base=getCandidate(args.candidateId);
        if(base.ctx.key!==ctx.key)throw error('wrong-branch','Refinement must use its original root or branch');
        const overrides=args.parameters||{};
        if(!Object.keys(overrides).some(k=>['power','vertical','side','elevation','angleOffset'].includes(k)))throw error('parameters-required','Supply a power/spin/elevation/angleOffset refinement');
        const shot={...base.seed.shot,...pick(overrides,['power','vertical','side','elevation'])};
        if(overrides.angleOffset!=null) {
          if(!finite(overrides.angleOffset)||Math.abs(overrides.angleOffset)>Math.PI)throw error('invalid-angle','angleOffset must be within -pi..pi');
          const a=Math.atan2(shot.direction.z,shot.direction.x)+overrides.angleOffset;shot.direction={x:Math.cos(a),z:Math.sin(a)};
        }
        seeds.push({...base.seed,shot:normalizeShot(shot)});
      } else {
        const effectiveArgs={...args,tactic:args.tactic??(mode==='attacking'?'attack':mode==='defensive'?'safety':'any')};
        const list=args.routeId?[routes.get(args.routeId)]:filterRoutes(ctx,effectiveArgs);
        if(list.some(row=>!row||row.ctxKey!==ctx.key))throw error('unknown-route','Unknown or invalidated route ID');
        const filtered=list.filter(Boolean);
        // Breadth first: first variant of every independent route before another
        // power/spin variant. Never sort by local policy, success or quality.
        const offset=Math.floor(bounded(args.variantOffset,0,0,1000));
        const max=Math.max(0,...filtered.map(row=>row.seeds.length));
        for(let variant=offset;variant<max&&seeds.length<count;variant++)for(const row of filtered)
          if(row.seeds[variant]&&seeds.length<count)seeds.push(row.seeds[variant]);
        if(args.parameters)for(let i=0;i<seeds.length;i++)seeds[i]={...seeds[i],shot:normalizeShot({...seeds[i].shot,...pick(args.parameters,['power','vertical','side','elevation'])})};
      }
      const out=[];
      for(const seed of seeds) { assertBudget(true);out.push(candidateView(await runSeed(ctx,seed))); }
      return {candidates:out,routeCoverage:'Selected filters only. Use routes to inspect every target/pocket family.',budget:usage()};
    }
    function prepare(args) {
      const next=copy(draft),s=stateFor(next),r=next.rules,opts=optionsFor(s);
      if(r.freeBallReview)throw error('needs-ruling','Controller must settle free-ball review first');
      let nextPlacement=placement;
      if(args.placementId!=null || args.cuePosition!=null) {
        if(!(r.inHand>0))throw error('not-in-hand','Cue placement is allowed only with ball in hand');
        const p=args.placementId!=null?opts.placements.find(p=>p.id===args.placementId):args.cuePosition;
        const d=s.dArea,cue=s.balls.find(b=>b.n===0),radius=cue?.r||.026;
        if(!p||!['x','y','z'].every(k=>finite(p[k]))||!d)throw error('invalid-placement','A valid D-area placement is required');
        const dx=p.x-d.center.x,dz=p.z-d.center.z;
        if(Math.abs(p.y-(d.center.y??cue.y))>1e-5||dx*dx+dz*dz>d.radius*d.radius+1e-9||dx*d.arcDir.x+dz*d.arcDir.z< -1e-9||
          s.balls.some(b=>b.n>0&&active(b)&&Math.hypot(b.x-p.x,b.z-p.z)<radius+(b.r||.026)+1e-5))
          throw error('invalid-placement','Cue placement must be inside the D and clear of object balls');
        nextPlacement=pick(p,['x','y','z']);Object.assign(next.balls.find(b=>b.n===0),nextPlacement,{active:true});
      }
      if(Object.hasOwn(args,'freeBallNominee')) {
        if(!r.freeBallAvailable)throw error('no-free-ball','No free-ball nomination is available');
        if(args.freeBallNominee!==null&&!opts.freeBallNominees.includes(args.freeBallNominee))throw error('invalid-nomination','Nominee must be an active ball not otherwise on');
        r.freeBallNominee=args.freeBallNominee;r.freeBallDeclined=args.freeBallNominee===null;
      }
      if(Object.hasOwn(args,'nominatedColour')) {
        if(r.ballOn!==252||!opts.colourDeclarations.includes(args.nominatedColour))throw error('invalid-colour','Declare an available colour number from 2 to 7');
        r.nominatedColour=args.nominatedColour;r.nominationSource='manual';
      }
      draft=next;placement=nextPlacement;epoch++;routes.clear();catalogs.clear();
      emit('model.prepare-turn',{draftSnapshot:copy(draft),placement:copy(placement),revision:epoch});
      return observation();
    }
    async function call(name,args={}) {
      if(busy)throw error('busy','Model tools must run sequentially');
      assertBudget();
      if(counters.calls>=limit.calls)throw error('call-budget','Decision tool-call budget exhausted');
      if(!toolNames.includes(name))throw error('unknown-tool','Unknown model tool');
      counters.calls++;busy=true;const began=clock();emit('model.tool-request',{name,args});
      try {
        let result;
        if(name==='observe')result=observation(args.parentId);
        else if(name==='prepare_turn')result=prepare(args);
        else if(name==='set_mode') {
          if(!Object.hasOwn(modes,args.mode))throw error('invalid-mode','Choose balanced, attacking, defensive or hit-and-run');
          mode=args.mode;emit('model.mode',{mode,algorithmStyle:modes[mode],reason:typeof args.reason==='string'?args.reason.slice(0,180):null});
          result={mode,algorithmStyle:modes[mode],intent:mode==='hit-and-run'?'pot with defensive cue-ball destination':mode,
            effect:'Controls subsequent generation/evaluation style; available targets remain visible and final selection is yours.',budget:usage()};
        } else if(name==='routes') {
          const ctx=context(args.parentId),list=filterRoutes(ctx,args);
          result={parentId:args.parentId||null,total:list.length,routes:list.map(routeView),order:'target ID, pocket ID, tactic; never local rank',budget:usage()};
        } else if(name==='trial')result=await trialTool(args);
        else if(name==='branch') {
          if(!args.parentId)throw error('parent-required','branch requires parentId');
          result=await trialTool(args,args.parentId);
        } else if(name==='inspect') {
          const row=getCandidate(args.candidateId);result=candidateView(row,{details:true,trajectory:!!args.trajectory});
          if(args.samples)result.samples=row.samples.map(sample=>({shot:shotView(sample.shot),outcome:outcomeView(sample.result,row.ctx,{details:!!args.positions,trajectory:!!args.trajectory})}));
          result.budget=usage();
        } else if(name==='sample') {
          const row=getCandidate(args.candidateId);if(!skill?.perturb)throw error('no-skill','Execution uncertainty sampler is unavailable');
          const count=Math.floor(bounded(args.count,3,1,12)),out=[];
          for(let i=0;i<count;i++) {
            const shot=skill.perturb(row.seed.shot,row.skill,random),r=await simulate(row.ctx,{...row.seed,shot},'sample');
            const sample={shot:copy(shot),result:r};row.samples.push(sample);out.push({shot:shotView(shot),outcome:outcomeView(r,row.ctx,{details:!!args.positions})});
            emit('model.sample',{candidateId:row.id,sampleIndex:row.samples.length-1,...sample});
          }
          result={candidate:candidateView(row),samples:out,budget:usage()};
        } else if(name==='query') {
          const ctx=context(args.parentId),s=ctx.state;
          if(args.ballIds)result={balls:s.balls.filter(b=>args.ballIds.includes(b.i)).map(ballView)};
          else result=observation(args.parentId);
          if(args.routes)result.routes=filterRoutes(ctx,args).map(routeView);
          result.budget=usage();
        }
        emit('model.tool-response',{name,elapsedMs:clock()-began,response:copy(result)});return result;
      } catch(e) { emit('model.tool-error',{name,code:e.code||'tool-error',message:String(e.message||e),elapsedMs:clock()-began});throw e; }
      finally {busy=false;}
    }
    function resolve(candidateId) {
      assertCurrent();const row=getCandidate(candidateId);
      if(row.ctx.parent)throw error('branch-not-executable','A hypothetical continuation cannot be played at the current root');
      if(!row.legal)throw error('illegal-candidate','Only settled legal nominal candidates can be executed');
      const result=row.result,v=result.adjudication;
      return {...copy(row.seed),id:row.id,mode:row.mode,skill:copy(row.skill),stroke:copy(result.stroke),actual:copy(result.compiled?.actual),
        outcome:{score:v.score,foulCode:v.foulCode,nextBallOn:v.nextBallOn,potted:copy(result.potted||[]),continueBreak:v.continueBreak,
          nominatedColour:row.seed.nominatedColour},
        evidence:{nominal:outcomeView(result,row.ctx,{details:true}),samples:row.samples.map(s=>outcomeView(s.result,row.ctx,{details:true}))},
        snapshot:copy(draft),draftSnapshot:copy(draft),rootFingerprint:fingerprint,result,usage:usage()};
    }
    function hiddenAudit({includeResults=true}={}) { return {rootSnapshot:copy(root),draftSnapshot:copy(draft),rootFingerprint:fingerprint,
      mode,revision:epoch,usage:usage(),...(includeResults?{events:copy(events)}:{}),evaluations:copy(evaluations),
      candidates:[...candidates.values()].map(row=>({id:row.id,revision:row.epoch,parentId:row.ctx.parent?.id||null,
        depth:row.depth,mode:row.mode,seed:copy(row.seed),skill:copy(row.skill),...(includeResults?{result:copy(row.result),samples:copy(row.samples)}:{evidence:outcomeView(row.result,row.ctx),samples:row.samples.length,rawEvidence:'model.trial and model.sample events'})}))}; }
    return {observation,call,resolve,hiddenAudit,usage,dispose(){disposed=true;if(busy)trial.cancel?.();}};
  }
  return {create,modes,toolNames,toolDefinitions};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLCodexTools;
