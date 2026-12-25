import { describe, expect, test } from 'vitest';
import { chooseOutput, paramTypeClass } from '../outputResolutionRule';

const cycle = [
    { default: true, name: 'cv', outputType: 'cv' },
    { name: 'gate', outputType: 'gate' },
    { name: 'trig', outputType: 'trig' },
    { name: 'velocity', outputType: 'cv' },
];
const clock = [
    { default: true, name: 'playhead', outputType: 'cv' },
    { name: 'barTrigger', outputType: 'trig' },
    { name: 'beatTrigger', outputType: 'trig' },
];
const coinFlip = [
    { default: true, name: 'heads', outputType: 'gate' },
    { name: 'tails', outputType: 'gate' },
];
const lorenz = [
    { default: true, name: 'x', outputType: 'cv' },
    { name: 'y', outputType: 'cv' },
];
const bars = [
    { default: true, name: 'seconds', outputType: 'cv' },
    { name: 'freq', outputType: 'pitch' },
];

describe('paramTypeClass', () => {
    test.each([
        ['audio', 'cv'],
        ['control', 'cv'],
        ['pitch', 'pitch'],
        ['frequency', 'pitch'],
        [undefined, 'cv'],
        ['gate', 'gate'],
        ['trig', 'trig'],
    ])('%s reads %s', (paramType, expected) => {
        expect(paramTypeClass(paramType)).toBe(expected);
    });
});

describe('chooseOutput', () => {
    test('the default wins when it has the input class', () => {
        expect(chooseOutput(cycle, 'cv')).toBe('cv');
        expect(chooseOutput(coinFlip, 'gate')).toBe('heads');
        expect(chooseOutput(bars, 'cv')).toBe('seconds');
    });

    test('otherwise the first output of the input class', () => {
        expect(chooseOutput(cycle, 'trig')).toBe('trig');
        expect(chooseOutput(cycle, 'gate')).toBe('gate');
        expect(chooseOutput(clock, 'trig')).toBe('barTrigger');
        expect(chooseOutput(bars, 'pitch')).toBe('freq');
    });

    test('gate and trig stand in for each other', () => {
        expect(chooseOutput(clock, 'gate')).toBe('barTrigger');
        expect(chooseOutput(coinFlip, 'trig')).toBe('heads');
    });

    test('pitch and cv stand in for each other, preferring the default', () => {
        const gateDefaultWithCv = [
            { default: true, name: 'gate', outputType: 'gate' },
            { name: 'cv', outputType: 'cv' },
        ];
        expect(chooseOutput(gateDefaultWithCv, 'pitch')).toBe('cv');

        const gateDefaultWithPitch = [
            { default: true, name: 'gate', outputType: 'gate' },
            { name: 'freq', outputType: 'pitch' },
        ];
        expect(chooseOutput(gateDefaultWithPitch, 'cv')).toBe('freq');

        const nonFirstDefaultCv = [
            { name: 'a', outputType: 'cv' },
            { default: true, name: 'b', outputType: 'cv' },
        ];
        expect(chooseOutput(nonFirstDefaultCv, 'pitch')).toBe('b');
    });

    test('nothing matching falls back to the default', () => {
        expect(chooseOutput(lorenz, 'trig')).toBe('x');
        expect(chooseOutput(coinFlip, 'cv')).toBe('heads');
        expect(chooseOutput(coinFlip, 'pitch')).toBe('heads');
        expect(chooseOutput(cycle, 'pitch')).toBe('cv');
        expect(chooseOutput(bars, 'trig')).toBe('seconds');
    });

    test('with no default flag the first output is the default', () => {
        const outputs = [
            { name: 'a', outputType: 'cv' },
            { name: 'b', outputType: 'trig' },
        ];
        expect(chooseOutput(outputs, 'gate')).toBe('b');
        expect(chooseOutput(outputs, 'cv')).toBe('a');
    });
});
