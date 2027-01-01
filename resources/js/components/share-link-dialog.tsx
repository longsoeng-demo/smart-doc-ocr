import { Button } from '@/components/ui/button';
import { type DocumentScanItem } from '@/types';
import { router } from '@inertiajs/react';
import { Check, Clock, Copy, ExternalLink, Link2, Loader2, Share2, Trash2, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

interface ShareLinkDialogProps {
    open: boolean;
    scan: DocumentScanItem | null;
    onClose: () => void;
}

type ExpiryOption = '24h' | '7d' | '30d' | 'never';

const EXPIRY_OPTIONS: Array<{ value: ExpiryOption; label: string }> = [
    { value: '24h', label: '24 hours' },
    { value: '7d', label: '7 days' },
    { value: '30d', label: '30 days' },
    { value: 'never', label: 'No expiry' },
];

export function ShareLinkDialog({ open, scan, onClose }: ShareLinkDialogProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const titleId = useId();

    const [expiresIn, setExpiresIn] = useState<ExpiryOption>('7d');
    const [saving, setSaving] = useState(false);
    const [revoking, setRevoking] = useState(false);
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        if (open && scan) {
            if (!dialog.open) {
                dialog.showModal();
            }
        } else if (dialog.open) {
            dialog.close();
        }
    }, [open, scan]);

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        const handleCancel = (e: Event) => {
            if (saving || revoking) {
                e.preventDefault();
                return;
            }
            onClose();
        };

        dialog.addEventListener('cancel', handleCancel);
        return () => dialog.removeEventListener('cancel', handleCancel);
    }, [saving, revoking, onClose]);

    const handleCreateOrUpdate = () => {
        if (!scan) return;
        setSaving(true);
        router.post(
            route('documents.share.create', scan.id),
            { expires_in: expiresIn },
            {
                preserveScroll: true,
                onFinish: () => setSaving(false),
            },
        );
    };

    const handleRevoke = () => {
        if (!scan) return;
        setRevoking(true);
        router.delete(route('documents.share.revoke', scan.id), {
            preserveScroll: true,
            onFinish: () => setRevoking(false),
        });
    };

    const handleCopy = async () => {
        if (!scan?.share_url) return;
        try {
            await navigator.clipboard.writeText(scan.share_url);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
        } catch {
            // Fallback ignored
        }
    };

    const handleNativeShare = async () => {
        if (!scan?.share_url || typeof navigator.share !== 'function') return;
        try {
            await navigator.share({
                title: scan.title,
                text: `View scanned document: ${scan.title}`,
                url: scan.share_url,
            });
        } catch {
            // Cancelled
        }
    };

    return (
        <dialog
            ref={dialogRef}
            aria-labelledby={titleId}
            onClick={(e) => {
                if (e.target === dialogRef.current && !saving && !revoking) {
                    onClose();
                }
            }}
            className="bg-background text-foreground border-border m-auto w-[min(30rem,calc(100vw-2rem))] rounded-xl border p-0 shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-xs"
        >
            <div className="space-y-4 p-5 sm:p-6">
                <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                        <div className="bg-primary/10 text-primary flex size-9 shrink-0 items-center justify-center rounded-full">
                            <Link2 className="size-4" aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                            <h2 id={titleId} className="truncate text-base font-semibold">
                                Temporary Share Link
                            </h2>
                            <p className="text-muted-foreground truncate text-xs">{scan?.title}</p>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={onClose}
                        disabled={saving || revoking}
                        aria-label="Close share dialog"
                        className="text-muted-foreground hover:text-foreground rounded-md p-1"
                    >
                        <X className="size-4" aria-hidden="true" />
                    </button>
                </div>

                <p className="text-muted-foreground text-xs leading-relaxed">
                    Anyone with this private link can view the cropped pages, download the PDF, and copy extracted OCR
                    text without signing in. Your original uncropped photo is never shared.
                </p>

                {scan?.is_shared && scan.share_url ? (
                    <div className="bg-muted/40 border-border space-y-3 rounded-lg border p-3.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-emerald-600 dark:text-emerald-400">Active Share Link</span>
                            <span className="text-muted-foreground inline-flex items-center gap-1">
                                <Clock className="size-3" aria-hidden="true" />
                                {scan.share_expires_at_human === 'Never'
                                    ? 'Never expires'
                                    : `Expires ${scan.share_expires_at_human}`}
                            </span>
                        </div>

                        <div className="bg-background border-border flex items-center gap-2 rounded-md border px-2.5 py-2">
                            <input
                                type="text"
                                readOnly
                                value={scan.share_url}
                                onFocus={(e) => e.currentTarget.select()}
                                aria-label="Share link URL"
                                className="min-w-0 flex-1 bg-transparent font-mono text-xs outline-none"
                            />
                            <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                onClick={() => void handleCopy()}
                                className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                            >
                                {copied ? (
                                    <Check className="size-3 text-emerald-600" aria-hidden="true" />
                                ) : (
                                    <Copy className="size-3" aria-hidden="true" />
                                )}
                                {copied ? 'Copied' : 'Copy'}
                            </Button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => void handleNativeShare()}
                                    className="min-h-9 gap-1.5 text-xs"
                                >
                                    <Share2 className="size-3.5" aria-hidden="true" />
                                    Share
                                </Button>
                            )}
                            <Button size="sm" variant="outline" className="min-h-9 gap-1.5 text-xs" asChild>
                                <a href={scan.share_url} target="_blank" rel="noopener noreferrer">
                                    <ExternalLink className="size-3.5" aria-hidden="true" />
                                    Open Preview
                                </a>
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={revoking}
                                onClick={handleRevoke}
                                className="text-destructive hover:text-destructive ml-auto min-h-9 gap-1.5 text-xs"
                            >
                                {revoking ? (
                                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                                ) : (
                                    <Trash2 className="size-3.5" aria-hidden="true" />
                                )}
                                Revoke Link
                            </Button>
                        </div>
                    </div>
                ) : null}

                {/* Expiry Picker + Create / Update button */}
                <div className="space-y-2.5">
                    <span className="text-muted-foreground block text-xs font-medium">
                        {scan?.is_shared ? 'Update expiry duration' : 'Link expires after'}
                    </span>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {EXPIRY_OPTIONS.map((opt) => (
                            <button
                                key={opt.value}
                                type="button"
                                onClick={() => setExpiresIn(opt.value)}
                                className={`min-h-9 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                                    expiresIn === opt.value
                                        ? 'border-primary bg-accent text-foreground'
                                        : 'border-border bg-background text-muted-foreground hover:text-foreground'
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
                    <Button type="button" variant="outline" onClick={onClose} disabled={saving || revoking}>
                        Done
                    </Button>
                    <Button
                        type="button"
                        onClick={handleCreateOrUpdate}
                        disabled={saving || revoking}
                        className="gap-1.5"
                    >
                        {saving ? (
                            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                        ) : (
                            <Link2 className="size-4" aria-hidden="true" />
                        )}
                        {scan?.is_shared ? 'Update Expiry' : 'Create Share Link'}
                    </Button>
                </div>
            </div>
        </dialog>
    );
}
