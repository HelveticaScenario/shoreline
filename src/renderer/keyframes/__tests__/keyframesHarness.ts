import { panelOn } from '../../inlinePanel/__tests__/panelHarness';
import type { RawKeyframesParams } from '../keyframesModel';
import {
    emptyKeyframesPanel,
    type KeyframesPanel,
    type KeyframesPanelCallbacks,
} from '../keyframesPanelRuntime';

const DEF = { key: 'keyframes:k', moduleId: 'k' };

/** A keyframes panel showing `params` as the engine has them, with no code
 *  behind it. */
export function keyframesPanel(params: RawKeyframesParams): KeyframesPanel {
    return {
        ...emptyKeyframesPanel(DEF, {} as KeyframesPanelCallbacks),
        engineParams: structuredClone(params),
        params,
    };
}

/** A keyframes panel on `$keyframes(list, 1)`, held in a real model. */
export function keyframesOn(
    list: string,
    keyframes: RawKeyframesParams['keyframes'],
) {
    const source = `// a shape\nenv: $keyframes(${list}, 1)\n`;
    const panel = emptyKeyframesPanel(
        { ...DEF, sourceLocation: { column: 1, line: 1, offset: 0 } },
        {} as KeyframesPanelCallbacks,
    );
    panel.params.keyframes = keyframes;
    panel.engineParams = structuredClone(panel.params);
    return {
        ...panelOn<KeyframesPanel>(source, '$keyframes'),
        /** The code, with `to` in place of `list`. */
        holding: (to: string) => source.replace(list, to),
        panel,
        source,
    };
}
