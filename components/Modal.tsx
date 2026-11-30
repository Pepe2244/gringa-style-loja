'use client';

import { useEffect, useId, useRef } from 'react';

interface ModalProps {
    isOpen: boolean;
    onClose: () => void;
    children: React.ReactNode;
    className?: string;
    title?: string;
    ariaLabel?: string;
}

const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'textarea:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
].join(', ');

export default function Modal({ isOpen, onClose, children, className = '', title, ariaLabel }: ModalProps) {
    const modalRef = useRef<HTMLDivElement>(null);
    const previousFocusRef = useRef<HTMLElement | null>(null);
    const onCloseRef = useRef(onClose);
    const titleId = useId();

    useEffect(() => {
        onCloseRef.current = onClose;
    }, [onClose]);

    useEffect(() => {
        if (!isOpen) {
            document.body.classList.remove('modal-aberto');
            return;
        }

        previousFocusRef.current = document.activeElement as HTMLElement | null;
        document.body.classList.add('modal-aberto');

        const focusTimer = window.requestAnimationFrame(() => {
            const modalEl = modalRef.current;
            if (!modalEl) return;
            const focusable = modalEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
            if (focusable.length > 0) {
                focusable[0].focus();
            } else {
                modalEl.focus();
            }
        });

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                onCloseRef.current();
                return;
            }

            if (e.key === 'Tab') {
                const modalEl = modalRef.current;
                if (!modalEl) return;
                const focusable = Array.from(modalEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
                if (focusable.length === 0) {
                    e.preventDefault();
                    modalEl.focus();
                    return;
                }
                const first = focusable[0];
                const last = focusable[focusable.length - 1];
                if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault();
                    last.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault();
                    first.focus();
                }
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => {
            window.cancelAnimationFrame(focusTimer);
            window.removeEventListener('keydown', handleKeyDown);
            document.body.classList.remove('modal-aberto');
            previousFocusRef.current?.focus();
        };
    }, [isOpen]);

    if (!isOpen) return null;

    return (
        <div
            className={`modal-container visivel`}
            onClick={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div
                ref={modalRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={title ? titleId : undefined}
                aria-label={!title ? (ariaLabel || 'Janela de diálogo') : undefined}
                tabIndex={-1}
                className={`modal ${className}`}
            >
                <button type="button" className="modal-fechar" aria-label="Fechar modal" onClick={onClose}>
                    &times;
                </button>
                <div style={{ width: '100%' }}>
                    {title && (
                        <h2 id={titleId} className="modal-titulo" style={{ marginTop: 0 }}>
                            {title}
                        </h2>
                    )}
                    {children}
                </div>
            </div>
        </div>
    );
}
