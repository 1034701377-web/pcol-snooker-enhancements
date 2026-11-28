'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { CodexPlayer, parseDecision } = require('../scripts/codex-player');

class MockTransport extends EventEmitter {
  constructor(scenario = 'success', resolved = {}) {
    super(); this.scenario = scenario; this.resolved = resolved;
    this.calls = []; this.responses = []; this.nextThread = 0;
  }
  async request(method, params) {
    this.calls.push({ method, params });
    if (method === 'initialize') return { userAgent: 'mock-codex/1' };
    if (method === 'config/read') return { config: { mcp_servers: { secret_scoring: {} }, skills: { config: [] } } };
    if (method === 'account/read') return { account: { type: 'chatgpt', email: 'must-not-be-returned@example.test' } };
    if (method === 'model/list') return { data: [{ model: 'gpt-6-luna',
      supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }],
      serviceTiers: [{ id: 'priority', name: 'Fast' }],
    }] };
    if (method === 'thread/start') return {
      thread: { id: `thread-${++this.nextThread}` }, model: 'gpt-6-luna',
      reasoningEffort: params.config.model_reasoning_effort, serviceTier: 'priority',
      sandbox: { type: 'readOnly', networkAccess: false }, runtimeWorkspaceRoots: [],
      instructionSources: [], ...this.resolved,
    };
    if (method === 'turn/start') {
      this.threadId = params.threadId;
      queueMicrotask(() => {
        this.notifyEvent('turn/started', { turn: { id: 'turn-1' } });
        if (this.scenario === 'reroute') this.notifyEvent('model/rerouted', { fromModel: 'gpt-6-luna', toModel: 'gpt-6.1-sol', reason: 'fallback' });
        else if (this.scenario === 'tokens') this.notifyEvent('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: 99999 } } });
        else if (this.scenario === 'tokens-unlimited') {
          this.notifyEvent('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: 119673 } } });
          this.notifyEvent('turn/completed', { turn: { id: 'turn-1', status: 'completed', items: [{ type: 'agentMessage', phase: 'final_answer', text: JSON.stringify({ candidateId: 'opaque-c', reason: '选择已经验证的走位。', selectionKind: 'model' }) }] } });
        }
        else if (this.scenario !== 'timeout') this.emit('request', {
          id: 400, method: 'item/tool/call', params: { threadId: this.threadId, turnId: 'turn-1',
            namespace: null, callId: 'call-1', tool: this.scenario === 'unexpected' ? 'exec_command' : 'inspect_table', arguments: { candidateId: 'opaque-c' } },
        });
      });
      return { turn: { id: 'turn-1', status: 'inProgress' } };
    }
    return {};
  }
  notify() {}
  notifyEvent(method, params) { this.emit('notification', { method, params: { threadId: this.threadId, ...params } }); }
  respond(id, result) {
    this.responses.push({ id, result });
    if (this.scenario === 'tool-budget') return;
    queueMicrotask(() => {
      this.notifyEvent('item/reasoning/textDelta', { delta: 'PRIVATE REASONING MUST NOT ESCAPE' });
      this.notifyEvent('item/completed', { item: { type: 'reasoning', text: 'PRIVATE REASONING MUST NOT ESCAPE' } });
      this.notifyEvent('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: 1234, inputTokens: 1000, outputTokens: 234 } } });
      this.notifyEvent('item/completed', { item: { type: 'agentMessage', phase: 'final_answer',
        text: JSON.stringify({ candidateId: 'opaque-c', reason: '先清掉挡住黑球的红球。', selectionKind: 'model' }) } });
      this.notifyEvent('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
    });
  }
  reject(id, message) { this.responses.push({ id, rejected: message }); }
  async close() {}
}

function makePlayer(t, scenario, resolved) {
  const transport = new MockTransport(scenario, resolved);
  const player = new CodexPlayer({ transportFactory: () => transport });
  t.after(() => player.close());
  return { player, transport };
}
const gameTools = [{ name: 'inspect_table', description: 'Objective table evidence', inputSchema: { type: 'object' } }];

test('read-only preflight confirms Luna Medium Fast without an inference request or account leakage', async t => {
  const { player, transport } = makePlayer(t);
  const result = await player.preflight();
  assert.equal(result.inferenceSent, false);
  assert.equal(result.settings.medium.resolved.effort, 'medium');
  assert.equal(result.settings.medium.providerObserved.serviceTier, null);
  assert.equal(JSON.stringify(result).includes('example.test'), false);
  assert.equal(transport.calls.some(call => call.method === 'turn/start'), false);
  const starts = transport.calls.filter(call => call.method === 'thread/start');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].params.config.mcp_servers.secret_scoring.enabled, false);
  assert.equal(starts[0].params.config.features.shell_tool, false);
  assert.deepEqual(starts[0].params.environments, []);
  assert.equal(starts[0].params.allowProviderModelFallback, false);
});

test('dynamic tools receive objective evidence; choice, usage and concise metadata survive without reasoning', async t => {
  const { player, transport } = makePlayer(t);
  const events = [];
  const result = await player.choose({ effort: 'medium', observation: { scores: [0, 0] }, tools: gameTools,
    onToolCall: async (name, args) => { assert.equal(name, 'inspect_table'); assert.equal(args.candidateId, 'opaque-c'); return { balls: [{ id: 1, x: 2, y: 3 }] }; },
    onEvent: event => events.push(event),
  });
  assert.equal(result.candidateId, 'opaque-c');
  assert.equal(result.usage.total.totalTokens, 1234);
  assert.equal(result.toolCalls.length, 1);
  assert.equal(transport.responses[0].result.contentItems[0].type, 'inputText');
  assert.equal(JSON.stringify([result, events]).includes('PRIVATE REASONING'), false);
  const turn = transport.calls.find(call => call.method === 'turn/start').params;
  assert.equal(turn.serviceTierForTurn, 'priority');
  assert.equal(turn.outputSchema.additionalProperties, false);
  assert.deepEqual(turn.environments, []);
});

test('refuses resolved settings changes before sending any model turn', async t => {
  const { player, transport } = makePlayer(t, 'success', { serviceTier: null });
  await assert.rejects(() => player.preflight(), { code: 'SETTINGS_MISMATCH' });
  assert.equal(transport.calls.some(call => call.method === 'turn/start'), false);
});

for (const [scenario, code] of [['reroute', 'MODEL_REROUTED'], ['unexpected', 'UNEXPECTED_TOOL'], ['tokens', 'TOKEN_BUDGET_EXCEEDED'], ['timeout', 'MODEL_TIMEOUT']]) {
  test(`interrupts ${scenario} and never produces a local fallback decision`, async t => {
    const { player, transport } = makePlayer(t, scenario);
    await assert.rejects(() => player.choose({ effort: 'medium', observation: {}, tools: gameTools,
      onToolCall: async () => ({}), budget: { timeoutMs: 25 },
    }), error => {
      assert.equal(error.code, code);
      assert.equal(error.playerMetadata.settings.resolved.model, 'gpt-6-luna');
      assert.equal(error.candidateId, undefined);
      return true;
    });
    assert.ok(transport.calls.some(call => call.method === 'turn/interrupt'));
    assert.ok(transport.calls.some(call => call.method === 'thread/unsubscribe'));
  });
}

test('decision parsing rejects prose, hidden extra analysis and missing random/model classification', () => {
  for (const text of ['Pick c', '{"candidateId":"c","reason":"ok"}',
    '{"candidateId":"c","reason":"ok","selectionKind":"model","analysis":"long"}']) {
    assert.throws(() => parseDecision(text), { code: 'INVALID_DECISION' });
  }
  assert.equal(parseDecision('{"candidateId":"c","reason":"无法分清，随机选择。","selectionKind":"random"}').selectionKind, 'random');
});

test('tool budget prevents callback execution and logs the denied query', async t => {
  const { player } = makePlayer(t, 'tool-budget');
  const events = [];
  let calls = 0;
  await assert.rejects(() => player.choose({ effort: 'medium', observation: {}, tools: gameTools,
    onToolCall: async () => { calls++; return {}; }, budget: { maxToolCalls: 0 },
    onEvent: event => events.push(event),
  }), { code: 'TOOL_BUDGET_EXCEEDED' });
  assert.equal(calls, 0);
  assert.ok(events.some(event => event.type === 'tool-denied' && event.name === 'inspect_table'));
});

test('explicit null token budget is unlimited while tool and time budgets remain active', async t => {
  const { player, transport } = makePlayer(t, 'tokens-unlimited');
  const result = await player.choose({ effort: 'medium', observation: {}, tools: gameTools,
    onToolCall: async () => ({}), budget: { maxTokens: null, maxToolCalls: 36, timeoutMs: 240000 },
  });
  assert.equal(result.usage.total.totalTokens, 119673);
  assert.equal(result.budget.maxTokens, null);
  assert.equal(result.budget.maxToolCalls, 36);
  assert.equal(result.budget.timeoutMs, 240000);
  assert.equal(transport.calls.some(call => call.method === 'turn/interrupt'), false);
  const input = transport.calls.find(call => call.method === 'turn/start').params.input;
  assert.equal(JSON.parse(input[0].text).budget.maxTokens, null);
});
