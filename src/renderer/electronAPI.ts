import type { VideoStripEdit } from '@modular/core';
import type { ParamOp } from '../shared/paramOps';

export default window.electronAPI;

export type SetModuleParam = (
    moduleId: string,
    moduleType: string,
    ops: ParamOp[],
) => Promise<void>;

export type SetMixerMuteSolo = (
    updateId: number | undefined,
    key: string,
    mute?: boolean,
    solo?: boolean,
) => Promise<Record<string, boolean> | null>;

export type SetVideoStrip = (
    key: string | null,
    edit: VideoStripEdit,
    rampSeconds?: number,
) => Promise<void>;
