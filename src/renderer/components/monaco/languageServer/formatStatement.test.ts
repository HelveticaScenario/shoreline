import { describe, expect, test } from 'vitest';
// First, so that its mocks reach what the rest import.
import {
    PATCH,
    editor,
    running,
    server,
    start,
} from './__tests__/clientHarness';
import type { FormatStatementParams } from '../../../../lsp/protocol';
import { FORMAT_STATEMENT_REQUEST } from '../../../../shared/languageTooling';
import { Refusal } from './__tests__/fakeLanguageServer';
import { requestStatementFormat } from './formatStatement';

const SONG = "bass: $saw('c2')\nlead:  $sine('c4')\n";
/** The offset of `$sine` on the second line. */
const SINE = SONG.indexOf('$sine');

/** The song open in an editor, and the server's answer to a format request
 *  for the version it asks about. */
const opened = async (answer: (params: FormatStatementParams) => unknown) => {
    const model = editor.addModel(PATCH, SONG);
    start();
    await running();
    server.answers.set(FORMAT_STATEMENT_REQUEST, answer);
    return model;
};

/** Removes the second space after `lead:`. */
const extraSpace = ({ position, textDocument }: FormatStatementParams) => ({
    edits:
        position.line === 1 && position.character === 7
            ? [
                  {
                      newText: '',
                      range: {
                          end: { character: 7, line: 1 },
                          start: { character: 6, line: 1 },
                      },
                  },
              ]
            : [],
    version: textDocument.version,
});

describe('requestStatementFormat', () => {
    test('gives the edits for the statement at an offset', async () => {
        const song = await opened(extraSpace);
        const edits = await requestStatementFormat(song.model, SINE);
        song.model.applyEdits(edits!);
        expect(song.text()).toBe("bass: $saw('c2')\nlead: $sine('c4')\n");
    });

    test('drops an answer the text has moved past', async () => {
        const song = await opened((params) => {
            song.type(0, ' ');
            return extraSpace(params);
        });
        expect(await requestStatementFormat(song.model, SINE)).toBeNull();
    });

    test('drops an answer for another version', async () => {
        const song = await opened((params) => ({
            ...extraSpace(params),
            version: params.textDocument.version + 1,
        }));
        expect(await requestStatementFormat(song.model, SINE)).toBeNull();
    });

    test('is null with nothing to format', async () => {
        const song = await opened(() => null);
        expect(await requestStatementFormat(song.model, SINE)).toBeNull();
    });

    test('is null when the server refuses', async () => {
        const song = await opened(() => new Refusal('the server stopped'));
        expect(await requestStatementFormat(song.model, SINE)).toBeNull();
    });

    test('asks nothing with no server', async () => {
        const song = editor.addModel(PATCH, SONG);
        expect(await requestStatementFormat(song.model, SINE)).toBeNull();
        expect(server.received).toEqual([]);
    });
});
