import type { ParamOp } from '../shared/paramOps';

export default window.electronAPI;

export type SetModuleParam = (
    moduleId: string,
    moduleType: string,
    ops: ParamOp[],
) => Promise<void>;

export type SetMixerMuteSolo =
    typeof window.electronAPI.synthesizer.setMixerMuteSolo;
