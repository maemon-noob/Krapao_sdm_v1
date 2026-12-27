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

export interface ChoiceInput {
  context: string;
  question: string;
  choices: string[];
}

export interface ChoiceResult {
  id: string;
  mode: "choice";
  choice: string;
  /** 0-based index into the submitted `choices` array. */
  index: number;
  confidence: number | null;
  model: string;
  provider: string;
  latencyMs: number;
  usage: TokenUsage;
  costUsd: number;
}

export interface ModelSpec {
  slot: string;
  id: string;
  provider: string;
  price: { in: number; out: number; updated: string };
  contextWindow: number;
}

export interface RoutePreview {
  slot: string;
  model: string;
  provider: string;
  reason: string;
  estPromptTokens: number;
  contextChars: number;
  questionChars: number;
  choiceCount: number;
}

export interface DecisionTrace {
  id: string;
  ts: string;
  mode: "choice";
  input: {
    context: string;
    question: string;
    contextChars: number;
    questionChars: number;
    choices: string[];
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
  answerSource: "content" | "reasoning" | null;
  /** The picked option and its 0-based index. */
  choice: { text: string; index: number } | null;
  confidence: number | null;
  latencyMs: number;
  costUsd: number;
  error?: string;
}

export interface DecisionTraceSummary {
  id: string;
  ts: string;
  mode: "choice";
  question: string;
  choice: string | null;
  confidence: number | null;
  model: string;
  provider: string;
  latencyMs: number;
  answerSource: "content" | "reasoning" | null;
}
