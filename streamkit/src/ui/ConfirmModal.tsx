// ConfirmModal.tsx - Themed replacement for window.confirm()/alert(), so
// destructive-action confirmations and error messages stay inside the app's
// own glass UI instead of breaking out to a native browser dialog.
import React, { useId } from 'react';
import { useBackHandler } from '../core/backStack.ts';
import { useDialogFocus } from './useDialogFocus.ts';

interface ConfirmModalProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel?: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  open,
  title,
  message,
  confirmLabel = 'OK',
  cancelLabel,
  danger,
  onConfirm,
  onCancel
}) => {

  useBackHandler(open, () => (onCancel ?? onConfirm)());
  const panelRef = useDialogFocus<HTMLDivElement>(open);
  const titleId = useId();
  const messageId = useId();

  if (!open) return null;

  return (
    <div
      role={danger ? 'alertdialog' : 'dialog'}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={messageId}
      data-modal-root="true"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 20000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px'
      }}
      onClick={onCancel}
    >
      <div style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)' }} />
      <div
        ref={panelRef}
        className="glass-panel animate-pop-in"
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'relative',
          width: '100%',
          maxWidth: '320px',
          borderRadius: 'var(--radius-lg)',
          padding: '22px'
        }}
      >
        <h3 id={titleId} style={{ fontSize: '16px', fontWeight: 800, color: 'var(--text-primary)', marginBottom: '8px', textAlign: 'center' }}>
          {title}
        </h3>
        <p id={messageId} style={{ fontSize: '13px', color: 'var(--text-secondary)', lineHeight: '1.5', marginBottom: '20px', textAlign: 'center' }}>
          {message}
        </p>
        <div style={{ display: 'flex', gap: '10px' }}>
          {cancelLabel && (
            <button
              onClick={onCancel}
              data-autofocus={danger ? true : undefined}
              className="interactive glass-pill"
              style={{
                flex: 1,
                minHeight: '44px',
                padding: '11px',
                borderRadius: 'var(--radius-md)',
                border: 'none',
                color: 'var(--text-primary)',
                fontSize: '14px',
                fontWeight: 700
              }}
            >
              {cancelLabel}
            </button>
          )}
          <button
            onClick={onConfirm}
            data-autofocus={danger ? undefined : true}
            className="interactive"
            style={{
              flex: 1,
              minHeight: '44px',
              padding: '11px',
              borderRadius: 'var(--radius-md)',
              border: 'none',
              background: danger ? 'var(--danger-fill, var(--danger-solid, #be123c))' : 'var(--accent-primary)',
              color: danger ? '#fff' : 'var(--on-accent, #fff)',
              fontSize: '14px',
              fontWeight: 700
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
