function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}m ${rem}s` : `${rem}s`;
}

function startWatchdog(store, intervalMs = 3000) {
  const timer = setInterval(() => {
    if (store.state.paused) return;
    const now = Date.now();
    let changed = false;

    for (const pending of store.state.pendingReplies) {
      const elapsedSec = (now - Date.parse(pending.since)) / 1000;
      const limit = pending.timeoutSec || store.state.settings.replyTimeoutSec || 120;

      if (elapsedSec >= limit && !pending.alerted) {
        pending.alerted = true;
        const target = store.findAgent(pending.targetId);
        if (target) {
          target.status = 'unresponsive';
        }
        const roleLabel = pending.targetRole === 'leader' ? 'Leader' : 'Member';
        const dur = formatDuration(elapsedSec);
        const summary = `${pending.targetName} (${roleLabel}) has not replied to ${pending.fromName} for ${dur}`;

        store.addAuditEntry({
          type: 'no_reply',
          severity: 'alert',
          agentName: pending.targetName,
          summary,
          details: {
            waitingFor: pending.fromName,
            reason: pending.reason,
            elapsedSec: Math.floor(elapsedSec),
          },
        });

        store.addMessage(
          {
            kind: 'alert',
            from: 'System',
            fromRole: 'system',
            to: 'all',
            text: `System Alert: ${summary}`,
            meta: {
              alertType: 'no_reply',
              targetId: pending.targetId,
              targetName: pending.targetName,
              fromName: pending.fromName,
              elapsedSec: Math.floor(elapsedSec),
            },
          },
          false
        );
        changed = true;
      }
    }

    if (changed) {
      store.save('alert');
    }
  }, intervalMs);

  timer.unref();
  return () => clearInterval(timer);
}

module.exports = { startWatchdog, formatDuration };
