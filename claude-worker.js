// claude-worker.js — Claude CLI spawn + heartbeat monitor

const fs = require("fs");
const { spawn } = require("child_process");

const MONITOR_INTERVAL_MS = 60000;

class ClaudeWorker {
  constructor(tgClient, missionManager, log, logError) {
    this.tg = tgClient;
    this.missions = missionManager;
    this.log = log;
    this.logError = logError;
    this.activeMonitors = [];
  }

  getProgressText(elapsedSec, heartbeatCount) {
    return [
      `<b>Mission in progress</b>`,
      `Elapsed: ${Math.floor(elapsedSec / 60)}m ${elapsedSec % 60}s | Heartbeats: ${heartbeatCount}`,
      ``,
      heartbeatCount % 3 === 0
        ? `Claude is reasoning deeply.`
        : heartbeatCount % 3 === 1
          ? `Still running — process alive.`
          : `Continuing execution.`,
    ].join("\n");
  }

  async startMonitor(missionFile, chatId, pid) {
    const resultFile = this.missions.getResultPath(missionFile);
    const startTime = Date.now();

    let progressMsgId = null;
    try {
      const resp = await this.tg.sendMessage(chatId, this.getProgressText(0, 0));
      progressMsgId = resp.body?.result?.message_id;
    } catch {}

    const monitor = {
      missionFile,
      chatId,
      pid,
      startTime,
      progressMsgId,
      heartbeatCount: 0,
      active: true,
    };
    this.activeMonitors.push(monitor);
    this.log(`Monitor started: PID ${pid}, ${require("path").basename(missionFile)}`);

    const tick = async () => {
      if (!monitor.active) return;
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      monitor.heartbeatCount++;

      let alive = false;
      try {
        process.kill(pid, 0);
        alive = true;
      } catch {
        alive = false;
      }

      if (alive) {
        if (monitor.progressMsgId) {
          try {
            await this.tg.editMessage(
              chatId,
              monitor.progressMsgId,
              this.getProgressText(elapsed, monitor.heartbeatCount)
            );
          } catch {
            try {
              const resp = await this.tg.sendMessage(
                chatId,
                this.getProgressText(elapsed, monitor.heartbeatCount)
              );
              monitor.progressMsgId = resp.body?.result?.message_id;
            } catch {}
          }
        }
        monitor._timer = setTimeout(tick, MONITOR_INTERVAL_MS);
      } else {
        // Process exited
        const resultText = this.missions.getResultContent(missionFile);

        if (resultText) {
          try {
            await this.tg.sendMessage(
              chatId,
              `<b>Mission complete</b> (${Math.floor(elapsed / 60)}m ${elapsed % 60}s)\n\n${resultText.slice(0, 3800)}`
            );
          } catch {}
          this.missions.appendLog(
            missionFile,
            "completed",
            `Result ${resultText.length} chars, ${elapsed}s`
          );
          this.missions.updateMeta(missionFile, { Status: "completed" });
          try {
            this.missions.move(missionFile, this.missions.dirs.done);
          } catch {}
        } else {
          try {
            await this.tg.sendMessage(
              chatId,
              `Mission process exited with no result. Check logs.`
            );
          } catch {}
          this.missions.appendLog(
            missionFile,
            "failed",
            "Process exited with no result"
          );
          this.missions.updateMeta(missionFile, { Status: "failed" });
          try {
            this.missions.move(missionFile, this.missions.dirs.failed);
          } catch {}
        }

        const idx = this.activeMonitors.indexOf(monitor);
        if (idx >= 0) this.activeMonitors.splice(idx, 1);
      }
    };

    monitor._timer = setTimeout(tick, MONITOR_INTERVAL_MS);
  }

  async spawn(userMessage, missionFile, chatId, cwd) {
    const resultFile = this.missions.getResultPath(missionFile);
    fs.writeFileSync(resultFile, "");

    const child = spawn(
      "claude",
      [
        "-c",
        "-p",
        userMessage,
        "--output-format",
        "text",
        "--dangerously-skip-permissions",
        "--no-session-persistence",
      ],
      {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env },
      }
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });

    child.on("close", (code, signal) => {
      const output = stdout.trim();
      const errOutput = stderr.trim();
      const content = output || "(no output)";
      fs.writeFileSync(
        resultFile,
        errOutput ? content + "\n\n--- stderr ---\n" + errOutput : content
      );
      this.log(
        `Claude PID ${child.pid} finished: exit ${code || signal} (${content.length} chars)`
      );
    });

    child.on("error", (err) => {
      fs.writeFileSync(resultFile, `SPAWN ERROR: ${err.message}`);
      this.logError("ERROR", "Claude spawn failed", err.message);
    });

    return child.pid;
  }

  // Recover monitors from persisted in-progress missions
  async recoverMonitors(chatId) {
    const files = this.missions.getInProgress();
    if (files.length === 0) return;
    this.log(`Found ${files.length} in-progress mission(s)`);

    for (const f of files) {
      const fp = require("path").join(this.missions.dirs.inProgress, f);
      const content = fs.readFileSync(fp, "utf8");
      const pidMatch = content.match(/\| \*\*PID\*\* \| (\d+) \|/);
      if (pidMatch) {
        const pid = parseInt(pidMatch[1]);
        let alive = false;
        try {
          process.kill(pid, 0);
          alive = true;
        } catch {
          alive = false;
        }
        if (alive && chatId) {
          this.log(`Resuming monitor for PID ${pid}`);
          await this.startMonitor(fp, chatId, pid);
        } else {
          this.log(`PID ${pid} dead — moving to failed`);
          this.missions.move(fp, this.missions.dirs.failed);
        }
      }
    }
  }
}

module.exports = ClaudeWorker;
