import type { EqPanelDef } from '../../../shared/dsl/eqPanelTypes';
import { panelOn } from '../../inlinePanel/__tests__/panelHarness';
import type { RawEqParams } from '../eqPanelModel';
import {
    emptyEqPanel,
    type PanelCallbacks,
    type PanelRuntime,
} from '../eqPanelRuntime';

const DEF: EqPanelDef = {
    key: 'eq:$eq-1',
    moduleId: '$eq-1',
    spectrum: {
        lanes: [0],
        moduleId: '$eq-1',
        msPerFrame: 10,
        portName: 'output',
    },
};

/** An EQ panel showing `params` as the engine has them, with no code
 *  behind it. */
export function eqPanel(params: RawEqParams): PanelRuntime {
    return {
        ...emptyEqPanel(DEF, {} as PanelCallbacks),
        engineParams: structuredClone(params),
        params,
    };
}

/** An EQ panel on the `$eq` call of `source`, held in a real model. */
export function eqOn(
    source: string,
    { sections }: Pick<RawEqParams, 'sections'>,
    uri?: string,
) {
    const panel = emptyEqPanel(
        { ...DEF, sourceLocation: { column: 1, line: 1, offset: 0 } },
        {} as PanelCallbacks,
    );
    panel.params.sections = sections;
    panel.engineParams = structuredClone(panel.params);
    return { ...panelOn<PanelRuntime>(source, '$eq', uri), panel };
}
