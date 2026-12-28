export interface AiAssistChatMessage {
    role: 'system' | 'user';
    content: string;
}

export interface AiAssistProviderOptions {
    url: string;
    model: string;
    apiKey?: string;
    timeoutMs: number;
    maxTokens: number;
    messages: AiAssistChatMessage[];
}

export interface AiAssistProviderResult {
    content: string;
    reasoning: string | null;
    finishReason: string | null;
    promptTokens: number | null;
    completionTokens: number | null;
}

export default interface IAiAssistProvider {
    complete(options: AiAssistProviderOptions): Promise<AiAssistProviderResult>;
}
