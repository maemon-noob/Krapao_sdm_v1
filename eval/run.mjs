/**
 * Live labeled evaluation for Krapao_sdm_v1 through the real DecisionRouter.
 *
 * Krapao SDM is multiple-choice only. Reads eval/cases.json (48 balanced
 * yes/no-label decisions) and sends each case through
 * createRuntime()->router.choose() with choices ["Yes", "No"] against the
 * configured model (default: mistral-5-nano via the `custom` provider from
 * /root/workspace/krapao_v1/env.registry), and writes:
 *
 *   eval/results/<run>/answers.jsonl   one row per decision (with reasoning)
 *   eval/results/<run>/results.csv     id,category,expected,answer,correct,...
 *   eval/results/<run>/summary.json    aggregate metrics
 *
 * Usage:
 *   RUN=aa-sdm-v1 RUNS=2 node --import tsx eval/run.mjs
 */
import fs from "node:fs";
import { parseEnv } from "node:util";
import { createRuntime } from "../src/runtime.ts";

const root = (process.env.RESULT_DIR ?? "eval/results/mistral-nano-v1").replace(/\/$/, "");
fs.mkdirSync(root, { recursive: true });

const envFile = process.env.PROTOTYPE_ENV ?? "/root/workspace/krapao_v1/env.registry";
const fileEnv = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, "utf8")) : {};
const env = {
  ...fileEnv,
  SDM_MODEL: process.env.SDM_MODEL ?? "mistral-5-nano",
  SDM_PROVIDER: process.env.SDM_PROVIDER ?? "custom",
  SDM_MAX_TOKENS: process.env.SDM_MAX_TOKENS ?? "8192",
  SDM_REQUEST_TIMEOUT_MS: process.env.SDM_REQUEST_TIMEOUT_MS ?? "120000",
  ...(process.env.SDM_REASONING_EFFORT ? { SDM_REASONING_EFFORT: process.env.SDM_REASONING_EFFORT } : {}),
};
// Explicit overrides from the shell win over the env file.
if (process.env.SDM_BASE_URL) env.SDM_BASE_URL = process.env.SDM_BASE_URL;
if (process.env.SDM_API_KEY) env.SDM_API_KEY = process.env.SDM_API_KEY;

const cases = JSON.parse(fs.readFileSync("eval/cases.json", "utf8"));
if (!Array.isArray(cases) || cases.length === 0) throw new Error("eval/cases.json is empty");
if (new Set(cases.map((c) => c.id)).size !== cases.length) throw new Error("duplicate case ids");
for (const c of cases) {
  if (!["yes", "no"].includes(c.expected)) throw new Error(`case ${c.id}: bad expected`);
  if (typeof c.context !== "string" || typeof c.question !== "string") throw new Error(`case ${c.id}: bad input`);
}

const runs = Math.max(1, Number(process.env.RUNS ?? 1));
const concurrency = Math.max(1, Math.min(8, Number(process.env.CONCURRENCY ?? 3)));
const CHOICES = ["Yes", "No"];
const allowMock = process.env.ALLOW_MOCK === "yes";
const { config, router } = createRuntime(env);
if (router.provider.name === "mock" && !allowMock) {
  throw new Error(
    `decider would run on mock (SDM_BASE_URL missing?). Set credentials or ALLOW_MOCK=yes. env keys: ${Object.keys(env).filter((k) => k.includes("BASE") || k.includes("MODEL")).join(",")}`,
  );
}
const model = config.model;
const provider = config.providerName;

function p95(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

function mean(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
}

function limitQueue(limit) {
  let active = 0;
  const waiters = [];
  return async (fn) => {
    if (active >= limit) await new Promise((resolve) => waiters.push(resolve));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = waiters.shift();
      if (next) next();
    }
  };
}
const queue = limitQueue(concurrency);

const answerFile = `${root}/answers.jsonl`;
fs.writeFileSync(answerFile, "");
const rows = [];

for (let run = 1; run <= runs; run++) {
  const results = await Promise.all(
    cases.map((c) =>
      queue(async () => {
        const started = Date.now();
        try {
          const { result, trace } = await router.choose({ context: c.context, question: c.question, choices: CHOICES });
          const answer = result.choice.toLowerCase();
          return {
            run,
            id: c.id,
            category: c.category,
            expected: c.expected,
            answer,
            choiceIndex: result.index,
            correct: answer === c.expected,
            confidence: result.confidence,
            answerSource: trace.answerSource,
            latencyMs: result.latencyMs,
            usage: result.usage,
            costUsd: result.costUsd,
            finishReason: trace.raw.finishReason,
            reasoning: trace.raw.reasoning,
            raw: trace.raw.content,
            error: null,
            wallMs: Date.now() - started,
          };
        } catch (error) {
          return {
            run,
            id: c.id,
            category: c.category,
            expected: c.expected,
            answer: null,
            correct: false,
            confidence: null,
            answerSource: null,
            latencyMs: Date.now() - started,
            usage: { in: 0, out: 0 },
            costUsd: 0,
            finishReason: null,
            reasoning: "",
            raw: "",
            error: error instanceof Error ? error.message : String(error),
            wallMs: Date.now() - started,
          };
        }
      }),
    ),
  );
  rows.push(...results);
  const n = results.length;
  const correct = results.filter((r) => r.correct).length;
  const errors = results.filter((r) => r.error).length;
  console.log(
    `run ${run}/${runs}: ${correct}/${n} correct (${((correct / n) * 100).toFixed(1)}%), ` +
      `${errors} error(s), mean ${mean(results.map((r) => r.latencyMs)).toFixed(0)} ms`,
  );
}

for (const row of rows) fs.appendFileSync(answerFile, JSON.stringify(row) + "\n", { mode: 0o600 });

fs.writeFileSync(
  `${root}/results.csv`,
  [
    "run,id,category,expected,answer,correct,confidence,answerSource,latencyMs,tokens_in,tokens_out,cost_usd,error",
    ...rows.map((r) =>
      [
        r.run,
        r.id,
        r.category,
        r.expected,
        r.answer ?? "",
        r.correct,
        r.confidence ?? "",
        r.answerSource ?? "",
        r.latencyMs,
        r.usage.in,
        r.usage.out,
        r.costUsd,
        (r.error ?? "").replaceAll(",", ";"),
      ].join(","),
    ),
  ].join("\n") + "\n",
);

const perRun = [];
for (let run = 1; run <= runs; run++) {
  const rs = rows.filter((r) => r.run === run);
  const correct = rs.filter((r) => r.correct).length;
  perRun.push({ run, n: rs.length, correct, accuracy: correct / rs.length });
}

const categories = {};
for (const c of cases) {
  const rs = rows.filter((r) => r.id === c.id);
  const entry = (categories[c.category] ??= { n: 0, correct: 0 });
  entry.n++;
  if (rs.every((r) => r.correct)) entry.correct++;
}

const flips = cases
  .map((c) => {
    const rs = rows.filter((r) => r.id === c.id);
    const answers = new Set(rs.map((r) => r.answer ?? "error"));
    return answers.size > 1 ? { id: c.id, question: c.question, answers: rs.map((r) => r.answer ?? "error") } : null;
  })
  .filter(Boolean);

const summary = {
  generatedAt: new Date().toISOString(),
  service: "krapao_sdm_v1",
  model,
  provider,
  backend: router.provider.name,
  reasoningEffort: config.reasoningEffort ?? null,
  temperature: config.temperature,
  cases: cases.length,
  runs,
  mode: "choice",
  choices: CHOICES,
  perRun,
  accuracy: mean(perRun.map((r) => r.accuracy)),
  errors: rows.filter((r) => r.error).length,
  expectedBalance: {
    yes: cases.filter((c) => c.expected === "yes").length,
    no: cases.filter((c) => c.expected === "no").length,
  },
  predicted: {
    yes: rows.filter((r) => r.answer === "yes").length,
    no: rows.filter((r) => r.answer === "no").length,
  },
  answerSource: {
    content: rows.filter((r) => r.answerSource === "content").length,
    reasoning: rows.filter((r) => r.answerSource === "reasoning").length,
  },
  confidence: {
    mean: mean(rows.filter((r) => r.confidence != null).map((r) => r.confidence)),
    present: rows.filter((r) => r.confidence != null).length,
  },
  latencyMs: {
    mean: mean(rows.map((r) => r.latencyMs)),
    p95: p95(rows.map((r) => r.latencyMs)),
  },
  tokens: {
    in: rows.reduce((a, r) => a + r.usage.in, 0),
    out: rows.reduce((a, r) => a + r.usage.out, 0),
  },
  costUsd: rows.reduce((a, r) => a + r.costUsd, 0),
  categories,
  flips,
  failures: rows
    .filter((r) => !r.correct)
    .map((r) => ({
      run: r.run,
      id: r.id,
      category: r.category,
      expected: r.expected,
      answer: r.answer,
      error: r.error,
      raw: r.raw,
    })),
};
fs.writeFileSync(`${root}/summary.json`, JSON.stringify(summary, null, 2) + "\n");

console.log("");
console.log(`${model} via ${provider} (${router.provider.name}) — multiple-choice (${CHOICES.join("/")}) ${cases.length} cases x ${runs} run(s)`);
console.log(`accuracy: ${(summary.accuracy * 100).toFixed(1)}% (${perRun.map((r) => `${r.correct}/${r.n}`).join(", ")})`);
console.log(`labels: expected yes/no ${summary.expectedBalance.yes}/${summary.expectedBalance.no}; predicted ${summary.predicted.yes}/${summary.predicted.no}`);
console.log(`source: content ${summary.answerSource.content}, reasoning-fallback ${summary.answerSource.reasoning}`);
console.log(`confidence present ${summary.confidence.present}/${rows.length}, mean ${summary.confidence.mean.toFixed(3)}`);
console.log(`latency mean ${summary.latencyMs.mean.toFixed(0)} ms, p95 ${summary.latencyMs.p95} ms; tokens in ${summary.tokens.in} out ${summary.tokens.out}; cost $${summary.costUsd.toFixed(6)}`);
console.log(`answer flips across runs: ${flips.length}`);
for (const c of Object.entries(categories)) console.log(`  ${c[0]}: ${c[1].correct}/${c[1].n}`);
if (summary.failures.length) {
  console.log(`failures (${summary.failures.length}):`);
  for (const f of summary.failures) {
    console.log(`  run ${f.run} case ${f.id} [${f.category}] expected ${f.expected}, got ${f.answer ?? "ERROR"}${f.error ? ` (${f.error})` : ""}`);
  }
}
console.log(`\nwrote ${root}/answers.jsonl, results.csv, summary.json`);
