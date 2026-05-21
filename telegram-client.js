// telegram-client.js — Telegram Bot API wrapper

const https = require("https");

class TelegramClient {
  constructor(botToken) {
    this.botToken = botToken;
    this.MAX_MSG = 3900;
  }

  _httpReq(opts, body) {
    return new Promise((resolve, reject) => {
      const r = https.request(opts, (res) => {
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(d) });
          } catch {
            resolve({ status: res.statusCode, body: d });
          }
        });
      });
      r.on("error", reject);
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  }

  async apiGet(method, params = {}) {
    const qs = new URLSearchParams(params).toString();
    return new Promise((resolve, reject) => {
      https
        .get(
          `https://api.telegram.org/bot${this.botToken}/${method}?${qs}`,
          (res) => {
            let d = "";
            res.on("data", (c) => (d += c));
            res.on("end", () => {
              try {
                resolve(JSON.parse(d));
              } catch {
                reject(new Error(d));
              }
            });
          }
        )
        .on("error", reject);
    });
  }

  async sendMessage(chatId, text, opts = {}) {
    const t =
      text.length > this.MAX_MSG
        ? text.slice(0, this.MAX_MSG - 3) + "..."
        : text;
    return this._httpReq(
      {
        hostname: "api.telegram.org",
        path: `/bot${this.botToken}/sendMessage`,
        method: "POST",
        headers: { "Content-Type": "application/json" },
      },
      { chat_id: chatId, text: t, parse_mode: opts.parse_mode || "HTML", ...opts }
    );
  }

  async editMessage(chatId, messageId, text) {
    const t =
      text.length > this.MAX_MSG
        ? text.slice(0, this.MAX_MSG - 3) + "..."
        : text;
    return this._httpReq(
      {
        hostname: "api.telegram.org",
        path: `/bot${this.botToken}/editMessageText`,
        method: "POST",
        headers: { "Content-Type": "application/json" },
      },
      { chat_id: chatId, message_id: messageId, text: t }
    );
  }

  async getMe() {
    return this.apiGet("getMe");
  }

  async getUpdates(offset, timeout = 30) {
    return this.apiGet("getUpdates", {
      offset: String(offset),
      timeout: String(timeout),
      allowed_updates: JSON.stringify(["message"]),
    });
  }
}

module.exports = TelegramClient;
