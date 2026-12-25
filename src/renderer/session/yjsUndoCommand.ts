import type { editor } from 'monaco-editor';
import type { YjsModelBinding } from './yjsModelBinding';

/**
 * Undo or redo the local user's last edit in `bufferId` through its `Y.Doc`,
 * then put the cursor at the change and reveal it, as Monaco's own undo
 * does. Returns false, changing nothing, when the buffer has no hydrated doc
 * to take the command.
 */
export function runYjsHistory(
    instance: editor.ICodeEditor,
    binding: YjsModelBinding,
    bufferId: string,
    command: 'undo' | 'redo',
): boolean {
    if (binding.getText(bufferId) === null) {
        return false;
    }
    const model = instance.getModel();
    const changed = { length: 0, offset: -1 };
    const listener = model?.onDidChangeContent((e) => {
        // The change nearest the start sits at its own offset once applied.
        const first = [...e.changes].sort(
            (a, b) => a.rangeOffset - b.rangeOffset,
        )[0];
        if (first) {
            changed.offset = first.rangeOffset;
            changed.length = first.text.length;
        }
    });
    try {
        if (command === 'undo') {
            binding.undo(bufferId);
        } else {
            binding.redo(bufferId);
        }
    } finally {
        listener?.dispose();
    }
    if (model && changed.offset >= 0) {
        const position = model.getPositionAt(changed.offset + changed.length);
        instance.setPosition(position);
        instance.revealPositionInCenterIfOutsideViewport(position);
    }
    return true;
}
