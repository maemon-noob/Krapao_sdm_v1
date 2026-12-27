#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { createApp } from "./server.js";
import { createRuntime } from "./runtime.js";
import { loadConfig, modelSpec } from "./config.js";
import { VERSION } from "./version.js";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function has(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  });
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? "help";

  if (command === "serve") {
    const { config, router, feed, market } = createRuntime();
    const app = createApp(router, { feed, market });
    serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
      const host = config.host === "0.0.0.0" ? "127.0.0.1" : config.host;
      console.log(
        `krapao_sdm_v1 ${VERSION} listening on http://${host}:${info.port} ` +
          `(model=${config.model}, provider=${config.providerName}, backend=${router.provider.name})`,
      );
    });
    return;
  }

  if (command === "models") {
    const config = loadConfig();
    console.log(
      JSON.stringify(
        {
          service: "krapao_sdm_v1",
          version: VERSION,
          models: [{ ...modelSpec(config), role: "decider" }],
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "route") {
    const { router } = createRuntime();
    const input = await decideInput();
    console.log(JSON.stringify(router.preview(input), null, 2));
    return;
  }

  if (command === "choose") {
    const { router } = createRuntime();
    if (router.provider.name === "mock" && !has("allow-mock")) {
      console.error(
        "No SDM_BASE_URL (or CUSTOM_BASE_URL / NANO_BASE_URL) configured: refusing silent mock. " +
          "Set credentials or pass --allow-mock.",
      );
      process.exit(2);
    }
    const input = await choiceInput();
    const { result } = await router.choose(input);
    if (has("picked")) {
      console.log(result.choice);
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
    return;
  }

  if (command === "decide") {
    const { config, router } = createRuntime();
    if (router.provider.name === "mock" && !has("allow-mock")) {
      console.error(
        "No SDM_BASE_URL (or CUSTOM_BASE_URL / NANO_BASE_URL) configured: refusing silent mock. " +
          "Set credentials or pass --allow-mock.",
      );
      process.exit(2);
    }
    const input = await decideInput();
    const { result } = await router.decide(input);
    if (has("one-word")) {
      console.log(result.answer);
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
    if (has("verbose")) console.error(`model=${config.model} provider=${config.providerName} id=${result.id}`);
    return;
  }

  console.log(`krapao_sdm_v1 ${VERSION}

Usage:
  krapao_sdm_v1 serve
  krapao_sdm_v1 models
  krapao_sdm_v1 route  --context "..." --question "..." | --json-file request.json
  krapao_sdm_v1 choose --context "..." --question "..." --choices "a|b|c" [--picked]
  krapao_sdm_v1 decide --context "..." --question "..." [--one-word] [--verbose]

Endpoints (serve):
  POST /v1/decide           {"context":"...","question":"..."} -> {"answer":"yes"|"no",...}
  POST /v1/decide (choice)  {"context","question","choices":[...2..50]} -> {"choice":"...",...}
  POST /v1/choose           {"context","question","choices":[...2..50]} -> {"choice":"...","index":N,...}
  POST /v1/route            preview the route with zero inference calls
  POST /v1/chat/completions OpenAI-compatible alias (model: krapao_sdm_v1)
  GET  /v1/traces[/:id]     decision traces with reasoning
  GET  /ui                  trace viewer
  GET  /healthz             liveness
`);
}

async function choiceInput(): Promise<{ context: string; question: string; choices: string[] }> {
  const choicesArg = arg("choices");
  const question = arg("question");
  if (choicesArg !== undefined && question !== undefined) {
    const contextFile = arg("context-file");
    const context = contextFile ? readFileSync(contextFile, "utf8") : (arg("context") ?? "");
    return {
      context,
      question,
      choices: choicesArg.split("|").map((s) => s.trim()).filter(Boolean),
    };
  }
  const jsonFile = arg("json-file");
  const raw = jsonFile ? readFileSync(jsonFile, "utf8") : await readStdin();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.error("Provide --question with --context and --choices \"a|b|c\", or JSON on stdin with context, question, choices.");
    process.exit(2);
  }
  const obj = parsed as { context?: unknown; question?: unknown; choices?: unknown };
  if (
    typeof obj?.context !== "string" ||
    typeof obj?.question !== "string" ||
    !Array.isArray(obj?.choices)
  ) {
    console.error("JSON input must contain string fields context, question and an array choices");
    process.exit(2);
  }
  return { context: obj.context, question: obj.question, choices: obj.choices as string[] };
}

async function decideInput(): Promise<{ context: string; question: string }> {
  const question = arg("question");
  if (question !== undefined) {
    const contextFile = arg("context-file");
    const context = contextFile ? readFileSync(contextFile, "utf8") : (arg("context") ?? "");
    return { context, question };
  }
  const jsonFile = arg("json-file");
  const raw = jsonFile ? readFileSync(jsonFile, "utf8") : await readStdin();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.error("Provide --question with --context/--context-file, or JSON on stdin with context and question.");
    process.exit(2);
  }
  const obj = parsed as { context?: unknown; question?: unknown };
  if (typeof obj?.context !== "string" || typeof obj?.question !== "string") {
    console.error("JSON input must contain string fields: context, question");
    process.exit(2);
  }
  return { context: obj.context, question: obj.question };
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
