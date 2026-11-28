'use strict';
// Developer-only UI gallery. Serves the live src/ modules, an optional frozen baseline copy,
// real-game screenshots as backdrops and the original game's CSS/fonts (via /pcol/).
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const arenaHost = require('../arena-browser-host');
const PORT = Number(process.env.PCOL_GALLERY_PORT) || 4318;
const HOST = '127.0.0.1';

const MODULES = ['ui-style', 'table-hud', 'turn-cue', 'dialog-ui', 'practice-editor', 'celebration', 'frame-result'];
const currentModules = [...MODULES, 'rules-core', 'gallery-integration'];
const baselineDir = path.join(root, '.local', 'ui-audit', 'baseline-src');
const BACKDROPS = new Set(['home', 'home-current', 'match', 'practice', 'foul-brown']);
const PAGES = {
  '/': path.join(__dirname, 'index.html'),
  '/index.html': path.join(__dirname, 'index.html'),
  '/frame.html': path.join(__dirname, 'frame.html'),
  '/states.js': path.join(__dirname, 'states.js')
};
const TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png'
};

// Gallery entry point into the same UI closures used by the game. The game bootstrap
// below their declarations is deliberately omitted in these lightweight fixture frames.
async function integrationSource(version) {
  const source = await fs.readFile(path.join(root, 'src', 'integration.js'), 'utf8');
  const bootstrap = source.indexOf('  const API = window.PCOLPatch =');
  if (bootstrap === -1) throw new Error('Cannot locate the PCOL integration bootstrap');
  const declarations = source.slice(0, bootstrap)
    .replaceAll('__PCOL_VERSION__', JSON.stringify(version))
    .replaceAll('__PCOL_DEVELOPMENT__', 'false')
    .replaceAll('__PCOL_BUILD_ID__', '"gallery"');
  return declarations + `window.PCOLGalleryIntegration = {
    mount, render, takeSnapshot, ensurePracticePanel, syncHome, closeModal, showMissWarning,
    showConcession, chooseBall, choosePractice, localAIError, showOpponent, showBlackDecider,
    finishStroke, showPracticeResult
  };})();`;
}

async function version() {
  return JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
}

// Freeze the state fixtures together with every module they use, for a faithful BEFORE.
async function snapshot() {
  await fs.mkdir(baselineDir, {recursive:true});
  const tag = await version();
  for (const name of currentModules) {
    const file = path.join(baselineDir, name + '.js');
    if (name === 'gallery-integration') await fs.writeFile(file, await integrationSource(tag));
    else await fs.copyFile(path.join(root, 'src', name + '.js'), file);
  }
  await fs.copyFile(PAGES['/states.js'], path.join(baselineDir, 'states.js'));
  const homeCurrent = path.join(root,'.local','ui-audit','backdrop-home-current.png');
  const homeFallback = path.join(root,'.local','ui-audit','backdrop-home.png');
  try { await fs.copyFile(homeCurrent, path.join(baselineDir,'home.png')); }
  catch (error) { if (error.code === 'ENOENT') await fs.copyFile(homeFallback, path.join(baselineDir,'home.png')); else throw error; }
  await fs.writeFile(path.join(baselineDir, 'manifest.json'), JSON.stringify({version:tag, modules:currentModules}));
  console.log('Gallery baseline saved for PCOL ' + tag);
}
function resolveFile(route) {
  if (Object.hasOwn(PAGES, route)) return PAGES[route];
  if (route === '/pcol/_assets/index.css') return path.join(root, '.local', 'ui-audit', 'native-index.css');
  let match = /^\/src\/([a-z-]+)\.js$/.exec(route);
  if (match && currentModules.includes(match[1])) return path.join(root, 'src', match[1] + '.js');
  match = /^\/baseline\/([a-z-]+)\.js$/.exec(route);
  if (match && (match[1] === 'states' || currentModules.includes(match[1]))) return path.join(baselineDir, match[1] + '.js');
  if (route === '/baseline/home.png') return path.join(baselineDir, 'home.png');
  match = /^\/backdrop\/([a-z-]+)\.png$/.exec(route);
  if (match && BACKDROPS.has(match[1])) return path.join(root, '.local', 'ui-audit', 'backdrop-' + match[1] + '.png');
  return null;
}

function reply(req, res, status, type, body) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(req.method === 'HEAD' ? undefined : body);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.setHeader('Allow', 'GET, HEAD');
      return reply(req, res, 405, 'text/plain; charset=utf-8', 'Method Not Allowed');
    }
    const route = new URL(req.url, 'http://127.0.0.1').pathname;
    if (route === '/src/gallery-integration.js') {
      return reply(req, res, 200, TYPES['.js'], await integrationSource(await version()));
    }
    if (route === '/gallery.json') {
      let baseline;
      try { baseline = JSON.parse(await fs.readFile(path.join(baselineDir,'manifest.json'), 'utf8')); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      return reply(req,res,200,'application/json',JSON.stringify({
        current:{version:await version(), modules:currentModules, home:'/backdrop/home-current.png'},
        baseline:baseline ? {...baseline,home:'/baseline/home.png'} : {modules:MODULES,home:'/backdrop/home.png'}
      }));
    }
    if (route === '/arena-patch.js') { await arenaHost(req, res); return; }
    const file = resolveFile(route);
    if (!file && (route === '/pcol' || route.startsWith('/pcol/'))) {
      if (await arenaHost(req, res)) return;
    }
    if (!file) return reply(req, res, 404, 'text/plain; charset=utf-8', 'Not found');
    let body;
    try { body = await fs.readFile(file); }
    catch (error) {
      if (error.code === 'ENOENT') return reply(req, res, 404, 'text/plain; charset=utf-8', 'Not found');
      throw error;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (error) {
    if (!res.headersSent) reply(req, res, 500, 'text/plain; charset=utf-8', 'Server error: ' + error.message);
    else res.end();
  }
});

server.on('error', error => {
  console.error('UI gallery failed to start: ' + error.message);
  process.exit(1);
});
if (process.argv.includes('--snapshot')) snapshot().catch(error=>{console.error(error);process.exitCode=1;});
else server.listen(PORT, HOST, () => {
  console.log(`PCOL UI gallery: http://${HOST}:${PORT}/`);
  console.log(`  baseline vs current: http://${HOST}:${PORT}/?src=both`);
});
