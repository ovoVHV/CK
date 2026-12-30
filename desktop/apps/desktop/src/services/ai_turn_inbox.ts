import type { AiAttachment } from './ai_attachments';

export interface AiFollowUp { id: string; text: string; attachments: AiAttachment[] }

// One inbox per task. Only interrupt a model response, never a local tool,
// transaction, or the outer cancellation signal owned by the Stop button.
export class AiTurnInbox {
    private pending: AiFollowUp[] = [];
    private stream?: AbortController;
    private remaining: number;
    constructor(initialPrompt: string) { this.remaining = 12000 - initialPrompt.length; }
    get waiting() { return this.pending.length > 0; }
    insert(message: AiFollowUp) {
        if (message.text.length + 12 > this.remaining) throw Error('当前任务的补充说明已满，请改用排队发送。');
        this.remaining -= message.text.length + 12;
        this.pending.push(message);
        this.stream?.abort();
    }
    take() { return this.pending.splice(0); }
    async respond<T>(signal: AbortSignal, request: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
        signal.throwIfAborted();
        if (this.waiting) return;
        const stream = this.stream = new AbortController();
        const stop = () => stream.abort(signal.reason);
        signal.addEventListener('abort', stop, { once: true });
        try {
            const result = await request(stream.signal);
            signal.throwIfAborted();
            if (!stream.signal.aborted) return result;
        } catch (err) {
            if (signal.aborted || !stream.signal.aborted) throw err;
        } finally {
            signal.removeEventListener('abort', stop);
            this.stream = undefined;
        }
    }
}
