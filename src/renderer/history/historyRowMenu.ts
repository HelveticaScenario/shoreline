import type { HistoryRow, TagEdit } from '../../shared/historyTypes';
import electronAPI from '../electronAPI';

/** A label being named on a row: a new one, or `from` renamed. */
export interface Naming {
    node: string;
    from?: string;
}

/** What each item of the open menu does, by its command id. */
let choices: (() => void)[] = [];
/** The menu's choices reach every listener, so one serves all rows. */
let listening = false;

/** Opens the native menu that stars and labels `row`. */
export function showHistoryRowMenu(
    row: HistoryRow,
    onTag: (edit: TagEdit) => void,
    onName: (naming: Naming) => void,
): void {
    if (!listening) {
        listening = true;
        electronAPI.onContextMenuCommand(({ command, commandId }) => {
            if (command === 'historyRow') {
                choices[Number(commandId)]?.();
            }
        });
    }
    const node = row.id;
    const items: [label: string, choose: () => void][] = [
        [
            row.starred ? 'Remove star' : 'Star',
            () =>
                onTag({ kind: 'star', node, op: row.starred ? 'del' : 'set' }),
        ],
        ['Add label…', () => onName({ node })],
        ...row.labels.flatMap((label): [string, () => void][] => [
            [`Rename “${label}”…`, () => onName({ from: label, node })],
            [
                `Remove “${label}”`,
                () => onTag({ kind: 'label', name: label, node, op: 'del' }),
            ],
        ]),
    ];
    choices = items.map(([, choose]) => choose);
    void electronAPI.showContextMenu({
        items: items.map(([label], index) => ({
            commandId: String(index),
            enabled: true,
            kind: 'command',
            label,
        })),
        target: 'historyRow',
        type: 'editor',
    });
}
