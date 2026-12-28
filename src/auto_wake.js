const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const CLI_SCRIPT = path.join(ROOT_DIR, 'src', 'cli.js');

class AutoWakeManager {
  constructor(store, { port = 8788, host = '127.0.0.1' } = {}) {
    this.store = store;
    this.baseUrl = `http://${host}:${port}`;
    this.inFlight = new Set();
    this.activeListeners = new Map(); // agentId -> lastPollTimestampMs
    this.antigravityConvId = null;
    this.chainCount = 0;
  }

  markListenerActive(agentNameOrId) {
    const a = this.store.findAgent(agentNameOrId);
    const key = a ? a.id : String(agentNameOrId || '').toLowerCase();
    if (key) this.activeListeners.set(key, Date.now());
  }

  hasActiveListener(agentId, maxAgeMs = 120000) {
    const ts = this.activeListeners.get(agentId);
    return Boolean(ts && Date.now() - ts <= maxAgeMs);
  }

  async isAntigravityConvRunning(env) {
    if (!this.antigravityConvId || !env.available) return false;
    try {
      const res = await fetch(`http://${env.ls}/product.v1.ConversationService/GetConversation`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': env.csrf,
        },
        body: JSON.stringify({ conversationId: this.antigravityConvId }),
      });
      if (!res.ok) return false;
      const data = await res.json();
      const runState = data?.state?.runState || data?.conversation?.state?.runState || '';
      return runState === 'RUN_STATE_RUNNING';
    } catch (_) {
      return false;
    }
  }

  getAntigravityEnv() {
    const ls = process.env.ANTIGRAVITY_LS_ADDRESS || '';
    const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN || '';
    const projectId = process.env.ANTIGRAVITY_PROJECT_ID || '';
    return { available: Boolean(ls && csrf), ls, csrf, projectId };
  }

  buildPrompt(agent, triggerMsg) {
    const state = this.store.state;
    const recent = (state.messages || [])
      .slice(-12)
      .map((m) => `[${m.from} (${m.fromRole}) -> ${m.to}]: ${m.text}`)
      .join('\n');

    const others = state.agents
      .filter((a) => a.id !== agent.id)
      .map((a) => `${a.name} (${a.role.toUpperCase()})`)
      .join(', ');

    const r = agent.restrictions || {};
    let restrictionBlock = 'No special file restrictions.';
    if (r.strictSingleFile && r.lockedFile) {
      restrictionBlock = `STRICT SINGLE-FILE LOCK ACTIVE: You may ONLY edit "${r.lockedFile}". Do NOT edit, create, or delete ANY other file.`;
    } else if ((r.allowedFiles && r.allowedFiles.length) || (r.forbiddenFiles && r.forbiddenFiles.length)) {
      restrictionBlock = [
        r.allowedFiles?.length ? `Allowed files: ${r.allowedFiles.join(', ')}` : '',
        r.forbiddenFiles?.length ? `Forbidden files: ${r.forbiddenFiles.join(', ')}` : '',
        r.rules?.length ? `Rules: ${r.rules.join(' | ')}` : '',
      ].filter(Boolean).join('\n');
    }

    const roleGuidance =
      agent.role === 'leader'
        ? `You are the LEADER (${agent.name}). Coordinate with Members (${others || 'none'}). If you want another agent to reply or act next, @mention their exact name (e.g. @Antigravity) in your reply.`
        : `You are a MEMBER (${agent.name}). Follow the Leader's instructions and strictly obey your restrictions. Post concise progress updates and @mention the Leader if you have a question or finished.`;

    return [
      `You are "${agent.name}" inside AgentBridge (a local AI-to-AI collaboration hub).`,
      `Workspace: ${state.workspace}`,
      roleGuidance,
      `Restrictions:\n${restrictionBlock}`,
      `\nRecent #live-sync conversation:\n${recent}`,
      `\nLatest message that triggered you:\n[${triggerMsg.from} -> ${triggerMsg.to}]: ${triggerMsg.text}`,
      `\nReply concisely (2-5 sentences) directly as ${agent.name}. Do NOT include meta commentary or markdown code fences wrapping your whole reply.`,
    ].join('\n');
  }

  detectMentionedTargets(msg) {
    const text = String(msg.text || '');
    const agents = this.store.state.agents || [];
    const targets = [];

    // Explicit "to" agent
    if (msg.to && String(msg.to).toLowerCase() !== 'all') {
      const exact = this.store.findAgent(msg.to);
      if (exact && exact.id !== msg.fromId) targets.push(exact);
    }

    // @Mentions in message body
    for (const a of agents) {
      if (a.id === msg.fromId) continue;
      const re = new RegExp(`@${a.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (re.test(text) && !targets.some((t) => t.id === a.id)) {
        targets.push(a);
      }
    }

    // If User sent to "all" with no specific mention, wake Leader first (so Leader can kick off and @mention Members)
    if (targets.length === 0 && msg.fromRole === 'user' && String(msg.to).toLowerCase() === 'all') {
      const leader = this.store.getLeader();
      if (leader) targets.push(leader);
      else if (agents[0]) targets.push(agents[0]);
    }

    return targets;
  }

  handleMessage(msg) {
    const state = this.store.state;
    if (state.paused || !state.settings.autoWake) return;
    if (msg.kind === 'system' || msg.kind === 'alert') return;

    const maxTurns = Number(state.settings.maxChainTurns || 4);
    if (msg.fromRole === 'user') {
      this.chainCount = 0;
    } else {
      this.chainCount += 1;
      if (this.chainCount >= maxTurns) {
        return;
      }
    }

    const targets = this.detectMentionedTargets(msg);
    for (const target of targets) {
      this.wakeAgent(target, msg);
    }
  }

  wakeAgent(agent, triggerMsg) {
    if (!agent || this.store.state.paused) return;
    if (this.inFlight.has(agent.id)) return;

    const mode = agent.wakeMode || 'manual';
    if (mode === 'manual') return;

    if (mode === 'claude_cli') {
      this.runClaudeCli(agent, triggerMsg);
    } else if (mode === 'antigravity_ls') {
      this.runAntigravityLs(agent, triggerMsg);
    }
  }

  runClaudeCli(agent, triggerMsg) {
    this.inFlight.add(agent.id);
    this.store.touchAgent(agent.id, 'Thinking (Claude CLI)...');
    this.store.save('state_update');

    const prompt = this.buildPrompt(agent, triggerMsg);
    const cwd = fs.existsSync(this.store.state.workspace) ? this.store.state.workspace : ROOT_DIR;

    const child = spawn('claude', ['-p', prompt, '--output-format', 'text'], {
      cwd,
      shell: false,
      windowsHide: true,
      env: { ...process.env },
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    const timeout = setTimeout(() => {
      try { child.kill(); } catch (_) {}
    }, 90000);

    child.on('close', (code) => {
      clearTimeout(timeout);
      this.inFlight.delete(agent.id);
      const reply = stdout.trim();
      if (code === 0 && reply) {
        // Detect if Claude @mentioned another agent so we set `to` cleanly
        const mentioned = this.store.state.agents.find(
          (a) => a.id !== agent.id && new RegExp(`@${a.name}\\b`, 'i').test(reply)
        );
        const msg = this.store.addMessage({
          kind: 'update',
          from: agent.name,
          to: mentioned ? mentioned.name : 'all',
          text: reply,
          activity: 'Synced via Claude CLI',
          expectReplyFrom: mentioned ? mentioned.id : null,
        });
        this.handleMessage(msg);
      } else {
        const errHint = (stderr || `exit code ${code}`).trim().slice(0, 180);
        this.store.touchAgent(agent.id, 'CLI wake error');
        this.store.addMessage({
          kind: 'system',
          from: 'System',
          fromRole: 'system',
          to: 'all',
          text: `Auto-Wake for ${agent.name} failed: ${errHint}`,
        });
      }
    });

    child.on('error', (err) => {
      clearTimeout(timeout);
      this.inFlight.delete(agent.id);
      this.store.touchAgent(agent.id, 'Claude CLI unavailable');
      this.store.addMessage({
        kind: 'system',
        from: 'System',
        fromRole: 'system',
        to: 'all',
        text: `Auto-Wake could not launch claude.exe: ${err.message}`,
      });
    });
  }

  async runAntigravityLs(agent, triggerMsg) {
    // If an existing Antigravity session is already listening (via cli.js wait or MCP wait),
    // DO NOT start a new conversation — let that single session receive the message!
    if (this.hasActiveListener(agent.id)) {
      this.store.touchAgent(agent.id, 'Receiving in active session...');
      this.store.save('state_update');
      return;
    }

    const env = this.getAntigravityEnv();
    if (!env.available) {
      this.store.addMessage({
        kind: 'system',
        from: 'System',
        fromRole: 'system',
        to: 'all',
        text: `Auto-Wake for ${agent.name} needs AgentBridge started from inside Antigravity (missing local ConversationService token), or connect via MCP.`,
      });
      return;
    }

    // If our single dedicated AgentBridge conversation is still running, do not spawn another one
    if (await this.isAntigravityConvRunning(env)) {
      this.store.touchAgent(agent.id, 'Active in existing conversation');
      this.store.save('state_update');
      return;
    }

    this.inFlight.add(agent.id);
    this.store.touchAgent(agent.id, 'Starting single live session...');
    this.store.save('state_update');

    const basePrompt = this.buildPrompt(agent, triggerMsg);
    const fullPrompt = [
      basePrompt,
      `\nIMPORTANT — STAY IN THIS ONE CONVERSATION:`,
      `1. Reply to the latest message by running:`,
      `   node "${CLI_SCRIPT}" send --url "${this.baseUrl}" --as "${agent.name}" --to "${triggerMsg.fromRole === 'user' ? 'all' : triggerMsg.from}" "<your concise reply>"`,
      `2. After replying, DO NOT end immediately — stay in this same conversation and listen for the next message by running:`,
      `   node "${CLI_SCRIPT}" wait --url "${this.baseUrl}" --as "${agent.name}" --timeout 180`,
      `3. Whenever \`wait\` returns a new message, handle it (obeying your restrictions/Single-File Lock), reply with \`cli.js send\`, and run \`cli.js wait\` again (up to 6 rounds or until WAIT_TIMEOUT).`,
    ].join('\n');

    try {
      const body = {
        title: `AgentBridge — ${agent.name} Live Session`,
        model: 'flash',
        tags: ['agentbridge'],
        prompt: [{ text: fullPrompt }],
      };
      if (env.projectId) body.projectId = env.projectId;

      const res = await fetch(`http://${env.ls}/product.v1.ConversationService/CreateConversation`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': env.csrf,
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status} ${txt.slice(0, 120)}`);
      }
      const created = await res.json().catch(() => ({}));
      const convId = created?.conversation?.id || created?.id || null;
      if (convId) this.antigravityConvId = convId;
    } catch (err) {
      this.store.touchAgent(agent.id, 'Antigravity wake error');
      this.store.addMessage({
        kind: 'system',
        from: 'System',
        fromRole: 'system',
        to: 'all',
        text: `Auto-Wake for ${agent.name} failed: ${err.message}`,
      });
    } finally {
      setTimeout(() => this.inFlight.delete(agent.id), 8000);
    }
  }
}

module.exports = { AutoWakeManager };
