import { describe, expect, test } from 'vitest';
import type { LocationLink } from 'vscode-languageserver-protocol';
import { LineIndex } from '@shoreline/lang';
import { parseDocsPageUri } from '../docsIndex';
import { page } from './docsPageName';
import { client, startClient } from '../../../lsp/__tests__/sharedClient';

describe('Go to Definition', () => {
    startClient();

    let patches = 0;

    /** Where Go to Definition on the `|` in `marked` leads. */
    async function definitions(marked: string): Promise<(string | null)[]> {
        const at = marked.indexOf('|');
        const code = marked.slice(0, at) + marked.slice(at + 1);
        const uri = `file:///docs-index-${++patches}.sl`;
        client.open(uri, code);
        const links = await client.request<LocationLink[]>(
            'textDocument/definition',
            {
                position: new LineIndex(code).positionAt(at),
                textDocument: { uri },
            },
        );
        client.close(uri);
        return [
            ...new Set(links.map((l) => page(parseDocsPageUri(l.targetUri)))),
        ];
    }

    test.each([
        ["out: $saw('c3').lpf('c5')._|24db", 'module $lpf'],
        ["$enosc('c3').con|cat($sine('g3'))", 'module $enosc'],
        ["out: $saw('c3', { |fm: 1 })", 'module $saw'],
        ['out: $`c4`.saw({ |fm: 1 })', 'module $saw'],
        ["out: $saw('c3').track({ ga|in: 3 })", 'type TrackOptions'],
        ["$wavMeta('a.wav').dura|tion", 'type WavMeta'],
        ['$phase.fo|ld(1)', 'type PhaseWarp'],
        ['$v.osc(8).hs|v().out()', 'video .hsv'],
        ['$`c4`.cy|cle().saw()', 'module $cycle'],
        ['out: $c(1, 2).pi|pe((all) => all.amp(2))', 'type Collection'],
        [
            'out: [$saw(1), $saw(2)].pi|pe((all) => $mix(all))',
            'type Collection',
        ],
    ])('%s', async (marked, expected) => {
        expect(await definitions(marked)).toEqual([expected]);
    });

    test('a JavaScript name leads to no page', async () => {
        expect(await definitions('con|sole.log(1)')).toEqual([]);
    });
});
