import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { playedRunsWithEngine } from '../../__tests__/playedRunsFixture';
import { controlKeyOf } from '../historyControls';
import { HistoryRecorder } from '../historyRecorder';
import { parseLines } from '../historyRecords';
import { HistoryStore } from '../historyStore';
import { historyFilePath } from '../historyWriter';
import { historiesOf } from './historiesFixture';

let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'history-recorder-'));
});
afterEach(() => {
    fs.rmSync(root, { force: true, recursive: true });
});

describe('HistoryRecorder on disk', () => {
    it('writes the update a landing run plays and its star', async () => {
        const file = path.join(root, 'song.sl');
        fs.writeFileSync(file, 'bass: $saw("c2")');
        const { land, playedRuns, record } = playedRunsWithEngine();
        const recorder = new HistoryRecorder({
            playedRuns,
            transport: () => ({ bar: 7, bpm: 96 }),
        });
        const store = new HistoryStore(root);
        recorder.setStore(historiesOf(store));

        recorder.noteSubmitted(1, { filePath: file, sourceId: 'song' });
        record('song', 'bass: $saw("c2")', 1);
        land(1);
        playedRuns.check();
        const source = 'bass: $saw("c2")\npad: $tri("e3")';
        recorder.noteSubmitted(2, { filePath: file, sourceId: 'song' });
        record('song', source, 2);
        land(2);
        playedRuns.check();
        await recorder.star(file, source, undefined);
        await recorder.flush();

        const history = (await store.open(file))!;
        const records = parseLines(
            fs.readFileSync(
                historyFilePath(
                    path.join(root, '.shoreline'),
                    history.historyId,
                ),
                'utf8',
            ),
        );
        const [first, update] = records.filter((r) => r.t === 'u');
        expect(first).toMatchObject({ prev: null, src: 'bass: $saw("c2")' });
        expect(update).toMatchObject({
            bar: 7,
            bpm: 96,
            facets: ['+pad'],
            prev: first.id,
            src: source,
        });
        expect(records.find((r) => r.t === 'tag')).toMatchObject({
            kind: 'star',
            node: update.id,
        });
        expect(
            fs.readFileSync(
                path.join(root, '.shoreline', '.gitattributes'),
                'utf8',
            ),
        ).toContain('history/**/*.jsonl merge=union');
    });
});

describe('controlKeyOf', () => {
    const slider = {
        bufferPath: 'a.sl',
        group: ['g'],
        kind: 'slider' as const,
        label: 'cut',
        value: 1,
    };

    it('keys a control without the value it sets', () => {
        expect(controlKeyOf(slider)).toBe(
            controlKeyOf({ ...slider, value: 2 }),
        );
        expect(controlKeyOf(slider)).not.toBe(
            controlKeyOf({ ...slider, label: 'res' }),
        );
        const gain = {
            action: { type: 'gain' as const, value: 3 },
            bufferPath: 'a.sl',
            kind: 'mixer' as const,
            trackKey: 'bass',
        };
        expect(controlKeyOf(gain)).toBe(
            controlKeyOf({ ...gain, action: { type: 'gain', value: 4 } }),
        );
        expect(controlKeyOf(gain)).not.toBe(
            controlKeyOf({ ...gain, action: { type: 'pan', value: 4 } }),
        );
    });

    it('keys nothing for an edit that leaves audio alone', () => {
        expect(controlKeyOf({ ...slider, codeOnly: true })).toBeNull();
        expect(
            controlKeyOf({
                bufferPath: 'a.sl',
                collapsed: true,
                group: ['g'],
                kind: 'groupCollapse',
                label: 'g',
            }),
        ).toBeNull();
    });
});
