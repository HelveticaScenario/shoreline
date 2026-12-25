import type * as Y from 'yjs';

export interface DocTextMutation {
    filePath: string;
    beforeText: string;
    afterText: string;
    delta: Y.YTextEvent['delta'];
    /** Who made it, or null for a change no performer made. */
    author: string | null;
    /** Whether a control that `author` moved wrote it, rather than typing. */
    isControl: boolean;
}

export interface HostControlOrigin {
    kind: 'host-control';
    peerId?: string;
    isControl: boolean;
}

export function isHostControlOrigin(
    origin: unknown,
): origin is HostControlOrigin {
    return (
        typeof origin === 'object' &&
        origin !== null &&
        (origin as HostControlOrigin).kind === 'host-control'
    );
}

/** Reports every later text change of `entry`'s doc, except those made by `initOrigin`. */
export function observeTextMutations(
    text: Y.Text,
    entry: { readonly path: string },
    options: {
        initOrigin: string;
        authorOf: (origin: unknown) => string | null;
        isControl: (origin: unknown) => boolean;
        onMutation: (mutation: DocTextMutation) => void;
    },
): void {
    let lastText = text.toJSON();
    text.observe(({ delta }, { origin }) => {
        const beforeText = lastText;
        const afterText = text.toJSON();
        lastText = afterText;
        if (origin === options.initOrigin || beforeText === afterText) {
            return;
        }
        options.onMutation({
            afterText,
            author: options.authorOf(origin),
            beforeText,
            delta,
            filePath: entry.path,
            isControl: options.isControl(origin),
        });
    });
}
