import { DetectedInfoBar } from '@/components/detected-info-bar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Head, Link } from '@inertiajs/react';
import { Check, Clock, Copy, Download, FileDown, FileText, Lock, ScanLine } from 'lucide-react';
import { useState } from 'react';

interface SharedPageItem {
    page_number: number;
    cropped_image_url: string;
    cropped_file_size_human: string | null;
}

interface SharedDocumentPayload {
    title: string;
    folder: string | null;
    tags: string[];
    ocr_language: string;
    word_count: number;
    char_count: number;
    cropped_file_size_human: string | null;
    page_count: number;
    extracted_text: string;
    share_expires_at_human: string | null;
    created_at_human: string | null;
    pdf_url: string;
    txt_url: string;
    pages: SharedPageItem[];
}

interface SharedDocumentProps {
    expired: boolean;
    document: SharedDocumentPayload | null;
}

export default function SharedDocument({ expired, document }: SharedDocumentProps) {
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
        if (!document?.extracted_text) return;
        try {
            await navigator.clipboard.writeText(document.extracted_text);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
        } catch {
            // Clipboard unavailable
        }
    };

    if (expired || !document) {
        return (
            <>
                <Head title="Share Link Unavailable" />
                <div className="bg-background text-foreground flex min-h-dvh flex-col items-center justify-center p-6 text-center">
                    <div className="bg-card border-border w-full max-w-md space-y-4 rounded-2xl border p-8 shadow-xs">
                        <div className="bg-muted text-muted-foreground mx-auto flex size-12 items-center justify-center rounded-full">
                            <Lock className="size-6" aria-hidden="true" />
                        </div>
                        <h1 className="text-lg font-semibold">Share link unavailable</h1>
                        <p className="text-muted-foreground text-sm leading-relaxed">
                            This temporary document link has expired or been revoked by its owner.
                        </p>
                        <Button asChild variant="outline" className="mt-2">
                            <Link href={route('home')}>Go to SmartDoc OCR</Link>
                        </Button>
                    </div>
                </div>
            </>
        );
    }

    return (
        <>
            <Head title={`${document.title} — Shared Document`} />
            <div className="bg-background text-foreground min-h-dvh">
                <header className="border-border bg-card/80 sticky top-0 z-10 border-b backdrop-blur-sm">
                    <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-3">
                        <Link href={route('home')} className="inline-flex items-center gap-2 text-sm font-semibold">
                            <ScanLine className="text-primary size-4" aria-hidden="true" />
                            <span>SmartDoc OCR</span>
                        </Link>
                        <div className="flex flex-wrap items-center gap-2">
                            <Button size="sm" variant="default" className="min-h-9 gap-1.5" asChild>
                                <a href={document.pdf_url}>
                                    <FileDown className="size-3.5" aria-hidden="true" />
                                    PDF
                                </a>
                            </Button>
                            <Button size="sm" variant="outline" className="min-h-9 gap-1.5" asChild>
                                <a href={document.txt_url}>
                                    <Download className="size-3.5" aria-hidden="true" />
                                    .TXT
                                </a>
                            </Button>
                        </div>
                    </div>
                </header>

                <main className="mx-auto flex max-w-4xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
                    <div className="space-y-2">
                        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{document.title}</h1>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            {document.folder && <Badge variant="outline">{document.folder}</Badge>}
                            {document.page_count > 1 && (
                                <Badge variant="secondary">{document.page_count} pages</Badge>
                            )}
                            {document.cropped_file_size_human && (
                                <Badge variant="secondary">{document.cropped_file_size_human}</Badge>
                            )}
                            <Badge variant="secondary">{document.word_count} words</Badge>
                            {document.share_expires_at_human && document.share_expires_at_human !== 'Never' && (
                                <span className="text-muted-foreground inline-flex items-center gap-1 pl-1">
                                    <Clock className="size-3" aria-hidden="true" />
                                    Expires {document.share_expires_at_human}
                                </span>
                            )}
                        </div>
                    </div>

                    {/* Document Pages */}
                    <section aria-label="Document pages" className="space-y-4">
                        {document.pages.map((page) => (
                            <figure
                                key={page.page_number}
                                className="bg-card border-border flex flex-col items-center overflow-hidden rounded-xl border p-3 shadow-xs sm:p-4"
                            >
                                <img
                                    src={page.cropped_image_url}
                                    alt={`${document.title} — Page ${page.page_number}`}
                                    className="max-h-[75vh] max-w-full w-auto rounded bg-white object-contain shadow-xs"
                                />
                                {(document.page_count > 1 || page.cropped_file_size_human) && (
                                    <figcaption className="text-muted-foreground mt-2.5 text-xs">
                                        Page {page.page_number} of {document.page_count}
                                        {page.cropped_file_size_human ? ` · ${page.cropped_file_size_human}` : ''}
                                    </figcaption>
                                )}
                            </figure>
                        ))}
                    </section>

                    {/* Extracted OCR Text */}
                    {document.extracted_text && (
                        <section className="bg-card border-border space-y-3 rounded-xl border p-4 shadow-xs sm:p-6">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <h2 className="inline-flex items-center gap-2 text-sm font-semibold">
                                    <FileText className="size-4" aria-hidden="true" />
                                    Extracted OCR Text
                                </h2>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => void handleCopy()}
                                    className="min-h-8 gap-1.5 text-xs"
                                >
                                    {copied ? (
                                        <Check className="size-3.5 text-emerald-600" aria-hidden="true" />
                                    ) : (
                                        <Copy className="size-3.5" aria-hidden="true" />
                                    )}
                                    {copied ? 'Copied' : 'Copy Text'}
                                </Button>
                            </div>

                            <DetectedInfoBar text={document.extracted_text} />

                            <pre className="bg-muted/40 border-border max-h-[420px] overflow-auto rounded-lg border p-3.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words sm:text-sm">
                                {document.extracted_text}
                            </pre>
                        </section>
                    )}
                </main>
            </div>
        </>
    );
}
