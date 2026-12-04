import { vi } from 'vitest';
import { tokensRead } from '../../lang/__tests__/tokensRead';
import type { LspTestClient } from './lspTestHarness';

/** The client through which the server asks tsc about the open `uri`. */
export async function checkerOf(client: LspTestClient, uri: string) {
    const { bridge } = client.server;
    const doc = client.server['services'].docs.get(uri)!;
    const api = await bridge.getSyncedApi(doc.virtualUri);
    return (api as any).client as {
        apiRequest(method: string): Promise<unknown>;
        sendRequestWithTiming(): Promise<unknown>;
    };
}

/** What the server does to answer a request. */
export interface AnswerWork<T> {
    answer: T;
    /** Questions to tsc. */
    questions: number;
    /** Round trips to tsc, which carry one question or many. */
    batches: number;
    /** Tokens read by every parser. */
    tokens: number;
}

/**
 * The work of answering `ask` about the open `uri` once more after a line is
 * added at its end, so that nothing loaded once for every answer counts.
 */
export async function answerWork<T>(
    client: LspTestClient,
    uri: string,
    ask: () => Promise<T>,
): Promise<AnswerWork<T>> {
    await ask();
    const { text, version } = client.document(uri);
    client.change(uri, `${text}const z = 1\n`, version + 1);
    const checker = await checkerOf(client, uri);
    const questions = vi.spyOn(checker, 'apiRequest');
    const batches = vi.spyOn(checker, 'sendRequestWithTiming');
    try {
        let answer: T | undefined;
        const tokens = await tokensRead(async () => {
            answer = await ask();
        });
        return {
            answer: answer!,
            batches: batches.mock.calls.length,
            questions: questions.mock.calls.length,
            tokens,
        };
    } finally {
        questions.mockRestore();
        batches.mockRestore();
    }
}
