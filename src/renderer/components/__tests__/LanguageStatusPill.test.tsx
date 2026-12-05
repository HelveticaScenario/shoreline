// @vitest-environment jsdom

import { act, createElement } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mount, unmount } from '../../__tests__/mount';
import type { LanguageStatus } from '../../../shared/languageTooling';

const api = vi.hoisted(() => ({
    listeners: new Set<(status: LanguageStatus) => void>(),
    retry: vi.fn(async () => {}),
}));

vi.mock('../LanguageStatusPill.css', () => ({}));
vi.mock('../../electronAPI', () => ({
    default: {
        languageServer: {
            onStatus: (listener: (status: LanguageStatus) => void) => {
                api.listeners.add(listener);
                return () => api.listeners.delete(listener);
            },
            retry: api.retry,
        },
    },
}));

import { LanguageStatusPill } from '../LanguageStatusPill';

let container: HTMLElement;

const report = (
    server: LanguageStatus['server'],
    typeChecker: LanguageStatus['typeChecker'],
    message?: string,
) =>
    act(() => {
        for (const listener of api.listeners) {
            listener({ message, server, typeChecker });
        }
    });
const notice = () => container.querySelector('[role]');

beforeEach(() => {
    api.retry.mockClear();
    container = mount(createElement(LanguageStatusPill));
});

/** What the notice says: its role, its text, its tooltip, and whether it
 *  offers Retry. */
const shown = () => {
    const found = notice();
    return (
        found && {
            retry: found.querySelector('button') !== null,
            role: found.getAttribute('role'),
            text: found.querySelector('.language-status-text')?.textContent,
            title: found.getAttribute('title'),
        }
    );
};

test('shows nothing before the first status', () => {
    expect(notice()).toBeNull();
});

test.each<
    [
        LanguageStatus['server'],
        LanguageStatus['typeChecker'],
        string | undefined,
        ReturnType<typeof shown>,
    ]
>([
    ['starting', 'starting', undefined, null],
    ['ready', 'starting', undefined, null],
    ['ready', 'ready', undefined, null],
    [
        'ready',
        'restarting',
        undefined,
        {
            retry: false,
            role: 'status',
            text: 'Type checker restarting…',
            title: null,
        },
    ],
    [
        'restarting',
        'starting',
        undefined,
        {
            retry: false,
            role: 'status',
            text: 'Language service restarting…',
            title: null,
        },
    ],
    [
        'ready',
        'paused',
        'The type checker keeps crashing.',
        {
            retry: true,
            role: 'status',
            text: 'Type checking paused',
            title: 'The type checker keeps crashing.',
        },
    ],
    [
        'ready',
        'missing',
        'tsc is not in this build.',
        {
            retry: true,
            role: 'alert',
            text: 'Type checking is unavailable: tsc is not in this build.',
            title: null,
        },
    ],
    [
        'failed',
        'starting',
        'The language server keeps crashing.',
        {
            retry: true,
            role: 'alert',
            text: 'Language service stopped: The language server keeps crashing.',
            title: null,
        },
    ],
])(
    'a server %s with its type checker %s',
    (server, typeChecker, message, expected) => {
        report(server, typeChecker, message);
        expect(shown()).toEqual(expected);
    },
);

describe('when the DSL types could not be made', () => {
    const warn = (
        declarations: LanguageStatus['declarations'],
        typeChecker: LanguageStatus['typeChecker'] = 'ready',
        message?: string,
    ) =>
        act(() => {
            for (const listener of api.listeners) {
                listener({
                    declarations,
                    message,
                    server: 'ready',
                    typeChecker,
                });
            }
        });

    test('says the types may be out of date while the last ones are used', () => {
        warn('stale');
        expect(shown()).toEqual({
            retry: false,
            role: 'status',
            text: 'Types may be out of date',
            title: "The DSL's types could not be rebuilt, so patches are checked against the last ones that worked.",
        });
    });

    test('says the types are unavailable when none were ever made', () => {
        warn('missing');
        expect(shown()).toEqual({
            retry: false,
            role: 'status',
            text: 'Types are unavailable',
            title: "The DSL's types could not be made, so patches are checked without them.",
        });
    });

    test('a stopped service says so first', () => {
        warn('stale', 'paused', 'The type checker keeps crashing.');
        expect(shown()).toMatchObject({ text: 'Type checking paused' });
    });

    test('the notice clears once the types are made again', () => {
        warn('stale');
        report('ready', 'ready');
        expect(notice()).toBeNull();
    });
});

test('a notice clears once the service is back', () => {
    report('failed', 'starting', 'The language server keeps crashing.');
    report('starting', 'starting');
    expect(notice()).toBeNull();
});

test('Retry asks Main to start the service again', () => {
    report('ready', 'paused', 'The type checker keeps crashing.');
    act(() => container.querySelector('button')!.click());
    expect(api.retry).toHaveBeenCalledOnce();
});

test('stops listening when it unmounts', () => {
    unmount();
    expect(api.listeners.size).toBe(0);
});
