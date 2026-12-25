import '../../app/__tests__/realTextModel';
import { boundTextModel } from '../../session/__tests__/boundTextModel';
import { createModelRanges } from '../../app/modelAnchors';
import { rangeOfSpan } from '../../components/monaco/positions';
import { CODE_STYLE } from '../../../lang/edits/__tests__/codeStyle';
import type { ParamOp } from '../../../shared/paramOps';
import type { PanelContext, WritablePanel } from '../codeWriter';

/** A panel's context over `setup`, and the edits it sends to the engine. */
export function contextOver<P extends WritablePanel>(
    setup: PanelContext<P>['setup'],
) {
    const sent: ParamOp[][] = [];
    const ctx: PanelContext<P> = {
        codeStyle: CODE_STYLE,
        editor: null,
        render: () => {},
        setModuleParam: (_id, _type, ops) => {
            sent.push(structuredClone(ops));
            return Promise.resolve();
        },
        setup,
    };
    return { ctx, sent };
}

/** A panel's context over `source` in a tab's model, anchored on its `call`. */
export function panelOn<P extends WritablePanel>(
    source: string,
    call: string,
    uri?: string,
) {
    const document = boundTextModel(source, uri);
    const { model } = document;
    const start = source.indexOf(call);
    const decorations = createModelRanges(model, [
        rangeOfSpan(model, { end: start + call.length, start }),
    ]);
    return { ...document, ...contextOver<P>({ decorations, model }) };
}
