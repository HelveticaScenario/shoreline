import { realTextModel } from '../../app/__tests__/realTextModel';
import { createModelRanges } from '../../app/modelAnchors';
import { rangeOfSpan } from '../../components/monaco/positions';
import { CODE_STYLE } from '../../../lang/edits/__tests__/codeStyle';
import type { PanelContext, WritablePanel } from '../codeWriter';

/** A panel's context over `setup`, and the params it sends to the engine. */
export function contextOver<P extends WritablePanel>(
    setup: PanelContext<P>['setup'],
) {
    let seq = 0;
    const sent: P['params'][] = [];
    const ctx: PanelContext<P> = {
        codeStyle: CODE_STYLE,
        editor: null,
        nextEditSeq: () => ++seq,
        render: () => {},
        setModuleParam: (_id, _type, params) => {
            sent.push(structuredClone(params));
            return Promise.resolve();
        },
        setup,
    };
    return { ctx, sent };
}

/** A panel's context over `source` in a real model, anchored on its `call`. */
export function panelOn<P extends WritablePanel>(source: string, call: string) {
    const document = realTextModel(source);
    const { model } = document;
    const start = source.indexOf(call);
    const decorations = createModelRanges(model, [
        rangeOfSpan(model, { end: start + call.length, start }),
    ]);
    return { ...document, ...contextOver<P>({ decorations, model }) };
}
