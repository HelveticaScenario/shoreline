import { DiagnosticCategory } from 'typescript-7/async';
import { expect, test } from 'vitest';
import type { CompileForRuntimeRequest } from '../protocol';
import { transpiledCode } from '../runtimeCompiler';
import { client, startClient } from './sharedClient';
import { lowerForRun } from './tscCompiler';

startClient();

function transpileIn(
    source: string,
    open: Pick<CompileForRuntimeRequest, 'uri'> = {},
) {
    return client.server.compileForRuntime({
        requestId: 'r1',
        source,
        type: 'compileForRuntime',
        ...open,
    });
}

test('compileForRuntime emits runnable JS and a V3 SourceMap', async () => {
    const uri = 'file:///patch-compile.sl';
    const src = `kick: $saw($slider('freq', 220, 50, 1000))`;
    client.open(uri, src, 1);
    const run = lowerForRun(src);
    if ('status' in run) {
        throw new Error(JSON.stringify(run));
    }

    const res = await transpileIn(run.lowered.code, { uri });
    if (res.status !== 'ok') {
        throw new Error(JSON.stringify(res));
    }
    expect(res.jsCode).toContain('__sl_track');
    expect(res.jsCode).not.toContain('use strict');
    expect(res.jsCode).not.toContain('sourceMappingURL');
    expect(res.sourceMapText).toBeTruthy();
    client.close(uri);
});

test('errors of the emit refuse the code, and warnings do not', () => {
    const emitWith = (category: DiagnosticCategory) =>
        transpiledCode({
            diagnostics: [
                { category, code: 1005, end: 7, pos: 6, text: "';' expected." },
            ],
            outputText: 'x',
            sourceMapText: '{}',
        } as never);
    expect(emitWith(DiagnosticCategory.Error)).toMatchObject({
        diagnostics: [{ end: 7, message: "';' expected.", start: 6 }],
        status: 'refused',
    });
    expect(emitWith(DiagnosticCategory.Warning)).toMatchObject({
        jsCode: 'x',
        sourceMapText: '{}',
        status: 'ok',
    });
});

test('lowered code is refused at offsets in that code', async () => {
    const source = 'let a = 1;\nlet b = (;';
    const res = await transpileIn(source);
    if (res.status !== 'refused') {
        throw new Error(JSON.stringify(res));
    }
    expect(res.diagnostics[0].start).toBeGreaterThanOrEqual(
        source.indexOf('('),
    );
    expect(res.diagnostics[0].start).toBeLessThanOrEqual(source.length);
});
