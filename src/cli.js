#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const DEFAULT_URL = (process.env.AGENTBRIDGE_URL || 'http://127.0.0.1:8788').replace(/\/+$/, '');
const CURSOR_FILE = path.resolve(__dirname, '..', 'data', 'cli_cursors.json');

function loadCursors() {
  try {
    return JSON.parse(fs.readFileSync(CURSOR_FILE, 'utf8'));
  } catch (_) {
    return {};
  }
}

function saveCursor(agent, msgId) {
  if (!agent || !msgId) return;
  try {
    fs.mkdirSync(path.dirname(CURSOR_FILE), { recursive: true });
    const cursors = loadCursors();
    cursors[String(agent).toLowerCase()] = msgId;
    fs.writeFileSync(CURSOR_FILE, JSON.stringify(cursors, null, 2), 'utf8');
  } catch (_) {}
}

function parseArgs(argv) {
  const cmd = argv[2] || 'status';
  const flags = {};
  const rest = [];
  for (let i = 3; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      rest.push(a);
    }
  }
  return { cmd, flags, text: rest.join(' ') };
}

async function api(url, method, endpoint, body = null) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== null) opts.body = JSON.stringify(body);
  const res = await fetch(`${url}${endpoint}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function main() {
  const { cmd, flags, text } = parseArgs(process.argv);
  const url = (flags.url || DEFAULT_URL).replace(/\/+$/, '');

  if (cmd === 'status') {
    const data = await api(url, 'GET', '/api/state');
    console.log(`Workspace: ${data.workspace} | Paused: ${data.paused}`);
    for (const a of data.agents) {
      console.log(`- ${a.name} [${a.role.toUpperCase()}] (${a.status}) — ${a.activity}`);
    }
    if (data.pendingReplies.length > 0) {
      console.log('Pending replies:', data.pendingReplies.map((p) => `${p.targetName} (from ${p.fromName})`).join(', '));
    }
    return;
  }

  if (cmd === 'send') {
    const from = flags.as || 'Agent';
    const to = flags.to || 'all';
    const msg = text || flags.text;
    if (!msg) throw new Error('Provide a message to send.');
    const res = await api(url, 'POST', '/api/messages', {
      from,
      to,
      text: msg,
      activity: flags.activity || null,
      expectReplyFrom: flags['expect-reply'] || null,
      timeoutSec: flags.timeout ? Number(flags.timeout) : null,
    });
    saveCursor(from, res.message.id);
    console.log(`Sent (${res.message.id}) as ${from} -> ${to}`);
    return;
  }

  if (cmd === 'read') {
    const agent = flags.as || '';
    const limit = flags.limit || 15;
    const data = await api(url, 'GET', `/api/messages?agent=${encodeURIComponent(agent)}&limit=${limit}`);
    for (const m of data.messages) {
      const t = new Date(m.timestamp).toLocaleTimeString();
      console.log(`[${t}] ${m.from} (${m.fromRole}) -> ${m.to}: ${m.text}`);
    }
    return;
  }

  if (cmd === 'wait') {
    const agent = flags.as || 'Antigravity';
    const timeoutSec = Math.min(600, Math.max(5, Number(flags.timeout) || 180));
    let sinceId = flags.since || loadCursors()[agent.toLowerCase()] || '';

    const isRelevant = (m) => {
      if (m.from.toLowerCase() === agent.toLowerCase()) return false;
      if (m.kind === 'system') return false;
      const toLower = String(m.to || 'all').toLowerCase();
      return toLower === 'all' || toLower === agent.toLowerCase() || m.kind === 'task' || m.kind === 'nudge';
    };

    // If no cursor saved yet, anchor to the last message this agent sent (so any unread reply after it is caught immediately!)
    if (!sinceId) {
      const init = await api(url, 'GET', `/api/messages?agent=${encodeURIComponent(agent)}&limit=30&listening=1`);
      const msgs = init.messages || [];
      let lastMineIdx = -1;
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].from.toLowerCase() === agent.toLowerCase()) {
          lastMineIdx = i;
          break;
        }
      }
      if (lastMineIdx >= 0) {
        sinceId = msgs[lastMineIdx].id;
      } else if (msgs.length > 0) {
        // First time ever: check if the very last message is addressed to us
        const last = msgs[msgs.length - 1];
        if (isRelevant(last)) {
          saveCursor(agent, last.id);
          console.log(`[NEW ${last.id}] ${last.from} (${last.fromRole}) -> ${last.to}: ${last.text}`);
          return;
        }
        sinceId = last.id;
      }
    }

    const deadline = Date.now() + timeoutSec * 1000;
    let firstCheck = true;
    while (Date.now() < deadline) {
      if (!firstCheck) await new Promise((r) => setTimeout(r, 2000));
      firstCheck = false;
      let data;
      try {
        data = await api(
          url,
          'GET',
          `/api/messages?agent=${encodeURIComponent(agent)}&sinceId=${encodeURIComponent(sinceId)}&listening=1`
        );
      } catch (_) {
        // Server briefly restarting or offline — keep waiting instead of crashing!
        continue;
      }
      const relevant = (data.messages || []).filter(isRelevant);
      if (relevant.length > 0) {
        const lastReturned = relevant[relevant.length - 1];
        saveCursor(agent, lastReturned.id);
        for (const m of relevant) {
          console.log(`[NEW ${m.id}] ${m.from} (${m.fromRole}) -> ${m.to}: ${m.text}`);
        }
        return;
      }
    }
    console.log('WAIT_TIMEOUT: No new messages.');
    return;
  }

  if (cmd === 'report-unresponsive') {
    const res = await api(url, 'POST', '/api/report-unresponsive', {
      reporter: flags.as || 'Agent',
      target: flags.target,
      reason: text || flags.reason || 'Not replying',
    });
    console.log(`Reported unresponsive: ${res.message.text}`);
    return;
  }

  if (cmd === 'done') {
    const res = await api(url, 'POST', '/api/tasks/done', {
      agent: flags.as || 'Antigravity',
      summary: text || flags.summary || 'Task completed.',
    });
    console.log(`Done reported. Violations: ${res.audit.violations.length}`);
    return;
  }

  console.log(`AgentBridge CLI
Usage:
  bridge status
  bridge send --as <Name> [--to <Target|all>] [--expect-reply <Target>] "Your update"
  bridge read --as <Name> [--limit 15]
  bridge done --as <Name> "Summary of completed work"
  bridge report-unresponsive --as <Name> --target <SilentAgent> "Reason"`);
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
