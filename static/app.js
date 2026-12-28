let appState = null;
let selectedAgentId = null;
let activeTab = 'workspace';
let lastAlertCount = 0;
let cachedCliPath = 'src/cli.js';

const $ = (id) => document.getElementById(id);

function applyTheme(theme) {
  const next = theme === 'nexus' ? 'nexus' : 'noir';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('agentbridge_theme', next); } catch (_) {}
  document.querySelectorAll('.theme-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeChoice === next);
  });
}

applyTheme(document.documentElement.dataset.theme || 'noir');

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch (_) {
    return '';
  }
}

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}m ${rem}s` : `${rem}s`;
}

function formatMessageText(text) {
  let html = escapeHtml(text);
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/@([A-Za-z0-9_-]+)/g, '<span class="mention">@$1</span>');
  return html;
}

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add('hidden'), 2600);
}

function playAlertTone() {
  if (!appState?.settings?.soundAlerts) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 660;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
  } catch (_) {}
}

function fireDesktopNotification(title, body) {
  if (!appState?.settings?.browserNotifications) return;
  if (!('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    new Notification(title, { body });
  } else if (Notification.permission !== 'denied') {
    Notification.requestPermission();
  }
}

async function api(method, url, body = null) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== null) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function getSelectedAgent() {
  if (!appState) return null;
  let found = appState.agents.find((a) => a.id === selectedAgentId);
  if (!found) {
    found = appState.agents.find((a) => a.role === 'member') || appState.agents[0] || null;
    selectedAgentId = found ? found.id : null;
  }
  return found;
}

function renderAll() {
  if (!appState) return;
  $('workspacePath').textContent = appState.workspace;
  $('pauseAllLabel').textContent = appState.paused ? 'Resume All' : 'Pause All';
  $('pauseAllBtn').classList.toggle('btn-paused', appState.paused);

  const wakeOn = Boolean(appState.settings?.autoWake);
  $('autoWakeLabel').textContent = wakeOn ? 'Auto' : 'Manual';
  $('autoWakeDot').className = `dot ${wakeOn ? 'dot-on' : 'dot-red'}`;
  $('autoWakeBtn').classList.toggle('btn-primary', wakeOn);
  $('autoWakeBtn').classList.toggle('btn-outline', !wakeOn);

  const auditCount = appState.auditLog.length;
  const badge = $('auditCountBadge');
  badge.textContent = String(auditCount);
  badge.classList.toggle('hidden', auditCount === 0);

  renderConversationsList();
  renderNoReplyBanner();
  renderAgentsSidebar();
  renderKickoffCard();
  renderMessages();
  renderRestrictionsPanel();
  renderComposerTargets();
  renderMeshView();
  renderAuditLogView();
}

function renderConversationsList() {
  const convs = appState.conversations || [];
  $('convCount').textContent = String(convs.length);
  const active = convs.find((c) => c.id === appState.activeConversationId);
  $('activeConvTitle').textContent = active ? active.name : '';

  const list = $('conversationsList');
  list.innerHTML = '';
  for (const c of convs) {
    const isActive = c.id === appState.activeConversationId;
    const item = document.createElement('div');
    item.className = `conv-item${isActive ? ' active' : ''}`;
    item.onclick = async () => {
      if (isActive) return;
      selectedAgentId = null;
      await api('POST', '/api/conversations/switch', { id: c.id });
      showToast(`Switched to "${c.name}"`);
    };
    item.innerHTML = `
      <div class="conv-info">
        <div class="conv-name">
          ${c.hasAlert ? '<span class="dot dot-red"></span>' : ''}
          <span>${escapeHtml(c.name)}</span>
        </div>
        <div class="conv-path">${escapeHtml(c.workspace)}</div>
      </div>
      <button class="conv-remove-btn" title="Remove conversation" aria-label="Remove ${escapeHtml(c.name)}">×</button>
    `;
    item.querySelector('.conv-remove-btn').onclick = async (e) => {
      e.stopPropagation();
      if (!confirm(`Delete conversation "${c.name}" and its chat history?`)) return;
      selectedAgentId = null;
      await api('DELETE', `/api/conversations/${encodeURIComponent(c.id)}`);
      showToast(`Removed "${c.name}"`);
    };
    list.appendChild(item);
  }
}

function renderNoReplyBanner() {
  const banner = $('noReplyBanner');
  const overdue = (appState.pendingReplies || []).find((p) => {
    const elapsed = (Date.now() - Date.parse(p.since)) / 1000;
    return p.alerted || elapsed >= (p.timeoutSec || appState.settings.replyTimeoutSec || 120);
  });

  if (!overdue) {
    banner.classList.add('hidden');
    return;
  }

  const elapsed = (Date.now() - Date.parse(overdue.since)) / 1000;
  const roleLabel = overdue.targetRole === 'leader' ? 'Leader' : 'Member';
  $('noReplyText').textContent = `NO-REPLY ALERT: ${overdue.targetName} (${roleLabel}) has not replied to ${overdue.fromName} for ${formatDuration(elapsed)}`;
  banner.dataset.target = overdue.targetId;
  banner.classList.remove('hidden');
}

function renderAgentsSidebar() {
  const agents = appState.agents || [];
  $('agentCount').textContent = String(agents.length);
  $('connectedAgentsLabel').textContent = `${agents.length} Agent${agents.length === 1 ? '' : 's'} Connected`;

  const selected = getSelectedAgent();
  const list = $('agentsList');
  list.innerHTML = '';

  for (const agent of agents) {
    const isUnresponsive = agent.status === 'unresponsive';
    const pending = (appState.pendingReplies || []).find((p) => p.targetId === agent.id);
    const card = document.createElement('div');
    card.className = `agent-card${selected && selected.id === agent.id ? ' selected' : ''}${isUnresponsive ? ' unresponsive' : ''}`;
    card.onclick = () => {
      selectedAgentId = agent.id;
      renderAgentsSidebar();
      renderRestrictionsPanel();
    };

    const dotColor = isUnresponsive ? 'dot-red' : (agent.role === 'leader' ? 'dot-amber' : 'dot-cyan');
    const roleClass = agent.role === 'leader' ? 'role-leader' : 'role-member';
    let statusLine = agent.activity || 'Connected';
    if (isUnresponsive && pending) {
      const dur = formatDuration((Date.now() - Date.parse(pending.since)) / 1000);
      statusLine = `UNRESPONSIVE ${dur}`;
    } else if (isUnresponsive) {
      statusLine = 'UNRESPONSIVE';
    }

    const rolePill = agent.role === 'leader' ? 'LEAD' : 'MEM';
    card.innerHTML = `
      <div class="agent-card-top">
        <span class="agent-name">${escapeHtml(agent.name)}</span>
        <span class="role-pill ${roleClass}">${rolePill}</span>
        <button class="agent-remove-btn" title="Remove ${escapeHtml(agent.name)}" aria-label="Remove ${escapeHtml(agent.name)}">×</button>
      </div>
      <div class="agent-card-bottom">
        <span class="agent-status-text${isUnresponsive ? ' text-alert' : ''}">
          <span class="dot ${dotColor}" style="${!isUnresponsive && agent.color ? `background:${agent.color}` : ''}"></span>
          <span>${escapeHtml(statusLine)}</span>
        </span>
      </div>
    `;
    card.querySelector('.agent-remove-btn').onclick = async (e) => {
      e.stopPropagation();
      if (!confirm(`Remove "${agent.name}" from AgentBridge?`)) return;
      await api('DELETE', `/api/agents/${encodeURIComponent(agent.id)}`);
      showToast(`Removed ${agent.name}`);
    };
    list.appendChild(card);
  }
}

function buildAgentKickoffPrompt(agent, state) {
  const url = window.location.origin;
  const project = state.name || 'My Project';
  const workspace = state.workspace || '.';
  const goal = (state.goal || '').trim();
  const preset = state.workflowPreset || 'design_code';
  const cli = `node "${cachedCliPath}"`;
  const others = (state.agents || []).filter((a) => a.id !== agent.id);
  const partnerNames = others.map((a) => a.name).join(', ') || 'the other AI';
  const primaryPartner = others[0]?.name || 'all';
  const isLeader = agent.role === 'leader';

  let roleLine = '';
  if (preset === 'design_code') {
    roleLine = isLeader
      ? `Role: You are LEADER — coordinate the project, write the design brief, code and test the build. ${partnerNames} handles design mockups and visual review.`
      : `Role: You are MEMBER — wait for the Leader's brief, create design mockups/notes or reviews strictly inside allowed folders (no code edits unless asked).`;
  } else if (preset === 'general') {
    roleLine = isLeader
      ? `Role: You are LEADER — break down the task, assign clear scopes to ${partnerNames}, and integrate/verify the result.`
      : `Role: You are MEMBER — follow the Leader's instructions, strictly obey file restrictions, and report back when done.`;
  } else {
    roleLine = isLeader
      ? `Role: You are LEADER — coordinate with ${partnerNames} on this project.`
      : `Role: You are MEMBER — collaborate with ${partnerNames} and obey any restrictions.`;
  }

  const lines = [
    `Stay connected to AgentBridge at ${url} as "${agent.name}" (${agent.role.toUpperCase()}).`,
    `Project: "${project}" | Workspace: ${workspace}`,
  ];
  if (goal) lines.push(`Task / Goal: ${goal}`);
  lines.push(roleLine);

  if (isLeader) {
    lines.push(
      `Message ${primaryPartner}: ${cli} send --as "${agent.name}" --to "${primaryPartner}" "<your message>"`,
      `Wait for replies: ${cli} wait --as "${agent.name}" --timeout 600`,
      `Check #live-sync first, then kick off the task and coordinate with ${partnerNames} on AgentBridge.`
    );
  } else {
    lines.push(
      `Listen for messages: ${cli} wait --as "${agent.name}" --timeout 600`,
      `Reply to the team:   ${cli} send --as "${agent.name}" --to "all" "<your reply>"`,
      `When a message arrives, do the task (obeying all restrictions), post your reply, and run wait again so you stay in this single conversation.`
    );
  }

  return lines.join('\n');
}

function renderKickoffCard() {
  const card = $('kickoffCard');
  const toggleBtn = $('toggleKickoffBtn');
  if (!card || !appState) return;

  const visible = Boolean(appState.showKickoff);
  card.classList.toggle('hidden', !visible);
  if (toggleBtn) {
    toggleBtn.classList.toggle('btn-accent', visible);
    toggleBtn.classList.toggle('btn-outline', !visible);
    toggleBtn.textContent = visible ? 'Hide Prompts' : 'Prompts';
  }
  if (!visible) return;

  // Order Leader(s) first, then Members
  const agents = [...(appState.agents || [])].sort((a, b) => {
    if (a.role === 'leader' && b.role !== 'leader') return -1;
    if (b.role === 'leader' && a.role !== 'leader') return 1;
    return 0;
  });

  const presetLabels = {
    design_code: 'Design + Code Split',
    general: 'Leader + Member General',
    custom: 'Custom / Freeform',
  };
  const presetText = presetLabels[appState.workflowPreset] || 'Design + Code Split';

  card.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'kickoff-head';
  head.innerHTML = `
    <div>
      <div class="kickoff-title-row">
        <span class="dot dot-green"></span>
        <span>Project Kickoff — Copy &amp; Paste into Both AI Sessions</span>
      </div>
      <div class="kickoff-sub">Open a session in each AI and paste its prompt below so they connect to <strong>${escapeHtml(appState.name || 'this project')}</strong> (${escapeHtml(presetText)}).</div>
    </div>
    <button type="button" class="btn btn-xs btn-outline" id="hideKickoffBtn">Hide</button>
  `;
  card.appendChild(head);

  head.querySelector('#hideKickoffBtn').onclick = async () => {
    await api('POST', '/api/conversations/kickoff', { visible: false });
  };

  const body = document.createElement('div');
  body.className = 'kickoff-body';

  agents.forEach((a, idx) => {
    const promptText = buildAgentKickoffPrompt(a, appState);
    const isLeader = a.role === 'leader';
    const box = document.createElement('div');
    box.className = `kickoff-agent-box ${isLeader ? 'is-leader' : 'is-member'}`;

    const roleHint = isLeader ? 'LEADER' : 'MEMBER';
    box.innerHTML = `
      <div class="kickoff-agent-head">
        <div class="kickoff-agent-label">
          <span class="dot" style="background:${escapeHtml(a.color || '#38BDF8')}"></span>
          <span>${idx + 1}. Paste into ${escapeHtml(a.name)}</span>
          <span class="kickoff-agent-role">(${roleHint})</span>
        </div>
        <button type="button" class="btn btn-xs ${isLeader ? 'btn-amber-outline' : 'btn-accent'} copy-kickoff-btn">Copy Prompt</button>
      </div>
      <pre class="kickoff-pre"></pre>
    `;
    box.querySelector('.kickoff-pre').textContent = promptText;
    box.querySelector('.copy-kickoff-btn').onclick = async (e) => {
      await navigator.clipboard.writeText(promptText);
      const btn = e.currentTarget;
      const orig = btn.textContent;
      btn.textContent = 'Copied!';
      showToast(`Copied ${a.name} prompt — paste it into ${a.name}`);
      setTimeout(() => { btn.textContent = orig; }, 1600);
    };
    body.appendChild(box);
  });

  card.appendChild(body);
}

function renderMessages() {
  const list = $('messagesList');
  const wasAtBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  list.innerHTML = '';

  for (const m of appState.messages || []) {
    if (m.kind === 'alert') {
      const box = document.createElement('div');
      box.className = 'system-alert-card';
      box.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16">
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
          <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
        </svg>
        <span>${escapeHtml(m.text)}</span>
      `;
      list.appendChild(box);
      continue;
    }

    if (m.kind === 'system') {
      const note = document.createElement('div');
      note.className = 'system-note';
      note.innerHTML = `[${formatTime(m.timestamp)}] ${escapeHtml(m.text)}`;
      list.appendChild(note);
      continue;
    }

    const isUser = m.fromRole === 'user';
    const row = document.createElement('div');
    row.className = `msg-row ${isUser ? 'from-user' : 'from-agent'}`;

    const senderObj = (appState.agents || []).find((a) => a.name.toLowerCase() === String(m.from || '').toLowerCase());
    const avatarColor = isUser ? '#3b82f6' : (senderObj?.color || '#38bdf8');
    const initials = String(m.from || '?').slice(0, 1).toUpperCase();
    const roleClass = m.fromRole === 'leader' ? 'role-leader' : m.fromRole === 'member' ? 'role-member' : 'role-user';
    const roleText = (m.fromRole || 'user').toUpperCase();
    const toText = m.to && m.to !== 'all' ? `→ ${escapeHtml(m.to)}` : '';

    let extraHtml = '';
    if (m.kind === 'task' && m.meta?.title) {
      const allowCount = (m.meta.allowedFiles || []).length;
      const forbidCount = (m.meta.forbiddenFiles || []).length;
      extraHtml = `
        <div class="task-embed">
          <div class="task-embed-title">Task Assigned: ${escapeHtml(m.meta.title)}</div>
          <div class="task-embed-meta">Allowed: ${allowCount} • Forbidden: ${forbidCount} • Strict Guardrails Enforced</div>
        </div>
      `;
    }

    row.innerHTML = `
      ${!isUser ? `<div class="msg-avatar" style="background:${avatarColor}">${initials}</div>` : ''}
      <div class="msg-col">
        <div class="msg-head">
          <span class="msg-sender">${escapeHtml(isUser ? 'You' : m.from)}</span>
          ${!isUser ? `<span class="role-pill ${roleClass}">${roleText}</span>` : ''}
          ${toText ? `<span class="msg-to">${toText}</span>` : ''}
          <span class="msg-time">${formatTime(m.timestamp)}</span>
        </div>
        <div class="msg-bubble">${formatMessageText(m.text)}${extraHtml}</div>
      </div>
    `;
    list.appendChild(row);
  }

  // Typing indicator for any agent currently thinking
  const typingAgents = (appState.agents || []).filter((a) => /thinking|starting|receiving/i.test(a.activity || ''));
  const typingEl = $('typingIndicator');
  if (typingAgents.length > 0) {
    $('typingText').textContent = `${typingAgents.map((a) => a.name).join(', ')} ${typingAgents.length === 1 ? 'is' : 'are'} typing...`;
    typingEl.classList.remove('hidden');
  } else {
    typingEl.classList.add('hidden');
  }

  if (wasAtBottom) {
    list.scrollTop = list.scrollHeight;
  }
}

function renderRestrictionsPanel() {
  const agent = getSelectedAgent();
  if (!agent) {
    $('selectedAgentName').textContent = 'No agent selected';
    $('singleLockBadge').classList.add('hidden');
    $('unlockFileBtn').classList.add('hidden');
    $('allowedFilesList').innerHTML = `<span class="muted">Add an agent to configure restrictions</span>`;
    $('forbiddenFilesList').innerHTML = '';
    $('rulesList').innerHTML = '';
    return;
  }

  $('selectedAgentName').textContent = `${agent.name} (${agent.role === 'leader' ? 'Leader' : 'Member'})`;
  $('selectedAgentDot').style.background = agent.color || '#38BDF8';

  const isLocked = Boolean(agent.restrictions?.strictSingleFile && agent.restrictions?.lockedFile);
  $('singleLockBadge').classList.toggle('hidden', !isLocked);
  $('unlockFileBtn').classList.toggle('hidden', !isLocked);
  if (isLocked && document.activeElement !== $('lockFileInput')) {
    $('lockFileInput').value = agent.restrictions.lockedFile;
  }

  const allowedEl = $('allowedFilesList');
  allowedEl.innerHTML = '';
  const allowed = agent.restrictions?.allowedFiles || [];
  if (allowed.length === 0) {
    allowedEl.innerHTML = `<span class="muted">No file restriction set (all allowed)</span>`;
  } else {
    for (const file of allowed) {
      const pill = document.createElement('div');
      pill.className = 'file-pill file-pill-allowed';
      pill.innerHTML = `<span>✓ ${escapeHtml(file)}</span><button class="pill-remove" title="Remove">×</button>`;
      pill.querySelector('button').onclick = () => removeRestrictionItem(agent, 'allowedFiles', file);
      allowedEl.appendChild(pill);
    }
  }

  const forbiddenEl = $('forbiddenFilesList');
  forbiddenEl.innerHTML = '';
  const forbidden = agent.restrictions?.forbiddenFiles || [];
  if (forbidden.length === 0) {
    forbiddenEl.innerHTML = `<span class="muted">No forbidden files</span>`;
  } else {
    for (const file of forbidden) {
      const pill = document.createElement('div');
      pill.className = 'file-pill file-pill-forbidden';
      pill.innerHTML = `<span>🔒 ${escapeHtml(file)}</span><button class="pill-remove" title="Remove">×</button>`;
      pill.querySelector('button').onclick = () => removeRestrictionItem(agent, 'forbiddenFiles', file);
      forbiddenEl.appendChild(pill);
    }
  }

  const rulesEl = $('rulesList');
  rulesEl.innerHTML = '';
  const rules = agent.restrictions?.rules || [];
  if (rules.length === 0) {
    rulesEl.innerHTML = `<li class="muted">No rules added</li>`;
  } else {
    for (const rule of rules) {
      const li = document.createElement('li');
      li.innerHTML = `<span>• ${escapeHtml(rule)}</span><button class="pill-remove" title="Remove">×</button>`;
      li.querySelector('button').onclick = () => removeRestrictionItem(agent, 'rules', rule);
      rulesEl.appendChild(li);
    }
  }

  const audit = agent.audit || { violations: [], allowedModified: [] };
  const vCount = (audit.violations || []).length;
  const auditCard = $('fileAuditCard');
  auditCard.className = `audit-card ${vCount > 0 ? 'audit-violation' : 'audit-clean'}`;
  $('auditCardIcon').textContent = vCount > 0 ? '⚠' : '✓';
  $('auditCardText').textContent = `${vCount} Violation${vCount === 1 ? '' : 's'}`;
  $('auditCardSub').textContent = vCount > 0
    ? audit.violations.map((v) => v.file).slice(0, 2).join(', ')
    : `${(audit.allowedModified || []).length} modified`;
}

function renderComposerTargets() {
  const sel = $('composerTarget');
  const prev = sel.value;
  sel.innerHTML = `<option value="all">All / ${(appState.agents || []).map((a) => a.name).join(' / ')}</option>`;
  for (const a of appState.agents || []) {
    const opt = document.createElement('option');
    opt.value = a.name;
    opt.textContent = `${a.name} (${a.role === 'leader' ? 'Leader' : 'Member'})`;
    sel.appendChild(opt);
  }
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}

function renderMeshView() {
  const grid = $('meshGrid');
  grid.innerHTML = '';
  for (const agent of appState.agents || []) {
    const card = document.createElement('div');
    card.className = 'mesh-card';
    card.innerHTML = `
      <div class="agent-card-top">
        <span class="dot" style="background:${agent.color || '#38BDF8'}"></span>
        <span class="agent-name">${escapeHtml(agent.name)}</span>
        <span class="role-pill ${agent.role === 'leader' ? 'role-leader' : 'role-member'}">${agent.role.toUpperCase()}</span>
      </div>
      <div class="muted">Status: <strong>${escapeHtml(agent.status)}</strong> — ${escapeHtml(agent.activity)}</div>
      <div class="muted">Active Task: ${agent.activeTask ? escapeHtml(agent.activeTask.title) : 'None'}</div>
      <div class="mesh-card-actions">
        ${agent.role !== 'leader' ? `<button class="btn btn-xs" data-act="leader">Make Leader</button>` : ''}
        <button class="btn btn-xs" data-act="connect">Connect Config</button>
        <button class="btn btn-xs btn-amber-outline" data-act="nudge">Nudge</button>
        <button class="btn btn-xs" data-act="remove">Remove</button>
      </div>
    `;
    card.querySelectorAll('button').forEach((btn) => {
      btn.onclick = async () => {
        const act = btn.dataset.act;
        if (act === 'leader') await api('POST', '/api/swap-leader', { agent: agent.id });
        if (act === 'connect') openConnectModal(agent.name);
        if (act === 'nudge') {
          await api('POST', '/api/nudge', { target: agent.id });
          showToast(`Nudged ${agent.name}`);
        }
        if (act === 'remove') await api('DELETE', `/api/agents/${encodeURIComponent(agent.id)}`);
      };
    });
    grid.appendChild(card);
  }
}

function renderAuditLogView() {
  const list = $('auditLogList');
  list.innerHTML = '';
  const logs = appState.auditLog || [];
  if (logs.length === 0) {
    list.innerHTML = `<div class="system-note">No alerts or restriction violations logged yet.</div>`;
    return;
  }
  for (const item of logs) {
    const div = document.createElement('div');
    div.className = `audit-log-item type-${item.type}`;
    div.innerHTML = `
      <div>
        <strong>${escapeHtml(item.agentName)}</strong> — ${escapeHtml(item.summary)}
      </div>
      <span class="msg-time">${formatTime(item.timestamp)}</span>
    `;
    list.appendChild(div);
  }
}

async function removeRestrictionItem(agent, field, value) {
  const updated = (agent.restrictions[field] || []).filter((x) => x !== value);
  await api('POST', '/api/restrictions', { agent: agent.id, [field]: updated });
}

async function openConnectModal(agentName = null) {
  const sel = $('connectAgentSelect');
  sel.innerHTML = '';
  for (const a of appState.agents || []) {
    const opt = document.createElement('option');
    opt.value = a.name;
    opt.textContent = `${a.name} (${a.role.toUpperCase()})`;
    sel.appendChild(opt);
  }
  if (agentName) sel.value = agentName;
  setConnectTab('quick');
  await loadConnectConfigFor(sel.value);
  $('modalConnect').classList.remove('hidden');
}

function setConnectTab(tab) {
  const isQuick = tab !== 'advanced';
  document.querySelectorAll('.connect-tab').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.connectTab === 'quick') === isQuick);
  });
  $('connectPanelQuick')?.classList.toggle('hidden', !isQuick);
  $('connectPanelAdvanced')?.classList.toggle('hidden', isQuick);
}

async function loadConnectConfigFor(agentName) {
  const cfg = await api('GET', `/api/connect-config?agent=${encodeURIComponent(agentName)}`);
  if (cfg.cliScript) cachedCliPath = cfg.cliScript;
  const cli = `node "${cachedCliPath}"`;
  const simplePrompt = [
    `Join our AgentBridge chat at ${cfg.serverUrl} as "${agentName}".`,
    `1. Listen: ${cli} wait --as "${agentName}" --timeout 180`,
    `2. Reply:  ${cli} send --as "${agentName}" --to all "<your reply>"`,
    `3. Keep running wait after replying to stay in this conversation.`,
  ].join('\n');
  $('connectSimplePrompt').textContent = simplePrompt;
  $('connectMcpJson').textContent = cfg.mcpJson;
  $('connectClaudeCmd').textContent = cfg.claudeCliAdd;
  $('connectCliCmd').textContent = `${cfg.cliSend}\n${cfg.cliRead}`;
}

function openSettingsModal() {
  $('settingsWorkspace').value = appState.workspace || '';
  $('settingsTimeout').value = appState.settings?.replyTimeoutSec || 120;
  $('settingsMaxTurns').value = appState.settings?.maxChainTurns || 4;
  $('settingsAutoWake').checked = Boolean(appState.settings?.autoWake);
  $('settingsSound').checked = Boolean(appState.settings?.soundAlerts);
  $('settingsNotif').checked = Boolean(appState.settings?.browserNotifications);
  $('modalSettings').classList.remove('hidden');
}

function openAssignTaskModal() {
  const sel = $('taskTargetSelect');
  sel.innerHTML = '';
  for (const a of appState.agents || []) {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = `${a.name} (${a.role.toUpperCase()})`;
    if (a.id === selectedAgentId) opt.selected = true;
    sel.appendChild(opt);
  }
  const target = getSelectedAgent();
  $('taskAllowedInput').value = (target?.restrictions?.allowedFiles || []).join('\n');
  $('taskForbiddenInput').value = (target?.restrictions?.forbiddenFiles || []).join('\n');
  $('taskRulesInput').value = (target?.restrictions?.rules || []).join('\n');
  $('modalAssignTask').classList.remove('hidden');
}

// Event bindings
document.querySelectorAll('.theme-btn').forEach((btn) => {
  btn.onclick = () => {
    applyTheme(btn.dataset.themeChoice);
    showToast(`Theme: ${btn.dataset.themeChoice === 'nexus' ? 'NEXUS Glass' : 'MonoVault Noir'}`);
  };
});

document.querySelectorAll('.subnav-tab').forEach((btn) => {
  btn.onclick = () => {
    activeTab = btn.dataset.tab;
    document.querySelectorAll('.subnav-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === activeTab));
    $('view-workspace').classList.toggle('hidden', activeTab !== 'workspace');
    $('view-mesh').classList.toggle('hidden', activeTab !== 'mesh');
    $('view-audit').classList.toggle('hidden', activeTab !== 'audit');
  };
});

document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.onclick = () => $(btn.dataset.close).classList.add('hidden');
});

document.querySelectorAll('[data-copy-target]').forEach((btn) => {
  btn.onclick = async () => {
    const text = $(btn.dataset.copyTarget).textContent;
    await navigator.clipboard.writeText(text);
    showToast('Copied to clipboard');
  };
});

document.querySelectorAll('[data-add-list]').forEach((btn) => {
  btn.onclick = async () => {
    const agent = getSelectedAgent();
    if (!agent) return;
    const field = btn.dataset.addList;
    const labels = { allowedFiles: 'Allowed file path (e.g. src/app.js)', forbiddenFiles: 'Forbidden file path (e.g. .env)', rules: 'Rule text' };
    const val = prompt(`Add to ${agent.name} — ${labels[field]}:`);
    if (!val || !val.trim()) return;
    const next = [...(agent.restrictions[field] || []), val.trim()];
    await api('POST', '/api/restrictions', { agent: agent.id, [field]: next });
  };
});

let newConvSessionMode = 'fresh';
let newConvWorkflowPreset = 'design_code';

document.querySelectorAll('#newConvModeGrid .choice-card').forEach((card) => {
  card.onclick = () => {
    newConvSessionMode = card.dataset.sessionMode || 'fresh';
    document.querySelectorAll('#newConvModeGrid .choice-card').forEach((c) => {
      c.classList.toggle('selected', c === card);
    });
  };
});

document.querySelectorAll('#newConvPresetRow .preset-pill').forEach((pill) => {
  pill.onclick = () => {
    newConvWorkflowPreset = pill.dataset.workflowPreset || 'design_code';
    document.querySelectorAll('#newConvPresetRow .preset-pill').forEach((p) => {
      p.classList.toggle('active', p === pill);
    });
  };
});

document.querySelectorAll('.connect-tab').forEach((btn) => {
  btn.onclick = () => setConnectTab(btn.dataset.connectTab);
});

const toggleKickoffBtn = $('toggleKickoffBtn');
if (toggleKickoffBtn) {
  toggleKickoffBtn.onclick = async () => {
    const next = !Boolean(appState?.showKickoff);
    await api('POST', '/api/conversations/kickoff', { visible: next });
  };
}

$('newConvBtn').onclick = () => {
  $('newConvWorkspace').value = appState?.workspace || '';
  $('newConvGoal').value = '';
  newConvSessionMode = 'fresh';
  newConvWorkflowPreset = 'design_code';
  document.querySelectorAll('#newConvModeGrid .choice-card').forEach((c) => {
    c.classList.toggle('selected', c.dataset.sessionMode === 'fresh');
  });
  document.querySelectorAll('#newConvPresetRow .preset-pill').forEach((p) => {
    p.classList.toggle('active', p.dataset.workflowPreset === 'design_code');
  });
  $('modalNewConv').classList.remove('hidden');
  setTimeout(() => $('newConvName').focus(), 30);
};
$('newConvForm').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('newConvName').value.trim();
  const workspace = $('newConvWorkspace').value.trim();
  const goal = $('newConvGoal').value.trim();
  if (!name) return;
  selectedAgentId = null;
  await api('POST', '/api/conversations', {
    name,
    workspace,
    goal,
    sessionMode: newConvSessionMode,
    workflowPreset: newConvWorkflowPreset,
  });
  $('newConvName').value = '';
  $('newConvGoal').value = '';
  $('modalNewConv').classList.add('hidden');
  showToast(
    newConvSessionMode === 'fresh'
      ? `Started "${name}" — copy & paste the setup prompts into both AIs`
      : `Started "${name}" (using current sessions)`
  );
};

$('addAgentBtn').onclick = () => $('modalAddAgent').classList.remove('hidden');
$('meshAddAgentBtn').onclick = () => $('modalAddAgent').classList.remove('hidden');
$('copyConfigBtn').onclick = () => openConnectModal(getSelectedAgent()?.name);
$('settingsBtn').onclick = openSettingsModal;
$('workspacePill').onclick = openSettingsModal;
$('assignTaskBtn').onclick = openAssignTaskModal;
$('connectAgentSelect').onchange = (e) => loadConnectConfigFor(e.target.value);

$('swapLeaderBtn').onclick = async () => {
  await api('POST', '/api/swap-leader', {});
  showToast('Swapped Leader role');
};

$('pauseAllBtn').onclick = async () => {
  await api('POST', '/api/pause', {});
};

$('autoWakeBtn').onclick = async () => {
  const next = !Boolean(appState?.settings?.autoWake);
  await api('POST', '/api/settings', { autoWake: next });
  showToast(`Auto-Wake ${next ? 'enabled' : 'disabled'}`);
};

$('bannerNudgeBtn').onclick = async () => {
  const target = $('noReplyBanner').dataset.target;
  if (!target) return;
  await api('POST', '/api/nudge', { target });
  showToast('Nudge sent');
};

$('bannerReportBtn').onclick = async () => {
  const target = $('noReplyBanner').dataset.target;
  if (!target) return;
  await api('POST', '/api/report-unresponsive', { reporter: 'User', target, reason: 'Manual no-reply report from alert bar' });
  showToast('No-reply report logged');
};

$('bannerDismissBtn').onclick = async () => {
  const target = $('noReplyBanner').dataset.target;
  await api('POST', '/api/dismiss-alert', { target: target || null });
  $('noReplyBanner').classList.add('hidden');
  showToast('Alert dismissed');
};

$('reportSilentBtn').onclick = async () => {
  const agent = getSelectedAgent();
  if (!agent) return;
  await api('POST', '/api/report-unresponsive', { reporter: 'User', target: agent.id, reason: 'Flagged unresponsive from panel' });
  showToast(`Reported ${agent.name} as unresponsive`);
};

$('fileAuditCard').onclick = async () => {
  const agent = getSelectedAgent();
  if (!agent) return;
  const res = await api('POST', '/api/audit', { agent: agent.id });
  showToast(`File Audit: ${res.audit.violations.length} violation(s)`);
};

$('lockSelectedBtn').onclick = async () => {
  const agent = getSelectedAgent();
  const filePath = $('lockFileInput').value.trim();
  const noteEl = $('lockTaskInput');
  if (!agent || !filePath) return showToast('Enter a file path first');
  await api('POST', '/api/lock-file', {
    from: 'User',
    target: agent.id,
    filePath,
    instructions: noteEl ? noteEl.value.trim() : '',
  });
  if (noteEl) noteEl.value = '';
  showToast(`Locked ${agent.name} to single file`);
};

$('lockAllBtn').onclick = async () => {
  const filePath = $('lockFileInput').value.trim();
  const noteEl = $('lockTaskInput');
  if (!filePath) return showToast('Enter a file path first');
  await api('POST', '/api/lock-file', {
    from: 'User',
    target: 'all',
    filePath,
    instructions: noteEl ? noteEl.value.trim() : '',
  });
  if (noteEl) noteEl.value = '';
  showToast('Locked ALL agents to single file');
};

$('unlockFileBtn').onclick = async () => {
  const agent = getSelectedAgent();
  if (!agent) return;
  await api('POST', '/api/lock-file', { from: 'User', target: agent.id, unlock: true });
  $('lockFileInput').value = '';
  showToast(`Unlocked ${agent.name}`);
};

$('composerForm').onsubmit = async (e) => {
  e.preventDefault();
  const input = $('composerInput');
  const text = input.value.trim();
  if (!text) return;
  const to = $('composerTarget').value;
  const expectReply = $('composerExpectReply').checked && to !== 'all';
  input.value = '';
  await api('POST', '/api/messages', {
    from: 'User',
    fromRole: 'user',
    to,
    text,
    expectReplyFrom: expectReply ? to : null,
  });
};

$('addAgentForm').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('newAgentName').value.trim();
  const role = $('newAgentRole').value;
  const color = $('newAgentColor').value;
  if (!name) return;
  const res = await api('POST', '/api/agents', { name, role, color });
  $('newAgentName').value = '';
  $('modalAddAgent').classList.add('hidden');
  selectedAgentId = res.agent.id;
  showToast(`${res.agent.name} added`);
  openConnectModal(res.agent.name);
};

$('assignTaskForm').onsubmit = async (e) => {
  e.preventDefault();
  const leader = (appState.agents || []).find((a) => a.role === 'leader');
  const splitLines = (v) => v.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  await api('POST', '/api/tasks', {
    from: leader ? leader.name : 'Leader',
    to: $('taskTargetSelect').value,
    title: $('taskTitleInput').value.trim(),
    instructions: $('taskInstructionsInput').value.trim(),
    allowedFiles: splitLines($('taskAllowedInput').value),
    forbiddenFiles: splitLines($('taskForbiddenInput').value),
    rules: splitLines($('taskRulesInput').value),
  });
  $('taskTitleInput').value = '';
  $('taskInstructionsInput').value = '';
  $('modalAssignTask').classList.add('hidden');
  showToast('Scoped task assigned');
};

$('settingsForm').onsubmit = async (e) => {
  e.preventDefault();
  await api('POST', '/api/settings', {
    workspace: $('settingsWorkspace').value.trim(),
    replyTimeoutSec: Number($('settingsTimeout').value),
    maxChainTurns: Number($('settingsMaxTurns').value),
    autoWake: $('settingsAutoWake').checked,
    soundAlerts: $('settingsSound').checked,
    browserNotifications: $('settingsNotif').checked,
  });
  $('modalSettings').classList.add('hidden');
  showToast('Settings saved');
};

// Live SSE stream + 1s timer tick for live duration display
function connectStream() {
  const es = new EventSource('/api/events');
  const applyState = (state) => {
    const alertLogs = (state.auditLog || []).filter((x) => x.type === 'no_reply').length;
    if (appState && alertLogs > lastAlertCount) {
      playAlertTone();
      const latest = state.auditLog[0];
      if (latest) fireDesktopNotification('AgentBridge — No-Reply Alert', latest.summary);
    }
    lastAlertCount = alertLogs;
    appState = state;
    renderAll();
  };

  es.addEventListener('state_update', (e) => applyState(JSON.parse(e.data)));
  es.addEventListener('message', (e) => {
    const data = JSON.parse(e.data);
    if (data.state) applyState(data.state);
  });
  es.addEventListener('alert', (e) => {
    const data = JSON.parse(e.data);
    applyState(data.state || data);
  });
  es.onerror = () => {
    $('connectionStatus').innerHTML = `<span class="dot dot-red"></span> Reconnecting...`;
  };
  es.onopen = () => {
    $('connectionStatus').innerHTML = `<span class="dot dot-ok"></span> Live`;
    api('GET', '/api/connect-config?agent=Antigravity')
      .then((cfg) => {
        if (cfg.cliScript) {
          cachedCliPath = cfg.cliScript;
          if (appState?.showKickoff) renderKickoffCard();
        }
      })
      .catch(() => {});
  };
}

setInterval(() => {
  if (appState && (appState.pendingReplies || []).length > 0) {
    renderNoReplyBanner();
    renderAgentsSidebar();
  }
}, 1000);

connectStream();
