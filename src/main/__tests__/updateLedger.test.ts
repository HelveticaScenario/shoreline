import { describe, expect, it } from 'vitest';
import { applyLiveControl, registryFor } from '../committedSlots';
import {
    ledgerWithEngine,
    snapshotsOf,
    submit,
    textsOf,
} from './updateLedgerFixture';

const BASE = { bass: 'b1', drums: 'd1', lead: 'l1' };
/** No audition holds a return point. */
const NO_AUDITION = { returnPoint: () => null };

/** A ledger playing whole run 1 of `BASE`. */
function playing() {
    const fixture = ledgerWithEngine();
    submit(fixture.ledger, 1, snapshotsOf(BASE), 'all');
    fixture.engine.settle(1, 'applied');
    return fixture;
}

const played = (ledger: ReturnType<typeof playing>['ledger']) =>
    textsOf(ledger.played()!.snapshots);

describe('UpdateLedger', () => {
    it('plans against a waiting slot run and plays it once its slot fires', () => {
        const { engine, ledger } = playing();
        submit(ledger, 2, snapshotsOf({ ...BASE, bass: 'b2' }), ['bass']);

        expect(textsOf(ledger.latestSubmitted('song'))).toEqual({
            ...BASE,
            bass: 'b2',
        });
        expect(played(ledger)).toEqual(BASE);

        engine.settle(2, 'applied', ['bass']);
        expect(played(ledger)).toEqual({ ...BASE, bass: 'b2' });
    });

    it('plays a later slot run that fires first without the earlier one', () => {
        const { engine, ledger } = playing();
        submit(ledger, 2, snapshotsOf({ ...BASE, bass: 'b2' }), ['bass']);
        submit(ledger, 3, snapshotsOf({ ...BASE, bass: 'b2', drums: 'd2' }), [
            'drums',
        ]);

        engine.settle(3, 'applied', ['drums']);
        expect(played(ledger)).toEqual({ ...BASE, drums: 'd2' });
        expect(ledger.played()!.source).toBe('b1\n;\nd2\n;\nl1');

        engine.settle(2, 'applied', ['bass']);
        expect(played(ledger)).toEqual({ ...BASE, bass: 'b2', drums: 'd2' });
        expect(ledger.played()!.source).toBe('b2\n;\nd2\n;\nl1');
    });

    it('falls back to what plays when the run that superseded a slot is cancelled', () => {
        const { engine, ledger } = playing();
        submit(ledger, 2, snapshotsOf({ ...BASE, bass: 'b2', lead: 'l2' }), [
            'bass',
            'lead',
        ]);
        submit(ledger, 3, snapshotsOf({ ...BASE, bass: 'b3', lead: 'l2' }), [
            'bass',
        ]);
        engine.settle(2, 'applied', ['lead']);
        engine.settle(3, 'cancelled');

        expect(played(ledger)).toEqual({ ...BASE, lead: 'l2' });
        expect(textsOf(ledger.latestSubmitted('song'))).toEqual({
            ...BASE,
            lead: 'l2',
        });
    });

    it('keeps a slot a run changed without sending once the run applied', () => {
        const { engine, ledger } = playing();
        submit(ledger, 2, snapshotsOf({ ...BASE, bass: 'b2', drums: 'd2' }), [
            'bass',
        ]);
        engine.settle(2, 'applied', ['bass']);

        expect(played(ledger)).toEqual({ ...BASE, bass: 'b2', drums: 'd2' });
    });

    it('replaces every slot with a whole run once it applies', () => {
        const { engine, ledger } = playing();
        submit(ledger, 2, snapshotsOf({ ...BASE, bass: 'b2' }), ['bass']);
        submit(ledger, 3, snapshotsOf({ pad: 'p1' }), 'all');
        engine.settle(2, 'applied', ['bass']);

        expect(played(ledger)).toEqual({ ...BASE, bass: 'b2' });
        engine.settle(3, 'applied');
        expect(played(ledger)).toEqual({ pad: 'p1' });
        expect(ledger.played()!.source).toBe('p1');
    });

    it('plans a buffer from nothing while another buffer leads', () => {
        const { ledger } = playing();
        submit(ledger, 2, snapshotsOf({ pad: 'p1' }), 'all', 'other');

        expect(registryFor(ledger, 'song', NO_AUDITION).snapshots.size).toBe(0);
        expect(
            textsOf(registryFor(ledger, 'other', NO_AUDITION).snapshots),
        ).toEqual({
            pad: 'p1',
        });
        expect(ledger.baseline().sourceId).toBe('song');
    });

    it('holds nothing once cleared', () => {
        const { ledger } = playing();
        ledger.clear();

        expect(ledger.played()).toBeNull();
        expect(ledger.baseline()).toEqual({ patchGraph: null, sourceId: null });
    });

    it('commits a live control into what plays and the runs waiting, not a cancelled one', () => {
        const { engine, ledger } = ledgerWithEngine();
        const slider = (value: number) =>
            `const cut = $slider('cut', ${value}, 100, 2000)`;
        const texts = (value: number, bass: string) => ({
            'const:cut': slider(value),
            bass,
        });
        submit(ledger, 1, snapshotsOf(texts(500, "bass: $saw('c2')")), 'all');
        engine.settle(1, 'applied');
        submit(ledger, 2, snapshotsOf(texts(500, "bass: $saw('e2')")), [
            'bass',
        ]);
        submit(ledger, 3, snapshotsOf(texts(500, "bass: $saw('g2')")), [
            'bass',
        ]);
        engine.settle(3, 'cancelled');

        applyLiveControl(
            ledger,
            { isAudition: () => false },
            {
                bufferPath: 'song.sl',
                group: ['cut'],
                kind: 'slider',
                label: 'cut',
                value: 900,
            },
            {},
        );

        expect(ledger.played()!.source).toContain(slider(900));
        expect(textsOf(ledger.latestSubmitted('song'))).toEqual(
            texts(900, "bass: $saw('e2')"),
        );
        engine.settle(2, 'applied', ['bass']);
        expect(ledger.played()!.source).toContain(slider(900));
    });
});
