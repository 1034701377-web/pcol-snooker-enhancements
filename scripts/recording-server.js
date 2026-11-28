const http = require('node:http');
const {createMatchLog} = require('./match-log');
const arenaBrowserHost = require('./arena-browser-host');
const {createProfileStore}=require('./player-profile-store');

function createRecordingServer({recording = process.env.PCOL_RECORDING !== '0', logImpl, profileStore=createProfileStore()} = {}) {
  const logger = recording ? (logImpl || createMatchLog()) : null;
  return http.createServer(async (req, res) => {
    const port = req.socket.localPort, origin = req.headers.origin;
    const allowed = ['http://www.heyzxz.me', 'https://www.heyzxz.me', `http://127.0.0.1:${port}`];
    const send = (status, value) => {
      if (!res.destroyed) {
        res.writeHead(status, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'});
        res.end(JSON.stringify(value));
      }
    };
    if (req.headers.host !== `127.0.0.1:${port}` || (origin && !allowed.includes(origin))) return send(403, {error:'forbidden'});
    if (origin) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
    if (await arenaBrowserHost(req, res)) return;
    const recordRoute = req.url === '/record';
    const profileRoute = req.url === '/profile';
    if (req.method === 'OPTIONS' && (recordRoute || profileRoute) && origin) {
      const requested = (req.headers['access-control-request-headers'] || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
      if (req.headers['access-control-request-method'] !== 'POST' || requested.some(s => !['content-type','x-pcol-client'].includes(s))) return send(403, {error:'forbidden'});
      res.setHeader('Access-Control-Allow-Methods', 'POST');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-PCOL-Client');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.writeHead(204); return res.end();
    }
    if (req.method === 'GET' && req.url === '/status') return send(200, {service:'pcol-recording', version:require('../package.json').version, recording});
    if (req.method !== 'POST' || (!recordRoute && !profileRoute)) return send(404, {error:'not_found'});
    // Privileged userscript calls may omit Origin; keep the non-simple header gate.
    if (req.headers['x-pcol-client'] !== 'pcol-snooker' || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return send(403, {error:'forbidden'});
    if (recordRoute && !logger) return send(404, {error:'recording_disabled'});
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > (recordRoute ? 16 * 1024 * 1024 : 262144)) return send(413, {error:'body_too_large'});
        chunks.push(chunk);
      }
      const entry = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(profileRoute)return send(200,await profileStore.sync(entry.record));
      await logger.append(entry);
      return send(200, {saved:true});
    } catch (error) {
      return send(400, {error:profileRoute?'profile_failed':['log_limit','invalid_event'].includes(error.message) ? error.message : 'record_failed'});
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PCOL_PORT || 18763);
  if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error('Invalid PCOL_PORT'); process.exitCode = 1; }
  else {
    const server = createRecordingServer();
    server.on('error', () => { console.error('PCOL recording server could not start'); process.exitCode = 1; });
    server.listen(port, '127.0.0.1', () => console.log(`PCOL recording server: http://127.0.0.1:${port}`));
  }
}
module.exports = {createRecordingServer};
