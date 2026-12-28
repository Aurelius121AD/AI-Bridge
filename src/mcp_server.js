#!/usr/bin/env node
const readline = require('readline');

// Parse CLI args: --agent <Name> --url <http://127.0.0.1:8788>
function parseArgs(argv) {
  const out = { agent: process.env.AGENTBRIDGE_AGENT || 'Antigravity', url: process.env.AGENTBRIDGE_URL || 'http://127.0.0.1:8788' };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--agent' && argv[i + 1]) out.agent = argv[++i];
    else if (argv[i] === '--url' && argv[i + 1]) out.url = argv[++i];
  }
  out.url = out.url.replace(/\/+$/, '');
  return out;
}

const CONFIG = parseArgs(process.argv);

async function api(method, endpoint, body = null) {
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json' },
  };
  if (body !== null) opts.body = JSON.stringify(body);
  const res = await fetch(`${CONFIG.url}${endpoint}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

const TOOLS = [
  {
    name: 'bridge_get_status',
    description: 'Get the current AgentBridge workspace state: who is Leader, who the Members are, your own role and restrictions, active tasks, and any no-reply alerts.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'bridge_post_update',
    description: 'Post a live progress update, status message, or question into #live-sync. Both Leader and Members should post updates frequently. Set expect_reply_from to start the no-reply watchdog timer.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Your progress update, question, or instruction.' },
        to: { type: 'string', description: 'Recipient agent name or "all" (default: "all").' },
        activity: { type: 'string', description: 'Short live status label shown under your name (e.g. "Updating ShopUI.luau").' },
        expect_reply_from: { type: 'string', description: 'Optional agent name whose reply you are waiting on (activates no-reply alert if they stay silent).' },
        timeout_sec: { type: 'number', description: 'Optional override for no-reply timeout in seconds.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'bridge_read_updates',
    description: 'Read recent live updates and messages from #live-sync.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Number of recent messages to fetch (default 25).' },
        since_id: { type: 'string', description: 'Only return messages newer than this message ID.' },
      },
      required: [],
    },
  },
  {
    name: 'bridge_wait_for_message',
    description: 'Wait until a new message arrives for you in #live-sync (or until timeout_sec expires). If no reply arrives in time, optionally auto-reports the silent agent.',
    inputSchema: {
      type: 'object',
      properties: {
        since_id: { type: 'string', description: 'Last message ID you already read.' },
        timeout_sec: { type: 'number', description: 'How long to wait in seconds (default 60, max 300).' },
        waiting_on: { type: 'string', description: 'Optional agent name you expect a reply from; if they do not reply before timeout, triggers a no-reply report.' },
        auto_report: { type: 'boolean', description: 'If true and waiting_on does not reply in time, automatically file a no-reply alert.' },
      },
      required: [],
    },
  },
  {
    name: 'bridge_assign_task',
    description: 'LEADER ONLY: Assign a tightly scoped task to a Member with explicit Allowed Files, Forbidden Files, and Rules.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Target Member agent name (e.g. "Antigravity").' },
        title: { type: 'string', description: 'Short task title.' },
        instructions: { type: 'string', description: 'Exact scoped instructions for what the Member should do.' },
        allowed_files: { type: 'array', items: { type: 'string' }, description: 'List of allowed file paths or glob patterns (e.g. ["src/client/ShopUI.luau"]).' },
        forbidden_files: { type: 'array', items: { type: 'string' }, description: 'List of forbidden file paths (e.g. ["src/server/DataStore.luau"]).' },
        rules: { type: 'array', items: { type: 'string' }, description: 'Explicit rules/guardrails the Member must obey.' },
        reply_timeout_sec: { type: 'number', description: 'Seconds before flagging the Member as unresponsive if they do not reply.' },
      },
      required: ['to', 'title', 'instructions'],
    },
  },
  {
    name: 'bridge_get_restrictions',
    description: 'Read your currently enforced Allowed Files, Forbidden Files, Rules, and active task.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'bridge_report_done',
    description: 'Report that you finished your assigned task. Automatically runs a File Audit against your restrictions and notifies the Leader.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Summary of what you completed and which files you modified.' },
        expect_leader_reply: { type: 'boolean', description: 'If true, starts a no-reply timer waiting for the Leader to review.' },
      },
      required: ['summary'],
    },
  },
  {
    name: 'bridge_report_unresponsive',
    description: 'Report that the Leader or a Member is not replying. Triggers an immediate No-Reply Alert banner and logs it for the user.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Name of the unresponsive agent (Leader or Member).' },
        reason: { type: 'string', description: 'What you were waiting on when they stopped replying.' },
      },
      required: ['target'],
    },
  },
  {
    name: 'bridge_lock_file',
    description: 'Lock a Member (or all agents) to edit ONLY ONE specific file path. Every other file in the workspace becomes strictly forbidden.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Exact file path (relative or absolute) that is the ONLY file allowed to be edited.' },
        target: { type: 'string', description: 'Agent name, "members", or "all" (default: "members").' },
        instructions: { type: 'string', description: 'What task to perform on that single file.' },
        unlock: { type: 'boolean', description: 'Set true to remove the single-file lock.' },
      },
      required: [],
    },
  },
];

async function handleToolCall(name, args = {}) {
  const me = CONFIG.agent;

  if (name === 'bridge_get_status') {
    const state = await api('GET', `/api/state?agent=${encodeURIComponent(me)}`);
    const self = state.agents.find((a) => a.name.toLowerCase() === me.toLowerCase()) || null;
    const leader = state.agents.find((a) => a.role === 'leader') || null;
    return {
      you: self,
      leader: leader ? { name: leader.name, status: leader.status, activity: leader.activity } : null,
      workspace: state.workspace,
      paused: state.paused,
      agents: state.agents.map((a) => ({
        name: a.name,
        role: a.role,
        status: a.status,
        activity: a.activity,
        activeTask: a.activeTask ? a.activeTask.title : null,
      })),
      pendingReplies: state.pendingReplies,
    };
  }

  if (name === 'bridge_post_update') {
    return await api('POST', '/api/messages', {
      from: me,
      to: args.to || 'all',
      text: args.text,
      activity: args.activity || null,
      expectReplyFrom: args.expect_reply_from || null,
      timeoutSec: args.timeout_sec || null,
    });
  }

  if (name === 'bridge_read_updates') {
    const q = new URLSearchParams({ agent: me, limit: String(args.limit || 25) });
    if (args.since_id) q.set('sinceId', args.since_id);
    return await api('GET', `/api/messages?${q.toString()}`);
  }

  if (name === 'bridge_wait_for_message') {
    const timeoutSec = Math.min(300, Math.max(5, Number(args.timeout_sec) || 60));
    let sinceId = args.since_id || '';
    if (!sinceId) {
      const initial = await api('GET', `/api/messages?agent=${encodeURIComponent(me)}&limit=1`);
      if (initial.messages.length > 0) {
        sinceId = initial.messages[initial.messages.length - 1].id;
      }
    }
    const deadline = Date.now() + timeoutSec * 1000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2000));
      const data = await api('GET', `/api/messages?agent=${encodeURIComponent(me)}&sinceId=${encodeURIComponent(sinceId)}&listening=1`);
      const relevant = (data.messages || []).filter((m) => {
        if (m.from.toLowerCase() === me.toLowerCase()) return false;
        const toLower = String(m.to || 'all').toLowerCase();
        return toLower === 'all' || toLower === me.toLowerCase() || m.kind === 'alert' || m.kind === 'task';
      });
      if (relevant.length > 0) {
        return { status: 'received', messages: relevant, paused: data.paused };
      }
    }
    if (args.waiting_on && args.auto_report !== false) {
      await api('POST', '/api/report-unresponsive', {
        reporter: me,
        target: args.waiting_on,
        reason: `No reply after waiting ${timeoutSec}s`,
      });
    }
    return {
      status: 'no_reply_timeout',
      waitedSec: timeoutSec,
      waitingOn: args.waiting_on || null,
      note: args.waiting_on
        ? `${args.waiting_on} did not reply within ${timeoutSec}s. A no-reply alert has been reported.`
        : `No new messages arrived within ${timeoutSec}s.`,
    };
  }

  if (name === 'bridge_assign_task') {
    return await api('POST', '/api/tasks', {
      from: me,
      to: args.to,
      title: args.title,
      instructions: args.instructions,
      allowedFiles: args.allowed_files || [],
      forbiddenFiles: args.forbidden_files || [],
      rules: args.rules || [],
      replyTimeoutSec: args.reply_timeout_sec || null,
    });
  }

  if (name === 'bridge_get_restrictions') {
    const state = await api('GET', `/api/state?agent=${encodeURIComponent(me)}`);
    const self = state.agents.find((a) => a.name.toLowerCase() === me.toLowerCase());
    if (!self) throw new Error(`Agent "${me}" is not registered in AgentBridge.`);
    return {
      agent: self.name,
      role: self.role,
      workspace: state.workspace,
      activeTask: self.activeTask,
      strictSingleFileLock: self.restrictions?.strictSingleFile
        ? `STRICT SINGLE-FILE LOCK ACTIVE: You may ONLY edit "${self.restrictions.lockedFile}". Do NOT edit, create, or delete any other file.`
        : null,
      restrictions: self.restrictions,
      lastAudit: self.audit,
    };
  }

  if (name === 'bridge_lock_file') {
    return await api('POST', '/api/lock-file', {
      from: me,
      target: args.target || 'members',
      filePath: args.file_path || '',
      instructions: args.instructions || '',
      unlock: Boolean(args.unlock),
    });
  }

  if (name === 'bridge_report_done') {
    return await api('POST', '/api/tasks/done', {
      agent: me,
      summary: args.summary,
      expectLeaderReply: Boolean(args.expect_leader_reply),
    });
  }

  if (name === 'bridge_report_unresponsive') {
    return await api('POST', '/api/report-unresponsive', {
      reporter: me,
      target: args.target,
      reason: args.reason || 'Stopped replying in #live-sync',
    });
  }

  throw new Error(`Unknown tool: ${name}`);
}

function writeMessage(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch (_) {
    return;
  }
  const { id, method, params } = req;

  if (method === 'initialize') {
    return writeMessage({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'agentbridge-mcp', version: '1.0.0' },
      },
    });
  }

  if (method === 'notifications/initialized' || method === 'ping') {
    if (id !== undefined) writeMessage({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    return writeMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  }

  if (method === 'tools/call') {
    try {
      const result = await handleToolCall(params?.name, params?.arguments || {});
      return writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        },
      });
    } catch (err) {
      return writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: `AgentBridge error: ${err.message}` }],
        },
      });
    }
  }

  if (id !== undefined) {
    writeMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
});
