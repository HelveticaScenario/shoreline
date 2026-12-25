// The playing step stays highlighted on every peer when one of them formats
// the patch, whichever lines that joins or splits, or edits another step.
import type { editor } from 'monaco-editor';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { LineIndex } from '@shoreline/lang';
import { formatShorelineText, minimalTextEdits } from '../../../lsp/formatting';
import { resolvePrettierOptions } from '../../../shared/dsl/prettierOptions';
import { highlights, realTextModel } from '../../app/__tests__/textModel';
import { startModuleStatePolling } from '../../components/monaco/moduleStateTracking';
import { toMonacoEdit } from '../../components/monaco/positions';
import type { YjsModelBinding } from '../yjsModelBinding';
import { bindingOver, flushMicrotasks } from './bindingHarness';

const FILE = 'song.sl';

/** Two peers of a session with `source` open, each edit reaching both. */
async function twoPeers(source: string) {
    const doc = new Y.Doc();
    doc.getText('content').insert(0, source);
    const state = Y.encodeStateAsUpdate(doc);
    const bindings: YjsModelBinding[] = [];
    const peers = [0, 1].map((index) => {
        const { model, type } = realTextModel(source);
        let applyingRemote = false;
        const binding = bindingOver(
            { [FILE]: model },
            {
                getDocState: async () => state,
                isConnected: () => true,
                onApplyingRemoteChange: (applying) => {
                    applyingRemote = applying;
                },
                sendUpdate: (path, update) =>
                    bindings[1 - index].applyRemoteUpdate(path, update),
            },
        );
        bindings.push(binding);
        binding.attachModel(FILE, model);
        model.onDidChangeContent(({ changes }) => {
            if (!applyingRemote) {
                binding.applyLocalChanges(FILE, changes);
            }
        });
        return { model, type, undo: () => binding.undo(FILE) };
    });
    await flushMicrotasks();
    return peers;
}

/** Formats `model` with the edits the editor's Format Document makes. */
async function format(model: editor.ITextModel): Promise<string> {
    const text = model.getValue();
    const formatted = await formatShorelineText(text, resolvePrettierOptions());
    const edits = minimalTextEdits(
        { lines: new LineIndex(text), text },
        formatted,
    );
    model.pushEditOperations(
        null,
        edits.map((edit) => ({
            ...toMonacoEdit(edit),
            forceMoveMarkers: true,
        })),
        () => null,
    );
    expect(model.getValue()).toBe(formatted);
    expect(formatted).not.toBe(text);
    return formatted;
}

const PATTERN = '0 1 4';
/** Where the last step of the one pattern in `text` is. */
const step = (text: string) => [[text.indexOf(PATTERN) + 4, '4']];

/** Polls a run of `source` that plays the step at `played` of `pattern`. */
function play(
    model: editor.ITextModel,
    source: string,
    pattern = PATTERN,
    played: [number, number] = [4, 5],
) {
    const start = source.indexOf(pattern) - 1;
    const state = {
        all_spans: [
            [0, 1],
            [2, 3],
            [4, 5],
        ],
        source: pattern,
        spans: [played],
    };
    return startModuleStatePolling({
        getModel: () => model,
        getModuleStates: async () => ({
            seq: { param_spans: { pattern: state } },
        }),
        stepLocations: {
            interpolations: {},
            literals: {
                seq: { pattern: { end: start + pattern.length + 2, start } },
            },
            source,
        },
    });
}

const poll = () => vi.advanceTimersByTimeAsync(50);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe.each([
    ['joins lines', "bass: $saw(\n  $cycle('0 1 4'),\n)\n"],
    [
        'splits a line',
        "bass: $saw($cycle('0 1 4').add($sine('4hz').range(0, 1))).lpf($sine('4hz').range(200, 2000), 3).amp($perc($clock.beat))\n",
    ],
    ['changes quotes', 'bass:   $saw( $cycle("0 1 4") )\n'],
    [
        'reflows two statements that print the same values',
        "a: $saw(\n'0 1 5' , 1)\nb:   $saw(\n  $cycle( '0 1 4' ), 1 ,\n)\n",
    ],
])('a format that %s', (_, source) => {
    test('keeps the step while it plays, and through its undo', async () => {
        const [mine, theirs] = await twoPeers(source);
        const stops = [play(mine.model, source), play(theirs.model, source)];
        await poll();
        expect(highlights(mine.model)).toEqual(step(source));

        const formatted = await format(mine.model);
        await poll();
        expect(theirs.model.getValue()).toBe(formatted);
        expect(highlights(mine.model)).toEqual(step(formatted));
        expect(highlights(theirs.model)).toEqual(step(formatted));

        mine.undo();
        await poll();
        expect(theirs.model.getValue()).toBe(source);
        expect(highlights(mine.model)).toEqual(step(source));
        expect(highlights(theirs.model)).toEqual(step(source));
        stops.forEach((stop) => stop());
    });

    test('places the step of a run that waited for its bar', async () => {
        const [mine, theirs] = await twoPeers(source);
        const formatted = await format(mine.model);
        const stops = [play(mine.model, source), play(theirs.model, source)];
        await poll();
        expect(highlights(mine.model)).toEqual(step(formatted));
        expect(highlights(theirs.model)).toEqual(step(formatted));
        stops.forEach((stop) => stop());
    });
});

test.each<[what: string, played: [number, number], isLeft: boolean]>([
    ['goes dark', [0, 1], false],
    ['leaves the like one after it lit', [2, 3], true],
])('a step a peer deletes %s on both', async (_, played, isLeft) => {
    const source = "bass: $saw($cycle('0 0 4'))\n";
    const start = source.indexOf('0 0 4');
    const [mine, theirs] = await twoPeers(source);
    const models = [mine.model, theirs.model];
    const stops = models.map((model) => play(model, source, '0 0 4', played));
    await poll();
    mine.type(start, '', start + 2);
    await poll();
    const left = isLeft ? [[start, '0']] : [];
    expect(models.map(highlights)).toEqual([left, left]);
    mine.undo();
    await poll();
    const all = [[start + played[0], '0']];
    expect(models.map(highlights)).toEqual([all, all]);
    stops.forEach((stop) => stop());
});

test('a model brought back to its shared text keeps the step', async () => {
    const source = "bass: $saw($cycle('0 1 4'))\nlead: $sine('c4')\n";
    const { model } = realTextModel(source);
    const binding = bindingOver({ [FILE]: model });
    binding.attachModel(FILE, model);
    model.applyEdits([
        {
            range: model.getFullModelRange(),
            text: `// astray\n${source}`,
        },
    ]);
    const stop = play(model, source);
    await poll();
    expect(highlights(model)).toEqual(step(model.getValue()));
    binding.resyncModel(FILE);
    await poll();
    expect(model.getValue()).toBe(source);
    expect(highlights(model)).toEqual(step(source));
    stop();
});
