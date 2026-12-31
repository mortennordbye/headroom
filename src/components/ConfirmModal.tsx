import { useId, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { ModalShell } from './ui/ModalShell';

interface ConfirmModalProps {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  danger?: boolean;
  /** Escape, Back and a click outside; default `onCancel`. Return false to keep the dialog open. */
  onDismiss?: () => void | false;
  /** Start with the focus on the text, so a key the user is typing answers nothing. */
  focusText?: boolean;
  /** Passed to ModalShell. */
  holdsMonthWork?: boolean;
}

export default function ConfirmModal({
  title, message, confirmLabel, cancelLabel, onConfirm, onCancel, danger = true, onDismiss = onCancel, focusText = false, holdsMonthWork,
}: ConfirmModalProps) {
  const messageId = useId();
  const textRef = useRef<HTMLParagraphElement>(null);
  return (
    <ModalShell
      title={title}
      onClose={onDismiss}
      holdsMonthWork={holdsMonthWork}
      initialFocus={focusText ? textRef : undefined}
      icon={danger ? <AlertTriangle size={18} className="text-[var(--negative)] shrink-0" /> : undefined}
      describedBy={messageId}
      panelClassName="sm:min-w-[340px] sm:max-w-sm space-y-4"
      footer={
        <div className="flex gap-2 pt-1">
          <button
            onClick={onCancel}
            className="flex-1 py-2.5 rounded-[6px] text-[13px] font-medium text-[var(--text-2)] bg-[var(--bg-elev)] hover:bg-[var(--bg-raised)] transition-colors"
          >
            {cancelLabel}
          </button>
          <button
            onClick={onConfirm}
            className={`flex-1 py-2.5 rounded-[6px] text-[13px] font-semibold text-[var(--text)] transition-colors ${
              danger ? 'bg-[var(--rust-dim)] hover:bg-[color-mix(in_srgb,var(--rust-dim)_85%,black)]' : 'bg-[var(--forest)] hover:bg-[var(--forest-dim)]'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      }
    >
      <p
        id={messageId}
        ref={textRef}
        tabIndex={focusText ? -1 : undefined}
        className="text-[13px] text-[var(--text-2)] leading-relaxed outline-none!"
      >
        {message}
      </p>
    </ModalShell>
  );
}
