// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { realTextModel } from '../../app/__tests__/textModel';
import { mount } from '../../__tests__/mount';
import type { Monaco } from '../../hooks/useCustomMonaco';

const fakes = vi.hoisted(() => ({ released: vi.fn() }));
vi.mock('../../components/monaco/exampleModels', () => ({
    acquireExampleModel: (_monaco: unknown, code: string) => ({ code }),
    releaseExampleModel: fakes.released,
}));
vi.mock('../../components/monaco/theme', () => ({
    MONACO_THEME_ID: 'modular-dark',
}));
vi.mock('../../settings/SettingsContext', () => ({
    useSettings: () => ({
        cursorStyle: 'line',
        font: 'Fira Code',
        fontLigatures: false,
        fontSize: 14,
    }),
}));
vi.mock('../../app/moduleSchemasStore', () => ({
    useModuleSchemas: () => [],
}));
vi.mock('../ReadOnlyDiffOverlay.css', () => ({}));
vi.mock('../../components/patchEditor/slotDiffHighlights.css', () => ({}));

import { runSurfaceCommand } from '../../keybindings/surfaceCommands';
import type { PreviewHighlights } from '../historyPreviewDecorations';
import { ReadOnlyDiffOverlay } from '../ReadOnlyDiffOverlay';

const LIVE = "bass: $saw('c2').lpf(800)\n";
const TEXT = "bass: $saw('c2').lpf(1200)\npad: $sine('c4')\n";

class Range {
    constructor(
        readonly startLineNumber: number,
        readonly startColumn: number,
        readonly endLineNumber: number,
        readonly endColumn: number,
    ) {}
}

function fakeMonaco() {
    const created: {
        options: Record<string, unknown>;
        decorations: unknown[];
        focus: ReturnType<typeof vi.fn>;
        dispose: ReturnType<typeof vi.fn>;
    }[] = [];
    const monaco = {
        editor: {
            create: (_host: HTMLElement, options: Record<string, unknown>) => {
                const made = {
                    decorations: [] as unknown[],
                    dispose: vi.fn(),
                    focus: vi.fn(),
                    options,
                };
                created.push(made);
                return {
                    createDecorationsCollection: () => ({
                        set: (next: unknown[]) => {
                            made.decorations = next;
                        },
                    }),
                    dispose: made.dispose,
                    focus: made.focus,
                };
            },
            OverviewRulerLane: { Left: 1 },
        },
        Range,
    } as unknown as Monaco;
    return { created, monaco };
}

function show(against: string | null) {
    const { created, monaco } = fakeMonaco();
    const live = realTextModel(LIVE);
    const shown: PreviewHighlights[] = [];
    const attachment = {
        dispose: vi.fn(),
        show: (highlights: PreviewHighlights) => shown.push(highlights),
    };
    const onClose = vi.fn();
    mount(
        <ReadOnlyDiffOverlay
            label="Test preview"
            monaco={monaco}
            liveModel={live.model}
            text={TEXT}
            against={against}
            banner={<span className="banner-text">Banner</span>}
            actions={<button>Act</button>}
            attach={() => attachment}
            onClose={onClose}
        />,
    );
    return { attachment, created, live, onClose, shown };
}

const differing = (highlights: PreviewHighlights | undefined) =>
    highlights?.differing.map((slot) => [slot.name, slot.kind]);

afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
});

describe('ReadOnlyDiffOverlay', () => {
    test('shows the text read-only and focused, under the banner, its actions and a close button', () => {
        const { created } = show(null);
        const overlay = document.querySelector('.patch-preview')!;
        expect(overlay.getAttribute('aria-label')).toBe('Test preview');
        expect(overlay.querySelector('.banner-text')?.textContent).toBe(
            'Banner',
        );
        expect(
            [...overlay.querySelectorAll('.patch-preview-actions button')].map(
                (b) => b.textContent || b.getAttribute('aria-label'),
            ),
        ).toEqual(['Act', 'Close preview']);
        expect(created[0].options).toMatchObject({
            domReadOnly: true,
            model: { code: TEXT },
            readOnly: true,
        });
        expect(created[0].focus).toHaveBeenCalled();
        expect(created[0].decorations.length).toBeGreaterThan(0);
    });

    test('diffs against the live buffer and again once its edits pause', () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { live, shown } = show(null);
        expect(differing(shown.at(-1))).toEqual([
            ['bass', 'changed'],
            ['pad', 'added'],
        ]);
        act(() => live.type(LIVE.length, "pad: $sine('c4')\n"));
        expect(shown).toHaveLength(1);
        act(() => {
            vi.runAllTimers();
        });
        expect(differing(shown.at(-1))).toEqual([['bass', 'changed']]);
    });

    test('diffs against a given text, whatever the buffer does', () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { live, shown } = show(TEXT);
        expect(differing(shown.at(-1))).toEqual([]);
        act(() => live.type(0, '// edit\n'));
        act(() => {
            vi.runAllTimers();
        });
        expect(shown).toHaveLength(1);
    });

    test('Esc and the close button call onClose; unmounting lets the editor and attachment go', () => {
        const { attachment, created, onClose } = show(null);
        act(() => {
            expect(runSurfaceCommand('shoreline.closePanel', undefined)).toBe(
                true,
            );
        });
        expect(onClose).toHaveBeenCalledTimes(1);
        act(() =>
            document
                .querySelector<HTMLElement>('[aria-label="Close preview"]')!
                .click(),
        );
        expect(onClose).toHaveBeenCalledTimes(2);
        mount(<></>);
        expect(created[0].dispose).toHaveBeenCalled();
        expect(attachment.dispose).toHaveBeenCalled();
        expect(fakes.released).toHaveBeenCalledWith(TEXT);
    });
});
