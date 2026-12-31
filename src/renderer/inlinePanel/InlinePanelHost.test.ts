import { describe, expect, it, vi } from 'vitest';
import { paramOps } from '../../shared/paramOps';
import { blankPanel, type WritablePanel } from './codeWriter';
import { InlinePanelHost } from './InlinePanelHost';
import type { PanelSetup } from './panelSetup';

// Panels here write no code, so the editor stays out.
vi.mock('../app/editGesture', () => ({ gestureOn: () => null }));

type Panel = WritablePanel & { params: { value: number; list?: unknown[] } };

/** A host whose `edit` leaves an edit pending, which is sent (with no ops)
 *  the next time the panels settle. */
class TestHost extends InlinePanelHost<Panel> {
    pending: number | null = null;
    readonly getModuleStates;

    constructor(
        getModuleParams: (ids: string[]) => Promise<Record<string, object>>,
        setModuleParam = (_sourceId: string | null) => Promise.resolve(),
    ) {
        const getModuleStates = vi.fn(() => Promise.resolve({}));
        super(
            {
                getModuleParams,
                getModuleStates,
                setModuleParam,
            },
            {
                defsOf: () => [],
                listKey: 'list',
                writer: {
                    discardPending: () => {},
                    flush: () => {},
                    sendEngineNow: () => {},
                    sendPendingEngine: (ctx) => {
                        if (this.pending !== null) {
                            this.pending = null;
                            void ctx.setModuleParam('m', '$signal', []);
                        }
                    },
                },
                zone: { className: '', height: 0 },
            },
        );
        this.getModuleStates = getModuleStates;
    }

    commit(setup: PanelSetup<Panel>): Promise<void> {
        return this.commitPanels(setup, (panel, _def, _index, params) => {
            panel.params = params;
        });
    }

    /** An edit a panel makes, sent the next time the panels settle. */
    edit(value: number): void {
        this.pending = value;
    }

    panelValue(): number | undefined {
        return [...this.panels.values()][0]?.params.value;
    }

    firstPanel(): Panel | undefined {
        return [...this.panels.values()][0];
    }

    protected onModuleStates(): void {}
    protected wantsLive(): boolean {
        return true;
    }
    protected renderZone(): void {}
    protected picture() {
        return { height: () => 0, paint: () => {} };
    }
    protected newPanel(def: Panel['def']): Panel {
        return {
            ...blankPanel(),
            def,
            params: { value: 0 },
            pendingCode: new Map(),
        };
    }
}

/** The setup of a run with one panel, on module `moduleId`, whose ids
 *  `moduleIdRemap` renames from the run before, in buffer `sourceId`. */
function setupOf(
    moduleId = 'm',
    moduleIdRemap: Record<string, string> = {},
    sourceId: string | null = null,
): PanelSetup<Panel> {
    return {
        decorations: {
            clear: vi.fn(),
        } as unknown as PanelSetup<Panel>['decorations'],
        defs: [{ key: moduleId, moduleId }],
        model: null,
        moduleIdRemap,
        params: new Map([[moduleId, { value: 0 }]]),
        sourceId,
    };
}

/** A `getModuleParams` stub whose calls the test answers by hand, in call
 *  order. */
function reads() {
    const answers: ((params: Record<string, object>) => void)[] = [];
    const read = vi.fn(
        () =>
            new Promise<Record<string, object>>((resolve) => {
                answers.push(resolve);
            }),
    );
    return { answers, read };
}

describe('InlinePanelHost commit', () => {
    it('reads the engine params again when a panel sent an edit while waiting for them', async () => {
        const { answers, read } = reads();
        const host = new TestHost(read);
        const first = host.commit(setupOf());
        answers[0]({ m: { value: 0 } });
        await first;
        const committed = host.commit(setupOf());
        host.edit(6);
        answers[1]({ m: { value: 3 } });
        await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
        answers[2]({ m: { value: 6 } });
        await committed;
        expect(host.panelValue()).toBe(6);
    });

    it("sends an edit left pending to the buffer its own patch was run from, not the next one's", async () => {
        const { answers, read } = reads();
        const setModuleParam = vi.fn(() => Promise.resolve());
        const host = new TestHost(read, setModuleParam);
        const first = host.commit(setupOf('m', {}, 'a'));
        answers[0]({ m: { value: 0 } });
        await first;
        host.edit(6);
        void host.commit(setupOf('m', {}, 'b'));
        expect(setModuleParam).toHaveBeenCalledExactlyOnceWith(
            'a',
            'm',
            '$signal',
            [],
        );
    });

    it('drops the anchors of a commit a newer one supersedes', async () => {
        const { answers, read } = reads();
        const host = new TestHost(read);
        const older = setupOf();
        const first = host.commit(older);
        const second = host.commit(setupOf());
        answers[0]({ m: { value: 1 } });
        await first;
        expect(older.decorations?.clear).toHaveBeenCalled();
        answers[1]({ m: { value: 2 } });
        await second;
        expect(host.panelValue()).toBe(2);
    });

    it('records the engine params without the list they lack, so the first added item sets the whole list', async () => {
        const { answers, read } = reads();
        const host = new TestHost(read);
        const committed = host.commit(setupOf());
        answers[0]({ m: { value: 1 } });
        await committed;
        const panel = host.firstPanel()!;
        expect(panel.params.list).toEqual([]);
        expect(panel.engineParams).toEqual({ value: 1 });
        panel.params.list!.push({ gain: 3 });
        expect(paramOps(panel.engineParams, panel.params)).toEqual([
            { op: 'set', path: ['list'], value: [{ gain: 3 }] },
        ]);
    });

    it('keeps a panel on its module through the renames of a superseded commit', async () => {
        const { answers, read } = reads();
        const host = new TestHost(read);
        const first = host.commit(setupOf('m'));
        answers[0]({ m: { value: 1 } });
        await first;
        const panel = host.firstPanel()!;
        const renamed = host.commit(setupOf('n', { m: 'n' }));
        const newer = host.commit(setupOf('n'));
        answers[1]({ n: { value: 2 } });
        await renamed;
        answers[2]({ n: { value: 3 } });
        await newer;
        expect(host.firstPanel()).toBe(panel);
        expect(host.panelValue()).toBe(3);
    });

    it('reads live values for a panel out of the editor only while the performance view shows it', async () => {
        vi.stubGlobal('window', globalThis);
        vi.useFakeTimers();
        try {
            const { answers, read } = reads();
            const host = new TestHost(read);
            const committed = host.commit(setupOf());
            answers[0]({ m: { value: 1 } });
            await committed;
            await vi.advanceTimersByTimeAsync(200);
            expect(host.getModuleStates).not.toHaveBeenCalled();
            host.setWatched(true);
            await vi.advanceTimersByTimeAsync(200);
            expect(host.getModuleStates).toHaveBeenCalled();
            host.setWatched(false);
            host.getModuleStates.mockClear();
            await vi.advanceTimersByTimeAsync(200);
            expect(host.getModuleStates).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
            vi.unstubAllGlobals();
        }
    });

    it('cancels an in-flight commit when disposed', async () => {
        const { answers, read } = reads();
        const host = new TestHost(read);
        const setup = setupOf();
        const pending = host.commit(setup);
        host.dispose();
        answers[0]({ m: { value: 5 } });
        await pending;
        expect(setup.decorations?.clear).toHaveBeenCalled();
        expect(host.firstPanel()).toBeUndefined();
    });

    it('skips getModuleParams when the setup has no panels', async () => {
        const { read } = reads();
        const host = new TestHost(read);
        const empty: PanelSetup<Panel> = {
            ...setupOf(),
            defs: [],
            params: new Map(),
        };
        await host.commit(empty);
        expect(read).not.toHaveBeenCalled();
    });
});
