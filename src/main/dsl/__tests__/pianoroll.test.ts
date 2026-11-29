import { describe, expect, test } from 'vitest';
import schemas from '@modular/core/schemas.json';
import { FIRST_LINE_COLUMN_OFFSET } from '../../../shared/dsl/spanTypes';
import { RECEIVER_SLOT } from '../../../shared/dsl/outputResolutionRule';
import { type DSLExecutionResult, executePatchScript } from '../executor';

function exec(source: string): DSLExecutionResult {
    return executePatchScript(source, schemas, {
        sampleRate: 48_000,
        workspaceRoot: '/workspace',
    });
}

function moduleOf(result: DSLExecutionResult, id: string) {
    return result.patch.modules.find((m) => m.id === id)!;
}

describe('.pianoroll()', () => {
    test('a pattern draws its own baked notes, chords named', () => {
        const source =
            "lead: $saw($`<c3:M7 a2:m7 d3:m9 g2:7^1>`.pianoroll({ color: 'rainbow' }))";
        const result = exec(source);
        expect(result.pianorolls).toHaveLength(1);
        const [roll] = result.pianorolls;
        expect(roll.kind).toBe('pattern');
        expect(roll.color).toBe('rainbow');
        expect(roll.lanes).toBe(5);
        const recorder = moduleOf(result, roll.moduleId);
        expect(recorder.moduleType).toBe('_pianoroll');
        // It spans the loop, and hears the sequencer's own velocity.
        expect(recorder.params.history).toBe(4);
        expect(recorder.params.velocity).toEqual(
            Array.from({ length: 5 }, (_, lane) =>
                expect.objectContaining({ lane, port: 'velocity' }),
            ),
        );
        expect(roll.pattern!.loopLength).toBe(4);
        expect(roll.pattern!.chords.map((c) => c.name)).toEqual([
            'c3:M7',
            'a2:m7',
            'd3:m9',
            'g2:7^1',
        ]);
    });

    test('is anchored at the call', () => {
        const source = 'const seq = $`c3 e3`\nlead: $saw(seq.pianoroll())';
        const [roll] = exec(source).pianorolls;
        const loc = roll.sourceLocation!;
        const line = source.split('\n')[loc.line - 1];
        const column =
            loc.line === 1 ? loc.column - FIRST_LINE_COLUMN_OFFSET : loc.column;
        expect(line.slice(column - 1)).toMatch(/^pianoroll\(\)/);
    });

    test('a signal records its notes through a _pianoroll', () => {
        const source = `const melody = $quantizer($sine('0.13hz').range('c3', 'c5'), 'C(major)')
lead: $sine(melody.pianoroll({ history: 4 }))`;
        const result = exec(source);
        const [roll] = result.pianorolls;
        expect(roll.kind).toBe('signal');
        expect(roll.history).toBe(4);
        expect(roll.pattern).toBeNull();
        const recorder = moduleOf(result, result.pianorolls[0].moduleId);
        expect(recorder.moduleType).toBe('_pianoroll');
        expect(recorder.params.gate).toBeUndefined();
        expect(recorder.params.velocity).toBeUndefined();
        expect(recorder.params.history).toBe(4);
    });

    test("a sequencer's roll takes its own gate", () => {
        const source =
            "lead: $saw($`c3 e3`.playhead($ramp('1hz')).pianoroll())";
        const result = exec(source);
        const [roll] = result.pianorolls;
        expect(roll.kind).toBe('signal');
        const recorder = moduleOf(result, roll.moduleId);
        type Cable = { module: string; port: string };
        const pitch = [recorder.params.pitch].flat() as Cable[];
        const gate = [recorder.params.gate].flat() as Cable[];
        expect(gate).toHaveLength(pitch.length);
        for (const cable of gate) {
            expect(cable.port).toBe('gate');
            expect(cable.module).toBe(pitch[0].module);
        }
    });

    test('any module with gate and velocity outputs lends them to its roll', () => {
        const result = exec('lead: $sine($midiCV().pianoroll())');
        const recorder = moduleOf(result, result.pianorolls[0].moduleId);
        expect(recorder.params.gate).toEqual([
            { lane: 0, module: '$midiCV-1', port: 'gate', type: 'cable' },
        ]);
        expect(recorder.params.velocity).toEqual([
            { lane: 0, module: '$midiCV-1', port: 'velocity', type: 'cable' },
        ]);
    });

    test('traces the exact pitch when asked', () => {
        const traced = exec(
            "lead: $sine($sine('c3').pianoroll({ trace: true }))",
        );
        const plain = exec("lead: $sine($sine('c3').pianoroll())");
        const recorderOf = (result: DSLExecutionResult) =>
            moduleOf(result, result.pianorolls[0].moduleId);
        expect(traced.pianorolls[0].trace).toBe(true);
        expect(recorderOf(traced).params.trace).toBe(true);
        expect(recorderOf(plain).params.trace).toBeUndefined();
        expect(() =>
            exec("lead: $sine($sine('c3').pianoroll({ trace: 'yes' }))"),
        ).toThrow(/trace is true or false/);
    });

    test('takes a velocity of its own', () => {
        const result = exec(
            "lead: $sine($sine('c3').pianoroll({ velocity: $sine('1hz').range(0, 5) }))",
        );
        const recorder = moduleOf(result, result.pianorolls[0].moduleId);
        expect([recorder.params.velocity].flat()).toEqual([
            expect.objectContaining({ port: 'output' }),
        ]);
    });

    test('reads no single output of a sequencer', () => {
        const source = 'lead: $saw($`c3 e3`.pianoroll())';
        const records = exec(source).outputResolutions;
        expect(records.filter((r) => r.slot === RECEIVER_SLOT)).toEqual([]);
    });

    test('a range pins the keys, in semitones from c4', () => {
        const source =
            "lead: $sine($`c3 e3`.pianoroll({ range: ['c3', 'c5'] }))";
        expect(exec(source).pianorolls[0].range).toEqual([-12, 12]);
    });

    test('rejects options it does not take', () => {
        expect(() =>
            exec("lead: $sine($`c3`.pianoroll({ colour: 'red' }))"),
        ).toThrow(/has no `colour` option/);
        expect(() =>
            exec("lead: $sine($`c3`.pianoroll({ range: ['c5', 'c3'] }))"),
        ).toThrow(/lowest first/);
        expect(() =>
            exec('lead: $sine($`c3`.pianoroll({ history: 0 }))'),
        ).toThrow(/history/);
        expect(() =>
            exec("lead: $sine($`c3`.pianoroll({ color: 'blue' }))"),
        ).toThrow(/'single' or 'rainbow'/);
    });
});
