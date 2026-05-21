/**
 * Inter-Agent Bridge Launcher — Start/stop the bridge daemon as a child process.
 *
 * Used by telegram-server.js. Eliminates 25 lines of duplication per agent.
 *
 * Usage:
 *   const { startBridge, stopBridge } = require("telegram-agent-kit/bridge");
 *   startBridge(agentDir, server.log.bind(server), server.logError.bind(server));
 *   stopBridge();
 */

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

let bridgeProc = null;

function startBridge(agentDir, logFn, errorFn) {
  if (bridgeProc) return; // already running

  const bridgeScript = path.join(agentDir, "tools", "agent-bridge.js");
  if (!fs.existsSync(bridgeScript)) {
    if (logFn) logFn("Bridge script not found, skipping");
    return;
  }

  bridgeProc = spawn("node", [bridgeScript, agentDir], {
    cwd: agentDir,
    stdio: ["ignore", "pipe", "pipe"],
    detached: false,
  });

  bridgeProc.stdout.on("data", (d) => {
    const lines = d.toString().split("\n").filter(Boolean);
    if (logFn) lines.forEach((l) => logFn(`[bridge] ${l}`));
  });

  bridgeProc.stderr.on("data", (d) => {
    const lines = d.toString().split("\n").filter(Boolean);
    if (errorFn) lines.forEach((l) => errorFn("ERROR", "bridge", l));
  });

  bridgeProc.on("exit", (code) => {
    if (logFn) logFn(`Bridge exited (code ${code})`);
    bridgeProc = null;
  });

  if (logFn) logFn(`Bridge started — PID ${bridgeProc.pid}`);
}

function stopBridge() {
  if (bridgeProc) {
    const { log } = require("./config");
    bridgeProc.kill("SIGTERM");
    bridgeProc = null;
  }
}

function isBridgeRunning() {
  return bridgeProc !== null && bridgeProc.exitCode === null;
}

module.exports = { startBridge, stopBridge, isBridgeRunning };
