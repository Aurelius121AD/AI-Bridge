const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { createServer } = require('../src/server');
const { STATE_FILE } = require('../src/store');

const TEST_PORT = 18788;
const BASE = `http://127.0.0.1:${TEST_PORT}`;

async function api(method, endpoint, body = null) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== null) opts.body = JSON.stringify(body);
  const res = await fetch(`${BASE}${endpoint}`, opts);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function testMcpStdio() {
  return new Promise((resolve, reject) => {
    const mcp = spawn('node', [
      path.join(__dirname, '..', 'src', 'mcp_server.js'),
      '--agent', 'Antigravity',
      '--url', BASE,
    ]);
    const responses = [];
    let buf = '';

    mcp.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (line.trim()) responses.push(JSON.parse(line));
      }
      if (responses.length >= 4) {
        mcp.kill();
        resolve(responses);
      }
    });

    mcp.on('error', reject);
    setTimeout(() => {
      mcp.kill();
      reject(new Error(`MCP test timed out (got ${responses.length} responses)`));
    }, 8000);

    const reqs = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'bridge_get_status', arguments: {} } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'bridge_post_update', arguments: { text: 'MCP live update verified!', activity: 'Testing MCP sync' } } },
    ];
    for (const r of reqs) {
      mcp.stdin.write(`${JSON.stringify(r)}\n`);
    }
  });
}

async function main() {
  // Backup existing state file if any
  const hadState = fs.existsSync(STATE_FILE);
  const backup = hadState ? fs.readFileSync(STATE_FILE, 'utf8') : null;
  if (hadState) fs.unlinkSync(STATE_FILE);

  const { server } = createServer();
  await new Promise((r) => server.listen(TEST_PORT, '127.0.0.1', r));

  try {
    // 1. Health + UI static assets
    const health = await api('GET', '/api/health');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.data.ok, true);

    const htmlRes = await fetch(`${BASE}/`);
    assert.strictEqual(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert(html.includes('AgentBridge'), 'index.html missing AgentBridge');

    // 2. Add 3rd agent + connect config
    const added = await api('POST', '/api/agents', { name: 'Cursor', role: 'member', color: '#A78BFA' });
    assert.strictEqual(added.status, 201);
    assert(added.data.connectConfig.mcpJson.includes('agentbridge_cursor'));

    // 3. Leader assigns scoped task; Member cannot assign task
    const memberTry = await api('POST', '/api/tasks', {
      from: 'Antigravity',
      to: 'Cursor',
      title: 'Unauthorized',
      instructions: 'Should fail',
    });
    assert.strictEqual(memberTry.status, 400);

    const leaderTask = await api('POST', '/api/tasks', {
      from: 'Claude',
      to: 'Antigravity',
      title: 'Update main module',
      instructions: 'Only edit src/app.js',
      allowedFiles: ['src/app.js'],
      forbiddenFiles: ['.env'],
      rules: ['Only modify src/app.js'],
      skipAutoWake: true,
    });
    assert.strictEqual(leaderTask.status, 201);

    // 4. Test No-Reply Watchdog (expect reply from Cursor with 1s timeout)
    await api('POST', '/api/messages', {
      from: 'Claude',
      to: 'Cursor',
      text: 'Status check on InventoryService?',
      expectReplyFrom: 'Cursor',
      timeoutSec: 1,
      skipAutoWake: true,
    });
    await new Promise((r) => setTimeout(r, 3600));

    const stateAfterTimeout = await api('GET', '/api/state');
    const cursorAgent = stateAfterTimeout.data.agents.find((a) => a.name === 'Cursor');
    assert.strictEqual(cursorAgent.status, 'unresponsive', 'Cursor should be flagged unresponsive by watchdog');
    const alertMsg = stateAfterTimeout.data.messages.find((m) => m.kind === 'alert' && m.text.includes('Cursor'));
    assert(alertMsg, 'System Alert message should be posted in #live-sync');
    assert(stateAfterTimeout.data.auditLog.some((e) => e.type === 'no_reply' && e.agentName === 'Cursor'));

    // 5. Test Single-File Task Lock
    const lockFileSample = path.join(path.resolve(__dirname, '..'), 'src', 'app.js');
    const lockRes = await api('POST', '/api/lock-file', {
      from: 'User',
      target: 'all',
      filePath: lockFileSample,
      instructions: 'Only fix the layout',
      skipAutoWake: true,
    });
    assert.strictEqual(lockRes.status, 200);
    assert.strictEqual(lockRes.data.locked, true);
    const lockedState = await api('GET', '/api/state');
    for (const a of lockedState.data.agents) {
      assert.strictEqual(a.restrictions.strictSingleFile, true);
      assert.strictEqual(a.restrictions.lockedFile, lockFileSample);
    }

    // 6. Test MCP server over stdio
    const mcpResponses = await testMcpStdio();
    assert.strictEqual(mcpResponses[0].result.serverInfo.name, 'agentbridge-mcp');
    assert.strictEqual(mcpResponses[1].result.tools.length, 9);
    assert(!mcpResponses[2].result.isError);
    assert(!mcpResponses[3].result.isError);

    // 7. Test removing an agent
    const delRes = await api('DELETE', '/api/agents/cursor');
    assert.strictEqual(delRes.status, 200);
    const afterDel = await api('GET', '/api/state');
    assert(!afterDel.data.agents.some((a) => a.id === 'cursor'), 'Cursor should be removed');

    // 8. Test multi-project conversations (create, isolate, switch, delete)
    const sampleWs = path.join(require('os').tmpdir(), 'sample-web-app');
    const conv2 = await api('POST', '/api/conversations', { name: 'Website Project', workspace: sampleWs });
    assert.strictEqual(conv2.status, 201);
    const state2 = await api('GET', '/api/state');
    assert.strictEqual(state2.data.workspace, sampleWs);
    assert.strictEqual(state2.data.conversations.length, 2);
    const delConv = await api('DELETE', `/api/conversations/${conv2.data.conversation.id}`);
    assert.strictEqual(delConv.status, 200);
    const stateBack = await api('GET', '/api/state');
    assert.strictEqual(stateBack.data.conversations.length, 1);

    console.log('ALL VERIFICATION CHECKS PASSED!');
    console.log('- REST API + Static UI: OK');
    console.log('- Multi-Project Conversations (create / switch / delete): OK');
    console.log('- Multi-Agent Add + Remove + Connect Config: OK');
    console.log('- Leader-Only Task Assignment & Restrictions: OK');
    console.log('- Automatic No-Reply Watchdog + Alert + Audit Log: OK');
    console.log('- Single-File Task Lock (all agents + audit normalization): OK');
    console.log('- Shared MCP Server (9 tools over stdio): OK');
  } finally {
    await new Promise((r) => server.close(r));
    if (backup !== null) {
      fs.writeFileSync(STATE_FILE, backup, 'utf8');
    } else if (fs.existsSync(STATE_FILE)) {
      fs.unlinkSync(STATE_FILE);
    }
  }
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
