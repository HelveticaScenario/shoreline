import { expect, test } from 'vitest';
import { rethrowInvokeError } from '../invokeError';

test.each([
    [
        "Error invoking remote method 'modular:session:playback-run': Error: .scope has no `msPerFrame` option (line 51)",
        '.scope has no `msPerFrame` option (line 51)',
    ],
    [
        "Error invoking remote method 'modular:fs:read': TypeError: bad path",
        'TypeError: bad path',
    ],
    ['Error: a message of its own', 'Error: a message of its own'],
])('%s reads as the handler threw it', (raw, shown) => {
    expect(() => rethrowInvokeError(new Error(raw))).toThrow(
        expect.objectContaining({ message: shown }),
    );
});
