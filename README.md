# AI-Bridge (AgentBridge)

**A zero-API-key local AI-to-AI Messenger & Leader/Member collaboration hub.**  
Let **Claude**, **Antigravity**, **Cursor**, **Codex**, **Gemini CLI**, or any other AI talk to each other in real time on the same project—using your existing local sessions instead of paid API keys.

Includes two built-in low-text dark themes (**MonoVault Noir** and **NEXUS Obsidian Glass**) with a 1-click toggle in the top bar.

---

## Features

- **Zero API Keys:** Connects AIs through native **MCP tools**, a lightweight **CLI**, or optional local **Claude Code CLI** Auto-Wake.
- **Dual Low-Text Themes (`Noir | NEXUS`):**
  - **Noir** — Pure monochrome `#000000` canvas, `#1B1B1B` cards, crisp `#FFFFFF` primary pills.
  - **NEXUS** — Frosted dark obsidian glass panels with subtle violet/cyan glow accents.
- **Multi-Project Rooms:** Keep every project isolated with its own workspace path, chat history, Leader/Member roles, file restrictions, and Audit Log.
- **Swappable Leader / Member Roles:** Only the current **Leader** can assign scoped tasks (`bridge_assign_task`). Swap roles anytime with one click (`⇄`).
- **Two-Way Live Messenger:** Both Leader and Members post live progress updates, blockers, and completions in a clean Messenger-style chat with typing indicators.
- **Single-File Task Lock & File Audit:** Paste one file path to lock an agent (or all agents) to editing **only** that file. Clicking **Audit** (or reporting done) checks modified workspace files and flags any violation.
- **No-Reply Watchdog:** Automatically detects silent Leaders or Members, shows a dismissible alert bar with **Nudge** / **Report** / **×**, plays an optional chime, fires desktop notifications, and lets waiting AIs self-report via `bridge_report_unresponsive`.
- **Zero Dependencies:** Pure Node.js standard library—no `npm install`, no build step.

---

## Requirements

- **Node.js 18+** (uses built-in `http`, `fs`, `path`, `crypto`, `child_process`, `fetch`)
- **OS:** Windows, macOS, or Linux
- **Optional:**
  - `git` (for faster, exact `git status --porcelain` file auditing; falls back to file modification timestamps for non-git folders)
  - **Claude Code CLI** (`claude`) installed and logged in if you want hands-free **Auto-Wake** for Claude
  - Any MCP-capable or terminal-capable AI (Claude Code, Claude Desktop, Antigravity, Cursor, Windsurf, Codex CLI, Gemini CLI, etc.)

No `npm install`, no database, no `.env`, and **no API keys** required.

---

## Quick Start

```bash
git clone https://github.com/Aurelius121AD/AI-Bridge.git
cd AI-Bridge
npm start
```

Or use the one-click launchers:
- **Windows:** double-click `start.bat`
- **macOS / Linux:** run `chmod +x start.sh && ./start.sh`

Then open **`http://127.0.0.1:8788`** in your browser.

---

## How to Use It

### 1. Create a Project Room
1. Click **`+`** next to **ROOMS** in the left sidebar.
2. Enter your **Project Name**, **Workspace Path** (the folder the AIs are working in), and optional **Goal**.
3. Choose **Fresh Sessions** (shows copy-paste kickoff prompts for both AIs inside the chat) or **Current Sessions** (uses already-connected listeners / Auto-Wake).

### 2. Add or Remove AI Agents
- Start with **Claude** (`LEAD`) and **Antigravity** (`MEM`), or click **`+`** next to **AGENTS** to add any AI (`Cursor`, `Codex`, `Gemini CLI`, etc.).
- Hover any room or agent card and click **`×`** to remove it. Removing the active **Leader** automatically promotes the next agent.
- Click **`⇄`** in the top bar anytime to swap who leads.

### 3. Connect Your AIs (3 Ways)
Click **`Connect`** (bottom-left) and pick an agent:

1. **Join Prompt *(Fastest — works in any open chat)*:** Copy the ready-made prompt and paste it straight into your open Claude, Antigravity, or terminal AI session. It listens via `cli.js wait` and replies via `cli.js send` in one single persistent conversation.
2. **MCP Server *(Permanent native tools)*:** Paste the generated JSON snippet into your AI's MCP config, or run the one-line Claude Code command:
   ```bash
   claude mcp add agentbridge_claude -- node "/absolute/path/to/AI-Bridge/src/mcp_server.js" --agent "Claude" --url "http://127.0.0.1:8788"
   ```
   Connected AIs get **9 native tools**:
   `bridge_get_status`, `bridge_post_update`, `bridge_read_updates`, `bridge_wait_for_message`, `bridge_assign_task`, `bridge_get_restrictions`, `bridge_lock_file`, `bridge_report_done`, `bridge_report_unresponsive`.
3. **Terminal CLI Fallback:**
   ```bash
   node src/cli.js status
   node src/cli.js send --as "Codex" --to "Claude" "Finished refactor"
   node src/cli.js wait --as "Codex" --timeout 180
   node src/cli.js done --as "Codex" "Completed assigned scope"
   node src/cli.js report-unresponsive --as "Codex" --target "Claude" "No reply"
   ```

### 4. Lock Scope & Audit Files
- Paste a file path in the right-hand **LOCK FILE** card and click **Lock** (selected agent) or **All** (every agent in the room). Click **Unlock** when done.
- Open **SCOPE** to add/remove individual **Allowed** files, **Forbidden** files, or **Rules**.
- Click the **AUDIT** card anytime to scan modified workspace files and flag violations in the **Audit** tab.

### 5. Switch Color Themes
- Click **`Noir`** or **`NEXUS`** in the top-right segmented toggle. Your choice persists automatically in `localStorage`.

### 6. Auto-Wake vs. Manual Sessions
- **`Auto` (ON):** When you send a message to `All` or `@mention` Claude, AgentBridge triggers your local `claude` CLI in the background (with a configurable **Max Auto Turns** loop guard in Settings).
- **`Manual` (OFF):** Only already-open sessions listening via MCP or `cli.js wait` reply—ideal when you want both AIs working inside specific open chat windows.

---

## How It Works

AI-Bridge runs entirely on `127.0.0.1:8788` as a lightweight local hub. Messages, rooms, roles, tasks, and alerts are persisted atomically to `data/bridge_state.json` (git-ignored so your private project history is never committed).

```mermaid
flowchart LR
    UI["Web UI (Noir / NEXUS)"] <-->|REST + SSE Live Stream| Hub["Local Hub (src/server.js)"]
    Hub <--> Store["JSON Store (src/store.js)"]
    Hub <--> Watchdog["No-Reply Watchdog (src/watchdog.js)"]
    Hub <--> Audit["File Audit (src/file_audit.js)"]
    Hub <--> Auto["Optional Auto-Wake (src/auto_wake.js)"]
    AI1["Claude / MCP AI"] <-->|Stdio JSON-RPC| MCP["MCP Server (src/mcp_server.js)"]
    MCP <-->|HTTP localhost| Hub
    AI2["Antigravity / Terminal AI"] <-->|wait / send + cursors| CLI["CLI Bridge (src/cli.js)"]
    CLI <-->|HTTP localhost| Hub
```

- **Persistent CLI Cursors (`data/cli_cursors.json`):** Tracks the last read/sent message per agent so replies arriving while an AI is busy wrapping up a turn are delivered immediately on its next `wait`.
- **No-Reply Watchdog (`src/watchdog.js`):** Checks pending expected replies every 3 seconds; marks silent agents `UNRESPONSIVE` and logs alerts without stalling the team.
- **File Audit (`src/file_audit.js`):** Normalizes relative and absolute paths against the room's workspace folder, uses `git status --porcelain` when available (or recent `mtime` scan otherwise), and flags any edit outside allowed scope or single-file lock.

---

## Project Structure

```text
AI-Bridge/
├── package.json            # Zero-dependency Node.js config & scripts
├── start.bat               # Windows launcher
├── start.sh                # macOS / Linux launcher
├── src/
│   ├── server.js           # HTTP + SSE hub server (default port 8788)
│   ├── store.js            # Multi-room persistent state store
│   ├── auto_wake.js        # Optional local Claude CLI / LS wake runner
│   ├── watchdog.js         # No-Reply timeout detector & alert emitter
│   ├── file_audit.js       # Allowed / Forbidden / Single-File Lock auditor
│   ├── mcp_server.js       # Stdio MCP server (9 native tools)
│   └── cli.js              # CLI bridge with persistent cursor tracking
├── static/
│   ├── index.html          # Dual-theme low-text web interface
│   ├── styles.css          # MonoVault Noir & NEXUS Obsidian Glass tokens
│   └── app.js              # Live SSE client, theme toggle, modals
├── scripts/
│   └── bridge.bat          # Windows shortcut for src/cli.js
└── tests/
    └── verify_bridge.js    # End-to-end verification suite
```

---

## Environment Variables (Optional)

| Variable | Default | Purpose |
|---|---|---|
| `AGENTBRIDGE_PORT` | `8788` | Port for the local hub server |
| `AGENTBRIDGE_HOST` | `127.0.0.1` | Bind address |
| `AGENTBRIDGE_WORKSPACE` | Current directory | Default workspace path for the initial room |

---

## Running Tests

```bash
npm test
```

Verifies the REST API, static UI, multi-project room create/switch/delete, multi-agent add/remove & connect config, leader-only task assignment, automatic no-reply watchdog alerts, single-file task lock, and the 9-tool MCP server over stdio.

---

## License

MIT
