/** Only text goes in the shared text, whatever a guest's app sends. */
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHostSim, type HostSim } from './hostSim';

const SONG = 'song.sl';
const PATCH = `bass: $saw('c2').lpf($slider('cut', 800, 100, 5000))
kick: $sine('c1')`;

let sim: HostSim;
beforeEach(async () => {
    sim = await createHostSim({ [SONG]: PATCH });
});
afterEach(() => sim.host.dispose());

describe('a guest that sends more than text', () => {
    /** An update that makes a root type of its own. */
    const rootUpdate = (make: (doc: Y.Doc) => void) => {
        const doc = new Y.Doc();
        make(doc);
        return Y.encodeStateAsUpdate(doc);
    };
    const inText = (make: (text: Y.Text) => void) => () =>
        sim.edit('mal', SONG, make);

    it.each([
        ['an embed', inText((text) => text.insertEmbed(3, { x: 1 }))],
        [
            'a type in the text',
            inText((text) => text.insertEmbed(3, new Y.Text('x'))),
        ],
        ['a format', inText((text) => text.format(0, 4, { bold: true }))],
        ['an attribute', inText((text) => text.setAttribute('x', 'y'))],
        ['a carriage return', inText((text) => text.insert(3, 'x\r\n'))],
        [
            'a list in place of the text',
            () => {
                const update = rootUpdate((doc) =>
                    doc.getArray('content').insert(0, [1, 2]),
                );
                sim.send('mal', SONG, update);
            },
        ],
        [
            'another text',
            () => {
                const update = rootUpdate((doc) =>
                    doc.getText('more').insert(0, 'x'),
                );
                sim.send('mal', SONG, update);
            },
        ],
        [
            'an embed made while away',
            () => {
                const doc = new Y.Doc();
                Y.applyUpdate(doc, sim.host.getDocState(SONG)!);
                doc.getText('content').insertEmbed(3, { x: 1 });
                const encoder = encoding.createEncoder();
                syncProtocol.writeSyncStep2(encoder, doc);
                const message = encoding.toUint8Array(encoder);
                sim.host.docs.handleSyncMessage(SONG, message, 'mal');
            },
        ],
    ])('changes nothing: %s', async (_, make) => {
        const before = sim.host.getDocState(SONG);
        make();
        expect(sim.host.getDocState(SONG)).toEqual(before);
        await sim.host.commitControlIntent(
            {
                bufferPath: SONG,
                group: ['bass'],
                kind: 'slider',
                label: 'cut',
                value: 900,
            },
            'ana',
        );
        expect(sim.text(SONG)).toBe(PATCH.replace('800', '900'));
    });

    it.each<[string, (text: Y.Text) => void]>([
        ['types', (text) => text.insert(0, '// mine\n')],
        ['deletes', (text) => text.delete(0, text.length)],
    ])('is heard when it %s', (_, make) => {
        const copy = new Y.Doc();
        Y.applyUpdate(copy, sim.host.getDocState(SONG)!);
        make(copy.getText('content'));
        sim.edit('ana', SONG, make);
        expect(sim.text(SONG)).toBe(copy.getText('content').toJSON());
    });
});
