const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createRecordingServer} = require('../scripts/recording-server');
const {createMatchLog} = require('../scripts/match-log');

async function setup(t, options) {
  const server = createRecordingServer(options);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const url = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body, extraHeaders = {}) => fetch(url + route, {
    method:'POST', headers:{'Content-Type':'application/json', 'X-PCOL-Client':'pcol-snooker', ...extraHeaders}, body:JSON.stringify(body)
  });
  return {url, post};
}

test('recording server persists a replayable event and exposes recording status', async t => {
  const directory = await fs.mkdtemp(path.join(__dirname, '.recording-server-'));
  const file = path.join(directory, 'test_frame.jsonl');
  t.after(async () => { await fs.unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; }); await fs.rmdir(directory); });
  const {url, post} = await setup(t, {recording:true, logImpl:createMatchLog({directory})});
  const event = {schema:1, id:'event_1', frameId:'test_frame', at:'2026-10-17T00:00:00.000Z', kind:'arena.checkpoint', source:'userscript', data:{snapshot:{balls:[{id:0,x:1,y:2}]}}};
  const response = await post('/record', event);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {saved:true});
  const saved = JSON.parse((await fs.readFile(file, 'utf8')).trim());
  assert.deepEqual(saved.data, event.data);
  assert.equal(saved.id, event.id);
  assert.equal(saved.source, event.source);
  assert.equal(typeof saved.ingestedAt, 'string');
  assert.equal((await post('/record',event)).status,200);
  // Recreate the logger to cover a retry after a service restart as well.
  await createMatchLog({directory}).append(event);
  assert.equal((await fs.readFile(file,'utf8')).trim().split('\n').length,1);
  assert.deepEqual(await (await fetch(url + '/status')).json(), {service:'pcol-recording', version:require('../package.json').version, recording:true});
  assert.equal((await post('/record', {...event, frameId:'../outside'})).status, 400);
});

test('the log size limit preserves existing history instead of rotating old frames',async t=>{
  const directory=await fs.mkdtemp(path.join(__dirname,'.recording-limit-'));
  const file=path.join(directory,'old_frame.jsonl'),old='{"id":"old"}\n';
  t.after(async()=>{await fs.unlink(file);await fs.rmdir(directory);});
  await fs.writeFile(file,old);await fs.utimes(file,new Date(0),new Date(0));
  const log=createMatchLog({directory,maxBytes:Buffer.byteLength(old)});
  await assert.rejects(log.append({schema:1,id:'new',frameId:'new_frame',at:new Date().toISOString(),kind:'mark',data:{}}),{message:'log_limit'});
  assert.equal(await fs.readFile(file,'utf8'),old);
});

test('recording safety gates remain and removed model routes cannot be called', async t => {
  const events = [];
  const {url, post} = await setup(t, {recording:true, logImpl:{append:async event => events.push(event)}});
  assert.equal((await post('/record', {}, {Origin:'https://hostile.example'})).status, 403);
  assert.equal((await post('/record', {}, {'X-PCOL-Client':'other'})).status, 403);
  assert.equal((await post('/record', {}, {'Content-Type':'text/plain'})).status, 403);
  assert.equal((await post('/record', {data:'x'.repeat(16*1024*1024)})).status, 413);
  assert.equal((await post('/profile', {data:'x'.repeat(262145)})).status, 413);
  for (const route of ['/plan', '/choose', '/turn']) {
    const response = await post(route, {});
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), {error:'not_found'});
  }
  assert.equal((await fetch(url + '/status/cursor')).status, 404);
  assert.equal(events.length, 0);
  const preflight = await fetch(url + '/record', {method:'OPTIONS', headers:{Origin:'http://www.heyzxz.me', 'Access-Control-Request-Method':'POST', 'Access-Control-Request-Headers':'content-type,x-pcol-client'}});
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');
});

test('existing oversized diagnostic entries and their successors both synchronize',async t=>{
  const events=[],{post}=await setup(t,{recording:true,logImpl:{append:async event=>events.push(event)}});
  const first={schema:1,id:'session_5',frameId:'session_1',kind:'performance.functions',at:new Date().toISOString(),data:{evidence:'x'.repeat(300000)}};
  const next={...first,id:'session_6',kind:'stroke.start',data:{actor:1}};
  assert.equal((await post('/record',first)).status,200);
  assert.equal((await post('/record',next)).status,200);
  assert.deepEqual(events,[first,next]);
});

test('recording can be disabled without enabling any model service', async t => {
  const {url, post} = await setup(t, {recording:false});
  assert.equal((await (await fetch(url + '/status')).json()).recording, false);
  assert.deepEqual(await (await post('/record', {})).json(), {error:'recording_disabled'});
});
