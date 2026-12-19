import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { slotChanges } from '../../../shared/historySlots';
import { realTextModel } from '../../app/__tests__/textModel';
import { setBufferGestureHook } from '../../session/sessionBufferHooks';
import { type PullTextEdit, pullEdit } from '../../../shared/slotSplice';
import { pullSlot } from '../pullSlot';

/**
 * The default run is fixed and quick for CI. `SHORELINE_FUZZ_RUNS` raises the
 * run count for a local soak, `SHORELINE_FUZZ_SEED=random` draws a fresh seed,
 * and the `seed` and `path` a failure prints, passed back as
 * `SHORELINE_FUZZ_SEED` and `SHORELINE_FUZZ_PATH`, replay its shrunk case.
 */
const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 150);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
const SEED = SEED_ENV === 'random' ? undefined : Number(SEED_ENV);
const PATH = process.env.SHORELINE_FUZZ_PATH;

const TRACKS = ['bass', 'lead', 'pad', 'arp'];
const CONSTS = ['kick', 'hat'];
const NAMES = [...TRACKS, ...CONSTS];

const slotText = (name: string, variant: number): string =>
    CONSTS.includes(name)
        ? `const ${name} = ${variant}`
        : variant % 3 === 2
          ? `${name}: $saw('c${variant}')\n  .lpf(${variant * 100})`
          : `${name}: $saw('c${variant}')`;

const textArb = fc
    .tuple(
        fc.shuffledSubarray(NAMES),
        fc.array(fc.integer({ max: 6, min: 1 }), {
            maxLength: NAMES.length,
            minLength: NAMES.length,
        }),
        fc.array(fc.constantFrom('\n', '\n\n', '\n// note\n', ';\n'), {
            maxLength: NAMES.length,
            minLength: NAMES.length,
        }),
    )
    .map(([names, variants, seps]) =>
        names.map((name, i) => slotText(name, variants[i]) + seps[i]).join(''),
    );

const slotsOf = (text: string) => slotChanges(text, '').before;
const listOf = (text: string) =>
    slotsOf(text).map((slot) => [slot.id, slot.sourceText] as const);

function applied(text: string, edit: PullTextEdit): string {
    return text.slice(0, edit.start) + edit.text + text.slice(edit.end);
}

function checkPull(live: string, node: string, pick: number): void {
    const nodeSlots = slotsOf(node);
    if (nodeSlots.length === 0) {
        return;
    }
    const pulled = nodeSlots[pick % nodeSlots.length];
    const before = listOf(live);
    const had = before.find(([id]) => id === pulled.id);
    const edit = pullEdit(live, node, pulled.id);
    if (had?.[1] === pulled.sourceText) {
        expect(edit).toBeNull();
        return;
    }
    expect(edit).not.toBeNull();
    if (edit === null || 'refused' in edit) {
        throw new Error('a buffer whose slots all parse takes every Pull');
    }
    const after = applied(live, edit);

    const afterList = listOf(after);
    expect(afterList.find(([id]) => id === pulled.id)?.[1]).toBe(
        pulled.sourceText,
    );
    const others = (list: (readonly [string, string])[]) =>
        list.filter(([id]) => id !== pulled.id);
    expect(others(afterList)).toEqual(others(before));
    if (had) {
        expect(after.slice(edit.start, edit.start + edit.text.length)).toBe(
            pulled.sourceText,
        );
    } else {
        expect(edit.end).toBe(edit.start);
        const ids = afterList.map(([id]) => id);
        const at = ids.indexOf(pulled.id);
        const liveIds = new Set(before.map(([id]) => id));
        const order = nodeSlots.map((slot) => slot.id);
        const index = order.indexOf(pulled.id);
        const earlier = order.slice(0, index).findLast((id) => liveIds.has(id));
        const later = order.slice(index + 1).find((id) => liveIds.has(id));
        if (earlier !== undefined) {
            expect(ids[at - 1]).toBe(earlier);
        } else if (later !== undefined) {
            expect(ids[at + 1]).toBe(later);
        } else {
            expect(at).toBe(ids.length - 1);
        }
    }

    const { model, text, undo } = realTextModel(live);
    pullSlot(model, node, pulled.id);
    expect(text()).toBe(after);
    undo();
    expect(text()).toBe(live);
}

describe('pullSlot', () => {
    test('the pulled slot holds the node text, and nothing else in the buffer changes', async () => {
        await fc.assert(fc.property(textArb, textArb, fc.nat(), checkPull), {
            numRuns: NUM_RUNS,
            ...(SEED === undefined ? {} : { seed: SEED }),
            ...(PATH ? { endOnFailure: true, path: PATH } : {}),
        });
    });

    test('refuses every insertion while a buffer slot does not parse, and takes every replacement', async () => {
        await fc.assert(
            fc.property(textArb, textArb, fc.nat(), (live, node, pick) => {
                const nodeSlots = slotsOf(node);
                if (nodeSlots.length === 0) {
                    return;
                }
                const broken = `${live}\noops: $sine(\n`;
                const line = broken.split('\n').length - 1;
                const pulled = nodeSlots[pick % nodeSlots.length];
                const edit = pullEdit(broken, node, pulled.id);
                if (!slotsOf(live).some((slot) => slot.id === pulled.id)) {
                    expect(edit).toEqual({ refused: line });
                } else if (edit !== null) {
                    expect('refused' in edit).toBe(false);
                }
            }),
            {
                numRuns: NUM_RUNS,
                ...(SEED === undefined ? {} : { seed: SEED }),
                ...(PATH ? { endOnFailure: true, path: PATH } : {}),
            },
        );
    });

    test.each([
        [
            'replaces the slot in place',
            "bass: $saw('c2')\nlead: $sine('c5')\n",
            "bass: $saw('c1').lpf(400)\n",
            'track:bass',
            "bass: $saw('c1').lpf(400)\nlead: $sine('c5')\n",
        ],
        [
            'inserts after the nearest earlier slot the buffer has',
            "bass: $saw('c2') // low\nlead: $sine('c5')\n",
            "bass: $saw('c2')\npad: $sine('c4')\nlead: $sine('c5')\n",
            'track:pad',
            "bass: $saw('c2') // low\n\npad: $sine('c4')\nlead: $sine('c5')\n",
        ],
        [
            'inserts before the nearest later one when none is earlier',
            "lead: $sine('c5')\n",
            "pad: $sine('c4')\nlead: $sine('c5')\n",
            'track:pad',
            "pad: $sine('c4')\n\nlead: $sine('c5')\n",
        ],
        [
            'appends when the buffer has none of the node slots',
            "lead: $sine('c5')",
            "pad: $sine('c4')\n",
            'track:pad',
            "lead: $sine('c5')\n\npad: $sine('c4')\n",
        ],
        [
            'fills an empty buffer',
            '',
            "pad: $sine('c4')\n",
            'track:pad',
            "pad: $sine('c4')\n",
        ],
        [
            'replaces a slot that does not parse',
            "bass: $saw('c2'\nlead: $sine('c5')\n",
            "bass: $saw('c1')\nlead: $sine('c5')\n",
            'track:bass',
            "bass: $saw('c1')\nlead: $sine('c5')\n",
        ],
    ])('%s', (_case, live, node, slotId, expected) => {
        const { model, text } = realTextModel(live);
        expect(pullSlot(model, node, slotId)).toBeNull();
        expect(text()).toBe(expected);
    });

    test('refuses to insert while a buffer slot does not parse, naming its line', () => {
        const live = "bass: $saw('c2')\n\nlead: $sine(\n";
        const { model, text } = realTextModel(live);
        expect(pullSlot(model, "pad: $sine('c4')\n", 'track:pad')).toEqual({
            refused: 3,
        });
        expect(text()).toBe(live);
    });

    test('inserts a repeated call, never putting it over the buffer’s call of the same number', () => {
        const live = 'console.log(1)\nconsole.log(2)\n';
        const { model, text } = realTextModel(live);
        expect(
            pullSlot(
                model,
                'console.log(1)\nconsole.log(3)\n',
                'call:console.log#1',
            ),
        ).toBeNull();
        expect(text()).toBe(`${live}\nconsole.log(3)\n`);
    });

    test('never puts an unnamed statement over an unrelated one that shares its id', () => {
        const live = "bass: $saw('c2')\nx +\n";
        const node = "bass: $saw('c2')\nfoo bar baz\n";
        const id = (text: string) =>
            slotsOf(text).find((slot) => slot.name === null)?.id;
        expect(id(node)).toBe(id(live));
        const { model, text } = realTextModel(live);
        expect(pullSlot(model, node, id(node)!)).toEqual({ refused: 2 });
        expect(text()).toBe(live);
    });

    test('does nothing when the node lacks the slot or the buffer already holds it', () => {
        const live = "bass: $saw('c2')\n";
        expect(pullEdit(live, live, 'track:bass')).toBeNull();
        expect(pullEdit(live, live, 'track:pad')).toBeNull();
    });

    test("closes the buffer CRDT's undo step on both sides of the pull", () => {
        const { model, text, type } = realTextModel("bass: $saw('c2')\n");
        const steps: string[] = [];
        setBufferGestureHook({
            runInGesture: (_uri, _continuation, fn) => fn(),
            stopUndoCapturing: () => steps.push(text()),
        });
        try {
            type(0, '// edit\n');
            pullSlot(model, "bass: $saw('c1')\n", 'track:bass');
        } finally {
            setBufferGestureHook(null);
        }
        expect(steps).toEqual([
            "// edit\nbass: $saw('c2')\n",
            "// edit\nbass: $saw('c1')\n",
        ]);
    });
});
