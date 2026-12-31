import type { HTMLAttributes, ReactNode } from 'react';
import { classNames } from './classNames';

export type NoticeTone = 'neutral' | 'info' | 'warning' | 'error';

export interface BannerProps extends HTMLAttributes<HTMLDivElement> {
    tone?: NoticeTone;
    /** A `toast` belongs in the app's one `ui-toast-stack`. */
    placement?: 'bar' | 'bottom' | 'toast';
    actions?: ReactNode;
    children: ReactNode;
}

export function Banner({
    tone = 'neutral',
    placement = 'bar',
    actions,
    className,
    children,
    ...rest
}: BannerProps) {
    const classes = classNames(
        'ui-banner',
        tone !== 'neutral' && `ui-banner--${tone}`,
        placement !== 'bar' && `ui-banner--${placement}`,
        className,
    );

    return (
        <div className={classes} {...rest}>
            <div className="ui-banner-content">{children}</div>
            {actions && <div className="ui-banner-actions">{actions}</div>}
        </div>
    );
}

export interface CalloutProps extends HTMLAttributes<HTMLDivElement> {
    tone?: NoticeTone;
    children: ReactNode;
}

export function Callout({
    tone = 'neutral',
    className,
    children,
    ...rest
}: CalloutProps) {
    const classes = classNames(
        'ui-callout',
        tone !== 'neutral' && `ui-callout--${tone}`,
        className,
    );
    return (
        <div className={classes} {...rest}>
            {children}
        </div>
    );
}
