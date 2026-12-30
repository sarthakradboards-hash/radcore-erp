'use client';
// The one dialog (M1-43): Radix, so focus is trapped and returned, Escape closes it, and the page behind is inert.
import { Dialog as Radix } from 'radix-ui';
import { useContext, useRef, useState, type ReactNode } from 'react';
import { OfflineBanner } from '../../../lib/offline/offline-banner.tsx';
import { LiveRegion } from '../live-region.tsx';
import './dialog.css';
import './style-nonce.ts';
import { LeaveContext, mayClose } from '../form/leave-guard.ts';
import { t } from '../../../lib/i18n/index.ts';

type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: string;
  /** False for a dialog the person must answer, such as "you are signed out" (A-0): no Escape, outside click or ×. */
  dismissible?: boolean;
  children: ReactNode;
};

export function Dialog({ open, onOpenChange, title, description, dismissible = true, children }: DialogProps) {
  const stay = dismissible ? undefined : (event: Event) => event.preventDefault();
  // Radix hands focus back to its own Trigger, and these dialogs are opened by the screen's buttons and menus. So
  // remember what had focus when it opened, and go back there when it closes. When that was nothing (a WebKit mouse
  // click never focuses the button, so it's the body) or it's gone since, Radix isn't let put focus on the body either:
  // focus stays where the screen put it while the dialog closed, such as a heading (e2e-2 on #439). So too when it's
  // already outside the dialog: that WebKit click can leave a table's scroll region as the opener, which would take focus
  // back from the heading (e2e-playwright on #463).
  const opener = useRef<HTMLElement | null>(null);
  const remember = () => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; };
  const giveBack = (event: Event) => {
    event.preventDefault();
    const now = document.activeElement;
    if (now !== null && now !== document.body && !(event.target instanceof Node && event.target.contains(now))) return;
    if (opener.current?.isConnected === true && opener.current !== document.body) opener.current.focus();
  };
  // Escape, ×, Cancel and an outside click all close through here, and ask first when a form inside is unsaved (RAD-277).
  const [forms] = useState(() => new Set<() => boolean>());
  return (
    <Radix.Root open={open} onOpenChange={(next) => { if (next || mayClose(forms)) onOpenChange(next); }}>
      <Radix.Portal>
        {/* A click on the overlay (a double click on the opener lands there) must not take focus off the dialog. */}
        <Radix.Overlay className="kit-overlay" onMouseDown={(e) => e.preventDefault()} />
        <Radix.Content className="kit-dialog" onEscapeKeyDown={(e) => {
          // Radix hears Escape before the box does: an open picker list closes first, the next Escape is ours (RAD-277).
          if ((e.target as Element).matches('[cmdk-input][aria-expanded="true"]')) e.preventDefault();
          else stay?.(e);
        }} onInteractOutside={stay}
          onOpenAutoFocus={remember} onCloseAutoFocus={giveBack}
          {...(description === undefined && { 'aria-describedby': undefined })}>
          <Radix.Title className="kit-dialog-title">{title}</Radix.Title>
          {description !== undefined && <Radix.Description>{description}</Radix.Description>}
          {/* The page's offline warning is under the overlay, so the dialog says it too, stuck to its top as it scrolls
              (e2e-playwright on #488). After the title, so it's never over the close button. */}
          <OfflineBanner />
          <LeaveContext.Provider value={forms}>{children}</LeaveContext.Provider>
          {dismissible && (
            <Radix.Close className="kit-dialog-close" aria-label={t('kit.dialog.close')}>×</Radix.Close>
          )}
          {/* The modal makes the page's live region inert, so the dialog has its own (RAD-51). */}
          <LiveRegion />
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

/** A button that closes the dialog it is in, for a "Cancel" or "Keep it" beside the form's submit. */
export function CloseButton({ children, keep = false }: { children: ReactNode; /** "Keep it": close without asking. */ keep?: boolean }) {
  const forms = useContext(LeaveContext);
  return <Radix.Close className="kit-button" onClick={keep ? () => forms?.clear() : undefined}>{children}</Radix.Close>;
}
