import { DiagnosticCategory } from 'typescript-7/async';
import { expect, test } from 'vitest';
import { parseShoreline } from '@shoreline/lang';
import type { CompileForRuntimeRequest } from '../protocol';
import { emittedPatch, lowerPatch } from '../runtimeCompiler';
import { client, startClient } from './sharedClient';

startClient();

function compile(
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

test('compileForRuntime emits runnable JS, V3 SourceMap, and the track labels', async () => {
    const uri = 'file:///patch-compile.sl';
    const src = `kick: $saw($slider('freq', 220, 50, 1000))`;
    client.open(uri, src, 1);

    const res = await compile(src, { uri });
    if (res.status !== 'ok') {
        throw new Error(JSON.stringify(res));
    }
    expect(res.compiled.jsCode).toContain('__sl_track');
    expect(res.compiled.jsCode).not.toContain('use strict');
    expect(res.compiled.jsCode).not.toContain('sourceMappingURL');
    expect(res.compiled.sourceMapText).toBeTruthy();
    expect(res.compiled.trackCallSpans.map((s) => s.label.name)).toEqual([
        'kick',
    ]);
    client.close(uri);
});

test('code that cannot run is refused though TypeScript emits it', async () => {
    const source = 'a: 1\nconst A = class { override m() {} }';
    expect(await compile(source)).toMatchObject({
        diagnostics: [{ code: 'SL1000', start: source.indexOf('override') }],
        status: 'refused',
    });
});

test('the text of the request is compiled, whatever the open document holds', async () => {
    const uri = 'file:///stale.sl';
    client.open(uri, 'a: 1', 1);
    const res = await compile('b: 2', { uri });
    client.close(uri);
    expect(res).toMatchObject({
        compiled: {
            source: 'b: 2',
            trackCallSpans: [{ label: { name: 'b' } }],
        },
        status: 'ok',
    });
});

test('errors of the emit refuse a patch, and warnings do not', () => {
    const source = 'const a = 1';
    const result = lowerPatch(parseShoreline(source), []);
    if (result.status !== 'ok') {
        throw new Error(result.status);
    }
    const emitWith = (category: DiagnosticCategory) =>
        emittedPatch(result.patch, {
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
        compiled: { jsCode: 'x', sourceMapText: '{}' },
        status: 'ok',
    });
});

test('code lowered by the caller is refused at offsets in that code', async () => {
    const source = 'let a = 1;\nlet b = (;';
    const res = await client.server.compileForRuntime({
        preLowered: true,
        requestId: 'r2',
        source,
        type: 'compileForRuntime',
    });
    if (res.status !== 'refused') {
        throw new Error(JSON.stringify(res));
    }
    expect(res.diagnostics[0].start).toBeGreaterThanOrEqual(
        source.indexOf('('),
    );
    expect(res.diagnostics[0].start).toBeLessThanOrEqual(source.length);
});
