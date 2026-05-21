// ai-backends.js — AI API clients (DeepSeek HTTP + Anthropic SDK)

const https = require("https");

class AiBackends {
  constructor(config, log) {
    this.config = config;
    this.log = log;
    this._sdk = null;
  }

  // Direct HTTPS call (fast path)
  async callDeepSeek(prompt, options = {}) {
    const {
      maxTokens = 1024,
      system,
      timeout = 30000,
    } = options;
    const { DS_API_URL, DS_API_KEY, DS_MODEL } = this.config;

    if (!DS_API_KEY) throw new Error("API key not configured");

    return new Promise((resolve, reject) => {
      const body = JSON.stringify({
        model: DS_MODEL,
        max_tokens: maxTokens,
        ...(system ? { system } : {}),
        messages: [{ role: "user", content: prompt }],
      });

      const req = https.request(
        DS_API_URL,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": DS_API_KEY,
            "anthropic-version": "2023-06-01",
          },
          timeout,
        },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => {
            try {
              const parsed = JSON.parse(data);
              if (res.statusCode !== 200) {
                reject(
                  new Error(
                    `API ${res.statusCode}: ${(parsed.error?.message || data).slice(0, 200)}`
                  )
                );
                return;
              }
              const text = (parsed.content || [])
                .filter((c) => c.type === "text")
                .map((c) => c.text)
                .join("")
                .trim();
              resolve(text || "(no response)");
            } catch (e) {
              reject(e);
            }
          });
        }
      );
      req.on("error", reject);
      req.on("timeout", () => {
        req.destroy();
        reject(new Error("API timeout"));
      });
      req.write(body);
      req.end();
    });
  }

  // Anthropic SDK call (for richer features)
  async callDeepSeekSDK(prompt, options = {}) {
    const {
      maxTokens = 4096,
      system = "You are a helpful AI assistant.",
      timeout = 60000,
    } = options;
    const { DS_API_KEY, DS_BASE, DS_MODEL } = this.config;

    // Lazy-load SDK
    let Anthropic;
    try {
      Anthropic = require("@anthropic-ai/sdk");
    } catch {
      throw new Error("Anthropic SDK not available — install: npm install @anthropic-ai/sdk");
    }

    if (!this._sdk) {
      this._sdk = new Anthropic({
        apiKey: DS_API_KEY,
        baseURL: DS_BASE,
      });
    }

    const msg = await this._sdk.messages.create(
      {
        model: DS_MODEL,
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content: prompt }],
      },
      { timeout }
    );

    const text = (msg.content || [])
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("")
      .trim();
    return text || "(no response)";
  }

  // Synchronous Claude CLI fallback
  spawnClaudeSync(prompt, budget, timeoutMs, cwd) {
    const { spawn } = require("child_process");
    return new Promise((resolve, reject) => {
      const args = [
        "-p", prompt,
        "--output-format", "text",
        "--no-session-persistence",
      ];
      if (budget) args.push("--max-budget-usd", budget);

      const child = spawn("claude", args, {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env },
        timeout: timeoutMs,
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d.toString()));
      child.on("close", () => resolve(out.trim() || "(no response)"));
      child.on("error", reject);
    });
  }
}

module.exports = AiBackends;
