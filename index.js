// index.js — AgentServer base class
//
// Each agent creates a thin wrapper that extends AgentServer
// and registers its own command handlers.
//
// Usage:
//   const { AgentServer } = require("telegram-agent-kit");
//   const server = new AgentServer("/srv/dev/agents/my-bot", {
//     agentDisplayName: "MyBot",
//     projectName: "MyProject",
//     customCommands: { ... }
//   });
//   server.start();

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { makeConfig, ensureDir, ts } = require("./config");
const TelegramClient = require("./telegram-client");
const MessageStore = require("./message-store");
const MissionManager = require("./mission-manager");
const ClaudeWorker = require("./claude-worker");
const AiBackends = require("./ai-backends");

class AgentServer {
  constructor(agentDir, options = {}) {
    this.config = makeConfig(agentDir);
    this.agentDisplayName = options.agentDisplayName || "Agent";
    this.projectName = options.projectName || "Project";
    this.roleDescription = options.roleDescription || "AI dev agent";
    this.customCommands = options.customCommands || {};
    this.onMessage = options.onMessage || null; // custom handler for non-command text

    // Services
    this.tg = new TelegramClient(this.config.TG_TOKEN);
    this.store = new MessageStore(this.config.INBOX_FILE, this.config.STATE_FILE);
    this.missions = new MissionManager({
      todo: this.config.M_TODO,
      inProgress: this.config.M_PROGRESS,
      done: this.config.M_DONE,
      failed: this.config.M_FAILED,
      results: this.config.M_RESULTS,
    });
    this.ai = new AiBackends(this.config, this.log.bind(this));

    // Gather environment context for quick answers (static, done once at startup)
    this._envContext = this._buildEnvContext(agentDir);

    this.consErrors = 0;
    this._lastErrorTime = 0;

    this.claude = new ClaudeWorker(
      this.tg,
      this.missions,
      this.log.bind(this),
      this.logError.bind(this)
    );

    this.running = false;
    this.consErrors = 0;
    this.genSessions = {}; // for interactive generation sessions
  }

  // ── Environment context ────────────────────────────────────────────────────
  _buildEnvContext(agentDir) {
    const info = [
      `You are running on a real Linux machine (${os.hostname()}, ${os.platform()} ${os.release()}).`,
      `Host: ${os.hostname()}, User: ${os.userInfo().username}, Home: ${os.homedir()}.`,
      `CPU: ${os.cpus().length} threads, RAM: ${Math.round(os.totalmem() / 1024 / 1024 / 1024)}GB.`,
      `Node.js: ${process.version}, Shell: ${process.env.SHELL || "unknown"}.`,
      `Agent directory: ${agentDir}.`,
      `Project: ${this.projectName} — ${this.roleDescription}.`,
      `You have FULL filesystem access when running as a /mission.`,
      `You can run bash commands, read/write files, and use all Claude CLI tools.`,
      `Only direct (non-/mission) messages go through a stateless API backend with no tool access.`,
      `When asked about your environment or capabilities, always mention this distinction:`,
      `quick answers = API only (no tools), /mission = full Claude CLI with bash, file access, and all tools.`,
    ];
    return info.join("\n");
  }

  // ── Logging ────────────────────────────────────────────────────────────────
  log(m) {
    console.log(`[${ts()}] ${m}`);
  }

  logError(lvl, msg, ctx) {
    console.error(`[${ts()}] ${lvl} ${msg} ${ctx || ""}`.trim());
    try {
      ensureDir(path.dirname(this.config.ERROR_LOG));
      fs.appendFileSync(
        this.config.ERROR_LOG,
        JSON.stringify({ ts: ts(), level: lvl, message: msg, context: ctx || "" }) + "\n"
      );
    } catch {}
  }

  // ── Default commands ───────────────────────────────────────────────────────
  async handleStart(chatId, updateId) {
    await this.tg.sendMessage(
      chatId,
      `<b>${this.agentDisplayName}</b> — ${this.roleDescription}\n\n` +
        `<b>Commands:</b>\n` +
        `<b>/mission</b> &lt;task&gt; — Full Claude CLI mission\n` +
        `<b>/externalllm</b> &lt;query&gt; — DeepSeek API\n` +
        `<b>Any text</b> — Quick AI answer`
    );
    this.store.markReplied(updateId);
  }

  async handleMission(chatId, taskText, updateId) {
    const missionFile = this.missions.create(taskText);
    this.log(`Mission created: ${path.basename(missionFile)}`);

    this.missions.updateMeta(missionFile, { Status: "in-progress" });
    const inProgressFile = this.missions.move(missionFile, this.config.M_PROGRESS);
    this.missions.appendLog(inProgressFile, "started", "Starting Claude worker");

    await this.tg.sendMessage(
      chatId,
      `<b>Mission starting</b>\n${taskText.slice(0, 80)}...\nClaude CLI (no limits).`
    );

    const pid = await this.claude.spawn(
      taskText,
      inProgressFile,
      chatId,
      this.config.AGENT_DIR
    );
    this.missions.updateMeta(inProgressFile, { PID: String(pid) });
    this.missions.appendLog(inProgressFile, "claude_spawned", `PID ${pid}`);
    await this.claude.startMonitor(inProgressFile, chatId, pid);
  }

  async handleExternalLlm(chatId, llmText) {
    await this.tg.sendMessage(chatId, "Calling DeepSeek API...");
    try {
      const response = await this.ai.callDeepSeekSDK(llmText, {
        maxTokens: 4096,
        timeout: 60000,
        system: `You are ${this.agentDisplayName}, a thorough AI agent.\n\n` +
          `YOUR REAL ENVIRONMENT:\n${this._envContext}`,
      });
      await this.tg.sendMessage(chatId, response);
    } catch (err) {
      this.logError("ERROR", "SDK call failed", err.message);
      await this.tg.sendMessage(chatId, `SDK error: ${err.message}`);
    }
  }

  async handleDefault(chatId, cleanText) {
    await this.tg.sendMessage(chatId, "Processing...");
    try {
      const response = await this.ai.callDeepSeek(cleanText, {
        maxTokens: 1024,
        timeout: 30000,
        system: `You are ${this.agentDisplayName}, a concise AI agent. Keep responses brief.\n\n` +
          `YOUR REAL ENVIRONMENT (not a sandbox — use this for accurate answers):\n${this._envContext}`,
      });
      await this.tg.sendMessage(chatId, response);
    } catch (err) {
      this.logError("ERROR", "Fast API failed, falling back to Claude CLI", err.message);
      try {
        await this.tg.sendMessage(chatId, "API unavailable, switching to Claude CLI...");
        const response = await this.ai.spawnClaudeSync(
          cleanText,
          "0.50",
          120000,
          this.config.AGENT_DIR
        );
        await this.tg.sendMessage(chatId, response);
      } catch (err2) {
        this.logError("ERROR", "All backends failed", err2.message);
        await this.tg.sendMessage(chatId, "All AI backends unavailable.");
      }
    }
  }

  // ── Message router ─────────────────────────────────────────────────────────
  async processUpdate(update) {
    const msg = update.message;
    if (!msg) return;
    const fromName = msg.from?.first_name || "Unknown";
    const fromUser = msg.from?.username || "";
    const text = msg.text || "";
    const chatId = msg.chat?.id;
    const updateId = update.update_id;
    if (!text || !chatId) return;

    this.log(`[${fromName}${fromUser ? " @" + fromUser : ""}] ${text.slice(0, 100)}`);
    this.store.storeMsg({
      update_id: updateId,
      from: fromName,
      username: fromUser,
      chat_id: chatId,
      text,
      timestamp: ts(),
      replied: false,
    });

    if (!this.config.CHAT_ID && chatId) {
      this.log(`Detected chat ID: ${chatId}`);
    }

    // Check for active generation session
    if (this.genSessions[chatId]) {
      if (this.customCommands._continueGenSession) {
        await this.customCommands._continueGenSession(chatId, text, updateId);
      }
      return;
    }

    const cleanText = text.replace(/^\/btw\b\s*/i, "").trim();

    // ── Route commands ──
    if (/^\/start$/i.test(cleanText)) {
      return await this.handleStart(chatId, updateId);
    }

    // Check custom commands first
    for (const [pattern, handler] of Object.entries(this.customCommands)) {
      if (pattern.startsWith("_")) continue; // skip internal helpers
      const match = cleanText.match(new RegExp(pattern, "i"));
      if (match) {
        const args = cleanText.slice(match[0].length).trim();
        await handler.call(this, chatId, args, updateId, match);
        this.store.markReplied(updateId);
        return;
      }
    }

    // Standard commands
    const missionMatch = cleanText.match(/^\/mission\b\s*/i);
    const externalMatch = cleanText.match(/^\/externalllm\b\s*/i);

    if (missionMatch) {
      const taskText = cleanText.slice(missionMatch[0].length).trim() || "(no instructions)";
      await this.handleMission(chatId, taskText, updateId);
    } else if (externalMatch) {
      const llmText = cleanText.slice(externalMatch[0].length).trim();
      if (!llmText) {
        await this.tg.sendMessage(chatId, "Add a query after <b>/externalllm</b>.");
        this.store.markReplied(updateId);
        return;
      }
      await this.handleExternalLlm(chatId, llmText);
    } else if (this.onMessage) {
      await this.onMessage.call(this, chatId, cleanText, updateId);
    } else {
      await this.handleDefault(chatId, cleanText);
    }

    this.store.markReplied(updateId);
  }

  // ── Polling ────────────────────────────────────────────────────────────────
  async poll() {
    const offset = this.store.loadLastUpdate() + 1;
    try {
      const resp = await this.tg.getUpdates(offset);
      if (!resp.ok) {
        this.consErrors++;
        this._lastErrorTime = Date.now();
        if (this.consErrors >= 30) {
          this.logError("FATAL", "Too many tg errors");
          process.exit(1);
        }
        await this._backoff();
        return;
      }
      this.consErrors = 0;
      this._lastErrorTime = 0;
      for (const u of resp.result || []) {
        if (u.update_id > this.store.loadLastUpdate()) {
          this.store.saveLastUpdate(u.update_id);
          await this.processUpdate(u);
        }
      }
    } catch (err) {
      this.consErrors++;
      this._lastErrorTime = Date.now();
      this.logError("ERROR", `Poll err (${this.consErrors})`, err.message);
      if (this.consErrors >= 30) process.exit(1);
      await this._backoff();
    }
  }

  async _backoff() {
    // Exponential backoff: 2s, 4s, 8s... capped at 60s
    const delay = Math.min(2000 * Math.pow(2, Math.min(this.consErrors - 1, 5)), 60000);
    await new Promise(r => setTimeout(r, delay));
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────
  async start() {
    // Ensure dirs
    for (const d of [
      path.dirname(this.config.LOG_FILE),
      path.dirname(this.config.INBOX_FILE),
      this.config.M_TODO,
      this.config.M_PROGRESS,
      this.config.M_DONE,
      this.config.M_FAILED,
      this.config.M_RESULTS,
    ]) {
      ensureDir(d);
    }

    // Write PID
    fs.writeFileSync(this.config.PID_FILE, String(process.pid));

    // Verify Telegram
    try {
      const me = await this.tg.getMe();
      if (!me.ok) {
        this.logError("FATAL", "Invalid bot token");
        process.exit(1);
      }
      this.log(`Connected as @${me.result.username} (${me.result.first_name})`);
    } catch (e) {
      this.logError("FATAL", "Cannot reach Telegram", e.message);
      process.exit(1);
    }

    this.log(`Server started — PID ${process.pid}`);

    // Recover monitors
    await this.claude.recoverMonitors(this.config.CHAT_ID);

    // Startup notification
    if (this.config.CHAT_ID) {
      try {
        await this.tg.sendMessage(
          this.config.CHAT_ID,
          `${this.agentDisplayName} online.\nNo hard timeout — long missions supported.\nHeartbeats edit one message.`
        );
      } catch {}
    }

    // Hook: called before the polling loop (bridge startup, etc.)
    if (this.beforePoll) {
      await this.beforePoll();
    }

    this.running = true;
    this.log("Polling for messages...");
    while (this.running) {
      await this.poll();
      // Reset error counter if we've been stable for 5+ minutes
      if (this._lastErrorTime && (Date.now() - this._lastErrorTime) > 300000) {
        this.consErrors = 0;
      }
      // Short delay between polls (Telegram long-polling handles the real wait)
      if (this.consErrors === 0) {
        await new Promise(r => setTimeout(r, 1500));
      }
    }
    this.log("Server stopped");
  }

  stop() {
    this.running = false;
    // Hook: called after the polling loop exits (bridge cleanup, etc.)
    if (this.afterStop) {
      this.afterStop();
    }
  }
}

module.exports = { AgentServer, makeConfig, TelegramClient, MessageStore, MissionManager, ClaudeWorker, AiBackends };
