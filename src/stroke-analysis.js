/* Post-stroke bookkeeping uses the same evaluators as decisions, without physics. */
const PCOLStrokeAnalysis=(()=>{
  const intent=typeof PCOLShotIntent!=='undefined'?PCOLShotIntent:require('./shot-intent');
  const core=typeof PCOLCore!=='undefined'?PCOLCore:require('./rules-core');
  const geometry=typeof PCOLSearchGeometry!=='undefined'?PCOLSearchGeometry:require('./search-geometry');
  const skill=typeof PCOLShotSkill!=='undefined'?PCOLShotSkill:require('./shot-skill');
  const brain=typeof PCOLTacticalBrain!=='undefined'?PCOLTacticalBrain:require('./tactical-brain');
  function analyze({observation,table,after,result,expectedNext},detailed=true){
    const evidence=observation.practice?{reason:'practice'}:intent.classify(observation,table,geometry,skill);
    if(!detailed)return {intent:evidence};
    const potSuccess=evidence.route?!result.foulCode&&observation.potted.includes(evidence.route.targetIndex):null;
    const snookered=after.rules.ballOn?core.isSnookered(after.balls,after.rules.ballOn,null,{inHand:after.rules.inHand>0}).snookered:null;
    const planCompliance=expectedNext?brain.compliance({...table,balls:after.balls,rules:after.rules},expectedNext,geometry):null;
    return {intent:evidence,potSuccess,snookered,planCompliance};
  }
  return {analyze};
})();
module.exports=PCOLStrokeAnalysis;
