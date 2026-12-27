export type Role = "system" | "user" | "assistant";

export interface ChatMessage {
  role: Role;
  content: string;
}

export interface ChatParams {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: string;
}

export interface TokenUsage {
  in: number;
  out: number;
}

export interface ChatResult {
  text: string;
  reasoning?: string;
  usage: TokenUsage;
  finishReason?: string;
  raw: unknown;
}

export interface ProviderAdapter {
  readonly name: string;
  isConfigured(): boolean;
  chat(params: ChatParams): Promise<ChatResult>;
}

export type Answer = "yes" | "no";

export interface ModelSpec {
  slot: string;
  id: string;
  provider: string;
  price: { in: number; out: number; updated: string };
  contextWindow: number;
}

export interface DecisionInput {
  context: string;
  question: string;
}

export interface RoutePreview {
  slot: string;
  model: string;
  provider: string;
  reason: string;
  estPromptTokens: number;
  contextChars: number;
  questionChars: number;
}

export interface DecisionResult {
  id: string;
  answer: Answer;
  confidence: number | null;
  model: string;
  provider: string;
  latencyMs: number;
  usage: TokenUsage;
  costUsd: number;
}

export interface DecisionTrace {
  id: string;
  ts: string;
  input: {
    context: string;
    question: string;
    contextChars: number;
    questionChars: number;
  };
  route: {
    slot: string;
    model: string;
    provider: string;
    reason: string;
  };
  prompt: {
    system: string;
    user: string;
  };
  raw: {
    content: string;
    reasoning: string;
    finishReason: string | null;
    usage: TokenUsage;
  };
  answer: Answer | null;
  answerSource: "content" | "reasoning" | null;
  confidence: number | null;
  latencyMs: number;
  costUsd: number;
  error?: string;
}

export interface DecisionTraceSummary {
  id: string;
  ts: string;
  question: string;
  answer: Answer | null;
  confidence: number | null;
  model: string;
  provider: string;
  latencyMs: number;
  answerSource: "content" | "reasoning" | null;
}
