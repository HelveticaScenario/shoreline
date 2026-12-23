import type { ComponentPropsWithRef, ReactNode } from 'react';
import { classNames } from './classNames';

export type ButtonVariant =
    | 'primary'
    | 'primary-soft'
    | 'secondary'
    | 'warning'
    | 'danger'
    | 'danger-solid';

export type ButtonSize = 'xs' | 'sm' | 'md';

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
    variant?: ButtonVariant;
    size?: ButtonSize;
    fullWidth?: boolean;
}

export function Button({
    variant = 'secondary',
    size = 'md',
    fullWidth = false,
    className,
    type = 'button',
    ...rest
}: ButtonProps) {
    const classes = classNames(
        'ui-btn',
        `ui-btn--${variant}`,
        size !== 'md' && `ui-btn--${size}`,
        fullWidth && 'ui-btn--full',
        className,
    );
    return <button type={type} className={classes} {...rest} />;
}

export interface IconButtonProps extends ComponentPropsWithRef<'button'> {
    tone?: 'ghost' | 'bordered' | 'danger';
    children: ReactNode;
}

export function IconButton({
    tone = 'ghost',
    className,
    type = 'button',
    ...rest
}: IconButtonProps) {
    const classes = classNames(
        'ui-icon-btn',
        tone !== 'ghost' && `ui-icon-btn--${tone}`,
        className,
    );
    return <button type={type} className={classes} {...rest} />;
}
