import type { editor } from 'monaco-editor';
import type { SessionSnapshot } from '../../shared/sessionTypes';
import { createZoneDom } from '../inlinePanel/zoneHost';
import type { PreviewSlot } from './historyPreviewDecorations';
import type { PullRefusal } from '../../shared/slotSplice';

/** What a Pull zone does and says, for each slot it offers. */
export interface PullZoneActions {
    /** Pulls `slotId` into the live buffer; the refusal, if any. */
    pull: (slotId: string) => PullRefusal | null;
    /** The claim a Pull of `slot` takes, as a sentence; null outside a session. */
    claimNote: (slot: PreviewSlot) => string | null;
}

/**
 * The claim a Pull of `slot` in session buffer `relPath` takes: the Pull is
 * the puller's edit, so like typing it takes whatever claim another player
 * holds on the slot or its settings.
 */
export function pullClaimNote(
    snapshot: SessionSnapshot,
    relPath: string,
    slot: PreviewSlot,
): string {
    const held = Object.entries(snapshot.claims?.[relPath] ?? {})
        .filter(
            ([id, claim]) =>
                (id === slot.slotId || id.startsWith(`${slot.slotId}::`)) &&
                claim.peerId !== snapshot.selfId,
        )
        .map(([, claim]) => claim.peerId);
    const holders = [...new Set(held)].map(
        (peerId) =>
            snapshot.peers.find((peer) => peer.id === peerId)?.name ??
            'another player',
    );
    if (holders.length === 0) {
        return `Claims ${slot.name} for you, as typing in it would`;
    }
    const names = holders.map((name) => `${name}'s`).join(' and ');
    const claims = holders.length === 1 ? 'claim' : 'claims';
    return `Takes ${names} ${claims} on ${slot.name}, as typing in it would`;
}

function pullTitle(slot: PreviewSlot, note: string | null): string {
    const what =
        slot.kind === 'added'
            ? `Add ${slot.name} to the buffer`
            : `Replace ${slot.name} in the buffer with this version`;
    return note === null ? what : `${what}. ${note}`;
}

const refusalText = (slot: PreviewSlot, { refused }: PullRefusal) =>
    `Line ${refused} of the buffer doesn't parse: fix it to add ${slot.name}`;

const sameSlots = (
    a: readonly PreviewSlot[],
    b: readonly PreviewSlot[],
): boolean =>
    a.length === b.length &&
    a.every(
        (slot, i) =>
            slot.slotId === b[i].slotId &&
            slot.line === b[i].line &&
            slot.kind === b[i].kind &&
            slot.name === b[i].name,
    );

/**
 * One-line view zones in the preview editor `ed`, one above each slot that
 * differs from the live buffer, each holding a Pull button for that slot.
 */
export class PullZones {
    private ids: string[] = [];
    private shown: readonly PreviewSlot[] = [];
    private buttons: { slot: PreviewSlot; button: HTMLButtonElement }[] = [];

    constructor(
        private readonly ed: editor.IStandaloneCodeEditor,
        private readonly actions: PullZoneActions,
    ) {}

    /**
     * Shows one zone per slot of `slots`. Zones already showing the same
     * slots stay, with any refusal they show and a click in progress.
     */
    show(slots: readonly PreviewSlot[]): void {
        if (sameSlots(slots, this.shown)) {
            return;
        }
        this.shown = slots;
        this.buttons = [];
        this.ed.changeViewZones((accessor) => {
            this.ids.forEach((id) => accessor.removeZone(id));
            this.ids = slots.map((slot) =>
                accessor.addZone({
                    afterLineNumber: slot.line - 1,
                    domNode: this.zoneNode(slot),
                    heightInLines: 1,
                    suppressMouseDown: true,
                }),
            );
        });
    }

    /** Updates each button's title to the claim its Pull takes now. */
    refreshTitles(): void {
        for (const { button, slot } of this.buttons) {
            const title = pullTitle(slot, this.actions.claimNote(slot));
            if (button.title !== title) {
                button.title = title;
            }
        }
    }

    dispose(): void {
        this.show([]);
    }

    private zoneNode(slot: PreviewSlot): HTMLElement {
        const dom = createZoneDom('history-pull-zone');
        const button = document.createElement('button');
        button.className = 'history-pull';
        button.textContent = `Pull ${slot.name}`;
        button.title = pullTitle(slot, this.actions.claimNote(slot));
        const refusal = document.createElement('span');
        refusal.className = 'history-pull-refusal';
        refusal.setAttribute('role', 'status');
        button.addEventListener('click', () => {
            const refused = this.actions.pull(slot.slotId);
            refusal.textContent = refused ? refusalText(slot, refused) : '';
        });
        dom.append(button, refusal);
        this.buttons.push({ button, slot });
        return dom;
    }
}
