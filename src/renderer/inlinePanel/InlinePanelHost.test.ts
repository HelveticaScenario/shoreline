import { describe, expect, it, vi } from 'vitest';
import { paramOps } from '../../shared/paramOps';
import { blankPanel, type WritablePanel } from './codeWriter';
import { InlinePanelHost } from './InlinePanelHost';
import type { PanelSetup } from './panelSetup';

// Panels here write no code, so the editor stays out.
vi.mock('../app/editGesture', () => ({ gestureOn: () => null }));

type Panel = WritablePanel & { params: { value: number; list?: unknown[] } };

/** A host whose panels send `pending` as an edit when settled. */
class TestHost extends InlinePanelHost<Panel> {
    pending: number | null = null;

    constructor(
        getModuleParams: (ids: string[]) => Promise<Record<string, object>>,
    ) {
        super(
            {
                getModuleParams,
                getModuleStates: () => Promise.resolve({}),
                setModuleParam: () => Promise.resolve(),
            },
            {
                defsOf: () => [],
                listKey: 'list',
                writer: {
                    flush: () => {},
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
    }

    commit(setup: PanelSetup<Panel>): Promise<void> {
        return this.commitPanels(setup, (panel, _def, _index, params) => {
            panel.params = params;
        });
    }

    /** An edit a panel makes, sent with the next settle. */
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
        return false;
    }
    render(): void {}
    protected newPanel(def: Panel['def']): Panel {
        return {
            ...blankPanel(),
            def,
            params: { value: 0 },
            pendingCode: new Map(),
        };
    }
}

function setupOf(): PanelSetup<Panel> {
    return {
        decorations: {
            clear: vi.fn(),
        } as unknown as PanelSetup<Panel>['decorations'],
        defs: [{ key: 'm', moduleId: 'm' }],
        model: null,
        moduleIdRemap: {},
        params: new Map([['m', { value: 0 }]]),
    };
}

/** A read the test answers by hand. */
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
    it('reads the engine again when a panel sent an edit during the read', async () => {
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

    it('keeps raw engineParams when listKey is omitted so the first add sets the key', async () => {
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
