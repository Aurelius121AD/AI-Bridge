const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const STATE_FILE = path.join(DATA_DIR, 'bridge_state.json');

function nowIso() {
  return new Date().toISOString();
}

function makeId(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function createDefaultSettings() {
  return {
    replyTimeoutSec: 120,
    soundAlerts: true,
    browserNotifications: true,
    autoWake: true,
    maxChainTurns: 4,
  };
}

function createConversationData({
  id = null,
  name = 'My Project',
  workspace = null,
  goal = '',
  sessionMode = 'fresh',
  workflowPreset = 'design_code',
} = {}) {
  const ts = nowIso();
  const ws = workspace || process.env.AGENTBRIDGE_WORKSPACE || process.cwd();
  const cleanGoal = String(goal || '').trim();
  const mode = sessionMode === 'existing' ? 'existing' : 'fresh';
  const preset = ['design_code', 'general', 'custom'].includes(workflowPreset) ? workflowPreset : 'design_code';
  return {
    id: id || makeId('conv'),
    name: String(name || 'New Project').trim(),
    workspace: ws,
    goal: cleanGoal,
    sessionMode: mode,
    workflowPreset: preset,
    showKickoff: mode === 'fresh',
    createdAt: ts,
    paused: false,
    agents: [
      {
        id: 'claude',
        name: 'Claude',
        role: 'leader',
        color: '#D97757',
        wakeMode: 'claude_cli',
        status: 'online',
        activity: 'Auto-Wake Ready (Claude CLI)',
        lastSeen: ts,
        latencyMs: 12,
        restrictions: {
          allowedFiles: [],
          forbiddenFiles: [],
          rules: [],
        },
        activeTask: null,
        audit: {
          violations: [],
          allowedModified: [],
          checkedAt: ts,
        },
      },
      {
        id: 'antigravity',
        name: 'Antigravity',
        role: 'member',
        color: '#38BDF8',
        wakeMode: 'manual',
        status: 'online',
        activity: 'Connected via active Antigravity session',
        lastSeen: ts,
        latencyMs: 24,
        restrictions: {
          allowedFiles: ['src/app.js'],
          forbiddenFiles: ['.env', 'config/secrets.json'],
          rules: [
            'Only work on assigned scope',
            'Never touch secrets or .env',
            'Post progress updates at each milestone',
          ],
        },
        activeTask: null,
        audit: {
          violations: [],
          allowedModified: [],
          checkedAt: ts,
        },
      },
    ],
    messages: [
      {
        id: makeId('msg'),
        kind: 'system',
        from: 'System',
        fromRole: 'system',
        to: 'all',
        text: `Conversation "${name}" initialized (${ws}). Both Leader and Members can post live two-way updates here.`,
        timestamp: ts,
        synced: true,
        meta: {},
      },
    ],
    pendingReplies: [],
    auditLog: [],
    tasksHistory: [],
  };
}

function createDefaultRoot() {
  const first = createConversationData({ id: 'conv_default', name: 'My Project', workspace: process.env.AGENTBRIDGE_WORKSPACE || process.cwd() });
  return {
    version: 2,
    activeConversationId: first.id,
    settings: createDefaultSettings(),
    conversations: [first],
  };
}

function normalizeAgents(agents) {
  for (const a of agents || []) {
    if (!a.wakeMode) {
      if (a.id === 'claude') a.wakeMode = 'claude_cli';
      else a.wakeMode = 'manual';
    }
    // Prevent Antigravity from auto-spawning duplicate sidebar conversations
    if (a.id === 'antigravity' && a.wakeMode === 'antigravity_ls') {
      a.wakeMode = 'manual';
    }
  }
}

class BridgeStore {
  constructor() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    this.root = this.load();
    this.listeners = new Set();
  }

  // Compatibility view: returns the active conversation merged with global settings
  get state() {
    const conv = this.getActiveConversation();
    conv.settings = this.root.settings;
    return conv;
  }

  getActiveConversation() {
    let conv = this.root.conversations.find((c) => c.id === this.root.activeConversationId);
    if (!conv) {
      if (this.root.conversations.length === 0) {
        conv = createConversationData({ name: 'Default Project' });
        this.root.conversations.push(conv);
      } else {
        conv = this.root.conversations[0];
      }
      this.root.activeConversationId = conv.id;
    }
    return conv;
  }

  load() {
    if (!fs.existsSync(STATE_FILE)) {
      const initial = createDefaultRoot();
      this.writeAtomic(initial);
      return initial;
    }
    try {
      const raw = fs.readFileSync(STATE_FILE, 'utf8');
      const parsed = JSON.parse(raw);

      // Migrate v1 single-conversation state into v2 multi-conversation root
      if (!Array.isArray(parsed.conversations)) {
        const migratedConv = {
          id: 'conv_default',
          name: path.basename(parsed.workspace || 'My Project') || 'My Project',
          workspace: parsed.workspace || process.cwd(),
          createdAt: nowIso(),
          paused: Boolean(parsed.paused),
          agents: parsed.agents || createConversationData().agents,
          messages: parsed.messages || [],
          pendingReplies: parsed.pendingReplies || [],
          auditLog: parsed.auditLog || [],
          tasksHistory: parsed.tasksHistory || [],
        };
        normalizeAgents(migratedConv.agents);
        const v2 = {
          version: 2,
          activeConversationId: migratedConv.id,
          settings: { ...createDefaultSettings(), ...(parsed.settings || {}) },
          conversations: [migratedConv],
        };
        this.writeAtomic(v2);
        return v2;
      }

      for (const c of parsed.conversations) {
        normalizeAgents(c.agents);
      }
      return {
        version: 2,
        activeConversationId: parsed.activeConversationId || parsed.conversations[0]?.id,
        settings: { ...createDefaultSettings(), ...(parsed.settings || {}) },
        conversations: parsed.conversations.length > 0 ? parsed.conversations : [createConversationData()],
      };
    } catch (_) {
      const fallback = createDefaultRoot();
      this.writeAtomic(fallback);
      return fallback;
    }
  }

  writeAtomic(data) {
    // Strip transient settings ref from conversations before serializing
    const clean = {
      version: 2,
      activeConversationId: data.activeConversationId,
      settings: data.settings,
      conversations: (data.conversations || []).map((c) => {
        const copy = { ...c };
        delete copy.settings;
        return copy;
      }),
    };
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(clean, null, 2), 'utf8');
    fs.renameSync(tmp, STATE_FILE);
  }

  save(eventType = 'state_update', payload = null) {
    this.writeAtomic(this.root);
    this.emit(eventType, payload || this.getPublicState());
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(eventType, payload) {
    for (const fn of this.listeners) {
      try {
        fn(eventType, payload);
      } catch (_) {}
    }
  }

  getPublicState() {
    const active = this.getActiveConversation();
    return {
      ...active,
      settings: this.root.settings,
      activeConversationId: active.id,
      conversations: this.root.conversations.map((c) => ({
        id: c.id,
        name: c.name,
        workspace: c.workspace,
        createdAt: c.createdAt,
        agentCount: (c.agents || []).length,
        messageCount: (c.messages || []).length,
        hasAlert: (c.pendingReplies || []).some((p) => p.alerted),
      })),
      serverTime: nowIso(),
    };
  }

  createConversation({ name, workspace, goal = '', sessionMode = 'fresh', workflowPreset = 'design_code' }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Conversation name is required');
    const conv = createConversationData({
      name: cleanName,
      workspace: String(workspace || '').trim() || this.getActiveConversation().workspace,
      goal,
      sessionMode,
      workflowPreset,
    });
    this.root.conversations.unshift(conv);
    this.root.activeConversationId = conv.id;
    this.save('state_update');
    return conv;
  }

  setKickoffVisible(visible) {
    this.state.showKickoff = Boolean(visible);
    this.save('state_update');
    return this.state.showKickoff;
  }

  switchConversation(id) {
    const conv = this.root.conversations.find((c) => c.id === id);
    if (!conv) throw new Error('Conversation not found');
    this.root.activeConversationId = conv.id;
    this.save('state_update');
    return conv;
  }

  deleteConversation(id) {
    const idx = this.root.conversations.findIndex((c) => c.id === id);
    if (idx === -1) throw new Error('Conversation not found');
    const [removed] = this.root.conversations.splice(idx, 1);
    if (this.root.conversations.length === 0) {
      const fresh = createConversationData({ name: 'New Project', workspace: removed.workspace });
      this.root.conversations.push(fresh);
      this.root.activeConversationId = fresh.id;
    } else if (this.root.activeConversationId === id) {
      this.root.activeConversationId = this.root.conversations[0].id;
    }
    this.save('state_update');
    return removed;
  }

  findAgent(nameOrId) {
    if (!nameOrId) return null;
    const needle = String(nameOrId).trim().toLowerCase();
    return this.state.agents.find(
      (a) => a.id.toLowerCase() === needle || a.name.toLowerCase() === needle
    ) || null;
  }

  getLeader() {
    return this.state.agents.find((a) => a.role === 'leader') || null;
  }

  touchAgent(nameOrId, activity = null) {
    let agent = this.findAgent(nameOrId);
    if (!agent) return null;
    agent.lastSeen = nowIso();
    if (agent.status === 'unresponsive' || agent.status === 'offline') {
      agent.status = 'online';
    }
    if (activity) {
      agent.activity = activity;
    }
    return agent;
  }

  addAgent({ name, role = 'member', color = '#A78BFA', activity = 'Connected', wakeMode = 'manual' }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('Agent name is required');
    const id = cleanName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    if (this.findAgent(id) || this.findAgent(cleanName)) {
      throw new Error(`Agent "${cleanName}" already exists`);
    }
    if (role === 'leader') {
      for (const a of this.state.agents) {
        if (a.role === 'leader') a.role = 'member';
      }
    }
    const agent = {
      id,
      name: cleanName,
      role: role === 'leader' ? 'leader' : 'member',
      color: color || '#A78BFA',
      wakeMode: wakeMode || 'manual',
      status: 'online',
      activity,
      lastSeen: nowIso(),
      latencyMs: Math.floor(14 + Math.random() * 20),
      restrictions: {
        allowedFiles: [],
        forbiddenFiles: [],
        rules: ['Only work on assigned scope', 'Post progress updates at each milestone'],
      },
      activeTask: null,
      audit: {
        violations: [],
        allowedModified: [],
        checkedAt: nowIso(),
      },
    };
    this.state.agents.push(agent);
    this.addMessage({
      kind: 'system',
      from: 'System',
      fromRole: 'system',
      to: 'all',
      text: `${agent.name} (${agent.role.toUpperCase()}) joined the conversation.`,
    }, false);
    this.save('state_update');
    return agent;
  }

  removeAgent(nameOrId) {
    const agent = this.findAgent(nameOrId);
    if (!agent) throw new Error('Agent not found');
    const wasLeader = agent.role === 'leader';
    this.state.agents = this.state.agents.filter((a) => a.id !== agent.id);
    this.state.pendingReplies = this.state.pendingReplies.filter(
      (p) => p.targetId !== agent.id && p.fromId !== agent.id
    );
    let promoted = null;
    if (wasLeader && this.state.agents.length > 0) {
      this.state.agents[0].role = 'leader';
      promoted = this.state.agents[0].name;
    }
    this.addMessage({
      kind: 'system',
      from: 'System',
      fromRole: 'system',
      to: 'all',
      text: `${agent.name} was removed from this conversation.${promoted ? ` ${promoted} is now LEADER.` : ''}`,
    }, false);
    this.save('state_update');
    return agent;
  }

  setLeader(nameOrId) {
    let target = nameOrId ? this.findAgent(nameOrId) : null;
    if (!target) {
      const currentIdx = this.state.agents.findIndex((a) => a.role === 'leader');
      if (this.state.agents.length < 2) {
        throw new Error('Need at least 2 agents to swap leader');
      }
      const nextIdx = (currentIdx + 1) % this.state.agents.length;
      target = this.state.agents[nextIdx];
    }
    const prevLeader = this.getLeader();
    for (const a of this.state.agents) {
      a.role = a.id === target.id ? 'leader' : 'member';
    }
    this.addMessage({
      kind: 'system',
      from: 'System',
      fromRole: 'system',
      to: 'all',
      text: `Role swap: ${target.name} is now LEADER${prevLeader && prevLeader.id !== target.id ? ` (${prevLeader.name} is now MEMBER)` : ''}.`,
    }, false);
    this.save('state_update');
    return target;
  }

  resolvePendingFor(agentId) {
    const before = this.state.pendingReplies.length;
    this.state.pendingReplies = this.state.pendingReplies.filter(
      (p) => p.targetId !== agentId
    );
    const agent = this.findAgent(agentId);
    if (agent && agent.status === 'unresponsive') {
      agent.status = 'online';
    }
    return before !== this.state.pendingReplies.length;
  }

  trackPendingReply({ fromName, fromId, targetAgent, reason, timeoutSec }) {
    if (!targetAgent) return null;
    const sec = Number(timeoutSec) || this.root.settings.replyTimeoutSec || 120;
    this.state.pendingReplies = this.state.pendingReplies.filter(
      (p) => p.targetId !== targetAgent.id
    );
    const entry = {
      id: makeId('wait'),
      fromId: fromId || 'user',
      fromName: fromName || 'User',
      targetId: targetAgent.id,
      targetName: targetAgent.name,
      targetRole: targetAgent.role,
      reason: reason || 'Awaiting reply',
      since: nowIso(),
      timeoutSec: sec,
      alerted: false,
      reported: false,
    };
    this.state.pendingReplies.push(entry);
    return entry;
  }

  addMessage(
    { kind = 'update', from = 'User', fromRole = null, to = 'all', text = '', expectReplyFrom = null, timeoutSec = null, activity = null, meta = {} },
    shouldSave = true
  ) {
    const senderAgent = this.findAgent(from);
    if (senderAgent) {
      this.touchAgent(senderAgent.id, activity || senderAgent.activity);
      this.resolvePendingFor(senderAgent.id);
    }

    const msg = {
      id: makeId('msg'),
      kind,
      from: senderAgent ? senderAgent.name : from,
      fromId: senderAgent ? senderAgent.id : from.toLowerCase(),
      fromRole: fromRole || (senderAgent ? senderAgent.role : 'user'),
      to: to || 'all',
      text: String(text || '').trim(),
      timestamp: nowIso(),
      synced: true,
      meta,
    };

    this.state.messages.push(msg);
    if (this.state.messages.length > 500) {
      this.state.messages = this.state.messages.slice(-500);
    }

    if (expectReplyFrom) {
      const targets = Array.isArray(expectReplyFrom) ? expectReplyFrom : [expectReplyFrom];
      for (const t of targets) {
        if (!t || String(t).toLowerCase() === 'all') continue;
        const targetAgent = this.findAgent(t);
        if (targetAgent && (!senderAgent || targetAgent.id !== senderAgent.id)) {
          this.trackPendingReply({
            fromId: msg.fromId,
            fromName: msg.from,
            targetAgent,
            reason: msg.text.slice(0, 120),
            timeoutSec,
          });
        }
      }
    }

    if (shouldSave) {
      this.save('message', { message: msg, state: this.getPublicState() });
    }
    return msg;
  }

  assignTask({ from, to, title, instructions, allowedFiles = [], forbiddenFiles = [], rules = [], replyTimeoutSec = null }) {
    const leader = this.findAgent(from);
    if (leader && leader.role !== 'leader') {
      throw new Error(`Only the current LEADER can assign tasks (${leader.name} is a MEMBER).`);
    }
    const target = this.findAgent(to);
    if (!target) throw new Error(`Target member "${to}" not found`);

    const task = {
      id: makeId('task'),
      title: String(title || 'Scoped Task').trim(),
      instructions: String(instructions || '').trim(),
      assignedBy: leader ? leader.name : from || 'Leader',
      assignedTo: target.name,
      assignedToId: target.id,
      status: 'in_progress',
      createdAt: nowIso(),
      completedAt: null,
    };

    target.activeTask = task;
    target.activity = `Working on ${task.title}`;
    target.restrictions = {
      allowedFiles: Array.isArray(allowedFiles) ? allowedFiles.filter(Boolean) : [],
      forbiddenFiles: Array.isArray(forbiddenFiles) ? forbiddenFiles.filter(Boolean) : [],
      rules: Array.isArray(rules) ? rules.filter(Boolean) : target.restrictions.rules,
    };

    this.state.tasksHistory.unshift(task);
    if (this.state.tasksHistory.length > 100) {
      this.state.tasksHistory = this.state.tasksHistory.slice(0, 100);
    }

    this.addMessage(
      {
        kind: 'task',
        from: task.assignedBy,
        fromRole: 'leader',
        to: target.name,
        text: instructions || title,
        expectReplyFrom: target.id,
        timeoutSec: replyTimeoutSec,
        meta: {
          taskId: task.id,
          title: task.title,
          allowedFiles: target.restrictions.allowedFiles,
          forbiddenFiles: target.restrictions.forbiddenFiles,
          rules: target.restrictions.rules,
        },
      },
      false
    );

    this.save('state_update');
    return task;
  }

  updateRestrictions(agentNameOrId, { allowedFiles, forbiddenFiles, rules, strictSingleFile, lockedFile }) {
    const agent = this.findAgent(agentNameOrId);
    if (!agent) throw new Error('Agent not found');
    if (Array.isArray(allowedFiles)) agent.restrictions.allowedFiles = allowedFiles.filter(Boolean);
    if (Array.isArray(forbiddenFiles)) agent.restrictions.forbiddenFiles = forbiddenFiles.filter(Boolean);
    if (Array.isArray(rules)) agent.restrictions.rules = rules.filter(Boolean);
    if (typeof strictSingleFile === 'boolean') agent.restrictions.strictSingleFile = strictSingleFile;
    if (lockedFile !== undefined) agent.restrictions.lockedFile = lockedFile;
    this.save('state_update');
    return agent;
  }

  lockSingleFile({ from = 'User', target = 'members', filePath, instructions = '', unlock = false }) {
    const cleanFile = String(filePath || '').trim();
    if (!unlock && !cleanFile) {
      throw new Error('File path is required to lock scope');
    }

    let targets = [];
    const tLower = String(target || 'members').toLowerCase();
    if (tLower === 'all') {
      targets = [...this.state.agents];
    } else if (tLower === 'members') {
      targets = this.state.agents.filter((a) => a.role !== 'leader');
      if (targets.length === 0) targets = [...this.state.agents];
    } else {
      const one = this.findAgent(target);
      if (!one) throw new Error(`Agent "${target}" not found`);
      targets = [one];
    }

    for (const agent of targets) {
      if (unlock) {
        agent.restrictions.strictSingleFile = false;
        agent.restrictions.lockedFile = null;
        agent.restrictions.forbiddenFiles = (agent.restrictions.forbiddenFiles || []).filter(
          (f) => f !== '* (ALL OTHER FILES LOCKED)'
        );
      } else {
        agent.restrictions.strictSingleFile = true;
        agent.restrictions.lockedFile = cleanFile;
        agent.restrictions.allowedFiles = [cleanFile];
        agent.restrictions.forbiddenFiles = ['* (ALL OTHER FILES LOCKED)'];
        agent.restrictions.rules = [
          `STRICT SINGLE-FILE LOCK: Edit ONLY ${cleanFile}`,
          'Do NOT create, modify, or delete any other file',
          'Post progress updates at each milestone',
        ];
        agent.activeTask = {
          id: makeId('task'),
          title: `Edit ${path.basename(cleanFile)} only`,
          instructions: instructions || `Work ONLY on ${cleanFile}. Do not touch any other file.`,
          assignedBy: from,
          assignedTo: agent.name,
          assignedToId: agent.id,
          status: 'in_progress',
          createdAt: nowIso(),
          completedAt: null,
        };
        agent.activity = `Locked to ${path.basename(cleanFile)}`;
      }
    }

    const names = targets.map((a) => a.name).join(', ');
    this.addMessage(
      {
        kind: unlock ? 'system' : 'task',
        from,
        fromRole: from === 'User' ? 'user' : 'leader',
        to: targets.length === 1 ? targets[0].name : 'all',
        text: unlock
          ? `Single-file lock lifted for ${names}.`
          : `STRICT SINGLE-FILE LOCK for ${names}: ONLY edit \`${cleanFile}\`. Do NOT touch any other file.${instructions ? `\nTask: ${instructions}` : ''}`,
        meta: unlock
          ? {}
          : {
              title: `Single-File Lock: ${path.basename(cleanFile)}`,
              allowedFiles: [cleanFile],
              forbiddenFiles: ['* (ALL OTHER FILES LOCKED)'],
              strictSingleFile: true,
              lockedFile: cleanFile,
            },
      },
      false
    );

    this.save('state_update');
    return { locked: !unlock, filePath: unlock ? null : cleanFile, targets: targets.map((a) => a.name) };
  }

  addAuditEntry({ type, severity = 'warn', agentName, summary, details = {} }) {
    const entry = {
      id: makeId('audit'),
      type,
      severity,
      agentName,
      summary,
      details,
      timestamp: nowIso(),
    };
    this.state.auditLog.unshift(entry);
    if (this.state.auditLog.length > 200) {
      this.state.auditLog = this.state.auditLog.slice(0, 200);
    }
    return entry;
  }

  reportUnresponsive({ reporter = 'System', target, reason = '' }) {
    const targetAgent = this.findAgent(target);
    if (!targetAgent) throw new Error(`Agent "${target}" not found`);

    targetAgent.status = 'unresponsive';
    const pending = this.state.pendingReplies.find((p) => p.targetId === targetAgent.id);
    if (pending) {
      pending.alerted = true;
      pending.reported = true;
    } else {
      const p = this.trackPendingReply({
        fromName: reporter,
        fromId: reporter.toLowerCase(),
        targetAgent,
        reason: reason || 'Reported unresponsive',
        timeoutSec: 1,
      });
      if (p) {
        p.alerted = true;
        p.reported = true;
      }
    }

    const summary = `${targetAgent.name} (${targetAgent.role === 'leader' ? 'Leader' : 'Member'}) is not replying${reason ? ` — ${reason}` : ''}. Reported by ${reporter}.`;
    this.addAuditEntry({
      type: 'no_reply',
      severity: 'alert',
      agentName: targetAgent.name,
      summary,
      details: { reporter, reason },
    });

    const msg = this.addMessage(
      {
        kind: 'alert',
        from: 'System',
        fromRole: 'system',
        to: 'all',
        text: `System Alert: ${summary}`,
        meta: { alertType: 'no_reply', targetId: targetAgent.id, targetName: targetAgent.name, reporter },
      },
      false
    );

    this.save('alert', { alert: msg, state: this.getPublicState() });
    return msg;
  }

  nudgeAgent({ from = 'User', target }) {
    const targetAgent = this.findAgent(target);
    if (!targetAgent) throw new Error(`Agent "${target}" not found`);
    const pending = this.state.pendingReplies.find((p) => p.targetId === targetAgent.id);
    if (pending) {
      pending.since = nowIso();
      pending.alerted = false;
    }
    const msg = this.addMessage(
      {
        kind: 'nudge',
        from,
        to: targetAgent.name,
        text: `@${targetAgent.name} — Nudge: please check in and post a status update.`,
        expectReplyFrom: targetAgent.id,
        meta: { nudge: true, targetId: targetAgent.id },
      },
      false
    );
    this.save('state_update');
    return msg;
  }
}

module.exports = { BridgeStore, ROOT_DIR, DATA_DIR, STATE_FILE, nowIso };
