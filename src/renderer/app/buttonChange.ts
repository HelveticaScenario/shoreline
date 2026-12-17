import {
    dialectForPath,
    extractControls,
    findControl,
    groupCollapseEdit,
    type CodeStyle,
    type ControlName,
} from '@shoreline/lang';
import { GATE_HIGH_VOLTAGE } from '../../shared/dsl/buttonTypes';
import { setValue } from '../../shared/paramOps';
import type { SetModuleParam } from '../electronAPI';
import type { ButtonView } from './controlBinding';
import { writeControlLiteral } from './controlLiteral';
import type { EditGesture } from './editGesture';

/**
 * Apply a button press/release. A live button (`moduleId` non-null) drives
 * the audio engine; a toggle also persists its new state into its buffer's
 * `$toggleBtn` literal, live or not. A gate never touches the source. `shown`
 * is every button the panel shows.
 */
export function applyButtonChange(
    button: ControlName & Pick<ButtonView, 'mode'>,
    shown: readonly ControlName[],
    pressed: boolean,
    moduleId: string | null,
    gesture: EditGesture | null,
    setModuleParam: SetModuleParam,
): void {
    if (moduleId !== null) {
        void setModuleParam(
            moduleId,
            '$signal',
            setValue(pressed ? GATE_HIGH_VOLTAGE : 0),
        );
    }

    if (button.mode === 'toggle') {
        writeControlLiteral(gesture, 'buttons', button, shown, () =>
            String(pressed),
        );
    }
}

/**
 * Persist a group's collapsed state into its `$cGroup` call, or into a
 * `// @collapsed` directive above an automatic `.sl2` binding group. A
 * `collapsed` property added to a `$cGroup` params object is laid out per
 * `layout`. `shown` is every group the panel shows.
 */
export function applyGroupCollapse(
    group: ControlName,
    shown: readonly ControlName[],
    collapsed: boolean,
    gesture: EditGesture,
    layout: CodeStyle,
): void {
    const source = gesture.model.getValue();
    const dialect = dialectForPath(gesture.model.uri.toString());
    const current = findControl(
        extractControls(source, dialect).groups,
        group,
        shown,
    );
    const edit =
        current &&
        groupCollapseEdit(
            source,
            current.callStart,
            collapsed,
            layout,
            dialect,
        );
    if (edit) {
        gesture.write(edit, undefined, { format: !current.auto });
    }
}
