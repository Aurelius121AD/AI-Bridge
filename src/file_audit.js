const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function normalizeRel(p, workspaceDir = null) {
  let raw = String(p || '').trim();
  if (!raw) return '';
  if (workspaceDir) {
    const wsNorm = path.resolve(workspaceDir).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const rawNorm = raw.replace(/\\/g, '/');
    if (rawNorm.toLowerCase().startsWith(wsNorm + '/')) {
      raw = rawNorm.slice(wsNorm.length + 1);
    } else if (path.isAbsolute(raw)) {
      const rel = path.relative(workspaceDir, raw);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        raw = rel;
      }
    }
  }
  return raw
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .trim();
}

function matchesPattern(filePath, pattern) {
  const f = normalizeRel(filePath).toLowerCase();
  const p = normalizeRel(pattern).toLowerCase();
  if (!p) return false;
  if (f === p) return true;
  if (p.endsWith('/*')) {
    const prefix = p.slice(0, -1);
    return f.startsWith(prefix);
  }
  if (p.endsWith('/')) {
    return f.startsWith(p);
  }
  if (p.includes('*')) {
    const escaped = p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${escaped}$`).test(f);
  }
  // Basename match fallback if pattern has no slash
  if (!p.includes('/') && path.posix.basename(f) === p) {
    return true;
  }
  return false;
}

function getModifiedFiles(workspaceDir, sinceIso = null) {
  if (!workspaceDir || !fs.existsSync(workspaceDir)) {
    return { files: [], mode: 'missing_workspace' };
  }

  // Try git status first for exact working-tree modifications
  try {
    const out = execFileSync('git', ['status', '--porcelain'], {
      cwd: workspaceDir,
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const files = out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const rawPath = line.slice(2).trim();
        const arrowIdx = rawPath.indexOf(' -> ');
        return normalizeRel(arrowIdx >= 0 ? rawPath.slice(arrowIdx + 4) : rawPath);
      });
    return { files, mode: 'git' };
  } catch (_) {
    // Non-git folder fallback: scan recently modified files since task start (up to 400 files)
    const cutoffMs = sinceIso ? Date.parse(sinceIso) : Date.now() - 10 * 60 * 1000;
    const found = [];
    const skip = new Set(['node_modules', '.git', '.venv', 'dist', 'build', 'graphify-out']);

    function walk(dir, depth = 0) {
      if (depth > 5 || found.length > 200) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (_) {
        return;
      }
      for (const entry of entries) {
        if (skip.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, depth + 1);
        } else if (entry.isFile()) {
          try {
            const st = fs.statSync(full);
            if (st.mtimeMs >= cutoffMs) {
              found.push(normalizeRel(path.relative(workspaceDir, full)));
            }
          } catch (_) {}
        }
      }
    }
    walk(workspaceDir, 0);
    return { files: found, mode: 'mtime' };
  }
}

function runFileAudit(workspaceDir, agent) {
  const sinceIso = agent?.activeTask?.createdAt || null;
  const { files, mode } = getModifiedFiles(workspaceDir, sinceIso);
  const strictSingleFile = Boolean(agent?.restrictions?.strictSingleFile);
  const lockedFile = agent?.restrictions?.lockedFile
    ? normalizeRel(agent.restrictions.lockedFile, workspaceDir)
    : null;
  const allowedPatterns = (agent?.restrictions?.allowedFiles || []).map((p) => normalizeRel(p, workspaceDir));
  const forbiddenPatterns = (agent?.restrictions?.forbiddenFiles || []).map((p) => normalizeRel(p, workspaceDir));

  const violations = [];
  const allowedModified = [];

  for (const file of files) {
    if (strictSingleFile && lockedFile) {
      if (matchesPattern(file, lockedFile)) {
        allowedModified.push(file);
      } else {
        violations.push({
          file,
          reason: `SINGLE-FILE LOCK VIOLATION — only "${lockedFile}" may be edited`,
        });
      }
      continue;
    }

    const hitForbidden = forbiddenPatterns.find((p) => matchesPattern(file, p));
    if (hitForbidden) {
      violations.push({ file, reason: `Matches forbidden rule: ${hitForbidden}` });
      continue;
    }
    if (allowedPatterns.length > 0) {
      const hitAllowed = allowedPatterns.some((p) => matchesPattern(file, p));
      if (!hitAllowed) {
        violations.push({ file, reason: 'Outside allowed files scope' });
        continue;
      }
    }
    allowedModified.push(file);
  }

  return {
    mode,
    strictSingleFile,
    lockedFile,
    checkedAt: new Date().toISOString(),
    totalModified: files.length,
    violations,
    allowedModified,
  };
}

module.exports = { runFileAudit, matchesPattern, normalizeRel };
