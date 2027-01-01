import { Button } from '@/components/ui/button';
import { useEffect, useId, useRef } from 'react';

interface ConfirmDeleteDialogProps {
    open: boolean;
    documentTitle: string;
    deleting: boolean;
    onCancel: () => void;
    onConfirm: () => void;
}

export function ConfirmDeleteDialog({ open, documentTitle, deleting, onCancel, onConfirm }: ConfirmDeleteDialogProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const descId = useId();

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        if (open && !dialog.open) {
            dialog.showModal();
        } else if (!open && dialog.open) {
            dialog.close();
        }
    }, [open]);

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        const handleClose = () => {
            const value = dialog.returnValue;
            dialog.returnValue = '';
            if (value === 'delete') {
                onConfirm();
            } else {
                onCancel();
            }
        };

        // Light-dismiss fallback for browsers without native closedby support
        let pressedOutside = false;
        const isOutside = (e: PointerEvent) => {
            const rect = dialog.getBoundingClientRect();
            return e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom;
        };
        const onPointerDown = (e: PointerEvent) => {
            pressedOutside = isOutside(e);
        };
        const onPointerUp = (e: PointerEvent) => {
            if (!('closedBy' in HTMLDialogElement.prototype) && pressedOutside && isOutside(e)) {
                dialog.close('cancel');
            }
        };

        dialog.addEventListener('close', handleClose);
        dialog.addEventListener('pointerdown', onPointerDown);
        dialog.addEventListener('pointerup', onPointerUp);

        return () => {
            dialog.removeEventListener('close', handleClose);
            dialog.removeEventListener('pointerdown', onPointerDown);
            dialog.removeEventListener('pointerup', onPointerUp);
        };
    }, [onCancel, onConfirm]);

    return (
        <dialog
            ref={dialogRef}
            aria-labelledby={titleId}
            aria-describedby={descId}
            {...({ closedby: 'any' } as Record<string, string>)}
            className="bg-card text-card-foreground border-border m-auto w-[min(92vw,26rem)] rounded-xl border p-6 shadow-xl"
        >
            <h1 id={titleId} className="text-lg font-semibold tracking-tight">
                Delete scanned document?
            </h1>
            <p id={descId} className="text-muted-foreground mt-2 text-sm leading-relaxed">
                This will permanently remove <span className="text-foreground font-medium">{documentTitle}</span> along with its
                cropped image and extracted OCR text.
            </p>
            <form method="dialog" className="mt-6 flex justify-end gap-2.5">
                <Button type="submit" value="cancel" variant="outline" autoFocus disabled={deleting}>
                    Cancel
                </Button>
                <Button type="submit" value="delete" variant="destructive" disabled={deleting}>
                    {deleting ? 'Deleting…' : 'Delete document'}
                </Button>
            </form>
        </dialog>
    );
}
