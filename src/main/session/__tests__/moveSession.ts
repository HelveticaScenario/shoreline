import { expect } from 'vitest';
import type { SessionNeededEdit } from '../../../shared/sessionTypes';
import { createHostSim } from './hostSim';

export const PATH = 'song.sl';
export const [ANN, BOB, CY] = ['ann', 'bob', 'cy'];

/** A session of three performers, who edit, move lines and update. */
export async function moveSession(playing: string) {
    const sim = await createHostSim({ [PATH]: playing });
    await sim.run(CY, PATH);
    const text = () => sim.host.docs.getContent(PATH)!;
    /** Moves lines as the editor does: it carries the one that they go past. */
    const move = (lines: string, by: 1 | -1, who = BOB, kind?: 'undo') => {
        const start = text().indexOf(lines);
        const end = start + lines.length;
        const isDown = by === 1;
        const past = isDown
            ? text().slice(end + 1, text().indexOf('\n', end + 1))
            : text()
                  .slice(0, start - 1)
                  .split('\n')
                  .at(-1)!;
        const { length } = past;
        sim.edit(
            who,
            PATH,
            (doc) => {
                if (isDown) {
                    doc.insert(start, `${past}\n`);
                    doc.delete(end + length + 1, length + 1);
                } else {
                    doc.delete(start - length - 1, length + 1);
                    doc.insert(end - length - 1, `\n${past}`);
                }
            },
            kind,
        );
    };
    return {
        ...sim,
        add: (after: string, code: string, who = ANN) =>
            sim.edit(who, PATH, (doc) =>
                doc.insert(text().indexOf(after) + after.length, code),
            ),
        /** Updates once `who` agreed to what the update asks for. */
        agree: async (who: string) => {
            const ask = (agreed: readonly SessionNeededEdit[]) =>
                sim.host.requestPlaybackRun(PATH, 'Immediate', agreed, who);
            const asked = await ask([]);
            const edits = asked.kind === 'needs' ? asked.edits : [];
            const result = await ask(edits);
            const source = result.kind === 'run' ? result.source : null;
            return { edits, source };
        },
        /** Changes no more than has to, but deletes what it is told to. */
        change: (search: string, written: string, who = ANN) => {
            if (written !== '') {
                sim.replace(who, PATH, search, written);
                return;
            }
            const at = text().indexOf(search);
            expect(at, search).not.toBe(-1);
            sim.edit(who, PATH, (doc) => doc.delete(at, search.length));
        },
        move,
        run: (peer: string) => sim.run(peer, PATH),
        text,
    };
}

type Session = Awaited<ReturnType<typeof moveSession>>;

/** An edit: its performer, what is there, and the text in place of that. */
export type Step =
    | readonly [who: string, was: string, written: string]
    | readonly [who: string, by: 1 | -1, lines: string];

export function make({ change, move }: Session, steps: readonly Step[]): void {
    for (const [who, one, other] of steps) {
        if (typeof one === 'string') {
            change(one, other, who);
        } else {
            move(other, one, who);
        }
    }
}
