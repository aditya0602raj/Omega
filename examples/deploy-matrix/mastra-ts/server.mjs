import { createServer } from "node:http";

const FRAMEWORK = "mastra";
const STARTER_ID = "mastra-ts";

function extractText(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    if (Array.isArray(value.messages) && value.messages.length > 0) {
      const last = value.messages[value.messages.length - 1];
      if (last && typeof last === "object" && typeof last.content === "string") return last.content;
    }
    if (typeof value.message === "string") return value.message;
  }
  return JSON.stringify(value ?? "");
}

class MastraStarterAgent {
  constructor({ name, instructions }) {
    this.name = name;
    this.instructions = instructions;
  }

  async generate(messages) {
    const apiKey = (process.env.OPENAI_API_KEY ?? "").trim();
    if (!apiKey) {
      throw new Error(
        "OPENAI_API_KEY is required; forward it with --secret OPENAI_API_KEY or set OPENAI_API_KEY in the runtime environment.",
      );
    }
    const baseUrl = (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(
      /\/+$/u,
      "",
    );
    const model = (process.env.OPENAI_MODEL ?? "gpt-4o-mini").trim() || "gpt-4o-mini";
    const endpoint = `${baseUrl}/chat/completions`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: this.instructions }, ...messages],
      }),
    });
    if (!response.ok) {
      throw new Error(`Model provider returned HTTP ${response.status} from ${endpoint}.`);
    }
    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || text.length === 0) {
      throw new Error("Model provider response missing choices[0].message.content.");
    }
    const usage = data?.usage ?? {};
    return {
      text,
      framework: FRAMEWORK,
      starter: STARTER_ID,
      agentName: this.name,
      model: typeof data?.model === "string" ? data.model : model,
      modelCalls: 1,
      providerEndpoint: endpoint,
      usage: {
        modelCalls: 1,
        promptTokens: Number(usage.prompt_tokens ?? 0),
        completionTokens: Number(usage.completion_tokens ?? 0),
        totalTokens: Number(usage.total_tokens ?? 0),
      },
    };
  }
}

const agent = new MastraStarterAgent({
  name: "mastra-starter-agent",
  instructions: "You are a Mastra TypeScript starter agent responding concisely via /studio/v1.",
});

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw.length > 0 ? JSON.parse(raw) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function writeJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

const token = process.env.OMEGA_BRIDGE_TOKEN ?? "";
const port = Number(process.env.OMEGA_BRIDGE_PORT ?? 0);

const server = createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${token}`) {
    writeJson(res, 401, {});
    return;
  }
  if (req.method === "GET" && req.url === "/omega-bridge/v1/health") {
    writeJson(res, 200, {});
    return;
  }
  if (req.method === "GET" && req.url === "/omega-bridge/v1/describe") {
    writeJson(res, 200, {
      protocol: "omega-bridge/1",
      agent: { language: "node", version: process.versions.node },
      entries: [
        {
          id: "agent",
          framework: FRAMEWORK,
          state: "replay",
          streams: ["message"],
        },
      ],
    });
    return;
  }
  if (req.method === "POST" && req.url === "/omega-bridge/v1/runs") {
    const run = await readJsonBody(req);
    const messages = [];
    for (const turn of Array.isArray(run.history) ? run.history : []) {
      messages.push({
        role: turn?.role === "assistant" ? "assistant" : "user",
        content: extractText(turn?.content),
      });
    }
    messages.push({ role: "user", content: extractText(run.input) });
    res.writeHead(200, { "content-type": "text/event-stream" });
    try {
      const output = await agent.generate(messages);
      res.write(`event: message\ndata: ${JSON.stringify({ text: output.text })}\n\n`);
      res.write(`event: final\ndata: ${JSON.stringify({ output })}\n\n`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      res.write(`event: error\ndata: ${JSON.stringify({ message })}\n\n`);
    }
    res.end();
    return;
  }
  if (req.method === "POST") {
    writeJson(res, 200, {});
    return;
  }
  writeJson(res, 404, {});
});

process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
server.listen(port, "127.0.0.1");
