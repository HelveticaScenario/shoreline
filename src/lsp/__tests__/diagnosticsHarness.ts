import { expect } from 'vitest';
import {
    DiagnosticSeverity,
    type Diagnostic,
} from 'vscode-languageserver-protocol';
import { textAt } from './cursorText';
import { client, startClient } from './sharedClient';

/** One diagnostic, with the text it is on. */
export type Found = [code: unknown, text: string, message: unknown];

/** What one server, which the test file's tests share, reports on patches. */
export function setUpDiagnostics(extension: '.sl' | '.sl2' = '.sl') {
    let opened = 0;

    startClient();

    /** Everything reported on `text`. */
    const allDiagnosticsFor = async (text: string): Promise<Diagnostic[]> => {
        const uri = `file:///patch-${opened++}${extension}`;
        client.open(uri, text);
        const items = await client.diagnostics(uri);
        client.close(uri);
        return items;
    };
    /** Everything reported on `text`, none of it about lowered code. */
    const diagnosticsFor = async (text: string): Promise<Diagnostic[]> => {
        const items = await allDiagnosticsFor(text);
        expect(JSON.stringify(items)).not.toMatch(/__sl_|__Sl[A-Z]/);
        return items;
    };
    const found = async (text: string): Promise<Found[]> =>
        (await diagnosticsFor(text)).map((item) => [
            item.code,
            textAt(text, item.range),
            item.message,
        ]);
    /** What `found` gives of `severity` or more. */
    const foundAtLeast =
        (severity: DiagnosticSeverity) =>
        async (text: string): Promise<Found[]> =>
            (await diagnosticsFor(text))
                .filter((item) => item.severity! <= severity)
                .map((item) => [
                    item.code,
                    textAt(text, item.range),
                    item.message,
                ]);
    return {
        allDiagnosticsFor,
        get client() {
            return client;
        },
        diagnosticsFor,
        /** The errors among what `found` gives. */
        errorsIn: foundAtLeast(DiagnosticSeverity.Error),
        found,
        /** The errors and warnings among what `found` gives. */
        problemsIn: foundAtLeast(DiagnosticSeverity.Warning),
    };
}
