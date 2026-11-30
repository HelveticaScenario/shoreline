/** How long, in ms, one fetch of the module states serves every reader. */
const SHARED_FOR_MS = 16;

type ModuleStates = Awaited<
    ReturnType<typeof window.electronAPI.synthesizer.getModuleStates>
>;

let inFlight: Promise<ModuleStates> | null = null;
let last: { states: ModuleStates; at: number } | null = null;

/**
 * The engine's module states. The editor's readers poll at different rates;
 * a fetch in flight or made within the last frame serves them all, so the
 * engine builds the states once per frame however many ask.
 */
export function fetchModuleStates(): Promise<ModuleStates> {
    if (inFlight) {
        return inFlight;
    }
    if (last && performance.now() - last.at < SHARED_FOR_MS) {
        return Promise.resolve(last.states);
    }
    inFlight = window.electronAPI.synthesizer
        .getModuleStates()
        .then((states) => {
            last = { at: performance.now(), states };
            return states;
        })
        .finally(() => {
            inFlight = null;
        });
    return inFlight;
}
