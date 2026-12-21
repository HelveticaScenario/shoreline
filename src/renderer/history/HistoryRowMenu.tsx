import { Ellipsis } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
    HISTORY_NAME_MAX,
    type HistoryRow,
    type TagEdit,
} from '../../shared/historyTypes';

/** What the menu's name field is for. */
type Naming =
    { kind: 'label' } | { kind: 'rename'; from: string } | { kind: 'scene' };

const PROMPTS: Record<Naming['kind'], string> = {
    label: 'Label',
    rename: 'New label',
    scene: 'Scene name',
};

/** A row's menu: star it, add, rename or remove labels, name scenes. */
export function HistoryRowMenu({
    row,
    onTag,
}: {
    row: HistoryRow;
    onTag: (edit: TagEdit) => void;
}) {
    const [open, setOpen] = useState(false);
    const [naming, setNaming] = useState<Naming | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);

    const close = () => {
        setOpen(false);
        setNaming(null);
    };

    useEffect(() => {
        if (!open) {
            return;
        }
        const onPointerDown = (event: PointerEvent) => {
            if (!rootRef.current?.contains(event.target as Node)) {
                setOpen(false);
                setNaming(null);
            }
        };
        document.addEventListener('pointerdown', onPointerDown);
        return () => document.removeEventListener('pointerdown', onPointerDown);
    }, [open]);

    const choose = (edit: TagEdit) => {
        onTag(edit);
        close();
    };

    const submitName = (name: string) => {
        const trimmed = name.trim();
        if (naming && trimmed) {
            onTag(
                naming.kind === 'label'
                    ? { kind: 'label', name: trimmed, node: row.id, op: 'set' }
                    : naming.kind === 'rename'
                      ? {
                            kind: 'label',
                            name: naming.from,
                            node: row.id,
                            op: 'rename',
                            to: trimmed,
                        }
                      : {
                            kind: 'scene',
                            name: trimmed,
                            node: row.id,
                            op: 'set',
                        },
            );
        }
        close();
    };

    return (
        <div
            className="history-row-menu"
            ref={rootRef}
            onKeyDown={(event) => {
                if (event.key === 'Escape') {
                    event.stopPropagation();
                    close();
                }
            }}
        >
            <button
                className="history-row-menu-button"
                aria-label="Tag this node"
                aria-haspopup="menu"
                aria-expanded={open}
                title="Star, label or name a scene"
                onClick={() => (open ? close() : setOpen(true))}
            >
                <Ellipsis size={14} aria-hidden />
            </button>
            {open && naming && (
                <form
                    className="history-row-menu-popover history-row-menu-form"
                    onSubmit={(event) => {
                        event.preventDefault();
                        const input = event.currentTarget.elements.namedItem(
                            'name',
                        ) as HTMLInputElement;
                        submitName(input.value);
                    }}
                >
                    <input
                        name="name"
                        aria-label={PROMPTS[naming.kind]}
                        placeholder={PROMPTS[naming.kind]}
                        defaultValue={
                            naming.kind === 'rename' ? naming.from : ''
                        }
                        maxLength={HISTORY_NAME_MAX}
                        autoFocus
                    />
                </form>
            )}
            {open && !naming && (
                <div className="history-row-menu-popover" role="menu">
                    <button
                        role="menuitem"
                        onClick={() =>
                            choose({
                                kind: 'star',
                                node: row.id,
                                op: row.starred ? 'del' : 'set',
                            })
                        }
                    >
                        {row.starred ? 'Remove star' : 'Star'}
                    </button>
                    <button
                        role="menuitem"
                        onClick={() => setNaming({ kind: 'label' })}
                    >
                        Add label…
                    </button>
                    {row.labels.map((label) => [
                        <button
                            key={`rename:${label}`}
                            role="menuitem"
                            onClick={() =>
                                setNaming({ from: label, kind: 'rename' })
                            }
                        >
                            Rename “{label}”…
                        </button>,
                        <button
                            key={`del:${label}`}
                            role="menuitem"
                            onClick={() =>
                                choose({
                                    kind: 'label',
                                    name: label,
                                    node: row.id,
                                    op: 'del',
                                })
                            }
                        >
                            Remove “{label}”
                        </button>,
                    ])}
                    <button
                        role="menuitem"
                        onClick={() => setNaming({ kind: 'scene' })}
                    >
                        Name as scene…
                    </button>
                    {row.scenes.map((scene) => (
                        <button
                            key={`scene:${scene}`}
                            role="menuitem"
                            onClick={() =>
                                choose({
                                    kind: 'scene',
                                    name: scene,
                                    op: 'del',
                                })
                            }
                        >
                            Remove scene “{scene}”
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
