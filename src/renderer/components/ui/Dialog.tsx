import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import type { ReactNode, RefObject } from 'react';
import { useClosePanel } from '../../keybindings/surfaceCommands';
import { IconButton } from './Button';
import { classNames } from './classNames';

export type DialogSize = 'sm' | 'md' | 'lg' | 'xl';
export type DialogTone = 'default' | 'danger';

export interface DialogProps {
    open: boolean;
    onClose?: () => void;
    title: ReactNode;
    subtitle?: ReactNode;
    headerActions?: ReactNode;
    footer?: ReactNode;
    size?: DialogSize;
    tone?: DialogTone;
    role?: 'dialog' | 'alertdialog';
    dismissible?: boolean;
    /** Whether a press outside the panel closes it, when it is dismissible. */
    dismissOnBackdrop?: boolean;
    /**
     * Takes focus when the dialog opens; its first control does otherwise.
     * `autoFocus` inside a dialog would hide which element to return focus to.
     */
    initialFocus?: RefObject<HTMLElement | null>;
    panelClassName?: string;
    bodyClassName?: string;
    children: ReactNode;
}

const noop = () => {};

export function Dialog({
    open,
    onClose,
    title,
    subtitle,
    headerActions,
    footer,
    size = 'md',
    tone = 'default',
    role = 'dialog',
    dismissible = true,
    dismissOnBackdrop = true,
    initialFocus,
    panelClassName,
    bodyClassName,
    children,
}: DialogProps) {
    const canDismiss = dismissible && Boolean(onClose);
    useClosePanel(open && canDismiss, onClose ?? noop);

    const handleOpenChange = (nextOpen: boolean) => {
        if (!nextOpen && canDismiss) {
            onClose?.();
        }
    };

    const backdropClasses = classNames(
        'ui-dialog-backdrop',
        role === 'alertdialog' && 'ui-dialog-backdrop--alert',
    );

    const viewportClasses = classNames(
        'ui-dialog-viewport',
        role === 'alertdialog' && 'ui-dialog-viewport--alert',
    );

    const panelClasses = classNames(
        'ui-dialog',
        `ui-dialog--${size}`,
        tone === 'danger' && 'ui-dialog--danger',
        panelClassName,
    );

    const bodyClasses = classNames('ui-dialog-body', bodyClassName);

    const Parts = role === 'alertdialog' ? AlertDialog : BaseDialog;
    const content = (
        <Parts.Portal>
            <Parts.Backdrop className={backdropClasses} />
            <Parts.Viewport className={viewportClasses}>
                <Parts.Popup
                    className={panelClasses}
                    initialFocus={initialFocus}
                >
                    <header className="ui-dialog-header">
                        <div className="ui-dialog-heading">
                            <Parts.Title className="ui-dialog-title">
                                {title}
                            </Parts.Title>
                            {subtitle && (
                                <p className="ui-dialog-subtitle">{subtitle}</p>
                            )}
                        </div>
                        {(headerActions || canDismiss) && (
                            <div className="ui-dialog-header-actions">
                                {headerActions}
                                {canDismiss && (
                                    <Parts.Close
                                        render={
                                            <IconButton
                                                aria-label="Close"
                                                title="Close"
                                            >
                                                ×
                                            </IconButton>
                                        }
                                    />
                                )}
                            </div>
                        )}
                    </header>
                    <div className={bodyClasses}>{children}</div>
                    {footer && (
                        <footer className="ui-dialog-footer">{footer}</footer>
                    )}
                </Parts.Popup>
            </Parts.Viewport>
        </Parts.Portal>
    );

    return role === 'alertdialog' ? (
        <AlertDialog.Root open={open} onOpenChange={handleOpenChange}>
            {content}
        </AlertDialog.Root>
    ) : (
        <BaseDialog.Root
            open={open}
            onOpenChange={handleOpenChange}
            disablePointerDismissal={!canDismiss || !dismissOnBackdrop}
        >
            {content}
        </BaseDialog.Root>
    );
}
