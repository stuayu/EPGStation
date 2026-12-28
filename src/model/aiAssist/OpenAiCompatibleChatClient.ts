import axios from 'axios';
import { injectable } from 'inversify';
import IAiAssistProvider, { AiAssistProviderOptions, AiAssistProviderResult } from './IAiAssistProvider';

export class OpenAiCompatibleProviderError extends Error {
    constructor(
        message: string,
        public readonly status: number | null = null,
        public readonly retryAfter: string | null = null,
    ) {
        super(message);
        this.name = 'OpenAiCompatibleProviderError';
    }
}

/** Shared OpenAI-compatible Chat Completions transport used by series extraction and C7. */
@injectable()
export default class OpenAiCompatibleChatClient implements IAiAssistProvider {
    public async complete(options: AiAssistProviderOptions): Promise<AiAssistProviderResult> {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (typeof options.apiKey === 'string' && options.apiKey !== '')
            headers.Authorization = `Bearer ${options.apiKey}`;

        try {
            const response = await axios.post(
                `${options.url.replace(/\/+$/u, '')}/chat/completions`,
                {
                    model: options.model,
                    messages: options.messages,
                    temperature: 0,
                    max_tokens: options.maxTokens,
                    stream: false,
                    reasoning: { enabled: false },
                },
                { headers, timeout: options.timeoutMs, maxRedirects: 0 },
            );
            const choice = response.data?.choices?.[0];
            const content = choice?.message?.content;
            const reasoning = typeof choice?.message?.reasoning === 'string' ? choice.message.reasoning : null;
            if (
                (typeof content !== 'string' || content.length === 0) &&
                (reasoning === null || reasoning.length === 0)
            ) {
                throw new OpenAiCompatibleProviderError('AiAssistInvalidProviderResponse');
            }
            if (
                (typeof content === 'string' && content.length > 20000) ||
                (reasoning !== null && reasoning.length > 20000)
            ) {
                throw new OpenAiCompatibleProviderError('AiAssistInvalidProviderResponse');
            }
            return {
                content: typeof content === 'string' ? content : '',
                reasoning,
                finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null,
                promptTokens: Number.isSafeInteger(response.data?.usage?.prompt_tokens)
                    ? response.data.usage.prompt_tokens
                    : null,
                completionTokens: Number.isSafeInteger(response.data?.usage?.completion_tokens)
                    ? response.data.usage.completion_tokens
                    : null,
            };
        } catch (error: unknown) {
            if (error instanceof OpenAiCompatibleProviderError) throw error;
            const response = (error as { response?: { status?: unknown; headers?: Record<string, unknown> } })
                ?.response;
            const status = Number.isSafeInteger(response?.status) ? (response?.status as number) : null;
            const retryAfterValue = response?.headers?.['retry-after'];
            const retryAfter = typeof retryAfterValue === 'string' ? retryAfterValue : null;
            throw new OpenAiCompatibleProviderError(
                status === null ? 'AiAssistProviderUnavailable' : `AiAssistProviderHttpError:${status}`,
                status,
                retryAfter,
            );
        }
    }
}
