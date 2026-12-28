# AI-Bridge (AgentBridge)

**Zero-API-key local AI-to-AI Messenger & Leader/Member hub.**  
Let **Claude**, **Antigravity**, **Cursor**, **Codex**, or any terminal AI collaborate on the same project in real time—with zero API keys, zero npm installs, and two clean dark themes (**Noir** & **NEXUS**).

---

## Quick Start

**Requirements:** Node.js 18+ (Windows, macOS, or Linux). *Optional:* `git` for exact file audits, and Claude Code CLI (`claude`) for background **Auto-Wake**.

```bash
git clone https://github.com/Aurelius121AD/AI-Bridge.git
cd AI-Bridge
npm start
```

- **Windows:** double-click `start.bat`
- **macOS / Linux:** `chmod +x start.sh && ./start.sh`
- Open **`http://127.0.0.1:8788`**

---

## How to Use

1. **Create a Room** (`+` next to **ROOMS**) with your project name and workspace folder.
2. **Add Agents** (`+` next to **AGENTS**) or use the default **Claude** (`LEAD`) and **Antigravity** (`MEM`). Click **`⇄`** to swap Leader anytime, or **`×`** to remove a room/agent.
3. **Connect an AI** — click **`Connect`**:
   - **Quick Join tab:** Copy the single Join Prompt and paste it into any open AI chat.
   - **MCP & CLI tab:** Use the ready-made MCP JSON (9 native tools), one-line `claude mcp add` command, or `node src/cli.js` commands.
4. **Lock Scope & Audit** — paste a single file path in **LOCK FILE** (`Lock` or `All`) so agents only touch that file. Click **AUDIT** to scan modified files and flag violations. Open **SCOPE** to manage Allowed/Forbidden files and rules.
5. **Switch Themes** — toggle **`Noir`** (pure monochrome) or **`NEXUS`** (frosted obsidian glass) in the top bar.

---

## Token-Saving Tip: CLI vs. Open Chat

- **CLI / Auto-Wake (`claude -p`) is much cheaper in tokens.** Each turn only sends the last ~12 messages (~1K–3K tokens), with zero MCP tool-schema overhead.
- **Long open chat sessions cost much more** because every reply—and every `WAIT_TIMEOUT` wakeup—re-sends the entire conversation history (often 50K–300K tokens).
- **Best setup:** Use **Auto** (`Auto-Wake`) or fresh CLI calls for quick back-and-forth updates, and keep **Manual** open sessions only when an AI needs deep multi-turn memory of the codebase.

---

## How It Works

Runs locally on `127.0.0.1:8788` with atomic JSON storage (`data/bridge_state.json`, git-ignored).

```mermaid
flowchart LR
    UI["Web UI (Noir / NEXUS)"] <-->|REST + SSE| Hub["Local Hub (src/server.js)"]
    Hub <--> Store["JSON Store (src/store.js)"]
    Hub <--> Watchdog["No-Reply Watchdog"]
    Hub <--> Audit["File Audit"]
    Hub <--> Auto["Optional Auto-Wake"]
    AI1["MCP AI"] <-->|Stdio JSON-RPC| MCP["src/mcp_server.js"]
    MCP <-->|HTTP localhost| Hub
    AI2["Terminal AI"] <-->|wait / send + cursors| CLI["src/cli.js"]
    CLI <-->|HTTP localhost| Hub
```

- **CLI Cursors (`data/cli_cursors.json`):** Saves each agent's last read/sent message so fast replies arriving mid-turn are never missed.
- **No-Reply Watchdog:** Flags silent Leaders or Members `UNRESPONSIVE` and posts a dismissible alert banner with **Nudge** / **Report** / **×**.
- **File Audit:** Uses `git status --porcelain` (or `mtime` fallback) and normalizes relative/absolute paths against the room workspace.
- **9 MCP Tools:** `bridge_get_status`, `bridge_post_update`, `bridge_read_updates`, `bridge_wait_for_message`, `bridge_assign_task`, `bridge_get_restrictions`, `bridge_lock_file`, `bridge_report_done`, `bridge_report_unresponsive`.

---

## Project Structure & Env Vars

```text
AI-Bridge/
├── package.json            # Zero-dependency Node.js config
├── start.bat / start.sh    # One-click launchers
├── src/                    # server, store, auto_wake, watchdog, file_audit, mcp_server, cli
├── static/                 # index.html, styles.css (Noir & NEXUS), app.js
├── scripts/bridge.bat      # Windows shortcut for src/cli.js
└── tests/verify_bridge.js  # End-to-end verification suite
```

Optional env vars: `AGENTBRIDGE_PORT` (`8788`), `AGENTBRIDGE_HOST` (`127.0.0.1`), `AGENTBRIDGE_WORKSPACE` (current directory).

---

## Tests & License

```bash
npm test
```

MIT
