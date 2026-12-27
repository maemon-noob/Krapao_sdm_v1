/**
 * One adapter that speaks the OpenAI Chat Completions wire format.
 *
 * One POST per decision. Redirects, non-2xx responses, malformed JSON and
 * timeouts are terminal errors — never retried and never masked.
 */
import type { ChatParams, ChatResult, ProviderAdapter, TokenUsage } from "../types.js";

export interface OpenAICompatibleOptions {
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly code: "provider_unconfigured" | "provider_timeout" | "provider_upstream" | "provider_invalid",
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export class OpenAICompatibleAdapter implements ProviderAdapter {
  constructor(
    readonly name: string,
    private readonly opts: OpenAICompatibleOptions,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.opts.baseUrl);
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      "content-type": "application/json",
      ...this.opts.headers,
    };
    if (this.opts.apiKey) h["authorization"] = `Bearer ${this.opts.apiKey}`;
    return h;
  }

  private url(): string {
    return `${this.opts.baseUrl!.replace(/\/$/, "")}/chat/completions`;
  }

  private body(params: ChatParams): string {
    const body: Record<string, unknown> = {
      model: params.model,
      messages: params.messages,
      stream: false,
    };
    if (params.temperature !== undefined) body["temperature"] = params.temperature;
    if (params.maxTokens !== undefined) body["max_tokens"] = params.maxTokens;
    if (params.reasoningEffort !== undefined) body["reasoning_effort"] = params.reasoningEffort;
    return JSON.stringify(body);
  }

  private signal(): AbortSignal {
    return AbortSignal.timeout(this.opts.timeoutMs ?? 120_000);
  }

  private isTimeout(err: unknown): boolean {
    return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
  }

  async chat(params: ChatParams): Promise<ChatResult> {
    if (!this.opts.baseUrl) {
      throw new ProviderError("provider is not configured", "provider_unconfigured");
    }

    let response: Response;
    try {
      response = await fetch(this.url(), {
        method: "POST",
        redirect: "error",
        headers: this.headers(),
        body: this.body(params),
        signal: this.signal(),
      });
    } catch (error) {
      if (this.isTimeout(error)) {
        throw new ProviderError(`${this.name} request timed out`, "provider_timeout");
      }
      throw new ProviderError(`${this.name} transport error`, "provider_upstream");
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new ProviderError(`${this.name} ${response.status}: upstream request rejected`, "provider_upstream");
    }

    let json: {
      choices?: {
        message?: { content?: string | null; reasoning_content?: string | null };
        finish_reason?: string;
      }[];
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
      };
    };
    try {
      json = (await response.json()) as typeof json;
    } catch (error) {
      throw new ProviderError(
        this.isTimeout(error) ? "upstream timed out" : "invalid upstream JSON",
        "provider_invalid",
      );
    }

    const choice = json?.choices?.[0];
    const message = choice?.message;
    if (!message) throw new ProviderError("invalid upstream choice", "provider_invalid");
    if (message.content != null && typeof message.content !== "string") {
      throw new ProviderError("invalid upstream content", "provider_invalid");
    }

    const text = message.content ?? "";
    const reasoning = typeof message.reasoning_content === "string" ? message.reasoning_content : undefined;
    const usage: TokenUsage = {
      in: json.usage?.prompt_tokens ?? estimateTokens(params.messages.map((m) => m.content).join("\n")),
      out: json.usage?.completion_tokens ?? estimateTokens(text),
    };

    const result: ChatResult = {
      text,
      usage,
      raw: json,
    };
    if (reasoning) result.reasoning = reasoning;
    if (choice?.finish_reason) result.finishReason = choice.finish_reason;
    return result;
  }
}
