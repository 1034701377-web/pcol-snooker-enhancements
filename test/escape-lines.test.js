const test = require('node:test')
const assert = require('node:assert/strict')
const lines = require('../src/escape-lines')
const search = require('../src/candidate-search')
const geometry = require('../src/search-geometry')
const bounds = {minX: -1.7969, maxX: 1.7969, minZ: -.8971, maxZ: .8971}
const ball = (i,n,x,z) => ({i,n,x,z,r:.02625,active:true})
const cage = () => ({
  balls:[ball(0,0,.08,0),ball(1,1,1.05,-.22),ball(16,2,.14,0),
    ball(17,3,.02,0),ball(18,4,.08,.06),ball(19,5,.08,-.06)],
  bounds, rules:{ballOn:2,playerIndex:1,nRounds:9}, pockets:[]
})
const foul = (extra={}) => ({
  status:'complete',adjudication:{score:-4,foulCode:2,nextBallOn:2,continueBreak:false},
  firstHits:[16],contacts:[{ballIndex:16,x:.0875,z:0}],nextBalls:[ball(0,0,.12,.01)],
  stroke:[1,0,0,0,0,0,0,0],potted:[],...extra
})
function rig(state,simulate,overrides={}) {
  const trial={snapshot:()=>state,simulate,cancel(){}}
  return search.create({getTrial:()=>trial,getState:s=>s,
    geometry:{...geometry,evaluate:()=>({score:-25,features:{}}),...overrides}})
}

test('an enclosed cue has no ideal mirror line but still offers playable attempts',async()=>{
  const s=cage()
  assert.equal(geometry.generate(s).length,0)
  assert.equal(geometry.generateRecovery(s,{multiCushion:true}).length,0)
  const a=geometry.escapeSeeds(s)
  assert.ok(a.length>1&&a.length<=6)
  assert.ok(a.every(c=>c.targetIndex===1&&c.shot.power>0&&Math.abs(Math.hypot(c.shot.direction.x,c.shot.direction.z)-1)<1e-9))
  let calls=0, audit
  const decision=await rig(s,async()=>foul({stroke:[++calls,0,0,0,0,0,0,0]})).run({onAudit:a=>audit=a})
  assert.ok(calls>1)
  assert.equal(decision.status,'complete')
  assert.equal(decision.selected.forcedEscape,true)
  assert.equal(decision.selected.evidence.nominal.legal,false)
  assert.equal(decision.selected.outcome.score,-4)
  assert.equal(decision.selected.outcome.foulCode,2)
  assert.equal(decision.searchIntent.achieved,false)
  assert.equal(decision.counts.reasons.foul,calls)
  assert.deepEqual(decision.categoryBest,{})
  assert.deepEqual(audit.accepted,[])
  assert.equal(decision.candidates.length,1)
  assert.ok(decision.selected.stroke[0]>0)
})

test('a corrected legal contact always beats a near miss, even with a worse positional score',async()=>{
  const s=cage(),directions=[]
  const line=geometry.escapeSeeds(s)[0]
  const found=await rig(s,async shot=>{
    directions.push(shot.direction)
    return directions.length===1?foul({contacts:[],nextBalls:[ball(0,0,1.3,-.19)]}):
      foul({adjudication:{score:0,foulCode:0,continueBreak:false},firstHits:[1]})
  },{escapeSeeds:()=>[line]}).run()
  assert.equal(directions.length,2)
  assert.notDeepEqual(directions[0],directions[1])
  assert.equal(found.selected.label,'解球偏差修正')
  assert.equal(found.selected.score,-25)
  assert.equal(found.selected.evidence.nominal.legal,true)
  assert.equal(found.searchIntent.fallbackTriggered,false)
})

test('wrong-colour caroms cannot improve first-contact error, and a cushion reverses the correction sign',()=>{
  const cue={x:0,z:0},red={x:1,z:.1}
  const blocked=lines.approach(cue,red,[{ballIndex:16,x:.05,z:0},{kind:'cushion',x:1,z:.09}],red)
  assert.ok(blocked.gap>.95)
  const rail=lines.approach(cue,red,[{kind:'cushion',x:.5,z:0}],{x:1.2,z:0})
  assert.equal(rail.rails,1)
  assert.ok(rail.correction<0)
  assert.ok(lines.approach(cue,red,[],{x:1.2,z:0}).correction>0)
})

test('touching ball play-away and a declared free ball preserve the nomination',()=>{
  const s=cage()
  s.balls=[ball(0,0,0,0),ball(16,2,.0525,0),ball(21,7,.6,0)]
  s.rules={ballOn:252,freeBallNominee:16,nominatedColour:7}
  const a=geometry.escapeSeeds(s)
  assert.ok(a.length)
  assert.ok(a.every(c=>c.nominatedColour===7&&c.targetIndex===16))
  assert.equal(a[0].route,'away')
  assert.ok(a[0].shot.direction.x<0)
  s.balls[1].active=false
  assert.deepEqual(geometry.escapeSeeds(s),[])
})

test('a pending ruling, invalid stroke, unfinished or changed snapshot never becomes a forced shot',async()=>{
  const s=cage()
  const invalid=[{status:'incomplete'},{status:'needs-ruling'},{stale:true},{reviewReasons:['review']},
    {stroke:[1,2,3,4,5,6,7,NaN]},{stroke:[]},{adjudication:null},{adjudication:{foulCode:1}},{nextBalls:null}]
  for(const extra of invalid){
    const result=await rig(s,async()=>foul(extra)).run({maxCandidates:1})
    assert.ok(result.selected==null,JSON.stringify(extra))
    assert.deepEqual(result.candidates,[])
  }
  const pending=cage()
  pending.rules.freeBallReview=true
  const result=await rig(pending,async()=>assert.fail('no trials during a ruling')).run()
  assert.equal(result.status,'needs-ruling')
  let n=0
  const stale=await rig(s,async()=>foul({stale:++n>1})).run()
  assert.equal(stale.status,'stale')
  assert.equal(stale.selected,null)
  const task=rig(s,async()=>{task.cancel();return foul()})
  const cancelled=await task.run()
  assert.equal(cancelled.status,'cancelled')
  assert.deepEqual(cancelled.candidates,[])
})

test('a restored failure changes the attempt and the absolute trial cap is respected',async()=>{
  const s=cage(),task=rig(s,async()=>foul())
  const first=await task.run({maxCandidates:3})
  assert.equal(first.counts.tried,3)
  const next=await task.run({maxCandidates:3,failureEvidence:[{...first.selected,result:first.selected.outcome}]})
  assert.notDeepEqual(next.selected.shot.direction,first.selected.shot.direction)
  assert.equal(next.counts.tried,3)
})
