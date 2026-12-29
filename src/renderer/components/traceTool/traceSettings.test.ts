import { describe, expect, it } from 'vitest';
import {
    DEFAULT_TRACE_SETTINGS,
    traceOptions,
    tracedSvgPath,
    tracedSvgSnippet,
} from './traceSettings';

describe('traceSettings', () => {
    it('saves the drawing beside the picture', () => {
        expect(tracedSvgPath('pictures/bird.png')).toBe(
            'pictures/bird.trace.svg',
        );
        expect(tracedSvgPath('my.pics/bird')).toBe('my.pics/bird.trace.svg');
    });

    it('turns zero into an unset limit', () => {
        const options = traceOptions(DEFAULT_TRACE_SETTINGS);
        expect(options.maxStrokes).toBeUndefined();
        expect(options.simplify).toBeUndefined();
        const limited = traceOptions({
            ...DEFAULT_TRACE_SETTINGS,
            maxStrokes: 12,
            simplify: 1.5,
        });
        expect(limited.maxStrokes).toBe(12);
        expect(limited.simplify).toBe(1.5);
    });

    it('shows the drawing on a labelled scope', () => {
        expect(tracedSvgSnippet('bird.trace.svg')).toBe(
            "const pen = $svg('/bird.trace.svg', $ramp('20hz'))\nbeam: $v.scopeXY(pen)",
        );
    });

    it('escapes quotes and backslashes in generated snippets', () => {
        expect(tracedSvgSnippet("clips/don't\\stop.trace.svg")).toContain(
            "$svg('/clips/don\\'t\\\\stop.trace.svg',",
        );
    });
});
