/**
 * The song API inside a run's context, so the promises the script awaits
 * belong to it and their continuations run in its own microtask queue,
 * under the timeout. It takes the run's host and returns the call that
 * starts `arrange()` and the one that calls a MIDI handler in the context.
 */
export const API_SOURCE = `(host) => {
    globalThis.exports = {};
    globalThis.module = { exports: globalThis.exports };
    globalThis.scope = (...slots) => host.scope(slots);
    // An abort rejects every wait; one the script never awaited stays quiet.
    const wait = (register) => {
        const waited = new Promise(register);
        waited.catch(() => {});
        return waited;
    };
    globalThis.cue = (ref, options) =>
        wait((resolve, reject) => host.cue(ref, options, resolve, reject));
    globalThis.queue = (ref, options) => host.queue(ref, options);
    globalThis.bar = () => host.bar();
    // The handle of each note midi.note() made, for loopUntil to wait on.
    const notes = new WeakMap();
    globalThis.midi = Object.freeze({
        note: (number, options) => {
            const handle = host.binding('note', number, options);
            const note = Object.freeze({
                onPress: (fn) => (host.on(handle, 'press', fn), note),
                onRelease: (fn) => (host.on(handle, 'release', fn), note),
            });
            notes.set(note, handle);
            return note;
        },
        cc: (number, options) => {
            const handle = host.binding('cc', number, options);
            const control = Object.freeze({
                onChange: (fn) => (host.on(handle, 'change', fn), control),
            });
            return control;
        },
    });
    globalThis.loopUntil = async (until, body) => {
        host.arranging('loopUntil');
        const note = notes.get(until);
        if ((note === undefined && typeof until !== 'function') || typeof body !== 'function') {
            throw new TypeError('loopUntil takes a function that says when to stop, or a midi.note(), and an async function to repeat');
        }
        const armed = note === undefined ? null : host.arm(note);
        const done = armed === null ? until : () => host.pressed(armed);
        try {
            while (true) {
                await wait((resolve, reject) => host.decide(resolve, reject));
                if (done()) {
                    return;
                }
                const before = host.cues();
                await body();
                if (host.cues() === before) {
                    throw new Error('A pass of loopUntil cued nothing, so it would repeat without end');
                }
            }
        } finally {
            if (armed !== null) {
                host.disarm(armed);
            }
        }
    };
    globalThis.console = {
        error: (...args) => host.log(args),
        log: (...args) => host.log(args),
        warn: (...args) => host.log(args),
    };
    const begin = () => {
        const arrange = globalThis.exports.arrange;
        if (typeof arrange !== 'function') {
            host.failed(new Error('A song script exports async function arrange()'));
            return;
        }
        Promise.resolve()
            .then(() => arrange())
            .then(() => host.ended(), (error) => host.failed(error));
    };
    // A promise reaction queues in its function's realm: wrapping onDone
    // and onError keeps them in this context's queue, which runs under the
    // timeout.
    const later = (fn, arg, onDone, onError) => {
        Promise.resolve()
            .then(() => (arg === undefined ? fn() : fn(arg)))
            .then(() => onDone(), (error) => onError(error));
    };
    return { begin, later };
}`;
