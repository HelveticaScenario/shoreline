import { describe, expect, test } from 'vitest';
import {
    ScopeChordStabilizer,
    ScopeSignalStabilizer,
} from '../scopeSignalStabilizer';

function makeInput(detectedHz: number | null, chordName: string | null = null) {
    return {
        chordName,
        detectedHz,
    };
}

describe('ScopeSignalStabilizer', () => {
    test('publishes first pitch immediately and suppresses small Hz jitter', () => {
        const stab = new ScopeSignalStabilizer();
        const first = stab.update(makeInput(130.81), 0);
        expect(first.text).toBe('130.8 Hz · c3');
        expect(first.state).toBe('detected');

        // Sub-percent jitter across 60 fps ticks stays locked to 130.8 Hz.
        for (let t = 16; t <= 400; t += 16) {
            const hz = t % 32 === 0 ? 130.92 : 130.72;
            expect(stab.update(makeInput(hz), t).text).toBe('130.8 Hz · c3');
        }
    });

    test('rejects a single-frame octave glitch and jumps cleanly on real note changes', () => {
        const stab = new ScopeSignalStabilizer();
        stab.update(makeInput(130.81), 0);
        stab.update(makeInput(130.81), 50);
        // 1-frame octave glitch right when the 150 ms publish tick arrives
        const afterGlitch = stab.update(makeInput(261.63), 160);
        expect(afterGlitch.text).toBe('130.8 Hz · c3');

        // Sustained note change to G3 (196 Hz) publishes cleanly after median settles
        stab.update(makeInput(196.0), 200);
        stab.update(makeInput(196.0), 250);
        const changed = stab.update(makeInput(196.0), 320);
        expect(changed.text).toBe('196.0 Hz · g3');
    });

    test('holds pitch across brief transient dropouts and clears after sustained dropout', () => {
        const stab = new ScopeSignalStabilizer();
        expect(stab.update(makeInput(261.63), 0).text).toBe('261.6 Hz · c4');

        // 100 ms dropout holds c4 without flashing Freq unknown.
        expect(stab.update(makeInput(null), 100).text).toBe('261.6 Hz · c4');
        expect(stab.update(makeInput(null), 200).text).toBe('261.6 Hz · c4');

        // Sustained dropout past hold window clears to Freq unknown.
        const cleared = stab.update(makeInput(null), 350);
        expect(cleared.text).toBe('Freq unknown');
        expect(cleared.state).toBe('unknown');
    });

    test('immediate publish (e.g. SINGLE capture lock) bypasses pre-freeze median and deadband', () => {
        const stab = new ScopeSignalStabilizer();
        stab.update(makeInput(261.63), 0);
        stab.update(makeInput(261.63), 50);
        stab.update(makeInput(261.63), 100);
        const locked = stab.update(
            { chordName: null, detectedHz: 440.0, immediate: true },
            110,
        );
        expect(locked.text).toBe('440.0 Hz · a4');
    });
});

describe('ScopeChordStabilizer', () => {
    test('debounces single-frame chord glitches and holds through brief dropouts', () => {
        const stab = new ScopeChordStabilizer();
        expect(stab.update('c3:M7', 0)).toBe('c3:M7');
        // Single glitch frame at 200 ms is ignored
        expect(stab.update('e3:m', 200)).toBe('c3:M7');
        // Brief dropout holds chord
        expect(stab.update(null, 250)).toBe('c3:M7');
        // Two agreeing frames of a new chord switch cleanly
        expect(stab.update('a2:m7', 300)).toBe('c3:M7');
        expect(stab.update('a2:m7', 360)).toBe('a2:m7');
        // Sustained dropout clears chord
        expect(stab.update(null, 700)).toBeNull();
    });

    test('single-frame chord dropout in ScopeSignalStabilizer does not bypass chord debounce', () => {
        const stab = new ScopeSignalStabilizer();
        expect(
            stab.update({ chordName: 'c3:M7', detectedHz: null }, 0).text,
        ).toBe('c3:M7');
        // Transient 1-frame dropout holds 'c3:M7' and keeps chord debounce state intact
        expect(
            stab.update({ chordName: null, detectedHz: null }, 16).text,
        ).toBe('c3:M7');
        // Single-frame glitch chord right after dropout must NOT publish immediately
        expect(
            stab.update({ chordName: 'f#4:dim', detectedHz: null }, 32).text,
        ).toBe('c3:M7');
    });
});
