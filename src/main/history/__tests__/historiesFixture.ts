import fs from 'node:fs';
import path from 'node:path';
import { HistoryStore } from '../historyStore';
import { PatchHistories } from '../patchHistories';

/** The histories of the files `files` keeps, and of untitled buffers in a folder inside its own. */
export function historiesOf(files: HistoryStore): PatchHistories {
    const dir = path.join(files.root, '.untitled');
    fs.mkdirSync(dir, { recursive: true });
    return new PatchHistories(new HistoryStore(dir), files);
}
