// message-store.js — Inbox / message persistence

const fs = require("fs");
const path = require("path");
const { ensureDir } = require("./config");

class MessageStore {
  constructor(inboxFile, stateFile) {
    this.inboxFile = inboxFile;
    this.stateFile = stateFile;
  }

  loadLastUpdate() {
    try {
      return parseInt(fs.readFileSync(this.stateFile, "utf8"), 10) || 0;
    } catch {
      return 0;
    }
  }

  saveLastUpdate(id) {
    fs.writeFileSync(this.stateFile, String(id));
  }

  storeMsg(data) {
    ensureDir(path.dirname(this.inboxFile));
    fs.appendFileSync(this.inboxFile, JSON.stringify(data) + "\n");
  }

  markReplied(updateId) {
    try {
      if (!fs.existsSync(this.inboxFile)) return;
      const lines = fs
        .readFileSync(this.inboxFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => {
          try {
            const o = JSON.parse(l);
            if (o.update_id === updateId) o.replied = true;
            return JSON.stringify(o);
          } catch {
            return l;
          }
        });
      fs.writeFileSync(this.inboxFile, lines.join("\n") + "\n");
    } catch {}
  }

  // Read all messages (for web dashboard)
  getAllMessages() {
    try {
      if (!fs.existsSync(this.inboxFile)) return [];
      return fs
        .readFileSync(this.inboxFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => {
          try { return JSON.parse(l); } catch { return null; }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }
}

module.exports = MessageStore;
