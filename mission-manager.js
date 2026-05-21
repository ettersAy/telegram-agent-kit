// mission-manager.js — Mission ticket CRUD

const fs = require("fs");
const path = require("path");
const { ensureDir, ts } = require("./config");

class MissionManager {
  constructor(missionDirs) {
    this.dirs = missionDirs; // { todo, inProgress, done, failed, results }
  }

  nextSlug(userMsg) {
    const d = new Date().toISOString().slice(0, 10);
    const seq = String(Date.now()).slice(-4);
    const slug = userMsg
      .slice(0, 40)
      .replace(/[^a-zA-Z0-9\s-]/g, "")
      .replace(/\s+/g, "-")
      .toLowerCase();
    return { dir: d, seq, slug, filename: `${d}-${seq}-${slug}.md` };
  }

  create(userMsg) {
    ensureDir(this.dirs.todo);
    const { filename } = this.nextSlug(userMsg);
    const fp = path.join(this.dirs.todo, filename);
    fs.writeFileSync(
      fp,
      `# Mission: ${userMsg.slice(0, 80)}${userMsg.length > 80 ? "..." : ""}\n\n` +
        `| Field | Detail |\n|-------|--------|\n` +
        `| **Created** | ${ts()} |\n| **Status** | todo |\n| **Source** | Telegram |\n| **PID** | - |\n\n` +
        `## Original Request\n\n${userMsg}\n\n## Progress Log\n\n| Timestamp | Event | Detail |\n|-----------|-------|--------|\n`
    );
    return fp;
  }

  move(fp, destDir) {
    const dest = path.join(destDir, path.basename(fp));
    ensureDir(destDir);
    fs.renameSync(fp, dest);
    return dest;
  }

  appendLog(fp, event, detail) {
    try {
      let c = fs.readFileSync(fp, "utf8");
      c = c.replace(
        "|-----------|-------|--------|",
        `|-----------|-------|--------|\n| ${ts()} | ${event} | ${detail} |`
      );
      fs.writeFileSync(fp, c);
    } catch {}
  }

  updateMeta(fp, updates) {
    try {
      let c = fs.readFileSync(fp, "utf8");
      for (const [key, val] of Object.entries(updates)) {
        if (key === "Status")
          c = c.replace(/\| \*\*Status\*\* \| .* \|/, `| **Status** | ${val} |`);
        if (key === "PID")
          c = c.replace(/\| \*\*PID\*\* \| .* \|/, `| **PID** | ${val} |`);
      }
      fs.writeFileSync(fp, c);
    } catch {}
  }

  // Read all in-progress missions (for recovery)
  getInProgress() {
    ensureDir(this.dirs.inProgress);
    return fs
      .readdirSync(this.dirs.inProgress)
      .filter((f) => f.endsWith(".md"));
  }

  getResultPath(missionFile) {
    return path.join(
      this.dirs.results,
      path.basename(missionFile).replace(".md", "_result.md")
    );
  }

  getResultContent(missionFile) {
    const rp = this.getResultPath(missionFile);
    try {
      if (fs.existsSync(rp)) return fs.readFileSync(rp, "utf8").trim();
    } catch {}
    return "";
  }
}

module.exports = MissionManager;
