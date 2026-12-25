import { beforeEach, vi } from 'vitest';

vi.mock('../../components/monaco/languageServer/formatStatement', () => ({
    requestStatementFormat: vi.fn(),
}));

import { requestStatementFormat } from '../../components/monaco/languageServer/formatStatement';

export { realTextModel } from './textModel';

/** The formatting a gesture's end asks for: none, unless a test gives some.
 *  A test imports this module before the code it checks. */
export const format = vi.mocked(requestStatementFormat);
beforeEach(() => {
    format.mockReset().mockResolvedValue(null);
});

/** Until the formatting a gesture's end asked for is in. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Formatting that puts a space at the start of line `line`. */
export const formatWithSpaceAt = (line: number) =>
    format.mockResolvedValue([
        {
            range: {
                endColumn: 1,
                endLineNumber: line,
                startColumn: 1,
                startLineNumber: line,
            },
            text: ' ',
        },
    ]);
