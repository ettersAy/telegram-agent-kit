// config.js — Agent configuration loader
// Each agent passes its AGENT_DIR; everything else is derived.

const fs = require("fs");
const path = require("path");

function ensureDir(d) {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
}

function ts() {
  return new Date().toISOString();
}

function loadEnv(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const env = {};
  fs.readFileSync(filePath, "utf8").split("\n").forEach((l) => {
    const t = l.trim();
    if (!t || t.startsWith("#")) return;
    const i = t.indexOf("=");
    if (i === -1) return;
    env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  });
  return env;
}

function makeConfig(agentDir) {
  const env = loadEnv(path.join(agentDir, ".env"));

  return {
    AGENT_DIR: agentDir,
    ENV: env,
    TG_TOKEN: env.TELEGRAM_BOT_TOKEN || "",
    CHAT_ID: env.TELEGRAM_CHAT_ID || "",
    CLAUDE_BUDGET: env.CLAUDE_MAX_BUDGET || "2.00",

    // DeepSeek / Anthropic-compatible API
    DS_API_KEY: env.ANTHROPIC_AUTH_TOKEN || "",
    DS_BASE: (env.ANTHROPIC_BASE_URL || "https://api.deepseek.com/anthropic").replace(/\/+$/, ""),
    DS_API_URL: `${(env.ANTHROPIC_BASE_URL || "https://api.deepseek.com/anthropic").replace(/\/+$/, "")}/v1/messages`,
    DS_MODEL: "deepseek-chat",

    // File paths
    STATE_FILE: path.join(agentDir, ".telegram-last-update"),
    PID_FILE: path.join(agentDir, ".telegram-server.pid"),
    LOG_FILE: path.join(agentDir, "logs", "telegram.log"),
    INBOX_FILE: path.join(agentDir, "logs", "messages.jsonl"),
    ERROR_LOG: path.join(agentDir, "logs", "errors.log"),

    // Mission dirs
    MISSIONS_DIR: path.join(agentDir, "missions"),
    M_TODO: path.join(agentDir, "missions", "todo"),
    M_PROGRESS: path.join(agentDir, "missions", "in-progress"),
    M_DONE: path.join(agentDir, "missions", "done"),
    M_FAILED: path.join(agentDir, "missions", "failed"),
    M_RESULTS: path.join(agentDir, "missions", "results"),
  };
}

module.exports = { ensureDir, ts, loadEnv, makeConfig };
