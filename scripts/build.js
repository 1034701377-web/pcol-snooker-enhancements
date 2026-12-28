'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const isDevelopment = process.argv.includes('--dev');
const root = path.resolve(__dirname, '..');
const {version,repository} = require('../package.json');
const read = file => fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');
const raw = repository.replace('https://github.com/','https://raw.githubusercontent.com/')+'/main/outputs/pcol-rules-patch.user.js';
const header = `// ==UserScript==
// @name         PCOL Snooker Rules Patch
// @namespace    local.pcol.rules
// @version      ${version}
// @description  Snooker rules, celebrations, practice layouts, stroke retry and isolated full-shot trials.
// @match        http://www.heyzxz.me/pcol/*
// @match        https://www.heyzxz.me/pcol/*
// @run-at       document-start
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      127.0.0.1
// @noframes
// @updateURL    ${raw}
// @downloadURL  ${raw}
// ==/UserScript==
`;
const shotTrace = read('src/shot-trace.js').replace(/\nmodule\.exports = PCOLShotTrace;\s*$/,'\n');
const core = read('src/rules-core.js').replace(/\nmodule\.exports = PCOLCore;\s*$/,'\n');
const celebration = read('src/celebration.js').replace(/\nmodule\.exports = PCOLCelebration;\s*$/,'\n');
const frameResult = read('src/frame-result.js').replace(/\nmodule\.exports=PCOLFrameResult;\s*$/,'\n');
const shotIntent = read('src/shot-intent.js').replace(/\nmodule\.exports=PCOLShotIntent;\s*$/,'\n');
const strokeAnalysis = read('src/stroke-analysis.js').replace(/\nmodule\.exports=PCOLStrokeAnalysis;\s*$/,'\n');
const practice = read('src/practice-editor.js').replace(/\nmodule\.exports = PCOLPractice;\s*$/,'\n');
const trialShot = read('src/trial-shot.js').replace(/\nif \(typeof module[^\n]+\n?$/,'\n');
const trialWorker = read('src/trial-worker.js').replace(/\nmodule\.exports = PCOLTrialWorker;\s*$/,'\n');
const trial = read('src/trial-simulator.js').replace(/\nmodule\.exports = PCOLTrial;\s*$/,'\n');
const escapeLines = read('src/escape-lines.js').replace(/\nif\(typeof module[^\n]+\n?$/,'\n');
const searchGeometry = escapeLines+'\n'+read('src/search-geometry.js').replace(/\nif\(typeof module[^\n]+\n?$/,'\n');
const tactical = read('src/tactical-policy.js').replace(/\nif\(typeof module[^\n]+\n?$/,'\n');
const tacticalBrain = read('src/tactical-brain.js').replace(/\nif\(typeof module[^\n]+\n?$/,'\n');
const skill = read('src/shot-skill.js').replace(/\nif\(typeof module[^\n]+\n?$/,'\n');
const opponentModel = read('src/opponent-model.js').replace(/\nif\(typeof module[^\n]+\n?$/,'\n');
const rulingReview = read('src/ruling-review.js').replace(/\nif\(typeof module[^\n]+\n?$/,'\n');
const development = read('src/development-search.js').replace(/\nif\(typeof module[^\n]+\n?$/,'\n');
const continuation = read('src/continuation-planner.js').replace(/\nif\(typeof module[^\n]+\n?$/,'\n');
const scheduler = read('src/compute-scheduler.js').replace(/\nif\(typeof module[^\n]+\n?$/,'\n');
const turnModules = ['turn-options','turn-manager'].map(name=>read('src/'+name+'.js').replace(/\nif\(typeof module[^\n]+\n?$/,'\n')).join('\n');
const search = read('src/candidate-search.js').replace(/\nmodule\.exports\s*=\s*PCOLSearch;\s*$/,'\n');
const localAI = read('src/local-ai-client.js').replace(/\nmodule\.exports\s*=\s*PCOLLocalAI;\s*$/,'\n');
const opponent = read('src/local-ai-opponent.js').replace(/\nmodule\.exports = PCOLLocalOpponent;\s*$/,'\n');
const workerSource = 'const PCOLTrialWorkerSource = '+JSON.stringify(shotTrace+'\n'+core+'\n'+scheduler+'\n'+trialWorker+'\nPCOLTrialWorker();')+';\n';
const decisionWorker = read('src/decision-worker.js').replace(/\nmodule\.exports\s*=\s*PCOLDecisionWorker;\s*$/,'\n');
const decisionClient = read('src/decision-client.js').replace(/\nmodule\.exports\s*=\s*PCOLDecisionClient;\s*$/,'\n');
const playerProfileStore = read('src/player-profile-store.js').replace(/\nmodule\.exports\s*=\s*PCOLPlayerProfileStore;\s*$/,'\n');
const decisionWorkerSource = 'const PCOLDecisionWorkerSource = '+JSON.stringify([shotTrace,core,trialShot,trialWorker,searchGeometry,tactical,tacticalBrain,skill,shotIntent,strokeAnalysis,opponentModel,rulingReview,development,continuation,scheduler,turnModules,search,localAI,decisionWorker,'PCOLDecisionWorker();'].join('\n'))+';\n';
// The independent local arena uses its own recorder. Ordinary play only saves player profiles.
function arenaModules(){
  const readModule=name=>read('src/'+name+'.js').replace(/\n(?:if\(typeof module[^\n]*|module\.exports[^\n]*)\n?$/,'\n');
  const recorder=readModule('match-recorder');
  const worker=[readModule('frame-profiler'),recorder,readModule('recording-worker'),'PCOLRecordingWorker();'].join('\n');
  return ['const PCOLRecordingWorkerSource = '+JSON.stringify(worker)+';',recorder,readModule('bench'),readModule('arena')].join('\n');
}
const uiModules=['ui-style','table-hud','turn-cue','dialog-ui'].map(name=>read('src/'+name+'.js').replace(/\n(?:if\s*\(typeof module[^\n]*|module\.exports[^\n]*)\n?$/,'\n')).join('\n');
const modules = [shotTrace,core,celebration,frameResult,shotIntent,practice,uiModules,trialShot,workerSource,trial,searchGeometry,tactical,tacticalBrain,skill,development,continuation,scheduler,turnModules,search,localAI,decisionWorkerSource,decisionClient,playerProfileStore,opponent,isDevelopment?arenaModules():''].join('\n');
// Resolve hot built-ins once, outside the userscript sandbox's repeated lookups.
const builtins = 'const {Math,Number,Array,Object,Set,Map,WeakMap,WeakSet,JSON,Reflect,Float32Array,Float64Array,Uint8Array,Uint32Array,ArrayBuffer,DataView,String,Boolean,Date,Promise,Error,TypeError,RangeError,Infinity,NaN,performance,structuredClone}=globalThis;\n';
const buildId = createHash('sha256').update(builtins+modules+read('src/integration.js')+version+isDevelopment).digest('hex').slice(0,12);
const integration = read('src/integration.js').replaceAll('__PCOL_VERSION__',JSON.stringify(version))
  .replaceAll('__PCOL_DEVELOPMENT__',String(isDevelopment)).replaceAll('__PCOL_BUILD_ID__',JSON.stringify(buildId));
fs.mkdirSync(path.join(root,'outputs'),{recursive:true});
fs.writeFileSync(path.join(root,'outputs/pcol-rules-patch.user.js'),header+'(() => {\nconst window = typeof unsafeWindow === "undefined" ? globalThis.window : unsafeWindow;\n'+builtins+modules+'\n'+integration+'\n})();\n','utf8');
console.log(`Built PCOL ${version} (${isDevelopment?'development':'release'}, ${buildId})`);
