const http = require('http');
const fs = require('fs');
const path = require('path');
const { BridgeStore, ROOT_DIR } = require('./store');
const { runFileAudit } = require('./file_audit');
const { startWatchdog } = require('./watchdog');
const { AutoWakeManager } = require('./auto_wake');

const PORT = Number(process.env.AGENTBRIDGE_PORT || 8788);
const HOST = process.env.AGENTBRIDGE_HOST || '127.0.0.1';
const STATIC_DIR = path.join(ROOT_DIR, 'static');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 2 * 1024 * 1024) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch (err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

function buildConnectConfig(agentName) {
  const mcpScript = path.join(ROOT_DIR, 'src', 'mcp_server.js');
  const cliScript = path.join(ROOT_DIR, 'src', 'cli.js');
  const safeName = agentName || 'Antigravity';
  const serverKey = `agentbridge_${safeName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
  const mcpSnippet = {
    mcpServers: {
      [serverKey]: {
        command: 'node',
        args: [mcpScript, '--agent', safeName, '--url', `http://${HOST}:${PORT}`],
      },
    },
  };
  const claudeCliAdd = `claude mcp add ${serverKey} -- node "${mcpScript}" --agent "${safeName}" --url "http://${HOST}:${PORT}"`;
  const cliSend = `node "${cliScript}" send --as "${safeName}" --to all "Status update..."`;
  const cliRead = `node "${cliScript}" read --as "${safeName}"`;
  return {
    agentName: safeName,
    serverUrl: `http://${HOST}:${PORT}`,
    cliScript,
    mcpScript,
    mcpJson: JSON.stringify(mcpSnippet, null, 2),
    claudeCliAdd,
    cliSend,
    cliRead,
  };
}

function createServer(opts = {}) {
  const store = new BridgeStore();
  const stopWatchdog = startWatchdog(store, 3000);
  const autoWake = new AutoWakeManager(store, { port: opts.port || PORT, host: HOST });
  const sseClients = new Set();

  store.subscribe((eventType, payload) => {
    const packet = `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(packet);
      } catch (_) {
        sseClients.delete(res);
      }
    }
  });

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, `http://${HOST}:${PORT}`);
    const pathname = urlObj.pathname;
    const method = req.method;

    try {
      // SSE stream
      if (method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(`event: state_update\ndata: ${JSON.stringify(store.getPublicState())}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      // Full state
      if (method === 'GET' && pathname === '/api/state') {
        const agentParam = urlObj.searchParams.get('agent');
        if (agentParam) {
          store.touchAgent(agentParam);
          store.save('state_update');
        }
        return sendJson(res, 200, store.getPublicState());
      }

      // Health check
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, port: PORT, agents: store.state.agents.length });
      }

      // Create new project conversation
      if (method === 'POST' && pathname === '/api/conversations') {
        const body = await readBody(req);
        const conv = store.createConversation(body);
        return sendJson(res, 201, { ok: true, conversation: conv });
      }

      // Switch active conversation
      if (method === 'POST' && pathname === '/api/conversations/switch') {
        const body = await readBody(req);
        const conv = store.switchConversation(body.id);
        return sendJson(res, 200, { ok: true, conversation: conv });
      }

      // Toggle project kickoff copy-paste setup card visibility
      if (method === 'POST' && pathname === '/api/conversations/kickoff') {
        const body = await readBody(req);
        const showKickoff = store.setKickoffVisible(body.visible);
        return sendJson(res, 200, { ok: true, showKickoff });
      }

      // Delete conversation
      if (method === 'DELETE' && pathname.startsWith('/api/conversations/')) {
        const convId = decodeURIComponent(pathname.slice('/api/conversations/'.length));
        const removed = store.deleteConversation(convId);
        return sendJson(res, 200, { ok: true, removed });
      }

      // Connect config helper
      if (method === 'GET' && pathname === '/api/connect-config') {
        const agentName = urlObj.searchParams.get('agent') || 'Antigravity';
        return sendJson(res, 200, buildConnectConfig(agentName));
      }

      // Read messages (with optional sinceId / agent heartbeat / active listener flag)
      if (method === 'GET' && pathname === '/api/messages') {
        const agentName = urlObj.searchParams.get('agent');
        const sinceId = urlObj.searchParams.get('sinceId');
        const listening = urlObj.searchParams.get('listening') === '1';
        const limit = Number(urlObj.searchParams.get('limit') || 50);
        if (agentName) {
          if (listening) {
            autoWake.markListenerActive(agentName);
          }
          store.touchAgent(agentName, listening ? 'Listening (1 active session)' : null);
          store.save('state_update');
        }
        let msgs = store.state.messages;
        if (sinceId) {
          const idx = msgs.findIndex((m) => m.id === sinceId);
          msgs = idx >= 0 ? msgs.slice(idx + 1) : msgs.slice(-limit);
        } else {
          msgs = msgs.slice(-limit);
        }
        return sendJson(res, 200, {
          messages: msgs,
          pendingReplies: store.state.pendingReplies,
          paused: store.state.paused,
        });
      }

      // Post message / update
      if (method === 'POST' && pathname === '/api/messages') {
        const body = await readBody(req);
        if (!body.text || !String(body.text).trim()) {
          return sendJson(res, 400, { error: 'Message text is required' });
        }
        const msg = store.addMessage({
          kind: body.kind || 'update',
          from: body.from || 'User',
          fromRole: body.fromRole || null,
          to: body.to || 'all',
          text: body.text,
          expectReplyFrom: body.expectReplyFrom || null,
          timeoutSec: body.timeoutSec || null,
          activity: body.activity || null,
          meta: body.meta || {},
        });
        if (!body.skipAutoWake) {
          autoWake.handleMessage(msg);
        }
        return sendJson(res, 201, { ok: true, message: msg });
      }

      // Add agent
      if (method === 'POST' && pathname === '/api/agents') {
        const body = await readBody(req);
        const agent = store.addAgent(body);
        return sendJson(res, 201, { ok: true, agent, connectConfig: buildConnectConfig(agent.name) });
      }

      // Delete agent
      if (method === 'DELETE' && pathname.startsWith('/api/agents/')) {
        const agentId = decodeURIComponent(pathname.slice('/api/agents/'.length));
        const removed = store.removeAgent(agentId);
        return sendJson(res, 200, { ok: true, removed });
      }

      // Heartbeat / status update for an agent
      if (method === 'POST' && pathname === '/api/heartbeat') {
        const body = await readBody(req);
        const agent = store.touchAgent(body.agent, body.activity || null);
        if (!agent) return sendJson(res, 404, { error: 'Agent not found' });
        store.save('state_update');
        return sendJson(res, 200, { ok: true, agent });
      }

      // Swap or set Leader
      if (method === 'POST' && pathname === '/api/swap-leader') {
        const body = await readBody(req);
        const leader = store.setLeader(body.agent || null);
        return sendJson(res, 200, { ok: true, leader });
      }

      // Pause / resume all
      if (method === 'POST' && pathname === '/api/pause') {
        const body = await readBody(req);
        store.state.paused = typeof body.paused === 'boolean' ? body.paused : !store.state.paused;
        store.addMessage({
          kind: 'system',
          from: 'System',
          fromRole: 'system',
          to: 'all',
          text: store.state.paused ? 'Workspace paused by user.' : 'Workspace resumed by user.',
        }, false);
        store.save('state_update');
        return sendJson(res, 200, { ok: true, paused: store.state.paused });
      }

      // Assign task (Leader -> Member with restrictions)
      if (method === 'POST' && pathname === '/api/tasks') {
        const body = await readBody(req);
        const task = store.assignTask(body);
        const lastMsg = store.state.messages[store.state.messages.length - 1];
        if (lastMsg && !body.skipAutoWake) autoWake.handleMessage(lastMsg);
        return sendJson(res, 201, { ok: true, task });
      }

      // Report task done (Member -> runs File Audit + notifies Leader)
      if (method === 'POST' && pathname === '/api/tasks/done') {
        const body = await readBody(req);
        const agent = store.findAgent(body.agent);
        if (!agent) return sendJson(res, 404, { error: 'Agent not found' });

        const audit = runFileAudit(store.state.workspace, agent);
        agent.audit = audit;
        if (agent.activeTask) {
          agent.activeTask.status = audit.violations.length > 0 ? 'violation_flagged' : 'completed';
          agent.activeTask.completedAt = new Date().toISOString();
        }
        agent.activity = audit.violations.length > 0 ? 'Violation flagged' : 'Task completed — Listening';

        if (audit.violations.length > 0) {
          store.addAuditEntry({
            type: 'restriction_violation',
            severity: 'alert',
            agentName: agent.name,
            summary: `${agent.name} modified ${audit.violations.length} restricted file(s)`,
            details: audit,
          });
        }

        const leader = store.getLeader();
        const msg = store.addMessage(
          {
            kind: 'done',
            from: agent.name,
            to: leader ? leader.name : 'all',
            text: `${body.summary || 'Task completed.'} [File Audit: ${audit.violations.length} violation(s), ${audit.allowedModified.length} allowed file(s) modified]`,
            expectReplyFrom: body.expectLeaderReply && leader ? leader.id : null,
            meta: { audit },
          },
          false
        );

        store.save('state_update');
        return sendJson(res, 200, { ok: true, audit, message: msg });
      }

      // Update member restrictions
      if (method === 'POST' && pathname === '/api/restrictions') {
        const body = await readBody(req);
        const agent = store.updateRestrictions(body.agent, body);
        return sendJson(res, 200, { ok: true, agent });
      }

      // Lock / unlock strict single-file scope
      if (method === 'POST' && pathname === '/api/lock-file') {
        const body = await readBody(req);
        const result = store.lockSingleFile({
          from: body.from || 'User',
          target: body.target || 'members',
          filePath: body.filePath || '',
          instructions: body.instructions || '',
          unlock: Boolean(body.unlock),
        });
        const lastMsg = store.state.messages[store.state.messages.length - 1];
        if (!body.unlock && lastMsg && !body.skipAutoWake) autoWake.handleMessage(lastMsg);
        return sendJson(res, 200, { ok: true, ...result });
      }

      // Run File Audit on demand
      if (method === 'POST' && pathname === '/api/audit') {
        const body = await readBody(req);
        const agent = store.findAgent(body.agent);
        if (!agent) return sendJson(res, 404, { error: 'Agent not found' });
        const audit = runFileAudit(store.state.workspace, agent);
        agent.audit = audit;
        if (audit.violations.length > 0) {
          store.addAuditEntry({
            type: 'restriction_violation',
            severity: 'alert',
            agentName: agent.name,
            summary: `File audit found ${audit.violations.length} violation(s) for ${agent.name}`,
            details: audit,
          });
        }
        store.save('state_update');
        return sendJson(res, 200, { ok: true, audit });
      }

      // Nudge unresponsive agent
      if (method === 'POST' && pathname === '/api/nudge') {
        const body = await readBody(req);
        const msg = store.nudgeAgent({ from: body.from || 'User', target: body.target });
        const targetAgent = store.findAgent(body.target);
        if (targetAgent && store.state.settings.autoWake) {
          autoWake.wakeAgent(targetAgent, msg);
        }
        return sendJson(res, 200, { ok: true, message: msg });
      }

      // Report unresponsive agent (Leader or Member)
      if (method === 'POST' && pathname === '/api/report-unresponsive') {
        const body = await readBody(req);
        const msg = store.reportUnresponsive({
          reporter: body.reporter || 'User',
          target: body.target,
          reason: body.reason || '',
        });
        return sendJson(res, 200, { ok: true, message: msg });
      }

      // Dismiss no-reply alert banner
      if (method === 'POST' && pathname === '/api/dismiss-alert') {
        const body = await readBody(req);
        if (body.target) {
          store.resolvePendingFor(body.target);
        } else {
          for (const p of [...store.state.pendingReplies]) {
            store.resolvePendingFor(p.targetId);
          }
        }
        store.save('state_update');
        return sendJson(res, 200, { ok: true });
      }

      // Update workspace path or settings
      if (method === 'POST' && pathname === '/api/settings') {
        const body = await readBody(req);
        if (typeof body.workspace === 'string' && body.workspace.trim()) {
          store.state.workspace = body.workspace.trim();
        }
        if (body.replyTimeoutSec !== undefined) {
          store.state.settings.replyTimeoutSec = Math.max(10, Number(body.replyTimeoutSec) || 120);
        }
        if (typeof body.soundAlerts === 'boolean') {
          store.state.settings.soundAlerts = body.soundAlerts;
        }
        if (typeof body.browserNotifications === 'boolean') {
          store.state.settings.browserNotifications = body.browserNotifications;
        }
        if (typeof body.autoWake === 'boolean') {
          store.state.settings.autoWake = body.autoWake;
        }
        if (body.maxChainTurns !== undefined) {
          store.state.settings.maxChainTurns = Math.max(1, Math.min(20, Number(body.maxChainTurns) || 4));
        }
        store.save('state_update');
        return sendJson(res, 200, { ok: true, settings: store.state.settings, workspace: store.state.workspace });
      }

      // Static files
      if (method === 'GET') {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const fullPath = path.resolve(STATIC_DIR, relPath);
        if (!fullPath.startsWith(STATIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
          return sendJson(res, 404, { error: 'Not found' });
        }
        const ext = path.extname(fullPath);
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(fullPath).pipe(res);
        return;
      }

      return sendJson(res, 405, { error: 'Method not allowed' });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || 'Bad request' });
    }
  });

  server.on('close', () => stopWatchdog());
  return { server, store };
}

if (require.main === module) {
  const { server } = createServer();
  server.listen(PORT, HOST, () => {
    console.log(`AgentBridge running at http://${HOST}:${PORT}`);
  });
}

module.exports = { createServer, buildConnectConfig };
