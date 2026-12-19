import { describe, expect, it } from 'vitest';
import { assembleSnapshots } from '../../dsl/slotRegistry';
import {
    ledgerWithEngine,
    snapshotsOf,
    submit,
} from '../../__tests__/updateLedgerFixture';
import { HistoryRecorder } from '../historyRecorder';
import type { HeadNode } from '../historyRecorderTypes';
import type { PatchHistory } from '../historyStore';
import { SoundingNode } from '../soundingNode';
import { MemoryStore } from './historyRecorderModel';

const history = (rootId: string): PatchHistory => ({
    rootId,
    saveHead: null,
    updateHead: null,
});
const node = (id: string): HeadNode => ({ id, src: id });

describe('SoundingNode', () => {
    it('reports each history whose view a move changes', () => {
        const moved: string[] = [];
        const sounding = new SoundingNode((h) => moved.push(h.rootId));
        const a = history('a');
        const b = history('b');
        sounding.set({ history: a, node: node('a1') });
        sounding.set({ history: a, node: node('a1') });
        sounding.set({ history: a, node: node('a2') });
        sounding.set({ history: b, node: node('b1') });
        sounding.set(null);
        sounding.set(null);
        expect(moved).toEqual(['a', 'a', 'a', 'b', 'b']);
        expect(sounding.get()).toBeNull();
    });

    it('answers for the history it plays only', () => {
        const sounding = new SoundingNode(() => {});
        const a = history('a');
        sounding.set({ history: a, node: node('a1') });
        expect(sounding.in(a)).toEqual(node('a1'));
        expect(sounding.in(history('b'))).toBeNull();
    });
});

const FILE = '/ws/a.sl';
const DISK = new Map([[FILE, assembleSnapshots(snapshotsOf({ x: 'x=0' }))]]);

describe('HistoryRecorder sounding', () => {
    function setup() {
        const { engine, ledger } = ledgerWithEngine();
        const store = new MemoryStore(DISK);
        const recorder = new HistoryRecorder({
            ledger,
            transport: () => ({ bar: 1, bpm: 120 }),
        });
        recorder.setStore(store);
        let nextId = 1;
        const land = async (x: string, plays?: HeadNode) => {
            const id = nextId++;
            recorder.noteSubmitted(id, {
                filePath: FILE,
                sourceId: 'a',
                ...(plays ? { plays } : {}),
            });
            submit(ledger, id, snapshotsOf({ x }), 'all', 'a');
            engine.settle(id, 'applied');
            ledger.played();
            await recorder.flush();
        };
        return { land, store };
    }

    it('tells the window when an audition or Back moves what sounds without a write', async () => {
        const { land, store } = setup();
        await land('x=1');
        await land('x=2');
        const [first] = store.updates(FILE);
        const written = store.records().length;
        store.changes.length = 0;
        await land('x=1', first);
        expect(store.changes).toEqual([FILE]);
        await land('x=2');
        expect(store.changes).toEqual([FILE, FILE]);
        expect(store.records()).toHaveLength(written);
    });
});
